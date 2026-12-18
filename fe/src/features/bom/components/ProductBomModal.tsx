import { useEffect, useRef, useState } from "react";
import { isAxiosError } from "axios";
import { catalogApi } from "../../catalog/api/catalogApi";
import { DEFAULT_MASTER_MATERIALS } from "../../catalog/data/defaultMaterials";
import type { MaterialCatalogDto } from "../../catalog/types";
import { bomApi } from "../api/bomApi";
import {
  useApproveBom,
  useCalculateDemand,
  useOrderItemBom,
  usePreviewBomStaging,
  useSaveBomDraft,
} from "../hooks/useBom";
import type {
  BomDetailDto,
  BomExcelColumnMappingDto,
  BomStagingPreviewDto,
  BomStagingRowDto,
  OrderSpaceLineItemForBom,
  RoutingStageDto,
} from "../types";
import BomExcelMappingPanel from "./BomExcelMappingPanel";
import { revalidateAndRecomputeStagingRow } from "../utils/stagingRecompute";
import VisualProductCatalogModal, {
  type VisualModelOption,
} from "./VisualProductCatalogModal";
import MaterialItemModal from "./MaterialItemModal";
import { bomStatusLabel } from "../../../lib/statusLabels";
import { useSession } from "../../auth/store/SessionContext";

interface ProductBomModalProps {
  isOpen: boolean;
  lineItem: OrderSpaceLineItemForBom | null;
  spaceKey: string;
  onClose: () => void;
  onSaved: () => void;
  variant?: "modal" | "page";
  onOpenRouting?: (isBomLocked?: boolean) => void;
  isLoadingRouting?: boolean;
}

export default function ProductBomModal({
  isOpen,
  lineItem,
  spaceKey,
  onClose,
  onSaved,
  variant = "modal",
  onOpenRouting,
  isLoadingRouting = false,
}: ProductBomModalProps) {
  const orderItemId = lineItem?.orderItemId || 0;

  const {
    data: serverBom,
    isLoading: isLoadingBom,
    refetch: refetchOrderItemBom,
  } = useOrderItemBom(isOpen ? orderItemId : 0);

  const excelInputRef = useRef<HTMLInputElement | null>(null);
  const selectedExcelFileRef = useRef<File | null>(null);
  const scrapSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const calculateDemandMutation = useCalculateDemand();
  const saveBomMutation = useSaveBomDraft();
  const approveBomMutation = useApproveBom();
  const previewStagingMutation = usePreviewBomStaging();

  const [activeBomId, setActiveBomId] = useState<number | null>(null);
  const [bomStatus, setBomStatus] = useState<string>("NOT_CREATED");
  const [lastSaved, setLastSaved] = useState<string>("Chưa tạo trong CSDL");
  const [scrapRate, setScrapRate] = useState<number>(3.5);
  const [bomItems, setBomItems] = useState<BomDetailDto[]>([]);
  const [routingStages, setRoutingStages] = useState<RoutingStageDto[]>([]);

  const [showVisualCatalogModal, setShowVisualCatalogModal] = useState(false);
  const [showMaterialModal, setShowMaterialModal] = useState(false);
  const [editingMaterialItem, setEditingMaterialItem] = useState<BomDetailDto | null>(null);

  const [masterMaterials, setMasterMaterials] = useState<MaterialCatalogDto[]>(
    DEFAULT_MASTER_MATERIALS,
  );
  const [inlineStagingRows, setInlineStagingRows] = useState<BomStagingRowDto[] | null>(null);
  const [inlinePreviewMeta, setInlinePreviewMeta] = useState<BomStagingPreviewDto | null>(null);
  const [savingInlineMasterIdx, setSavingInlineMasterIdx] = useState<number | null>(null);
  const [isApplyingStaging, setIsApplyingStaging] = useState(false);

  const [toastBanner, setToastBanner] = useState<{
    type: "success" | "error" | "info";
    text: string;
  } | null>(null);

  const { currentUser } = useSession();
  const activeRole = currentUser?.activeRole || "";
  const canEditBom = ["OWNER", "PLANNER", "ADMIN"].includes(activeRole);

  const isLockedForProduction =
    bomStatus === "READY_FOR_PRODUCTION" ||
    bomStatus === "LOCKED" ||
    lineItem?.itemStatus === "IN_PROD" ||
    lineItem?.itemStatus === "DONE";
  const isWaitingForMaterials =
    bomStatus === "WAITING_FOR_MATERIALS" || bomStatus === "WAITING_MAT";
  const hasActivePurchaseRequest = Boolean(serverBom?.hasActivePurchaseRequest);
  const isReadOnlyBom =
    isLockedForProduction ||
    isWaitingForMaterials ||
    hasActivePurchaseRequest ||
    !canEditBom;

  useEffect(() => {
    if (!isOpen || !lineItem) return;
    setToastBanner(null);
    return () => {
      if (scrapSaveTimerRef.current) {
        clearTimeout(scrapSaveTimerRef.current);
      }
    };
  }, [isOpen, lineItem?.orderItemId]);

  useEffect(() => {
    if (!isOpen || !lineItem) return;

    if (serverBom) {
      setActiveBomId(serverBom.bomId);
      setBomStatus(serverBom.bomStatusText || String(serverBom.bomStatus || "DRAFT"));
      setLastSaved(
        serverBom.updatedAt
          ? new Date(serverBom.updatedAt).toLocaleString("vi-VN")
          : serverBom.createdAt
            ? new Date(serverBom.createdAt).toLocaleString("vi-VN")
            : "Đã đồng bộ từ máy chủ",
      );
      setScrapRate(serverBom.scrapRatePercent || 3.5);
      setBomItems(serverBom.bomDetails || []);
      setRoutingStages(serverBom.routingStages || []);
      return;
    }

    if (!isLoadingBom && lineItem.orderItemId > 0) {
      setActiveBomId(null);
      setBomStatus("NOT_CREATED");
      setLastSaved("Chưa tạo trong CSDL");

      bomApi
        .checkProductBom(lineItem.productId)
        .then(async (res) => {
          const inherited = res?.data;
          if (inherited?.hasExistingBom && inherited.details?.length > 0) {
            setScrapRate(inherited.scrapRatePercent || 3.5);
            setBomItems(inherited.details);
            setRoutingStages(inherited.routingStages || []);
            setToastBanner({
              type: "info",
              text:
                res.message ||
                `Dòng hàng #${lineItem.orderItemId} chưa có BOM riêng. Hệ thống đã gợi ý định mức kế thừa từ BOM #${inherited.sourceBomId} của sản phẩm ${lineItem.productSku}. Nhấn "Lưu BOM nháp" để lưu.`,
            });
          } else {
            setBomItems([]);
            setScrapRate(3.5);
            try {
              const routeRes = await bomApi.getProductRouting(lineItem.productId);
              const rawRoute = routeRes?.data as
                | RoutingStageDto[]
                | { stages?: RoutingStageDto[] }
                | undefined;
              const resolvedStages = Array.isArray(rawRoute)
                ? rawRoute
                : Array.isArray(rawRoute?.stages)
                  ? rawRoute.stages
                  : [];
              if (resolvedStages.length > 0) {
                setRoutingStages(resolvedStages);
              } else {
                const defRes = await bomApi.getDefaultRouting(lineItem.productId);
                setRoutingStages(defRes?.data || []);
              }
            } catch {
              setRoutingStages([]);
            }
          }
        })
        .catch(() => {
          setBomItems([]);
          setRoutingStages([]);
        });
    }
  }, [isOpen, lineItem, serverBom, isLoadingBom]);

  if (!isOpen || !lineItem) return null;

  const formatUnitLabel = (uom: string, value: number) => {
    if (uom === "Sheet" && value !== 1) return "Sheets";
    if (uom === "Box" && value !== 1) return "Boxes";
    return uom;
  };

  const computeRowMetrics = (item: BomDetailDto, orderQty: number, ratePercent: number) => {
    const uomUpper = (item.unitOfMeasure || "").toUpperCase();
    const isDecimalUnit =
      uomUpper === "M3" || uomUpper === "M³" || uomUpper === "LITER" || uomUpper === "KG";
    const netSubtotal = item.netQtyPerUnit * orderQty;
    const scrapRaw = netSubtotal * (ratePercent / 100);
    const calculatedGross = Number((netSubtotal * (1 + ratePercent / 100)).toFixed(4));
    const grossRaw =
      item.grossTotalDemand && item.grossTotalDemand > 0
        ? item.grossTotalDemand
        : calculatedGross;

    if (isDecimalUnit) {
      const netFormatted = netSubtotal.toFixed(4);
      const scrapFormatted = scrapRaw.toFixed(4);
      const grossFormatted = Number(grossRaw).toFixed(4);
      return {
        netSubtotalText: `${netFormatted} ${item.unitOfMeasure}`,
        scrapAllowanceText: `+${ratePercent}% (${scrapFormatted} ${item.unitOfMeasure})`,
        grossTotalText: `${grossFormatted} ${item.unitOfMeasure}`,
      };
    }

    const netRounded = Math.round(netSubtotal * 100) / 100;
    const scrapRounded = Number(scrapRaw.toFixed(2));
    const grossRounded = Number(Number(grossRaw).toFixed(2));
    const uomPlural = formatUnitLabel(item.unitOfMeasure, grossRounded);

    return {
      netSubtotalText: `${netRounded.toLocaleString()} ${uomPlural}`,
      scrapAllowanceText: `+${ratePercent}% (${scrapRounded.toLocaleString()} ${uomPlural})`,
      grossTotalText: `${grossRounded.toLocaleString()} ${uomPlural}`,
    };
  };

  const syncCalculateDemandWithServer = async (
    nextRate: number,
    itemsToCalc: BomDetailDto[],
    orderQty: number,
  ) => {
    if (itemsToCalc.length === 0 || orderQty <= 0) return;
    try {
      const res = await calculateDemandMutation.mutateAsync({
        orderedQty: orderQty,
        scrapRatePercent: nextRate,
        items: itemsToCalc.map((b) => ({
          materialId: b.materialId,
          netQtyPerUnit: b.netQtyPerUnit,
        })),
      });

      if (res?.data?.calculatedItems) {
        const calcMap = new Map(
          res.data.calculatedItems.map((c) => [`${c.materialId}-${c.netQtyPerUnit}`, c]),
        );
        setBomItems((prev) =>
          prev.map((item) => {
            const serverCalc = calcMap.get(`${item.materialId}-${item.netQtyPerUnit}`);
            return serverCalc !== undefined
              ? {
                  ...item,
                  grossTotalDemand: serverCalc.grossTotalDemand,
                  physicalStock: serverCalc.physicalStock ?? item.physicalStock,
                  allocatedStock: serverCalc.allocatedStock ?? item.allocatedStock,
                  availableStock: serverCalc.availableStock ?? item.availableStock,
                  netDemand: serverCalc.netDemand ?? item.netDemand,
                  isShortage: serverCalc.isShortage ?? item.isShortage,
                }
              : item;
          }),
        );
      }
    } catch (err) {
      if (isAxiosError(err) && err.response?.data?.message) {
        setToastBanner({
          type: "error",
          text: err.response.data.message,
        });
      }
    }
  };

  const persistBomDraft = async (
    itemsToSave: BomDetailDto[],
    rateToSave: number,
    stagesToSave: RoutingStageDto[],
    options?: {
      silent?: boolean;
      rethrow?: boolean;
      successMessage?: string;
    },
  ): Promise<number | null> => {
    if (isReadOnlyBom || itemsToSave.length === 0) return activeBomId;
    if (rateToSave < 3 || rateToSave > 15) return activeBomId;

    const detailsPayload = itemsToSave.map((item) => ({
      materialId: item.materialId,
      netQtyPerUnit: item.netQtyPerUnit,
      subAssemblyName: item.subAssemblyName || null,
      componentDimensionSpec: item.componentDimensionSpec || null,
      notes: item.notes || null,
    }));

    try {
      const res = await saveBomMutation.mutateAsync({
        bomId: activeBomId,
        createPayload: {
          orderItemId: lineItem.orderItemId,
          productId: lineItem.productId,
          scrapRatePercent: rateToSave,
          details: detailsPayload,
          customRoutingStages: stagesToSave,
        },
        updatePayload: {
          scrapRatePercent: rateToSave,
          details: detailsPayload,
          customRoutingStages: stagesToSave,
        },
      });

      let savedId = activeBomId;
      if (res?.data) {
        savedId = res.data.bomId;
        setActiveBomId(res.data.bomId);
        setBomItems(res.data.bomDetails || []);
        setBomStatus(res.data.bomStatusText || String(res.data.bomStatus || "DRAFT"));
        setLastSaved(
          new Date().toLocaleTimeString("vi-VN", {
            hour: "2-digit",
            minute: "2-digit",
          }),
        );
      }

      await refetchOrderItemBom();
      onSaved();

      if (!options?.silent) {
        setToastBanner({
          type: "success",
          text:
            options?.successMessage ||
            res?.message ||
            "Đã tự động lưu bản nháp BOM xuống cơ sở dữ liệu!",
        });
      }
      return savedId;
    } catch (err) {
      let msg = "Không thể lưu BOM xuống máy chủ. Vui lòng kiểm tra lại dữ liệu.";
      if (isAxiosError(err)) {
        msg = err.response?.data?.message || err.message || msg;
      }
      setToastBanner({
        type: "error",
        text: msg,
      });
      if (options?.rethrow) {
        throw err;
      }
      return null;
    }
  };

  const handleScrapRateChange = async (valueStr: string) => {
    const parsed = parseFloat(valueStr);
    const nextRate = Number.isNaN(parsed) ? 0 : parsed;
    setScrapRate(nextRate);

    if (scrapSaveTimerRef.current) {
      clearTimeout(scrapSaveTimerRef.current);
    }

    if (nextRate >= 3 && nextRate <= 15 && bomItems.length > 0) {
      await syncCalculateDemandWithServer(nextRate, bomItems, lineItem.orderedQty);
      scrapSaveTimerRef.current = setTimeout(() => {
        void persistBomDraft(bomItems, nextRate, routingStages, {
          successMessage: `Đã tự động lưu tỷ lệ hao hụt ${nextRate}% xuống bản nháp.`,
        });
      }, 500);
    }
  };

  const handleSelectVisualModel = async (
    model: VisualModelOption,
    inheritedRouting?: RoutingStageDto[],
    inheritedDetails?: BomDetailDto[],
    inheritedScrapRate?: number,
  ) => {
    const nextRate = inheritedScrapRate || model.defaultScrapRate || 3.5;
    const nextStages =
      inheritedRouting && inheritedRouting.length > 0 ? inheritedRouting : routingStages;
    setScrapRate(nextRate);
    if (inheritedRouting && inheritedRouting.length > 0) {
      setRoutingStages(inheritedRouting);
    }
    if (inheritedDetails && inheritedDetails.length > 0) {
      setBomItems(inheritedDetails);
      await syncCalculateDemandWithServer(nextRate, inheritedDetails, lineItem.orderedQty);
      await persistBomDraft(inheritedDetails, nextRate, nextStages, {
        successMessage: `Đã kế thừa và tự động lưu định mức BOM từ mẫu ${model.sku}.`,
      });
    }
  };

  const handleSaveMaterialItem = async (item: BomDetailDto) => {
    const exists = bomItems.some((x) => x.bomDetailId === item.bomDetailId);
    const nextList = exists
      ? bomItems.map((x) => (x.bomDetailId === item.bomDetailId ? item : x))
      : [...bomItems, item];
    setBomItems(nextList);
    await syncCalculateDemandWithServer(scrapRate, nextList, lineItem.orderedQty);
    await persistBomDraft(nextList, scrapRate, routingStages, {
      successMessage: editingMaterialItem
        ? `Đã cập nhật và tự động lưu định mức vật tư ${item.materialCode}.`
        : `Đã thêm và tự động lưu vật tư ${item.materialCode} vào bản nháp BOM.`,
    });
  };

  const handleDeleteMaterialItem = async (bomDetailId: number, materialCode: string) => {
    const nextList = bomItems.filter((x) => x.bomDetailId !== bomDetailId);
    setBomItems(nextList);
    if (nextList.length > 0) {
      await persistBomDraft(nextList, scrapRate, routingStages, {
        successMessage: `Đã xóa vật tư ${materialCode} và tự động cập nhật bản nháp BOM.`,
      });
    } else {
      setToastBanner({
        type: "info",
        text: `Đã xóa dòng vật tư ${materialCode} khỏi bảng định mức.`,
      });
    }
  };

  const handleSaveDraftAndReconcile = async () => {
    if (bomItems.length === 0) {
      setToastBanner({
        type: "error",
        text: "Bảng BOM phải có ít nhất 1 nguyên vật liệu trước khi lưu (vui lòng thêm vật tư hoặc Nhập BOM Excel).",
      });
      return;
    }

    await persistBomDraft(bomItems, scrapRate, routingStages, {
      successMessage: "Đã lưu BOM và đối soát tồn kho xuống cơ sở dữ liệu thành công!",
    });
  };

  const handleApproveAndLockBom = async () => {
    if (bomItems.length === 0) {
      setToastBanner({
        type: "error",
        text: "Bảng BOM phải có ít nhất 1 nguyên vật liệu trước khi Phê duyệt & Khóa.",
      });
      return;
    }

    try {
      // Luôn tự động lưu toàn bộ chỉnh sửa mới nhất xuống DB trước khi Phê duyệt & Khóa BOM
      const savedBomId = await persistBomDraft(bomItems, scrapRate, routingStages, {
        silent: true,
        rethrow: true,
      });

      const targetBomId = savedBomId || activeBomId;
      if (!targetBomId || targetBomId <= 0) {
        setToastBanner({
          type: "error",
          text: "Không thể lưu bản nháp BOM trước khi Phê duyệt & Khóa.",
        });
        return;
      }

      const res = await approveBomMutation.mutateAsync(targetBomId);
      const nextStatus = res?.data?.bomStatusText || "READY_FOR_PRODUCTION";
      if (res?.data) {
        setBomStatus(nextStatus);
        setLastSaved(
          new Date().toLocaleTimeString("vi-VN", {
            hour: "2-digit",
            minute: "2-digit",
          }),
        );
      }
      await refetchOrderItemBom();
      onSaved();
      setToastBanner({
        type: nextStatus === "WAITING_FOR_MATERIALS" ? "info" : "success",
        text:
          res?.message ||
          (nextStatus === "WAITING_FOR_MATERIALS"
            ? `Đã tự động lưu và chốt BOM #${targetBomId} nhưng tồn kho chưa đủ nguyên vật liệu. Vui lòng sang Đối chiếu tồn kho & Khóa vật tư để lập yêu cầu mua hàng.`
            : `Đã tự động lưu thay đổi, phê duyệt và khóa BOM #${targetBomId} sang trạng thái Sẵn sàng sản xuất!`),
      });
    } catch (err) {
      let msg = "Phê duyệt BOM thất bại.";
      if (isAxiosError(err)) {
        msg = err.response?.data?.message || err.message || msg;
      }
      setToastBanner({
        type: "error",
        text: msg,
      });
    }
  };

  const revalidateStagingRowLocally = (
    row: BomStagingRowDto,
    materialsPool: MaterialCatalogDto[] = masterMaterials,
    changedField?: keyof BomStagingRowDto,
    previousRow?: BomStagingRowDto,
  ): BomStagingRowDto =>
    revalidateAndRecomputeStagingRow(row, materialsPool, changedField, previousRow);

  const applyStagingRowsToBom = async (
    rowsToApply: BomStagingRowDto[],
    sourceInfo: string,
  ) => {
    setIsApplyingStaging(true);
    try {
      // Tự động tạo mới toàn bộ vật tư lạ (chưa có resolvedMaterialId) vào Master Data trước khi lưu BOM
      const createdMap = new Map<string, MaterialCatalogDto>();
      let createdNewCount = 0;
      const resolvedRows: BomStagingRowDto[] = [];

      for (const r of rowsToApply) {
        if (r.resolvedMaterialId && r.resolvedMaterialId > 0) {
          resolvedRows.push(r);
          continue;
        }

        const codeUpper = (r.materialCode || "").trim().toUpperCase();
        let mat =
          createdMap.get(codeUpper) ||
          masterMaterials.find((m) => m.materialCode.toUpperCase() === codeUpper);

        if (!mat) {
          mat = await catalogApi.createMaterial({
            materialCode: codeUpper,
            materialName: (r.materialName || `Vật tư ${codeUpper}`).trim(),
            materialGroup: r.materialGroup || "HARDWARE",
            unitOfMeasure: (r.unitOfMeasure || "Cái").trim(),
            dimensionSpec: r.dimensionSpec || r.componentDimensionSpec || null,
            fscCertified: false,
            safetyStockQty: 0,
          });
          createdMap.set(codeUpper, mat);
          createdNewCount++;
        }

        resolvedRows.push({
          ...r,
          resolvedMaterialId: mat.materialId,
          materialCode: mat.materialCode,
          materialName: mat.materialName,
          materialGroup: mat.materialGroup,
          unitOfMeasure: mat.unitOfMeasure,
          isNewMaterial: false,
        });
      }

      if (createdMap.size > 0) {
        const addedList = Array.from(createdMap.values());
        setMasterMaterials((prev) => [
          ...addedList,
          ...prev.filter(
            (m) => !createdMap.has(m.materialCode.toUpperCase()),
          ),
        ]);
      }

      const mappedDetails: BomDetailDto[] = resolvedRows.map((r, idx) => ({
        bomDetailId: -(Date.now() + idx + 1),
        materialId: r.resolvedMaterialId || 0,
        materialCode: r.materialCode,
        materialName: r.materialName,
        materialGroup: r.materialGroup,
        unitOfMeasure: r.unitOfMeasure,
        netQtyPerUnit: Number(r.netQtyPerUnit),
        grossTotalDemand: 0,
        availableStock: r.availableStock,
        subAssemblyName: r.subAssemblyName || null,
        componentDimensionSpec: r.componentDimensionSpec || r.componentPartName || null,
        notes: r.notes || null,
      }));

      setBomItems(mappedDetails);
      setInlineStagingRows(null);
      setInlinePreviewMeta(null);
      await syncCalculateDemandWithServer(scrapRate, mappedDetails, lineItem.orderedQty);
      await persistBomDraft(mappedDetails, scrapRate, routingStages, {
        successMessage:
          createdNewCount > 0
            ? `${sourceInfo} Đã lưu thêm ${createdNewCount} vật tư mới vào Master Data và tự động lưu bản nháp BOM.`
            : `${sourceInfo} Đã tự động lưu vào bản nháp BOM.`,
      });
    } catch (err) {
      let msg = "Không thể lưu vật tư mới hoặc áp dụng dữ liệu BOM.";
      if (isAxiosError(err)) {
        msg = err.response?.data?.message || err.message || msg;
      }
      setToastBanner({ type: "error", text: msg });
    } finally {
      setIsApplyingStaging(false);
    }
  };

  const runInlineExcelPreview = async (
    file: File,
    columnMapping?: BomExcelColumnMappingDto | null,
    autoApplyIfClean = false,
  ) => {
    setToastBanner(null);
    try {
      const res = await previewStagingMutation.mutateAsync({
        file,
        orderItemId: lineItem.orderItemId,
        productId: lineItem.productId,
        columnMapping: columnMapping ?? null,
        targetProductSku: lineItem.productSku || null,
      });

      const incomingRows: BomStagingRowDto[] = (res?.data?.rows || []).map((r, idx) => ({
        ...r,
        rowIndex: r.rowIndex ?? r.rowNumber ?? idx + 1,
      }));

      try {
        const list = await catalogApi.getMaterials();
        if (list && list.length > 0) {
          setMasterMaterials(list);
        }
      } catch {
        setMasterMaterials(DEFAULT_MASTER_MATERIALS);
      }

      const meta = res?.data || null;
      const errCount = meta?.errorRows ?? incomingRows.filter((r) => !r.isValid).length;
      const newCount = meta?.newMaterialsCount ?? incomingRows.filter((r) => r.isNewMaterial).length;
      const hasMultipleSheets = (meta?.availableSheets?.length ?? 0) > 1;

      if (
        autoApplyIfClean &&
        incomingRows.length > 0 &&
        !meta?.hasErrors &&
        errCount === 0 &&
        newCount === 0 &&
        !hasMultipleSheets
      ) {
        await applyStagingRowsToBom(
          incomingRows,
          `Đã nhập ${incomingRows.length} dòng vật tư từ file "${file.name}"${meta?.sheetName ? ` (sheet "${meta.sheetName}")` : ""}.`,
        );
        return;
      }

      setInlinePreviewMeta(meta);
      setInlineStagingRows(incomingRows);
      setToastBanner({
        type: errCount > 0 ? "error" : "info",
        text:
          res?.message ||
          (incomingRows.length === 0
            ? `Không tìm thấy dòng vật tư nào trên sheet "${meta?.sheetName || ""}". Hãy chọn lại Sheet hoặc Dòng tiêu đề ở khung Ánh xạ động bên dưới.`
            : `Đã đọc ${incomingRows.length} dòng từ sheet "${meta?.sheetName || "Sheet1"}". Kiểm tra ánh xạ cột / vật tư mới rồi bấm "Áp dụng vào bảng BOM".`),
      });
    } catch (err) {
      let msg = "Không thể phân tích file Excel BOM trên máy chủ.";
      if (isAxiosError(err)) {
        msg = err.response?.data?.message || err.message || msg;
      }
      setToastBanner({
        type: "error",
        text: msg,
      });
    }
  };

  const handleExcelFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    selectedExcelFileRef.current = file;
    await runInlineExcelPreview(file, null, true);
    if (excelInputRef.current) {
      excelInputRef.current.value = "";
    }
  };

  const handleSaveSingleInlineNewMaterial = async (index: number) => {
    if (!inlineStagingRows) return;
    const row = inlineStagingRows[index];
    if (!row || !row.materialCode.trim() || !row.materialName.trim()) {
      setToastBanner({
        type: "error",
        text: "Vui lòng nhập đầy đủ Mã vật tư và Tên vật tư trước khi lưu vào Master Data.",
      });
      return;
    }

    setSavingInlineMasterIdx(index);
    try {
      const created = await catalogApi.createMaterial({
        materialCode: row.materialCode.trim().toUpperCase(),
        materialName: row.materialName.trim(),
        materialGroup: row.materialGroup || "HARDWARE",
        unitOfMeasure: row.unitOfMeasure || "Cái",
        dimensionSpec: row.dimensionSpec || row.componentDimensionSpec || null,
        fscCertified: false,
        safetyStockQty: 0,
      });

      const nextPool = [
        created,
        ...masterMaterials.filter(
          (m) => m.materialCode.toUpperCase() !== created.materialCode.toUpperCase(),
        ),
      ];
      setMasterMaterials(nextPool);
      setInlineStagingRows((prev) =>
        prev ? prev.map((r) => revalidateStagingRowLocally(r, nextPool)) : null,
      );
      setToastBanner({
        type: "success",
        text: `Đã lưu vật tư mới "${created.materialCode} — ${created.materialName}" (${created.unitOfMeasure}) vào Master Data thành công!`,
      });
    } catch (err) {
      let msg = "Không thể lưu vật tư mới vào Master Data.";
      if (isAxiosError(err)) {
        msg = err.response?.data?.message || err.message || msg;
      }
      setToastBanner({ type: "error", text: msg });
    } finally {
      setSavingInlineMasterIdx(null);
    }
  };

  const handleUpdateInlineStagingRow = (
    index: number,
    field: keyof BomStagingRowDto,
    value: string | number,
  ) => {
    setInlineStagingRows((prev) =>
      prev
        ? prev.map((r, idx) => {
            if (idx !== index) return r;
            const updated = { ...r, [field]: value };
            if (field === "materialCode") {
              return revalidateStagingRowLocally(
                { ...updated, resolvedMaterialId: null },
                masterMaterials,
                "materialCode",
                r,
              );
            }
            return revalidateStagingRowLocally(updated, masterMaterials, field, r);
          })
        : null,
    );
  };

  const handleRemoveInlineStagingRow = (index: number) => {
    setInlineStagingRows((prev) => {
      if (!prev) return null;
      const next = prev.filter((_, idx) => idx !== index);
      return next.length > 0 ? next : null;
    });
  };

  const getCategoryBadgeClass = (category: string) => {
    const upper = String(category || "").toUpperCase();
    if (upper.includes("LUMBER") || upper.includes("WOOD")) {
      return "bg-amber-50 text-amber-800 border-amber-200";
    }
    if (upper.includes("HARDWARE")) {
      return "bg-blue-50 text-blue-700 border-blue-200";
    }
    if (upper.includes("FINISH") || upper.includes("PAINT")) {
      return "bg-orange-50 text-orange-800 border-orange-200";
    }
    if (upper.includes("PACKAGING")) {
      return "bg-emerald-50 text-emerald-700 border-emerald-200";
    }
    return "bg-slate-100 text-slate-700 border-slate-200";
  };

  const isPage = variant === "page";

  return (
    <div
      className={
        isPage
          ? "w-full"
          : "fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4 overflow-y-auto"
      }
    >
      <div
        className={
          isPage
            ? "w-full bg-white rounded-xl shadow-xs border border-slate-200 overflow-hidden flex flex-col"
            : "w-full max-w-6xl bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[92vh]"
        }
      >
        {/* Modal / Page Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4 bg-[#F8FAFC]">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="text-xs font-bold uppercase tracking-wider text-blue-600">
                {spaceKey} • DÒNG HÀNG #{lineItem.orderItemId}
              </span>
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 text-xs font-bold uppercase rounded-full border ${
                  isLockedForProduction
                    ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                    : isWaitingForMaterials
                      ? "bg-rose-50 text-rose-700 border-rose-200"
                      : bomStatus === "NOT_CREATED"
                        ? "bg-slate-100 text-slate-700 border-slate-200"
                        : "bg-amber-50 text-amber-800 border-amber-200"
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    isLockedForProduction
                      ? "bg-emerald-500"
                      : isWaitingForMaterials
                        ? "bg-rose-500"
                        : bomStatus === "NOT_CREATED"
                          ? "bg-slate-500"
                          : "bg-amber-500"
                  }`}
                />
                {activeBomId ? `BOM #${activeBomId} • ` : ""}
                {bomStatusLabel(bomStatus)}
              </span>
            </div>
            <h2 className="text-lg font-extrabold text-slate-900 mt-1">
              Tùy chỉnh BOM: {lineItem.productSku} — {lineItem.productName} (SL đặt:{" "}
              {lineItem.orderedQty} cái)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Quy cách: {lineItem.dimensionsSpec} | Gỗ: {lineItem.woodSpecies} | Hoàn thiện:{" "}
              {lineItem.finishSpec} | Lưu lần cuối: {lastSaved}
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onOpenRouting && (
              <button
                type="button"
                onClick={() => onOpenRouting(isReadOnlyBom)}
                disabled={isLoadingRouting}
                className="px-3.5 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-semibold rounded-lg shadow-2xs transition disabled:opacity-50 cursor-pointer inline-flex items-center gap-1.5"
              >
                <svg className="w-4 h-4 text-slate-500" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                </svg>
                <span>
                  {isLoadingRouting
                    ? "Đang tải quy trình..."
                    : isReadOnlyBom
                      ? "Xem quy trình SX (Đã khóa)"
                      : "Tùy chỉnh quy trình SX"}
                </span>
              </button>
            )}

            {!isPage && (
              <button
                type="button"
                onClick={onClose}
                className="text-slate-400 hover:text-slate-600 text-2xl font-bold leading-none px-2 py-1 cursor-pointer"
              >
                ×
              </button>
            )}
          </div>
        </div>

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          {toastBanner && (
            <div
              className={`px-4 py-3 rounded-lg border text-sm font-medium flex items-center justify-between shadow-2xs ${
                toastBanner.type === "success"
                  ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                  : toastBanner.type === "error"
                    ? "bg-rose-50 border-rose-200 text-rose-700"
                    : "bg-blue-50 border-blue-200 text-blue-800"
              }`}
            >
              <span>{toastBanner.text}</span>
              <button
                type="button"
                onClick={() => setToastBanner(null)}
                className="text-slate-400 hover:text-slate-600 ml-3 font-bold text-base leading-none cursor-pointer"
              >
                ×
              </button>
            </div>
          )}

          {hasActivePurchaseRequest || isWaitingForMaterials ? (
            <div className="px-4 py-3 rounded-lg border border-amber-300 bg-amber-50 text-amber-900 text-sm font-medium">
              Định mức BOM đang bị <strong>khóa chỉnh sửa</strong> do tồn kho{" "}
              <strong>chưa đủ nguyên vật liệu</strong> và đang chờ Chủ xưởng xét
              duyệt cấp mua (PR). Vui lòng chuyển sang{" "}
              <strong>Đối chiếu tồn kho &amp; Khóa vật tư</strong> để theo dõi;
              chỉ được mở khóa sửa và duyệt lại BOM sau khi Chủ xưởng{" "}
              <strong>từ chối</strong> phiếu yêu cầu mua hàng.
            </div>
          ) : null}

          {/* Scrap Rate & Action Toolbar */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <label
                htmlFor="modalOwnerScrapRate"
                className="text-sm font-semibold text-slate-700"
              >
                Tỷ lệ hao hụt cho phép (3% - 15%):
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  id="modalOwnerScrapRate"
                  type="number"
                  step="0.1"
                  min="3"
                  max="15"
                  disabled={isReadOnlyBom}
                  value={scrapRate}
                  onChange={(e) => handleScrapRateChange(e.target.value)}
                  className="w-20 px-3 py-1.5 text-sm font-bold text-slate-900 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 text-center disabled:bg-slate-100 disabled:text-slate-500 disabled:cursor-not-allowed"
                />
                <span className="text-sm font-semibold text-slate-500">%</span>
              </div>
              <code className="font-mono text-xs text-blue-700 bg-blue-50 px-2.5 py-1 rounded border border-blue-200">
                Tổng nhu cầu = (Định mức 1 SP × {lineItem.orderedQty}) × (1 + {scrapRate}%)
              </code>
            </div>

            {!isReadOnlyBom && (
              <div className="flex flex-wrap items-center gap-2.5">
                <input
                  ref={excelInputRef}
                  type="file"
                  accept=".xlsx,.xls"
                  onChange={handleExcelFileChange}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => excelInputRef.current?.click()}
                  disabled={previewStagingMutation.isPending}
                  className="px-3.5 py-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-xs font-semibold rounded-lg transition disabled:opacity-60 cursor-pointer"
                >
                  {previewStagingMutation.isPending
                    ? "Đang đọc file Excel..."
                    : "Nhập từ file Excel"}
                </button>
                <button
                  type="button"
                  onClick={() => setShowVisualCatalogModal(true)}
                  className="px-3.5 py-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-xs font-semibold rounded-lg transition cursor-pointer"
                >
                  Kế thừa từ danh mục
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEditingMaterialItem(null);
                    setShowMaterialModal(true);
                  }}
                  className="px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg shadow-2xs transition cursor-pointer"
                >
                  + Thêm vật tư
                </button>
              </div>
            )}
          </div>

          {/* Pop-up Modal Kiểm tra & Nhập dữ liệu BOM từ file Excel (không hiển thị 2 màn trên-dưới) */}
          {inlineStagingRows && (
            <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-[1px]">
              <div className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-6xl max-h-[90vh] flex flex-col overflow-hidden">
                {/* Pop-up Header */}
                <div className="px-6 py-4 border-b border-slate-200 bg-[#F8FAFC] flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="text-base font-bold text-slate-900">
                      Kiểm tra &amp; nhập dữ liệu từ file{" "}
                      <span className="font-mono text-blue-700">
                        {inlinePreviewMeta?.fileName}
                      </span>
                      {inlinePreviewMeta?.sheetName
                        ? ` (Sheet: ${inlinePreviewMeta.sheetName})`
                        : ""}
                    </div>
                    <div className="text-xs text-slate-600 flex flex-wrap items-center gap-2">
                      <span>
                        Hợp lệ:{" "}
                        <strong className="text-emerald-700">
                          {inlineStagingRows.filter((r) => r.isValid).length}
                        </strong>
                      </span>
                      {inlineStagingRows.some((r) => r.isNewMaterial) && (
                        <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 font-bold">
                          + {inlineStagingRows.filter((r) => r.isNewMaterial).length} vật tư mới (Master Data)
                        </span>
                      )}
                      <span>
                        • Lỗi:{" "}
                        <strong className="text-rose-600">
                          {inlineStagingRows.filter((r) => !r.isValid).length}
                        </strong>
                      </span>
                      {inlinePreviewMeta?.detectedProductSku && (
                        <span>• Mã SP phát hiện: {inlinePreviewMeta.detectedProductSku}</span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => excelInputRef.current?.click()}
                      disabled={previewStagingMutation.isPending}
                      className="px-3 py-1.5 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-xs font-semibold rounded-lg cursor-pointer disabled:opacity-50"
                    >
                      Chọn file khác
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        selectedExcelFileRef.current = null;
                        setInlineStagingRows(null);
                        setInlinePreviewMeta(null);
                      }}
                      className="text-slate-400 hover:text-slate-600 text-2xl font-bold leading-none px-1.5 cursor-pointer"
                      title="Đóng"
                    >
                      ×
                    </button>
                  </div>
                </div>

                {/* Pop-up Body */}
                <div className="p-5 space-y-4 overflow-y-auto flex-1">
                  {inlinePreviewMeta && selectedExcelFileRef.current && (
                    <BomExcelMappingPanel
                      availableSheets={
                        inlinePreviewMeta.availableSheets || [inlinePreviewMeta.sheetName]
                      }
                      currentSheetName={inlinePreviewMeta.sheetName}
                      appliedMapping={inlinePreviewMeta.appliedMapping}
                      isLoading={previewStagingMutation.isPending}
                      onResetAutoDetect={(sheetName) => {
                        if (selectedExcelFileRef.current) {
                          void runInlineExcelPreview(
                            selectedExcelFileRef.current,
                            sheetName ? { sheetName, parseMode: "AUTO" } : null,
                            false,
                          );
                        }
                      }}
                    />
                  )}

                  <div className="border border-slate-200 rounded-xl overflow-x-auto bg-white">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 border-b border-slate-200 uppercase tracking-wider font-bold text-slate-500">
                          <th className="py-2.5 px-3 w-12">Dòng</th>
                          <th className="py-2.5 px-3 min-w-[160px]">Cụm BTP / Quy cách</th>
                          <th className="py-2.5 px-3 min-w-[190px]">Mã NVL</th>
                          <th className="py-2.5 px-3 min-w-[160px]">Tên vật tư</th>
                          <th className="py-2.5 px-2.5 w-32">Nhóm</th>
                          <th className="py-2.5 px-2.5 w-20 text-center">ĐVT</th>
                          <th className="py-2.5 px-3 w-24 text-right">Định mức / SP</th>
                          <th className="py-2.5 px-3 min-w-[180px]">Master Data</th>
                          <th className="py-2.5 px-2.5 w-14 text-right">Xóa</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {inlineStagingRows.length === 0 ? (
                          <tr>
                            <td colSpan={9} className="py-10 text-center text-slate-500">
                              Không tìm thấy dòng vật tư nào trong Sheet này. Hãy chọn Sheet khác ở thanh phía trên.
                            </td>
                          </tr>
                        ) : (
                          inlineStagingRows.map((row, idx) => (
                            <tr
                              key={`inline-staging-${row.rowIndex ?? idx}-${idx}`}
                              className={
                                !row.isValid
                                  ? "bg-rose-50/70"
                                  : row.isNewMaterial
                                    ? "bg-indigo-50/30"
                                    : "bg-white"
                              }
                            >
                              <td className="py-2.5 px-3 font-mono text-slate-500 font-semibold">
                                #{row.rowIndex ?? row.rowNumber ?? idx + 1}
                              </td>
                              <td className="py-2.5 px-3 space-y-1">
                                <input
                                  type="text"
                                  value={row.subAssemblyName || ""}
                                  onChange={(e) =>
                                    handleUpdateInlineStagingRow(
                                      idx,
                                      "subAssemblyName",
                                      e.target.value,
                                    )
                                  }
                                  placeholder="Cụm BTP"
                                  className="w-full px-2 py-1 border border-slate-300 rounded bg-white text-slate-800 font-medium"
                                />
                                <input
                                  type="text"
                                  value={row.componentDimensionSpec || row.componentPartName || ""}
                                  onChange={(e) =>
                                    handleUpdateInlineStagingRow(
                                      idx,
                                      "componentDimensionSpec",
                                      e.target.value,
                                    )
                                  }
                                  placeholder="Quy cách phôi"
                                  className="w-full px-2 py-1 border border-slate-200 rounded bg-slate-50 font-mono text-slate-600"
                                />
                              </td>
                              <td className="py-2.5 px-3 space-y-1">
                                <input
                                  type="text"
                                  value={row.materialCode}
                                  onChange={(e) =>
                                    handleUpdateInlineStagingRow(
                                      idx,
                                      "materialCode",
                                      e.target.value,
                                    )
                                  }
                                  className={`w-full px-2 py-1 font-mono font-bold rounded border ${
                                    row.isValid
                                      ? row.isNewMaterial
                                        ? "border-indigo-300 bg-white text-indigo-900"
                                        : "border-slate-300 bg-white text-slate-900"
                                      : "border-rose-400 bg-white text-rose-700"
                                  }`}
                                />
                                <select
                                  value={row.resolvedMaterialId ? row.materialCode.toUpperCase() : ""}
                                  onChange={(e) => {
                                    if (e.target.value) {
                                      handleUpdateInlineStagingRow(idx, "materialCode", e.target.value);
                                    }
                                  }}
                                  className="w-full px-2 py-1 bg-slate-50 border border-slate-200 rounded text-slate-600"
                                >
                                  <option value="">-- Hoặc chọn vật tư sẵn có --</option>
                                  {masterMaterials.map((m) => (
                                    <option key={m.materialId} value={m.materialCode}>
                                      {m.materialCode} ({m.materialName})
                                    </option>
                                  ))}
                                </select>
                              </td>
                              <td className="py-2.5 px-3 space-y-1">
                                <input
                                  type="text"
                                  value={row.materialName}
                                  onChange={(e) =>
                                    handleUpdateInlineStagingRow(
                                      idx,
                                      "materialName",
                                      e.target.value,
                                    )
                                  }
                                  className="w-full px-2 py-1 border border-slate-300 rounded bg-white text-slate-800"
                                />
                              </td>
                              <td className="py-2.5 px-2.5">
                                <select
                                  value={row.materialGroup || "HARDWARE"}
                                  onChange={(e) =>
                                    handleUpdateInlineStagingRow(idx, "materialGroup", e.target.value)
                                  }
                                  className="w-full px-1.5 py-1 border border-slate-300 rounded bg-white text-slate-700 font-semibold"
                                >
                                  <option value="LUMBER">Gỗ nguyên liệu</option>
                                  <option value="HARDWARE">Phụ kiện &amp; Chi tiết</option>
                                  <option value="FINISH_PAINT">Sơn &amp; Keo phủ</option>
                                  <option value="PACKAGING">Bao bì &amp; Giấy dán</option>
                                </select>
                              </td>
                              <td className="py-2.5 px-2.5">
                                <input
                                  type="text"
                                  list="wmms-inline-bom-uom-options"
                                  value={row.unitOfMeasure}
                                  onChange={(e) =>
                                    handleUpdateInlineStagingRow(
                                      idx,
                                      "unitOfMeasure",
                                      e.target.value,
                                    )
                                  }
                                  className="w-full px-2 py-1 border border-slate-300 rounded bg-white text-center font-semibold"
                                />
                              </td>
                              <td className="py-2.5 px-3">
                                <input
                                  type="number"
                                  step="any"
                                  value={row.netQtyPerUnit}
                                  onChange={(e) =>
                                    handleUpdateInlineStagingRow(
                                      idx,
                                      "netQtyPerUnit",
                                      parseFloat(e.target.value) || 0,
                                    )
                                  }
                                  className="w-full px-2 py-1 border border-slate-300 rounded bg-white text-right font-mono font-bold"
                                />
                              </td>
                              <td className="py-2.5 px-3">
                                {!row.isValid ? (
                                  <div className="text-rose-700 font-medium space-y-0.5">
                                    {row.errors.map((errText, errIdx) => (
                                      <div key={errIdx}>• {errText}</div>
                                    ))}
                                  </div>
                                ) : row.isNewMaterial ? (
                                  <div className="space-y-1">
                                    <span className="inline-block px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 font-bold">
                                      + Vật tư mới
                                    </span>
                                    <div>
                                      <button
                                        type="button"
                                        disabled={savingInlineMasterIdx === idx}
                                        onClick={() => handleSaveSingleInlineNewMaterial(idx)}
                                        className="px-1.5 py-0.5 text-[11px] font-semibold text-indigo-700 bg-white hover:bg-indigo-100 border border-indigo-300 rounded cursor-pointer disabled:opacity-50"
                                      >
                                        {savingInlineMasterIdx === idx
                                          ? "Đang lưu..."
                                          : "+ Lưu vào Master Data"}
                                      </button>
                                    </div>
                                  </div>
                                ) : (
                                  <span className="text-emerald-700 font-semibold">
                                    ✓ Khớp danh mục
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 px-2.5 text-right">
                                <button
                                  type="button"
                                  onClick={() => handleRemoveInlineStagingRow(idx)}
                                  className="text-rose-600 hover:underline font-semibold cursor-pointer"
                                >
                                  Xóa
                                </button>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                    <datalist id="wmms-inline-bom-uom-options">
                      <option value="Cái" />
                      <option value="Tấm" />
                      <option value="PCS" />
                      <option value="M3" />
                      <option value="M2" />
                      <option value="LITER" />
                      <option value="Bộ" />
                      <option value="Cặp" />
                      <option value="Cuộn" />
                    </datalist>
                  </div>
                </div>

                {/* Pop-up Footer */}
                <div className="px-6 py-4 border-t border-slate-200 bg-[#F8FAFC] flex flex-wrap items-center justify-end gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      selectedExcelFileRef.current = null;
                      setInlineStagingRows(null);
                      setInlinePreviewMeta(null);
                    }}
                    className="px-4 py-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-sm font-semibold rounded-lg cursor-pointer"
                  >
                    Đóng
                  </button>
                  <button
                    type="button"
                    disabled={
                      isApplyingStaging ||
                      inlineStagingRows.length === 0 ||
                      inlineStagingRows.some((r) => !r.isValid)
                    }
                    onClick={() =>
                      applyStagingRowsToBom(
                        inlineStagingRows,
                        `Đã áp dụng ${inlineStagingRows.length} dòng từ file "${inlinePreviewMeta?.fileName || "Excel"}" (Sheet "${inlinePreviewMeta?.sheetName || ""}").`,
                      )
                    }
                    className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg shadow-2xs disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                  >
                    {isApplyingStaging
                      ? "Đang lưu..."
                      : inlineStagingRows.some((r) => r.isNewMaterial)
                        ? `Áp dụng BOM & Lưu ${inlineStagingRows.filter((r) => r.isNewMaterial).length} VT mới`
                        : `Áp dụng vào bảng BOM (${inlineStagingRows.length} dòng)`}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* BOM Material Breakdown Table */}
          <div className="border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto bg-white">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                    <th className="py-3 px-4 min-w-[230px]">Nguyên vật liệu</th>
                    <th className="py-3 px-4 min-w-[300px]">Chi tiết &amp; Kích thước phôi</th>
                    <th className="py-3 px-3 min-w-[120px]">Định mức / SP</th>
                    <th className="py-3 px-4 min-w-[250px]">Tổng nhu cầu &amp; Tồn kho</th>
                    <th className="py-3 px-4 text-right min-w-[110px]">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-sm bg-white">
                  {isLoadingBom ? (
                    <tr>
                      <td colSpan={5} className="py-10 text-center text-slate-500">
                        Đang tải dữ liệu BOM của sản phẩm từ máy chủ...
                      </td>
                    </tr>
                  ) : bomItems.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-12 px-6 text-center">
                        <div className="max-w-lg mx-auto bg-slate-50 border border-slate-200 rounded-xl p-5 text-slate-600 space-y-2">
                          <div className="flex items-center justify-center text-slate-400">
                            <svg className="w-8 h-8" fill="none" stroke="currentColor" strokeWidth={1.5} viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
                            </svg>
                          </div>
                          <div className="text-sm font-bold text-slate-800">
                            Sản phẩm {lineItem.productSku} chưa có dữ liệu định mức BOM
                          </div>
                          <p className="text-xs text-slate-500 leading-relaxed">
                            Hãy sử dụng các nút <strong>Nhập từ file Excel</strong>, <strong>Kế thừa từ danh mục</strong> hoặc <strong>+ Thêm vật tư</strong> ở thanh công cụ phía trên để thiết lập danh sách nguyên vật liệu.
                          </p>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    bomItems.map((item) => {
                      const metrics = computeRowMetrics(
                        item,
                        lineItem.orderedQty,
                        scrapRate,
                      );

                      // Tách cụm BTP, tên chi tiết, kích thước phôi & ghi chú để trình bày rõ ràng theo từng dòng
                      let resolvedSubAssembly: string | null = item.subAssemblyName?.trim() || null;
                      let parsedPartName: string | null = null;
                      let resolvedDimSpec: string | null = item.componentDimensionSpec?.trim() || null;
                      let cleanNote: string | null = item.notes?.trim() || null;

                      if (cleanNote) {
                        const workshopMatch = cleanNote.match(
                          /^\[([^\]]+)\]\s*Chi tiết:\s*(.+?)\s*\(((?:[^()]+|\([^()]*\))*)\)\s*(?:-\s*(.+))?$/i,
                        );
                        if (workshopMatch) {
                          resolvedSubAssembly = resolvedSubAssembly || workshopMatch[1]?.trim() || null;
                          parsedPartName = workshopMatch[2]?.trim() || null;
                          resolvedDimSpec = resolvedDimSpec || workshopMatch[3]?.trim() || null;
                          cleanNote = workshopMatch[4]?.trim() || null;
                        } else {
                          const bracketMatch = cleanNote.match(/^\[([^\]]+)\]\s*(.+)$/);
                          if (bracketMatch) {
                            resolvedSubAssembly = resolvedSubAssembly || bracketMatch[1]?.trim() || null;
                            const restText = bracketMatch[2]?.trim() || "";
                            if (resolvedDimSpec && restText === resolvedDimSpec) {
                              cleanNote = null;
                            } else if (!resolvedDimSpec && /\d+\s*[xX×*]\s*\d+/.test(restText)) {
                              resolvedDimSpec = restText;
                              cleanNote = null;
                            } else {
                              cleanNote = restText || null;
                            }
                          }
                        }
                      }

                      return (
                        <tr
                          key={item.bomDetailId}
                          className="hover:bg-slate-50/90 transition-colors align-top"
                        >
                          {/* 1. Nguyên vật liệu (Mã + Nhóm + Tên) */}
                          <td className="py-3.5 px-4">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-xs font-bold text-slate-800">
                                {item.materialCode}
                              </span>
                              <span
                                className={`inline-block px-1.5 py-0.5 text-[10px] font-bold uppercase rounded border ${getCategoryBadgeClass(
                                  item.materialGroup,
                                )}`}
                              >
                                {(item as { materialGroupLabel?: string }).materialGroupLabel ||
                                  item.materialGroup}
                              </span>
                            </div>
                            <div className="font-semibold text-slate-900 mt-1">
                              {item.materialName}
                            </div>
                            {item.dimensionSpec && (
                              <div className="text-xs text-slate-500 mt-0.5">
                                Quy cách kho: {item.dimensionSpec}
                              </div>
                            )}
                          </td>

                          {/* 2. Chi tiết & Kích thước phôi (không hiển thị Ghi chú) */}
                          <td className="py-3.5 px-4 max-w-[440px]">
                            {resolvedSubAssembly ||
                            parsedPartName ||
                            resolvedDimSpec ? (
                              <div className="space-y-1.5 leading-snug">
                                {resolvedSubAssembly && (
                                  <div>
                                    <span className="inline-block px-2.5 py-0.5 text-xs font-bold rounded-md bg-amber-50 text-amber-800 border border-amber-200">
                                      {resolvedSubAssembly}
                                    </span>
                                  </div>
                                )}
                                {parsedPartName && (
                                  <div className="text-sm font-bold text-slate-900">
                                    Chi tiết: {parsedPartName}
                                  </div>
                                )}
                                {resolvedDimSpec && (
                                  <div>
                                    <span className="inline-block font-mono text-[13px] font-semibold text-blue-700 bg-blue-50 px-2.5 py-1 rounded-md border border-blue-200">
                                      {resolvedDimSpec}
                                    </span>
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span className="text-sm text-slate-400 italic">—</span>
                            )}
                          </td>

                          {/* 3. Định mức / SP */}
                          <td className="py-3.5 px-3 whitespace-nowrap">
                            <span className="font-bold text-slate-900">
                              {item.netQtyPerUnit}
                            </span>
                            <span className="text-xs font-medium text-slate-500 ml-1">
                              {item.unitOfMeasure}
                            </span>
                          </td>

                          {/* 4. Tổng nhu cầu & Tồn kho (gồm Tổng định mức, Hao hụt & ĐVT ở dòng phụ) */}
                          <td className="py-3.5 px-4 whitespace-nowrap">
                            <div className="font-extrabold text-blue-700">
                              {metrics.grossTotalText}
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              Gốc ({lineItem.orderedQty} SP): {metrics.netSubtotalText} • Hao hụt:{" "}
                              {metrics.scrapAllowanceText}
                            </div>
                            {item.availableStock !== undefined && (
                              <div className="mt-1.5 flex items-center gap-1.5 text-xs">
                                <span className="text-slate-500">
                                  Khả dụng:{" "}
                                  <strong className="text-slate-800">
                                    {item.availableStock} {item.unitOfMeasure}
                                  </strong>
                                </span>
                                {item.isShortage ? (
                                  <span className="px-2 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 font-bold">
                                    Thiếu: {item.netDemand}
                                  </span>
                                ) : (
                                  <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-bold">
                                    Đủ tồn kho
                                  </span>
                                )}
                              </div>
                            )}
                          </td>

                          {/* 5. Thao tác */}
                          <td className="py-3.5 px-4 text-right whitespace-nowrap">
                            {isReadOnlyBom ? (
                              <span className="inline-flex items-center px-2.5 py-1 text-xs font-semibold text-slate-500 bg-slate-100 border border-slate-200 rounded-md">
                                {hasActivePurchaseRequest || isWaitingForMaterials
                                  ? "Đã khóa"
                                  : isLockedForProduction
                                    ? "Đã khóa BOM"
                                    : "Chỉ xem"}
                              </span>
                            ) : (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingMaterialItem(item);
                                    setShowMaterialModal(true);
                                  }}
                                  className="px-2.5 py-1 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-semibold rounded-lg transition cursor-pointer"
                                >
                                  Sửa
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleDeleteMaterialItem(
                                      item.bomDetailId,
                                      item.materialCode,
                                    )
                                  }
                                  className="px-2.5 py-1 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold rounded-lg transition cursor-pointer"
                                >
                                  Xóa
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Modal Footer */}
        <div className="px-6 py-4 border-t border-slate-200 bg-[#F8FAFC] flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-500">
            Tổng số dòng vật tư: <strong className="text-slate-900">{bomItems.length}</strong>
            {calculateDemandMutation.isPending && (
              <span className="ml-2 text-blue-600 font-medium">
                • Đang tính toán nhu cầu...
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {!isPage && (
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-sm font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 transition cursor-pointer"
              >
                Đóng
              </button>
            )}

            {!isReadOnlyBom && (
              <button
                type="button"
                onClick={handleSaveDraftAndReconcile}
                disabled={saveBomMutation.isPending}
                className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg shadow-xs transition disabled:opacity-50 cursor-pointer"
              >
                {saveBomMutation.isPending
                  ? "Đang lưu..."
                  : activeBomId
                    ? "Lưu bản nháp"
                    : "Lưu BOM nháp mới"}
              </button>
            )}

            {activeBomId && !isReadOnlyBom && (
              <button
                type="button"
                onClick={handleApproveAndLockBom}
                disabled={approveBomMutation.isPending}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold rounded-lg shadow-xs transition disabled:opacity-50 cursor-pointer"
              >
                {approveBomMutation.isPending ? "Đang duyệt..." : "Duyệt BOM"}
              </button>
            )}
          </div>
        </div>
      </div>

      <VisualProductCatalogModal
        isOpen={showVisualCatalogModal}
        currentModelKey={(lineItem.productSku || "").toLowerCase()}
        onClose={() => setShowVisualCatalogModal(false)}
        onSelectModel={handleSelectVisualModel}
      />

      <MaterialItemModal
        isOpen={showMaterialModal}
        editingItem={editingMaterialItem}
        onClose={() => {
          setShowMaterialModal(false);
          setEditingMaterialItem(null);
        }}
        onSave={handleSaveMaterialItem}
      />
    </div>
  );
}
