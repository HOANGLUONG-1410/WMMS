// fe/src/features/production/pages/ProductionProcessPage.tsx
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { isAxiosError } from "axios";
import { ApiError } from "../../../lib/api/apiError";
import { HeaderTopLeft } from "../../../components/layout/WmmsAppShell";
import { useWmms } from "../../auth/hooks/WmmsContext";
import { useSession } from "../../auth/store/SessionContext";
import { orderIntakeApi } from "../../../services/wmmsApi";
import { bomApi } from "../../bom/api/bomApi";
import { mrpApi } from "../../inventory/api/mrpApi";
import {
  dashboardApi,
  type ScrapReplenishmentPreviewDataDto,
} from "../../dashboard/api/dashboardApi";
import type { OrderItemScrapVarianceDto } from "../../dashboard/types";
import { productionApi } from "../api/productionApi";
import { useWmmsRealtime } from "../../notifications/hooks/useWmmsRealtime";
import ScrapReconciliationTable from "../components/ScrapReconciliationTable";
import type {
  BomDto,
  OrderSpaceLineItemForBom,
  RoutingStageDto,
} from "../../bom/types";
import type {
  MaterialOrderAllocationDto,
  MrpAnalysisResultDto,
} from "../../inventory/types";
import { formatDotNumber } from "../../../lib/numberFormat";
import type {
  AdvanceStepRequestDto,
  ApproveOverdriveDto,
  BatchRoutingStepDto,
  CompleteFinishedBatchRequestDto,
  OrderProductionProgressDto,
  ProductionBatchDto,
  RecordQcInspectionDto,
  RequestOverdriveDto,
} from "../types";

const fmtNum = (n?: number | null) => formatDotNumber(n, 4);

const fmtDate = (v?: string | null) => {
  if (!v) return "—";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : d.toLocaleDateString("vi-VN");
};

const fmtDateTime = (v?: string | null) => {
  if (!v) return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return v;
  return d.toLocaleString("vi-VN", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
};

/**
 * Suy diễn thời gian bắt đầu và kết thúc thực tế của từng công đoạn dựa trên chuỗi tuần tự S -> S + 1.
 * - Công đoạn 1: bắt đầu tại `batch.createdAt` nếu lô đã kích hoạt chạy (không bị LOCKED ngay từ đầu).
 * - Công đoạn S (S > 1): bắt đầu tại `completedAt` của công đoạn S - 1 liền trước nếu công đoạn S đã rời trạng thái WAITING hoặc đang là công đoạn hiện tại.
 * - Kết thúc: lấy trực tiếp `step.completedAt`.
 */
const getStepTimestamps = (
  steps: BatchRoutingStepDto[],
  index: number,
  batch: ProductionBatchDto,
): { startedAt: string | null; completedAt: string | null } => {
  const step = steps[index];
  if (!step) return { startedAt: null, completedAt: null };

  const completedAt = step.completedAt || null;
  const hasNotStartedYet =
    batch.batchStatus === "LOCKED" &&
    step.stepStatus === "WAITING" &&
    step.passedQty === 0 &&
    !completedAt;

  if (hasNotStartedYet) {
    return { startedAt: null, completedAt: null };
  }

  const isStarted =
    step.stepStatus !== "WAITING" ||
    step.passedQty > 0 ||
    step.defectQty > 0 ||
    Boolean(completedAt) ||
    (batch.batchStatus !== "LOCKED" &&
      step.stageSequence <= batch.currentStageSeq);

  if (!isStarted) {
    return { startedAt: null, completedAt };
  }

  if (index === 0) {
    return { startedAt: batch.createdAt || null, completedAt };
  }

  const prevStep = steps[index - 1];
  return {
    startedAt: prevStep?.completedAt || null,
    completedAt,
  };
};

/**
 * Ánh xạ nhãn Tiếng Việt và màu sắc cho trạng thái Thẻ lô (BatchStatusEnum).
 */
const getBatchStatusMeta = (status?: string) => {
  switch (status) {
    case "LOCKED":
      return {
        label: "Tạm khóa (Chờ xuất kho)",
        badgeClass: "bg-amber-100 text-amber-800 border border-amber-300",
      };
    case "IN_PROGRESS":
      return {
        label: "Đang sản xuất",
        badgeClass: "bg-blue-100 text-blue-800 border border-blue-200",
      };
    case "QC_PENDING":
      return {
        label: "Chờ kiểm định KCS",
        badgeClass: "bg-indigo-100 text-indigo-800 border border-indigo-200",
      };
    case "HOLD_POINT_BLOCKED":
      return {
        label: "Tạm khóa chờ vật tư",
        badgeClass: "bg-rose-100 text-rose-800 border border-rose-300",
      };
    case "DONE":
      return {
        label: "Đã hoàn tất",
        badgeClass: "bg-emerald-100 text-emerald-800 border border-emerald-200",
      };
    default:
      return {
        label: status || "Không xác định",
        badgeClass: "bg-slate-100 text-slate-700 border border-slate-200",
      };
  }
};

/**
 * Ánh xạ nhãn Tiếng Việt và màu sắc cho trạng thái Công đoạn (StepStatusEnum).
 */
const getStepStatusMeta = (
  step: BatchRoutingStepDto,
  isActiveStage: boolean,
  batchStatus: string,
) => {
  if (step.stepStatus === "PASSED") {
    return {
      label: "ĐÃ HOÀN TẤT",
      badgeClass: "bg-emerald-100 text-emerald-800 border border-emerald-200",
    };
  }
  if (
    step.stepStatus === "BLOCKED" ||
    (isActiveStage && batchStatus === "HOLD_POINT_BLOCKED")
  ) {
    return {
      label: "TẠM KHÓA CHỜ VẬT TƯ",
      badgeClass: "bg-rose-100 text-rose-800 border border-rose-300",
    };
  }
  if (isActiveStage && batchStatus === "LOCKED") {
    return {
      label: "KHÓA CHỜ VẬT TƯ",
      badgeClass: "bg-amber-100 text-amber-800 border border-amber-300",
    };
  }
  if (step.stepStatus === "QC_PENDING") {
    return {
      label: "CHỜ KCS",
      badgeClass: "bg-indigo-100 text-indigo-800 border border-indigo-200",
    };
  }
  if (step.stepStatus === "IN_PROGRESS" || isActiveStage) {
    return {
      label: "ĐANG THỰC HIỆN",
      badgeClass: "bg-blue-100 text-blue-800 border border-blue-200",
    };
  }
  return {
    label: "CHƯA BẮT ĐẦU",
    badgeClass: "bg-slate-100 text-slate-600 border border-slate-200",
  };
};

interface SpaceLineItemView {
  orderItemId: number;
  productId: number;
  productSku: string;
  productName: string;
  orderedQty: number;
  bomId?: number | null;
  itemStatus?: string;
  bomLifecycleBadge?: string;
}

export default function ProductionProcessPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { currentSpaceKey, setCurrentSpaceKey } = useWmms();
  const { currentUser } = useSession();

  const spaceParam = searchParams.get("spaceKey");
  const activeSpaceKey = spaceParam || currentSpaceKey || "";

  // Quyền thực tế của người dùng hiện tại
  const activeRole = currentUser?.activeRole || "OWNER";
  const canViewCustomer = ["ADMIN", "OWNER", "SALES"].includes(activeRole);
  const isOwnerOrAdmin = activeRole === "OWNER" || activeRole === "ADMIN";
  const isQcAuthorized = isOwnerOrAdmin || activeRole === "QC";
  const isLeaderAuthorized = isOwnerOrAdmin || activeRole === "LEADER";
  const isWarehouseAuthorized = isOwnerOrAdmin || activeRole === "WAREHOUSE";
  const canQueryBom = [
    "ADMIN",
    "OWNER",
    "PLANNER",
    "LEADER",
    "PURCHASING",
    "WAREHOUSE",
  ].includes(activeRole);
  const canQueryMrp = [
    "ADMIN",
    "OWNER",
    "PLANNER",
    "LEADER",
    "PURCHASING",
    "WAREHOUSE",
  ].includes(activeRole);

  // Thông tin Không gian đơn hàng
  const [spaceInfo, setSpaceInfo] = useState<{
    spaceId?: number;
    orderId?: number;
    spaceKey: string;
    poNumber: string;
    customerName: string;
    etdDate?: string;
    bomStatusTitle?: string;
    materialAllocationTitle?: string;
    lineItems: SpaceLineItemView[];
  } | null>(null);

  const [isLoadingSpace, setIsLoadingSpace] = useState<boolean>(true);
  const [spaceError, setSpaceError] = useState<string | null>(null);

  // Dòng sản phẩm đang chọn trong Space
  const [selectedOrderItemId, setSelectedOrderItemId] = useState<number | null>(
    null,
  );

  // Danh sách Lô sản xuất của Space
  const [batches, setBatches] = useState<ProductionBatchDto[]>([]);
  const [isLoadingBatches, setIsLoadingBatches] = useState<boolean>(false);
  const [selectedBatchId, setSelectedBatchId] = useState<number | null>(null);

  // Điều kiện tiên quyết BOM, Quy trình mẫu & MRP
  const [productRoutingStages, setProductRoutingStages] = useState<
    RoutingStageDto[]
  >([]);
  const [itemBom, setItemBom] = useState<BomDto | null>(null);
  const [bomCheckState, setBomCheckState] = useState<
    "LOADING" | "FOUND" | "NOT_CREATED" | "RESTRICTED"
  >("LOADING");
  const [mrpAnalysis, setMrpAnalysis] = useState<MrpAnalysisResultDto | null>(
    null,
  );
  const [spaceAllocations, setSpaceAllocations] = useState<
    MaterialOrderAllocationDto[]
  >([]);
  const [orderProgress, setOrderProgress] =
    useState<OrderProductionProgressDto | null>(null);

  // Banner thông báo kết quả
  const [toastBanner, setToastBanner] = useState<{
    type: "success" | "error" | "info";
    text: string;
  } | null>(null);

  // Action States
  const [isGeneratingBatches, setIsGeneratingBatches] =
    useState<boolean>(false);
  const [isSubmittingAction, setIsSubmittingAction] = useState<boolean>(false);

  // Modal 1: Thiết lập Phát hành Lệnh sản xuất & Tùy chỉnh BatchSize
  const [isGenerateModalOpen, setIsGenerateModalOpen] =
    useState<boolean>(false);
  const [splitMode, setSplitMode] = useState<"MAX_SIZE" | "CUSTOM">("MAX_SIZE");
  const [maxBatchSizeInput, setMaxBatchSizeInput] = useState<number>(100);
  const [customSplitsInput, setCustomSplitsInput] = useState<number[]>([100]);
  const [allowOverdriveInput, setAllowOverdriveInput] =
    useState<boolean>(false);
  const [overdriveJustificationInput, setOverdriveJustificationInput] =
    useState<string>("");

  // Modal 2: Nghiệm thu KCS Lô chính (QC Inspect)
  const [qcModalStep, setQcModalStep] = useState<BatchRoutingStepDto | null>(
    null,
  );
  const [qcForm, setQcForm] = useState<RecordQcInspectionDto>({
    batchStepId: 0,
    inspectedQty: 0,
    passQty: 0,
    failQty: 0,
    defectCode: "",
    defectName: "",
    disposition: "REWORK_SUB_CARD",
    notes: "",
  });

  // Modal 4: Chuyển công đoạn (Advance Step)
  const [advanceModalStep, setAdvanceModalStep] =
    useState<BatchRoutingStepDto | null>(null);
  const [advanceForm, setAdvanceForm] = useState<AdvanceStepRequestDto>({
    targetStageSeq: null,
    notes: "",
  });

  // Modal 5: Gộp lô phụ vào lô chính (Merge Sub-batch)
  const [mergeModalBatch, setMergeModalBatch] =
    useState<ProductionBatchDto | null>(null);
  const [mergeReasonInput, setMergeReasonInput] = useState<string>("");

  // Modal 6: Chuyển bước độc lập Lô phụ (Continue Independently)
  const [continueSubModalStep, setContinueSubModalStep] =
    useState<BatchRoutingStepDto | null>(null);
  const [continueSubNotesInput, setContinueSubNotesInput] =
    useState<string>("");

  // Modal 7: Gửi yêu cầu Overdrive (Tổ trưởng)
  const [requestOverdriveBatch, setRequestOverdriveBatch] =
    useState<ProductionBatchDto | null>(null);
  const [requestOverdriveForm, setRequestOverdriveForm] =
    useState<RequestOverdriveDto>({
      holdPointStageSeq: 5,
      justification: "",
    });

  // Modal 8: Phê duyệt / Từ chối Overdrive (Chủ xưởng / Admin)
  const [approveOverdriveBatch, setApproveOverdriveBatch] =
    useState<ProductionBatchDto | null>(null);
  const [approveOverdriveForm, setApproveOverdriveForm] =
    useState<ApproveOverdriveDto>({
      approved: true,
      holdPointStageSeq: 5,
      notes: "",
    });

  // Modal 9: Nhập kho thành phẩm hoàn tất lô
  const [completeBatchModal, setCompleteBatchModal] =
    useState<ProductionBatchDto | null>(null);
  const [completeForm, setCompleteForm] =
    useState<CompleteFinishedBatchRequestDto>({
      receivedQty: null,
      warehouseLocation: "KHO-TP-A1",
      handoverNote: "",
    });

  // Modal 10: Chi tiết công đoạn (kèm Ngày bắt đầu / Ngày kết thúc)
  const [detailModalContext, setDetailModalContext] = useState<{
    step: BatchRoutingStepDto;
    startedAt: string | null;
    completedAt: string | null;
  } | null>(null);

  // Bước công đoạn đang được bấm "Hiển thị chi tiết" ngay dưới vòng tròn tiến trình
  const [expandedTimelineStepId, setExpandedTimelineStepId] = useState<
    number | null
  >(null);

  // Modal Bảng thống kê đối chiếu hao hụt & Gửi đơn cấp bù tới Chủ xưởng sau khi QC phát hiện phế phẩm
  const [qcScrapModal, setQcScrapModal] = useState<{
    orderItemId: number;
    batchCode: string;
    stageName: string;
    scrappedQty: number;
    reason: string;
    isLoading: boolean;
    isSubmitting: boolean;
    readOnly?: boolean;
    preview: ScrapReplenishmentPreviewDataDto | null;
  } | null>(null);

  // Dữ liệu đối chiếu phế phẩm hiện tại của đơn hàng (giúp KCS mở lại đơn đối chiếu nếu trước đó đã bấm "Để sau")
  const [scrapVarianceByItem, setScrapVarianceByItem] = useState<
    Record<number, OrderItemScrapVarianceDto>
  >({});

  const loadOrderScrapVariance = (orderId: number) => {
    if (!orderId || orderId <= 0) return;
    dashboardApi
      .getScrapVariance(orderId)
      .then((rep) => {
        const map: Record<number, OrderItemScrapVarianceDto> = {};
        for (const it of rep?.items || []) {
          map[it.orderItemId] = it;
        }
        setScrapVarianceByItem(map);
      })
      .catch(() => {
        // Không chặn trang nếu vai trò không có quyền xem scrap-variance
      });
  };

  const handleOpenReopenScrapModal = (
    orderItemId: number,
    scrappedQty: number,
    readOnly = false,
  ) => {
    const batchCode = activeBatch?.batchCode || `ITEM-${orderItemId}`;
    const stageName = activeStep?.stageName || "Kiểm định KCS";
    setQcScrapModal({
      orderItemId,
      batchCode,
      stageName,
      scrappedQty,
      reason: `KCS ghi nhận ${scrappedQty} SP phế phẩm không thể sửa chữa (lô ${batchCode}). Đề nghị đối chiếu định mức hao hụt & trình Chủ xưởng phê duyệt.`,
      isLoading: true,
      isSubmitting: false,
      readOnly,
      preview: null,
    });
    dashboardApi
      .getScrapReplenishmentPreview(orderItemId, scrappedQty)
      .then((prevRes) => {
        setQcScrapModal((curr) =>
          curr
            ? {
                ...curr,
                isLoading: false,
                preview: prevRes?.data ?? null,
              }
            : null,
        );
      })
      .catch(() => {
        setQcScrapModal((curr) =>
          curr ? { ...curr, isLoading: false, preview: null } : null,
        );
      });
  };

  useEffect(() => {
    if (spaceParam && spaceParam !== currentSpaceKey) {
      setCurrentSpaceKey(spaceParam);
    }
  }, [spaceParam, currentSpaceKey, setCurrentSpaceKey]);

  // Tải thông tin Không gian đơn hàng & dữ liệu phụ trợ
  const loadOrderSpaceData = async (spaceKey: string) => {
    if (!spaceKey) {
      setIsLoadingSpace(false);
      setSpaceError(
        "Không tìm thấy mã Không gian đơn hàng. Vui lòng chọn Không gian từ Danh sách đơn hàng.",
      );
      return;
    }

    setIsLoadingSpace(true);
    setSpaceError(null);
    try {
      const res = await orderIntakeApi.getOrderSpaceDetail(spaceKey);
      const detail = res?.data;
      if (detail) {
        const orderId = Number(detail.orderId || detail.id || 0);
        const spaceId = detail.spaceId ? Number(detail.spaceId) : undefined;
        const rawItems: OrderSpaceLineItemForBom[] = Array.isArray(
          detail.lineItems,
        )
          ? detail.lineItems
          : [];

        const items: SpaceLineItemView[] = rawItems.map((li) => ({
          orderItemId: Number(li.orderItemId),
          productId: Number(li.productId),
          productSku: li.productSku || "",
          productName: li.productName || "",
          orderedQty: Number(li.orderedQty || 0),
          bomId: li.bomId,
          itemStatus: li.itemStatus,
          bomLifecycleBadge: li.bomLifecycleBadge,
        }));

        setSpaceInfo({
          spaceId,
          orderId,
          spaceKey: detail.spaceKey || spaceKey,
          poNumber: detail.poNumber || "",
          customerName: detail.customerName || "",
          etdDate: detail.etdDate,
          bomStatusTitle: detail.bomStatusTitle,
          materialAllocationTitle: detail.materialAllocationTitle,
          lineItems: items,
        });

        if (items.length > 0) {
          const targetParamId = searchParams.get("orderItemId")
            ? Number(searchParams.get("orderItemId"))
            : null;
          const matchedTarget =
            targetParamId && items.some((i) => i.orderItemId === targetParamId);
          setSelectedOrderItemId((prev) =>
            matchedTarget
              ? targetParamId
              : prev && items.some((i) => i.orderItemId === prev)
                ? prev
                : items[0].orderItemId,
          );
        }

        // Tải song song Lô sản xuất & Tiến độ tổng đơn
        await loadBatches(detail.spaceKey || spaceKey);

        if (orderId > 0) {
          productionApi
            .getOrderProgressById(orderId)
            .then((prog) => setOrderProgress(prog))
            .catch(() => setOrderProgress(null));
          loadOrderScrapVariance(orderId);
        }

        // Nếu vai trò có quyền MRP, tải trạng thái vật tư
        if (canQueryMrp) {
          if (spaceId) {
            mrpApi
              .analyzeOrderSpaceMrp(spaceId)
              .then((m) => setMrpAnalysis(m))
              .catch(() => setMrpAnalysis(null));
            mrpApi
              .getOrderSpaceAllocations(spaceId)
              .then((allocs) =>
                setSpaceAllocations(Array.isArray(allocs) ? allocs : []),
              )
              .catch(() => setSpaceAllocations([]));
          } else if (orderId > 0) {
            mrpApi
              .analyzeOrderMrp(orderId)
              .then((m) => setMrpAnalysis(m))
              .catch(() => setMrpAnalysis(null));
          }
        }
      } else {
        setSpaceError(
          `Lỗi: Không tìm thấy dữ liệu cho Không gian "${spaceKey}".`,
        );
      }
    } catch (err: any) {
      setSpaceError(
        err?.response?.data?.message ||
          err?.message ||
          `Không thể tải dữ liệu Không gian đơn hàng "${spaceKey}" từ máy chủ.`,
      );
    } finally {
      setIsLoadingSpace(false);
    }
  };

  // Tải danh sách lô sản xuất của Space
  const loadBatches = async (spaceKey: string) => {
    setIsLoadingBatches(true);
    try {
      const batchList = await productionApi.getBatchesBySpace(spaceKey);
      const safeList = Array.isArray(batchList) ? batchList : [];
      setBatches(safeList);
      if (safeList.length > 0) {
        setSelectedBatchId((prev) => {
          if (prev && safeList.some((b) => b.batchId === prev)) return prev;
          return safeList[0].batchId;
        });
      } else {
        setSelectedBatchId(null);
      }
    } catch {
      setBatches([]);
    } finally {
      setIsLoadingBatches(false);
    }
  };

  useEffect(() => {
    loadOrderSpaceData(activeSpaceKey);
  }, [activeSpaceKey]);

  // Đồng bộ real-time qua SignalR cho Tiến trình sản xuất, QC, Leader và Chủ xưởng
  useWmmsRealtime(
    ["PRODUCTION", "QC_", "HOLD_POINT", "SCRAP_", "GOODS_ISSUED", "BOM", "GRN"],
    (ev) => {
      if (!activeSpaceKey) return;
      if (ev.spaceKey && ev.spaceKey !== activeSpaceKey) return;
      void loadOrderSpaceData(activeSpaceKey);
    },
    Boolean(activeSpaceKey),
  );

  // Sản phẩm hiện tại đang chọn
  const currentLineItem = useMemo(() => {
    if (!spaceInfo || spaceInfo.lineItems.length === 0) return null;
    return (
      spaceInfo.lineItems.find(
        (li) => li.orderItemId === selectedOrderItemId,
      ) || spaceInfo.lineItems[0]
    );
  }, [spaceInfo, selectedOrderItemId]);

  // Kiểm tra trạng thái BOM & Quy trình mẫu khi đổi dòng sản phẩm
  useEffect(() => {
    if (!currentLineItem) return;

    if (canQueryBom) {
      setBomCheckState("LOADING");
      bomApi
        .getBomByOrderItemId(currentLineItem.orderItemId)
        .then((res) => {
          if (res?.data) {
            setItemBom(res.data);
            setBomCheckState("FOUND");
            if (res.data.routingStages && res.data.routingStages.length > 0) {
              setProductRoutingStages(res.data.routingStages);
              return;
            }
          } else {
            setItemBom(null);
            setBomCheckState("NOT_CREATED");
          }
        })
        .catch((err) => {
          setItemBom(null);
          if ((err instanceof ApiError && err.status === 403) || (isAxiosError(err) && err.response?.status === 403)) {
            setBomCheckState("RESTRICTED");
          } else {
            setBomCheckState("NOT_CREATED");
          }
        });

      bomApi
        .getProductRouting(currentLineItem.productId)
        .then((res) => {
          const raw = res?.data as RoutingStageDto[] | { stages?: RoutingStageDto[] } | undefined;
          const stages = Array.isArray(raw) ? raw : Array.isArray(raw?.stages) ? raw.stages : [];
          if (stages.length > 0) {
            setProductRoutingStages(stages);
          } else {
            return bomApi
              .getDefaultRouting(currentLineItem.productId)
              .then((defRes) => {
                setProductRoutingStages(defRes?.data || []);
              });
          }
        })
        .catch(() => {
          setProductRoutingStages([]);
        });
    } else {
      setBomCheckState("RESTRICTED");
      setItemBom(null);
    }
  }, [currentLineItem?.orderItemId, currentLineItem?.productId, canQueryBom]);

  // Danh sách lô thuộc sản phẩm đang chọn
  const currentItemBatches = useMemo(() => {
    if (!currentLineItem) return [];
    return batches.filter((b) => b.orderItemId === currentLineItem.orderItemId);
  }, [batches, currentLineItem]);

  // Tổng hợp sản lượng đã phát hành & còn lại chưa phát hành
  const releaseSummary = useMemo(() => {
    if (!currentLineItem) {
      return {
        orderedQty: 0,
        mainBatchesCount: 0,
        subBatchesCount: 0,
        initialMainReleasedQty: 0,
        backendMainQtySum: 0,
        remainingUnreleasedQty: 0,
      };
    }

    const mainBatches = currentItemBatches.filter(
      (b) => b.batchType === "MAIN_CARD",
    );
    const subBatches = currentItemBatches.filter(
      (b) => b.batchType !== "MAIN_CARD",
    );

    const initialMainReleasedQty = mainBatches.reduce((sum, b) => {
      const firstTarget = b.steps?.[0]?.targetQty;
      const originalQty =
        firstTarget && firstTarget > b.batchQty ? firstTarget : b.batchQty;
      return sum + originalQty;
    }, 0);

    const backendMainQtySum = mainBatches.reduce(
      (sum, b) => sum + b.batchQty,
      0,
    );
    const remainingUnreleasedQty = Math.max(
      0,
      currentLineItem.orderedQty - initialMainReleasedQty,
    );

    return {
      orderedQty: currentLineItem.orderedQty,
      mainBatchesCount: mainBatches.length,
      subBatchesCount: subBatches.length,
      initialMainReleasedQty,
      backendMainQtySum,
      remainingUnreleasedQty,
    };
  }, [currentItemBatches, currentLineItem]);

  // Trạng thái điều kiện tiên quyết BOM & Vật tư của sản phẩm hiện tại
  const prerequisiteState = useMemo(() => {
    const bomStatusRaw = String(
      itemBom?.bomStatusText ||
        itemBom?.bomStatus ||
        currentLineItem?.bomLifecycleBadge ||
        "",
    ).toUpperCase();

    const hasBomRecord =
      bomCheckState === "FOUND" ||
      Boolean(currentLineItem?.bomId) ||
      (bomCheckState === "RESTRICTED" &&
        bomStatusRaw !== "" &&
        bomStatusRaw !== "NOT_CREATED" &&
        bomStatusRaw !== "PENDING_BOM");

    const isBomApproved =
      bomStatusRaw === "READY_FOR_PRODUCTION" ||
      bomStatusRaw === "APPROVED" ||
      bomStatusRaw === "WAITING_FOR_MATERIALS" ||
      bomStatusRaw === "WAITING_MAT" ||
      bomStatusRaw === "2" ||
      bomStatusRaw === "3" ||
      bomStatusRaw === "5";

    const itemAllocations = currentLineItem
      ? spaceAllocations.filter(
          (a) => a.orderItemId === currentLineItem.orderItemId,
        )
      : [];

    const isMaterialIssuedToShop =
      itemAllocations.length > 0 &&
      itemAllocations.every(
        (a) =>
          a.allocationStatus === "ISSUED_TO_SHOP" ||
          a.allocationStatus === "RELEASED",
      );

    const hasReservedAllocations =
      itemAllocations.length > 0 &&
      itemAllocations.some(
        (a) => (a.reservedQty || 0) > 0 || a.allocationStatus === "RESERVED",
      );

    const activeItemAllocations = itemAllocations.filter(
      (a) => a.allocationStatus !== "RELEASED",
    );

    // Đối chiếu tồn kho vật tư đã giữ chỗ/xuất kho theo định mức BOM -> tính số SP tối đa có thể sản xuất
    const orderedQty = currentLineItem?.orderedQty ?? 0;
    const alreadyReleased = releaseSummary.initialMainReleasedQty;
    const remainingQty = releaseSummary.remainingUnreleasedQty;
    let rawMaxProducibleQty = Number.MAX_SAFE_INTEGER;
    let bottleneckMaterialName: string | null = null;

    if (itemBom?.bomDetails && itemBom.bomDetails.length > 0 && orderedQty > 0) {
      const scrapRate = itemBom.scrapRatePercent ?? 0;
      const groupedByMat = new Map<number, typeof itemBom.bomDetails>();
      for (const d of itemBom.bomDetails) {
        const list = groupedByMat.get(d.materialId) || [];
        list.push(d);
        groupedByMat.set(d.materialId, list);
      }

      if (mrpAnalysis?.materialRequirements && mrpAnalysis.materialRequirements.length > 0 && currentLineItem) {
        for (const [materialId, details] of groupedByMat.entries()) {
          const perUnitGross = details.reduce((sum, d) => {
            const unitGross =
              d.grossTotalDemand > 0
                ? d.grossTotalDemand / orderedQty
                : d.netQtyPerUnit * (1 + scrapRate / 100);
            return sum + unitGross;
          }, 0);

          if (perUnitGross <= 0) continue;

          const reqLine = mrpAnalysis.materialRequirements.find(
            (r) => r.materialId === materialId,
          );
          const coveredQty = (reqLine?.itemBreakdowns || [])
            .filter((b) => b.orderItemId === currentLineItem.orderItemId)
            .reduce((sum, b) => sum + (b.reservedQty || 0) + (b.issuedQty || 0), 0);

          const producibleForMat = Math.floor((coveredQty + 0.0001) / perUnitGross);
          if (producibleForMat < rawMaxProducibleQty) {
            rawMaxProducibleQty = producibleForMat;
            bottleneckMaterialName =
              reqLine?.materialName ||
              details[0]?.materialName ||
              details[0]?.materialCode ||
              null;
          }
        }
      } else if (activeItemAllocations.length > 0) {
        for (const a of activeItemAllocations) {
          if ((a.requiredQty || 0) <= 0) continue;
          const ratio = ((a.reservedQty || 0) + (a.issuedQty || 0)) / a.requiredQty;
          const producibleForMat = Math.floor(ratio * orderedQty + 0.0001);
          if (producibleForMat < rawMaxProducibleQty) {
            rawMaxProducibleQty = producibleForMat;
          }
        }
      } else {
        rawMaxProducibleQty = 0;
      }
    } else {
      rawMaxProducibleQty = orderedQty;
    }

    if (rawMaxProducibleQty === Number.MAX_SAFE_INTEGER) {
      rawMaxProducibleQty = orderedQty;
    }
    rawMaxProducibleQty = Math.max(0, rawMaxProducibleQty);

    const maxCumulativeProducibleQty = Math.max(
      0,
      Math.min(orderedQty, rawMaxProducibleQty),
    );
    const producibleNowQty = Math.min(
      remainingQty,
      Math.max(0, maxCumulativeProducibleQty - alreadyReleased),
    );
    const hasFullMaterialsForRemaining =
      !itemBom?.bomDetails?.length || producibleNowQty >= remainingQty;

    return {
      hasBomRecord,
      isBomApproved,
      bomStatusLabel:
        itemBom?.bomStatusText ||
        currentLineItem?.bomLifecycleBadge ||
        (hasBomRecord ? "Đã thiết lập" : "Chưa lập BOM"),
      isMaterialIssuedToShop,
      hasReservedAllocations,
      shortageMaterialsCount: mrpAnalysis?.shortageMaterialsCount ?? 0,
      rawMaxProducibleQty,
      maxCumulativeProducibleQty,
      producibleNowQty,
      hasFullMaterialsForRemaining,
      bottleneckMaterialName,
    };
  }, [
    itemBom,
    bomCheckState,
    currentLineItem,
    spaceAllocations,
    mrpAnalysis,
    releaseSummary.initialMainReleasedQty,
    releaseSummary.remainingUnreleasedQty,
  ]);

  // Lô đang được chọn để hiển thị tiến trình
  const activeBatch = useMemo(() => {
    if (currentItemBatches.length === 0) return null;
    return (
      currentItemBatches.find((b) => b.batchId === selectedBatchId) ||
      currentItemBatches[0]
    );
  }, [currentItemBatches, selectedBatchId]);

  const isSubBatch = Boolean(
    activeBatch &&
    (activeBatch.batchType === "REWORK_SUB_CARD" ||
      activeBatch.batchType === "REPLENISH_LOT"),
  );

  const parentMainBatch = useMemo(() => {
    if (!activeBatch || !activeBatch.parentBatchId) return null;
    return batches.find((b) => b.batchId === activeBatch.parentBatchId) || null;
  }, [activeBatch, batches]);

  // Công đoạn hiện tại của lô đang chọn (dựa vào currentStageSeq)
  const activeStep = useMemo(() => {
    if (!activeBatch || !activeBatch.steps || activeBatch.steps.length === 0)
      return null;
    const matched = activeBatch.steps.find(
      (s) => s.stageSequence === activeBatch.currentStageSeq,
    );
    return matched || activeBatch.steps[0];
  }, [activeBatch]);

  const activeStepIndex = useMemo(() => {
    if (!activeBatch || !activeStep) return -1;
    return activeBatch.steps.findIndex(
      (s) => s.batchStepId === activeStep.batchStepId,
    );
  }, [activeBatch, activeStep]);

  const isBatchDone = activeBatch?.batchStatus === "DONE";
  const isBatchClosedZeroQty = isBatchDone && (activeBatch?.batchQty ?? 0) === 0;
  const isBatchLocked = activeBatch?.batchStatus === "LOCKED";
  const isBatchHoldBlocked = activeBatch?.batchStatus === "HOLD_POINT_BLOCKED";

  // Công đoạn hiện tại đã đạt 100% KCS hay chưa (khớp Backend: StepStatus == PASSED hoặc PassedQty >= BatchQty)
  const isCurrentStepPassed = useMemo(() => {
    if (!activeBatch || !activeStep) return false;
    return (
      activeStep.stepStatus === "PASSED" ||
      (activeStep.passedQty >= activeBatch.batchQty && activeBatch.batchQty > 0)
    );
  }, [activeBatch, activeStep]);

  const isFinalStep = useMemo(() => {
    if (!activeBatch || !activeStep) return false;
    const maxSeq = Math.max(...activeBatch.steps.map((s) => s.stageSequence));
    return activeStep.stageSequence === maxSeq;
  }, [activeBatch, activeStep]);

  // Có thể gộp lô phụ vào lô chính không?
  const canMergeWithParent = useMemo(() => {
    if (!isSubBatch || !activeBatch || !parentMainBatch) return false;
    return (
      !isBatchDone &&
      parentMainBatch.batchStatus !== "DONE" &&
      parentMainBatch.currentStageSeq === activeBatch.currentStageSeq &&
      isCurrentStepPassed
    );
  }, [
    isSubBatch,
    activeBatch,
    parentMainBatch,
    isBatchDone,
    isCurrentStepPassed,
  ]);

  // Số lượng mục tiêu tối đa được phép phát hành theo chế độ đã chọn (100% vật tư vs Overdrive theo vật tư hiện có)
  const effectiveReleaseTargetQty = allowOverdriveInput
    ? prerequisiteState.producibleNowQty
    : releaseSummary.remainingUnreleasedQty;

  // Tính toán danh sách lô dự kiến (Live Preview) trong Modal Phát hành Lệnh sản xuất
  const previewBatchSplits = useMemo(() => {
    const target = effectiveReleaseTargetQty;
    if (target <= 0) return [];

    if (splitMode === "CUSTOM") {
      return customSplitsInput.filter((q) => Number.isFinite(q) && q > 0);
    }

    const cap = Math.max(
      1,
      Math.min(10000, Number(maxBatchSizeInput) || target),
    );
    const list: number[] = [];
    let temp = target;
    while (temp > 0) {
      const sz = Math.min(temp, cap);
      list.push(sz);
      temp -= sz;
    }
    return list;
  }, [
    splitMode,
    maxBatchSizeInput,
    customSplitsInput,
    effectiveReleaseTargetQty,
  ]);

  const previewSplitsTotal = useMemo(
    () => previewBatchSplits.reduce((s, q) => s + q, 0),
    [previewBatchSplits],
  );

  // Mở Modal Thiết lập Phát hành Lệnh sản xuất
  const handleOpenGenerateModal = () => {
    const rem = releaseSummary.remainingUnreleasedQty;
    const prodNow = prerequisiteState.producibleNowQty;
    const defaultOverdrive = !prerequisiteState.hasFullMaterialsForRemaining && prodNow > 0;
    const initialTarget = defaultOverdrive ? prodNow : rem;
    setSplitMode("MAX_SIZE");
    setMaxBatchSizeInput(initialTarget > 0 ? initialTarget : 100);
    setCustomSplitsInput(initialTarget > 0 ? [initialTarget] : [100]);
    setAllowOverdriveInput(defaultOverdrive);
    setOverdriveJustificationInput("");
    setIsGenerateModalOpen(true);
  };

  // Thao tác 1: Submit Phát hành Lệnh sản xuất
  const handleSubmitGenerateBatches = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentLineItem) return;

    if (!prerequisiteState.hasBomRecord) {
      setToastBanner({
        type: "error",
        text: "Sản phẩm chưa có định mức BOM. Vui lòng thiết lập BOM trước khi phát hành lệnh sản xuất.",
      });
      return;
    }

    if (!prerequisiteState.isBomApproved) {
      setToastBanner({
        type: "error",
        text: "BOM của sản phẩm chưa được phê duyệt. Vui lòng duyệt BOM trước khi phát hành lệnh sản xuất.",
      });
      return;
    }

    if (!allowOverdriveInput && !prerequisiteState.hasFullMaterialsForRemaining) {
      setToastBanner({
        type: "error",
        text: `Kho chưa đủ vật tư cho toàn bộ ${fmtNum(releaseSummary.remainingUnreleasedQty)} SP còn lại (hiện chỉ đủ cho ${fmtNum(prerequisiteState.producibleNowQty)} SP). Vui lòng đợi đủ 100% vật tư hoặc chọn chế độ Chạy trước (Overdrive) để sản xuất trước ${fmtNum(prerequisiteState.producibleNowQty)} SP.`,
      });
      return;
    }

    if (allowOverdriveInput && prerequisiteState.producibleNowQty <= 0) {
      setToastBanner({
        type: "error",
        text: "Kho hiện chưa có đủ nguyên vật liệu để sản xuất thêm sản phẩm nào (0 SP). Không được phép kích hoạt sản xuất khi chưa đủ nguyên liệu.",
      });
      return;
    }

    if (previewBatchSplits.length === 0) {
      setToastBanner({
        type: "error",
        text: "Số lượng chia lô dự kiến phải lớn hơn 0.",
      });
      return;
    }

    if (previewSplitsTotal > effectiveReleaseTargetQty) {
      setToastBanner({
        type: "error",
        text: allowOverdriveInput
          ? `Tổng số lượng chia lô (${fmtNum(previewSplitsTotal)} SP) vượt quá số lượng tối đa đủ vật tư trong kho (${fmtNum(prerequisiteState.producibleNowQty)} SP).`
          : `Tổng số lượng chia lô (${fmtNum(previewSplitsTotal)} SP) vượt quá số lượng còn lại chưa phát hành (${fmtNum(releaseSummary.remainingUnreleasedQty)} SP).`,
      });
      return;
    }

    setIsGeneratingBatches(true);
    setToastBanner(null);
    try {
      const payload =
        splitMode === "CUSTOM"
          ? {
              orderItemId: currentLineItem.orderItemId,
              customBatchSplits: previewBatchSplits,
              allowOverdrive: allowOverdriveInput,
              justification: allowOverdriveInput
                ? overdriveJustificationInput.trim()
                : "Phát hành lệnh sản xuất chia lô tùy chỉnh.",
            }
          : {
              orderItemId: currentLineItem.orderItemId,
              maxBatchSize: Math.max(
                1,
                Number(maxBatchSizeInput) ||
                  releaseSummary.remainingUnreleasedQty,
              ),
              allowOverdrive: allowOverdriveInput,
              justification: allowOverdriveInput
                ? overdriveJustificationInput.trim()
                : "Phát hành lệnh sản xuất theo kích thước lô cấu hình.",
            };

      const res = await productionApi.generateBatches(payload);

      setToastBanner({
        type: res.goodsIssuedUnlocked || res.isOverdriver ? "success" : "info",
        text: res.message,
      });

      setIsGenerateModalOpen(false);
      await loadOrderSpaceData(activeSpaceKey);
    } catch (err) {
      let msg = "Không thể phát hành lệnh sản xuất.";
      if (isAxiosError(err)) {
        msg = err.response?.data?.message || err.message || msg;
      }
      setToastBanner({ type: "error", text: msg });
    } finally {
      setIsGeneratingBatches(false);
    }
  };

  // Mở modal Nghiệm thu KCS (áp dụng thống nhất cho Lô chính, Lô sản xuất bù và Lô phụ sửa chữa để luôn chọn được giữa 2 phương án xử lý khi có lỗi)
  const handleOpenQcModal = (step: BatchRoutingStepDto) => {
    if (!activeBatch) return;

    setQcModalStep(step);
    setQcForm({
      batchStepId: step.batchStepId,
      inspectedQty: activeBatch.batchQty,
      passQty: activeBatch.batchQty,
      failQty: 0,
      defectCode: "",
      defectName: "",
      disposition: "REWORK_SUB_CARD",
      notes: isSubBatch
        ? `KCS nghiệm thu lại lô phụ ${activeBatch.batchCode} tại ${step.stageName}`
        : `KCS nghiệm thu cổng ${step.qualityGateCode || step.stageName}`,
    });
  };

  // Submit Nghiệm thu KCS Lô chính
  const handleSubmitQcInspection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBatch || !qcModalStep) return;

    if (qcForm.passQty + qcForm.failQty !== qcForm.inspectedQty) {
      setToastBanner({
        type: "error",
        text: "Tổng Số lượng đạt và Số lượng lỗi phải bằng đúng 100% sản lượng lô đang kiểm định.",
      });
      return;
    }

    setIsSubmittingAction(true);
    setToastBanner(null);
    try {
      const res = await productionApi.qcInspect(activeBatch.batchId, {
        ...qcForm,
        defectCode: null,
        defectName:
          qcForm.failQty > 0
            ? qcForm.defectName?.trim() || "Lỗi gia công chi tiết cần xử lý"
            : null,
      });
      setToastBanner({
        type: "success",
        text:
          res.message ||
          `Đã ghi nhận kết quả KCS thành công! Đạt: ${res.passQty}, Lỗi: ${res.failQty}.`,
      });
      const isScrapFlow =
        res.requiresScrapReplenishment ||
        (qcForm.disposition === "SCRAP_REPLENISH" && qcForm.failQty > 0);
      const scrapOrderItemId = activeBatch.orderItemId;
      const scrapBatchCode = activeBatch.batchCode;
      const scrapStageName = qcModalStep.stageName;
      const scrapQty = qcForm.failQty;
      const scrapDefectNote =
        qcForm.defectName?.trim() || "Phế phẩm không thể sửa chữa (KCS)";

      setQcModalStep(null);
      await loadBatches(activeSpaceKey);
      if (spaceInfo?.orderId) {
        loadOrderScrapVariance(spaceInfo.orderId);
      }

      // Nếu KCS ghi nhận phế phẩm (SCRAP_REPLENISH) -> Tự động mở Bảng thống kê đối chiếu hao hụt & gửi Chủ xưởng duyệt
      if (isScrapFlow && scrapQty > 0) {
        setQcScrapModal({
          orderItemId: scrapOrderItemId,
          batchCode: scrapBatchCode,
          stageName: scrapStageName,
          scrappedQty: scrapQty,
          reason: `KCS phát hiện ${scrapQty} SP phế phẩm tại ${scrapStageName} (lô ${scrapBatchCode}): ${scrapDefectNote}. Đề nghị đối chiếu định mức hao hụt & trình Chủ xưởng phê duyệt.`,
          isLoading: true,
          isSubmitting: false,
          preview: null,
        });
        dashboardApi
          .getScrapReplenishmentPreview(scrapOrderItemId, scrapQty)
          .then((prevRes) => {
            setQcScrapModal((curr) =>
              curr
                ? {
                    ...curr,
                    isLoading: false,
                    preview: prevRes?.data ?? null,
                  }
                : null,
            );
          })
          .catch(() => {
            setQcScrapModal((curr) =>
              curr ? { ...curr, isLoading: false, preview: null } : null,
            );
          });
      }
    } catch (err) {
      let msg = "Không thể ghi nhận kết quả KCS.";
      if (isAxiosError(err)) {
        msg = err.response?.data?.message || err.message || msg;
      }
      setToastBanner({ type: "error", text: msg });
    } finally {
      setIsSubmittingAction(false);
    }
  };

  // Mở modal Chuyển công đoạn (Lô chính) hoặc Chuyển tiếp độc lập (Lô phụ)
  const handleOpenAdvanceModal = (step: BatchRoutingStepDto) => {
    if (!activeBatch) return;
    if (isSubBatch) {
      setContinueSubModalStep(step);
      setContinueSubNotesInput(
        `Cho phép thẻ nhánh phụ ${activeBatch.batchCode} chuyển tiếp độc lập sang công đoạn kế tiếp.`,
      );
      return;
    }

    const nextSeq = step.stageSequence + 1;
    setAdvanceModalStep(step);
    setAdvanceForm({
      targetStageSeq: nextSeq,
      notes: `Tổ trưởng chuyển từ công đoạn ${step.stageSequence} (${step.stageName}) sang công đoạn ${nextSeq}.`,
    });
  };

  // Submit Chuyển công đoạn Lô chính
  const handleSubmitAdvanceStep = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBatch || !advanceModalStep) return;

    setIsSubmittingAction(true);
    setToastBanner(null);
    try {
      await productionApi.advanceStep(activeBatch.batchId, advanceForm);
      setToastBanner({
        type: "success",
        text: `Đã chuyển công đoạn thành công cho lô ${activeBatch.batchCode}!`,
      });
      setAdvanceModalStep(null);
      await loadBatches(activeSpaceKey);
    } catch (err) {
      let msg = "Không thể chuyển công đoạn.";
      if (isAxiosError(err)) {
        msg = err.response?.data?.message || err.message || msg;
      }
      setToastBanner({ type: "error", text: msg });
    } finally {
      setIsSubmittingAction(false);
    }
  };

  // Submit Gộp lô phụ vào lô chính (Merge Lot)
  const handleSubmitMergeSubBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mergeModalBatch) return;

    setIsSubmittingAction(true);
    setToastBanner(null);
    try {
      const res = await productionApi.mergeSubBatch(mergeModalBatch.batchId, {
        reason:
          mergeReasonInput.trim() ||
          "Hoàn thành sửa chữa KCS, tái hòa nhập vào lô chính.",
      });
      setToastBanner({
        type: "success",
        text: res.message,
      });
      setMergeModalBatch(null);
      setSelectedBatchId(res.mainBatchId);
      await loadBatches(activeSpaceKey);
    } catch (err) {
      let msg = "Không thể gộp lô phụ vào lô chính.";
      if (isAxiosError(err)) {
        msg = err.response?.data?.message || err.message || msg;
      }
      setToastBanner({ type: "error", text: msg });
    } finally {
      setIsSubmittingAction(false);
    }
  };

  // Submit Chuyển tiếp độc lập cho lô phụ
  const handleSubmitContinueSubIndependently = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBatch || !continueSubModalStep) return;

    setIsSubmittingAction(true);
    setToastBanner(null);
    try {
      const res = await productionApi.continueSubBatchIndependently(
        activeBatch.batchId,
        {
          notes: continueSubNotesInput.trim() || undefined,
        },
      );
      setToastBanner({
        type: "success",
        text: res.message,
      });
      setContinueSubModalStep(null);
      await loadBatches(activeSpaceKey);
    } catch (err) {
      let msg = "Không thể chuyển tiếp độc lập thẻ nhánh phụ.";
      if (isAxiosError(err)) {
        msg = err.response?.data?.message || err.message || msg;
      }
      setToastBanner({ type: "error", text: msg });
    } finally {
      setIsSubmittingAction(false);
    }
  };

  // Submit Gửi yêu cầu Overdrive (Tổ trưởng)
  const handleSubmitRequestOverdrive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!requestOverdriveBatch) return;

    if (!requestOverdriveForm.justification.trim()) {
      setToastBanner({
        type: "error",
        text: "Vui lòng nhập lý do giải trình kỹ thuật và rủi ro tiến độ ETD.",
      });
      return;
    }

    setIsSubmittingAction(true);
    setToastBanner(null);
    try {
      const res = await productionApi.requestOverdrive(
        requestOverdriveBatch.batchId,
        requestOverdriveForm,
      );
      setToastBanner({
        type: "info",
        text: res.message,
      });
      setRequestOverdriveBatch(null);
      await loadBatches(activeSpaceKey);
    } catch (err) {
      let msg = "Không thể gửi yêu cầu Overdrive.";
      if (isAxiosError(err)) {
        msg = err.response?.data?.message || err.message || msg;
      }
      setToastBanner({ type: "error", text: msg });
    } finally {
      setIsSubmittingAction(false);
    }
  };

  // Tính số sản phẩm tối đa đủ nguyên liệu cho một lô đang khóa (có tính phần hao hụt thừa ra từ SP đã hỏng & cộng % hao hụt cho lô mới/bù)
  const computeProducibleForBatch = (
    targetBatch: ProductionBatchDto,
  ): { producible: number; bottleneckName: string | null } => {
      const orderedQty = currentLineItem?.orderedQty ?? 0;
      if (!itemBom?.bomDetails || itemBom.bomDetails.length === 0 || orderedQty <= 0) {
        return { producible: targetBatch.batchQty, bottleneckName: null };
      }

      const scrapRate = itemBom.scrapRatePercent ?? 0;
      const otherStartedBatches = currentItemBatches.filter(
        (b) => b.batchId !== targetBatch.batchId && b.batchStatus !== "LOCKED",
      );
      const otherGoodUnits = otherStartedBatches.reduce((sum, b) => sum + b.batchQty, 0);
      const otherInitialUnits = otherStartedBatches
        .filter((b) => b.batchType === "MAIN_CARD" || b.batchType === "REPLENISH_LOT")
        .reduce((sum, b) => {
          const firstTarget = b.steps?.[0]?.targetQty ?? b.batchQty;
          return sum + Math.max(firstTarget, b.batchQty);
        }, 0);
      const otherScrappedUnits = Math.max(0, otherInitialUnits - otherGoodUnits);

      const groupedByMat = new Map<number, typeof itemBom.bomDetails>();
      for (const d of itemBom.bomDetails) {
        const list = groupedByMat.get(d.materialId) || [];
        list.push(d);
        groupedByMat.set(d.materialId, list);
      }

      let maxProducible = targetBatch.batchQty;
      let bottleneckName: string | null = null;

      if (mrpAnalysis?.materialRequirements && mrpAnalysis.materialRequirements.length > 0 && currentLineItem) {
        for (const [materialId, details] of groupedByMat.entries()) {
          const perUnitNet = details.reduce((sum, d) => sum + (d.netQtyPerUnit || 0), 0);
          const perUnitGross = details.reduce((sum, d) => {
            const unitGross =
              d.grossTotalDemand > 0
                ? d.grossTotalDemand / orderedQty
                : d.netQtyPerUnit * (1 + scrapRate / 100);
            return sum + unitGross;
          }, 0);

          const unitDemandForTarget =
            targetBatch.batchType === "REPLENISH_LOT" ? perUnitNet : perUnitGross;
          if (unitDemandForTarget <= 0) continue;

          const reqLine = mrpAnalysis.materialRequirements.find(
            (r) => r.materialId === materialId,
          );
          const coveredQty = (reqLine?.itemBreakdowns || [])
            .filter((b) => b.orderItemId === currentLineItem.orderItemId)
            .reduce((sum, b) => sum + (b.reservedQty || 0) + (b.issuedQty || 0), 0);

          const consumedQty =
            otherGoodUnits * perUnitGross + otherScrappedUnits * perUnitNet;
          const remainingMaterial = Math.max(0, coveredQty - consumedQty);
          const producibleByMat = Math.floor(
            (remainingMaterial + 0.0001) / unitDemandForTarget,
          );

          if (producibleByMat < maxProducible) {
            maxProducible = producibleByMat;
            bottleneckName =
              reqLine?.materialName ||
              details[0]?.materialName ||
              details[0]?.materialCode ||
              null;
          }
        }
      } else {
        const fallback = Math.max(
          0,
          Math.min(
            targetBatch.batchQty,
            prerequisiteState.rawMaxProducibleQty - otherInitialUnits,
          ),
        );
        maxProducible = fallback;
      }

      return {
        producible: Math.max(0, Math.min(targetBatch.batchQty, maxProducible)),
        bottleneckName,
      };
  };

  // Submit Phê duyệt / Từ chối Overdrive (Chủ xưởng / Admin)
  const handleSubmitApproveOverdrive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!approveOverdriveBatch) return;

    if (
      !approveOverdriveForm.approved &&
      (!approveOverdriveForm.notes ||
        approveOverdriveForm.notes.trim().length < 10)
    ) {
      setToastBanner({
        type: "error",
        text: "Khi từ chối yêu cầu Overdrive, lý do từ chối phải có tối thiểu 10 ký tự.",
      });
      return;
    }

    setIsSubmittingAction(true);
    setToastBanner(null);
    try {
      const res = await productionApi.approveOverdrive(
        approveOverdriveBatch.batchId,
        {
          approved: approveOverdriveForm.approved,
          notes: approveOverdriveForm.notes,
        },
      );
      setToastBanner({
        type: approveOverdriveForm.approved ? "success" : "info",
        text: res.message,
      });
      const spawnedId = res.spawnedBatchId;
      setApproveOverdriveBatch(null);
      await loadBatches(activeSpaceKey);
      if (spawnedId) {
        setSelectedBatchId(spawnedId);
      }
    } catch (err) {
      let msg = "Không thể xử lý phê duyệt Overdrive.";
      if (isAxiosError(err)) {
        msg = err.response?.data?.message || err.message || msg;
      }
      setToastBanner({ type: "error", text: msg });
    } finally {
      setIsSubmittingAction(false);
    }
  };

  // Submit Mở khóa chốt chặn Hold Point khi đã cấp phát phụ kiện (Thủ kho / Chủ xưởng / Admin)
  const handleUnlockHoldPoint = async (batch: ProductionBatchDto) => {
    setIsSubmittingAction(true);
    setToastBanner(null);
    try {
      const res = await productionApi.unlockHoldPoint(batch.batchId);
      setToastBanner({
        type: "success",
        text: res.message,
      });
      await loadBatches(activeSpaceKey);
    } catch (err) {
      let msg = "Không thể xác nhận xuất kho & mở khóa sản xuất.";
      if (isAxiosError(err)) {
        msg = err.response?.data?.message || err.message || msg;
      }
      setToastBanner({ type: "error", text: msg });
    } finally {
      setIsSubmittingAction(false);
    }
  };

  // Mở modal Nhập kho thành phẩm
  const handleOpenCompleteModal = (batch: ProductionBatchDto) => {
    setCompleteBatchModal(batch);
    setCompleteForm({
      receivedQty: batch.batchQty,
      warehouseLocation: "KHO-TP-A1",
      handoverNote: `Bàn giao nhập kho thành phẩm cho lô ${batch.batchCode} hoàn tất kiểm định đóng gói.`,
    });
  };

  // Submit Nhập kho thành phẩm
  const handleSubmitCompleteBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!completeBatchModal) return;

    setIsSubmittingAction(true);
    setToastBanner(null);
    try {
      const res = await productionApi.completeFinishedBatch(
        completeBatchModal.batchId,
        completeForm,
      );
      setToastBanner({
        type: "success",
        text:
          res.message ||
          `Đã nhập kho thành phẩm thành công cho lô ${completeBatchModal.batchCode}!`,
      });
      setCompleteBatchModal(null);
      await loadOrderSpaceData(activeSpaceKey);
    } catch (err) {
      let msg = "Không thể hoàn tất nhập kho thành phẩm.";
      if (isAxiosError(err)) {
        msg = err.response?.data?.message || err.message || msg;
      }
      setToastBanner({ type: "error", text: msg });
    } finally {
      setIsSubmittingAction(false);
    }
  };

  const activeBatchStatusMeta = isBatchClosedZeroQty
    ? {
        label: "ĐÃ ĐÓNG LÔ (0 SP HỎNG / TÁCH HẾT)",
        badgeClass: "bg-rose-100 text-rose-800 border-rose-200",
      }
    : getBatchStatusMeta(activeBatch?.batchStatus);
  const passedStepsCount = activeBatch
    ? activeBatch.steps.filter((s) => s.stepStatus === "PASSED").length
    : 0;
  const activeStepTimestamps =
    activeBatch && activeStepIndex >= 0
      ? getStepTimestamps(activeBatch.steps, activeStepIndex, activeBatch)
      : { startedAt: null, completedAt: null };

  return (
    <>
      <HeaderTopLeft>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() =>
              navigate(
                activeSpaceKey
                  ? `/orders/spaces/${encodeURIComponent(activeSpaceKey)}`
                  : "/orders",
              )
            }
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 transition shadow-2xs cursor-pointer"
          >
            <svg
              className="w-4 h-4 text-slate-500"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M10 19l-7-7m0 0l7-7m-7 7h18"
              />
            </svg>
            <span>
              {activeSpaceKey ? "Danh sách sản phẩm" : "Danh sách đơn hàng"}
            </span>
          </button>
        </div>
      </HeaderTopLeft>

      <div className="max-w-[1440px] mx-auto space-y-6">
        {/* Toast thông báo kết quả */}
        {toastBanner && (
          <div
            className={`px-4 py-3 rounded-lg border text-sm font-medium flex items-center justify-between shadow-xs ${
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

        {/* Lỗi không tìm thấy Không gian đơn hàng */}
        {!isLoadingSpace && (spaceError || !activeSpaceKey) && (
          <div className="px-5 py-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-sm font-semibold flex items-center justify-between gap-4 shadow-xs">
            <span>
              {spaceError ||
                "Vui lòng chọn Không gian đơn hàng từ danh sách để theo dõi tiến độ sản xuất."}
            </span>
            <button
              type="button"
              onClick={() => navigate("/orders")}
              className="px-3.5 py-1.5 bg-white hover:bg-rose-100 text-rose-700 border border-rose-300 text-xs font-bold rounded-lg shrink-0 cursor-pointer"
            >
              Về Danh sách đơn hàng
            </button>
          </div>
        )}

        {/* Header Thông tin Không gian & Lựa chọn Sản phẩm */}
        <div className="bg-white rounded-xl border border-slate-200 p-6 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="px-2.5 py-1 text-xs font-bold uppercase rounded-md bg-blue-50 text-blue-700 border border-blue-200 font-mono">
                {activeSpaceKey || "CHƯA CHỌN SPACE"}
              </span>
              {spaceInfo?.poNumber && (
                <span className="text-sm text-slate-600">
                  Mã PO:{" "}
                  <strong className="font-mono text-slate-900">
                    {spaceInfo.poNumber}
                  </strong>
                </span>
              )}
              {canViewCustomer && spaceInfo?.customerName && (
                <span className="text-sm text-slate-600">
                  • Khách hàng:{" "}
                  <strong className="text-slate-900">
                    {spaceInfo.customerName}
                  </strong>
                </span>
              )}
              {spaceInfo?.etdDate && (
                <span className="text-sm text-slate-600">
                  • ETD:{" "}
                  <strong className="text-slate-900">
                    {fmtDate(spaceInfo.etdDate)}
                  </strong>
                </span>
              )}
            </div>

            <h1 className="text-xl md:text-2xl font-extrabold text-slate-900 tracking-tight mt-2">
              Tiến độ &amp; Quy trình Sản xuất:{" "}
              <span className="text-blue-700">
                {currentLineItem?.productName || "Đang tải..."}
              </span>
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              Mã SKU:{" "}
              <strong className="font-mono text-slate-800">
                {currentLineItem?.productSku || "—"}
              </strong>{" "}
              (Mục #{currentLineItem?.orderItemId}) • Theo dõi trực quan chuỗi
              công đoạn tuần tự theo cấu trúc định tuyến động (Routing) &amp;
              Kiểm soát KCS.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() =>
                navigate(`/orders/spaces/${encodeURIComponent(activeSpaceKey)}`)
              }
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-lg transition cursor-pointer"
            >
              <span>← Về Không gian đơn hàng</span>
            </button>

            {currentLineItem && (
              <div className="px-3.5 py-2 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-900">
                SL yêu cầu:{" "}
                <strong className="font-extrabold">
                  {fmtNum(currentLineItem.orderedQty)} SP
                </strong>
              </div>
            )}
          </div>
        </div>

        {/* 4 THẺ KPI TỔNG QUAN TIẾN ĐỘ SẢN XUẤT */}
        {currentLineItem && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* Thẻ 1: Trạng thái lô / dây chuyền */}
            <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                TRẠNG THÁI LỆNH SẢN XUẤT
              </div>
              {activeBatch ? (
                <>
                  <div className="mt-2">
                    <span
                      className={`inline-block px-2.5 py-1 rounded-md text-xs font-extrabold uppercase ${activeBatchStatusMeta.badgeClass}`}
                    >
                      {activeBatchStatusMeta.label}
                    </span>
                  </div>
                  <div className="text-xs text-slate-500 mt-1.5">
                    Lô đang chọn:{" "}
                    <strong className="font-mono text-slate-800">
                      {activeBatch.batchCode}
                    </strong>
                    {activeBatch.isOverdriver && " • Chế độ Overdrive"}
                  </div>
                </>
              ) : (
                <>
                  <div className="text-lg font-extrabold text-slate-700 mt-1.5">
                    CHƯA PHÁT HÀNH LỆNH
                  </div>
                  <div className="text-xs text-slate-500 mt-1">
                    {prerequisiteState.hasBomRecord
                      ? `Trạng thái BOM: ${prerequisiteState.bomStatusLabel}`
                      : "Chưa thiết lập định mức BOM"}
                  </div>
                </>
              )}
            </div>

            {/* Thẻ 2: Sản lượng đã phát hành / đặt hàng */}
            <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                SẢN LƯỢNG ĐÃ PHÁT HÀNH
              </div>
              <div className="text-2xl font-extrabold text-slate-900 mt-1.5">
                <span className="text-blue-600">
                  {fmtNum(releaseSummary.initialMainReleasedQty)}
                </span>{" "}
                / {fmtNum(releaseSummary.orderedQty)} SP
              </div>
              <div className="text-xs text-slate-500 mt-1">
                {releaseSummary.mainBatchesCount} lô chính •{" "}
                {releaseSummary.subBatchesCount} lô phụ
                {releaseSummary.remainingUnreleasedQty > 0
                  ? ` • Còn ${fmtNum(releaseSummary.remainingUnreleasedQty)} SP chưa phát hành`
                  : " • Đã phát hành 100%"}
              </div>
            </div>

            {/* Thẻ 3: Tiến độ công đoạn lô hiện tại */}
            <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                TIẾN ĐỘ CÔNG ĐOẠN LÔ HIỆN TẠI
              </div>
              {activeBatch ? (
                <>
                  <div className="text-2xl font-extrabold text-slate-900 mt-1.5">
                    <span className="text-emerald-600">{passedStepsCount}</span>{" "}
                    / {activeBatch.steps.length} công đoạn
                  </div>
                  <div className="text-xs text-slate-500 mt-1 truncate">
                    {isBatchClosedZeroQty
                      ? "Lô đã đóng do hỏng hết / đã tách xử lý (0 SP đạt chuẩn)"
                      : isBatchDone
                        ? "Đã hoàn tất 100% và nhập kho thành phẩm"
                        : activeStep
                          ? `Hiện tại: S-${activeStep.stageSequence.toString().padStart(2, "0")} ${activeStep.stageName}`
                          : "Đang xử lý"}
                  </div>
                </>
              ) : (
                <>
                  <div className="text-2xl font-extrabold text-slate-900 mt-1.5">
                    0 / {productRoutingStages.length || "—"} công đoạn
                  </div>
                  <div className="text-xs text-slate-500 mt-1">
                    Quy trình định tuyến dự kiến của sản phẩm
                  </div>
                </>
              )}
            </div>

            {/* Thẻ 4: Hạn giao hàng (ETD) & Cảnh báo tiến độ */}
            <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                HẠN GIAO HÀNG (ETD) &amp; ĐỒNG BỘ
              </div>
              <div
                className={`text-xl font-extrabold mt-1.5 ${
                  orderProgress?.etdRiskLevel === "OVERDUE" ||
                  orderProgress?.etdRiskLevel === "WARNING"
                    ? "text-rose-600"
                    : "text-slate-900"
                }`}
              >
                {fmtDate(orderProgress?.etdDate || spaceInfo?.etdDate)}
              </div>
              <div className="text-xs text-slate-500 mt-1">
                {orderProgress
                  ? `Hoàn thành toàn đơn: ${orderProgress.overallCompletionPercent}% (${fmtNum(orderProgress.totalCompletedUnits)}/${fmtNum(orderProgress.totalOrderedUnits)} SP)`
                  : prerequisiteState.isMaterialIssuedToShop
                    ? "Vật tư đã xuất kho cấp phát ra xưởng"
                    : prerequisiteState.hasReservedAllocations
                      ? "Vật tư đã giữ chỗ, chưa xuất kho ra xưởng"
                      : "Chưa xác nhận xuất kho vật tư ra xưởng"}
              </div>
            </div>
          </div>
        )}

        {/* TRƯỜNG HỢP CHƯA PHÁT HÀNH LÔ SẢN XUẤT NÀO */}
        {!isLoadingBatches &&
          currentLineItem &&
          currentItemBatches.length === 0 && (
            <div className="bg-white rounded-xl border border-slate-200 p-8 shadow-xs space-y-6">
              <div className="text-center max-w-2xl mx-auto space-y-2">
                <div className="w-14 h-14 mx-auto rounded-full bg-blue-50 text-blue-600 flex items-center justify-center text-xl font-bold">
                  ⚙️
                </div>
                <h3 className="text-lg font-bold text-slate-900">
                  Sản phẩm &ldquo;{currentLineItem.productName}&rdquo; chưa phát
                  hành lệnh sản xuất
                </h3>
                <p className="text-sm text-slate-600">
                  Kiểm tra điều kiện tiên quyết trước khi chia lô và phát hành
                  xuống phân xưởng. Lưu ý: Lệnh sản xuất sau khi phát hành không
                  thể hủy bỏ.
                </p>
              </div>

              {/* Checklist Điều kiện tiên quyết */}
              <div className="max-w-3xl mx-auto grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <div
                  className={`p-4 rounded-xl border ${
                    prerequisiteState.hasBomRecord &&
                    prerequisiteState.isBomApproved
                      ? "bg-emerald-50/70 border-emerald-200 text-emerald-900"
                      : prerequisiteState.hasBomRecord
                        ? "bg-amber-50/70 border-amber-200 text-amber-900"
                        : "bg-rose-50/70 border-rose-200 text-rose-900"
                  }`}
                >
                  <div className="font-bold uppercase tracking-wide flex items-center justify-between">
                    <span>1. Điều kiện Định mức BOM</span>
                    <span>
                      {prerequisiteState.hasBomRecord &&
                      prerequisiteState.isBomApproved
                        ? "✓ Đạt"
                        : prerequisiteState.hasBomRecord
                          ? "⚠ Chờ duyệt"
                          : "✕ Chưa có BOM"}
                    </span>
                  </div>
                  <div className="mt-1.5 text-slate-700">
                    {prerequisiteState.hasBomRecord
                      ? prerequisiteState.isBomApproved
                        ? `BOM đã được phê duyệt (${prerequisiteState.bomStatusLabel}), sẵn sàng phát hành.`
                        : `BOM đang ở trạng thái "${prerequisiteState.bomStatusLabel}". Cần duyệt BOM trước hoặc kích hoạt Overdrive có giải trình.`
                      : "Bắt buộc phải thiết lập định mức BOM trước khi phát hành lệnh sản xuất."}
                  </div>
                  {!prerequisiteState.isBomApproved &&
                    ["ADMIN", "OWNER", "PLANNER"].includes(activeRole) && (
                      <button
                        type="button"
                        onClick={() =>
                          navigate(
                            `/bom?spaceKey=${encodeURIComponent(activeSpaceKey)}&orderItemId=${currentLineItem.orderItemId}&sku=${encodeURIComponent(currentLineItem.productSku)}`,
                          )
                        }
                        className="mt-2 inline-flex items-center gap-1 font-bold text-blue-700 hover:underline cursor-pointer"
                      >
                        <span>Đi tới trang Lập &amp; Duyệt BOM →</span>
                      </button>
                    )}
                </div>

                <div
                  className={`p-4 rounded-xl border ${
                    prerequisiteState.isMaterialIssuedToShop
                      ? "bg-emerald-50/70 border-emerald-200 text-emerald-900"
                      : "bg-amber-50/70 border-amber-200 text-amber-900"
                  }`}
                >
                  <div className="font-bold uppercase tracking-wide flex items-center justify-between">
                    <span>2. Điều kiện Vật tư &amp; Xuất kho</span>
                    <span>
                      {prerequisiteState.isMaterialIssuedToShop
                        ? "✓ Đã xuất kho"
                        : "⚠ Chưa xuất kho"}
                    </span>
                  </div>
                  <div className="mt-1.5 text-slate-700">
                    {prerequisiteState.isMaterialIssuedToShop
                      ? "Toàn bộ vật tư đã được Thủ kho xuất ra xưởng. Lô phát hành sẽ chạy ngay."
                      : "Vật tư chưa chuyển trạng thái Xuất kho ra xưởng (ISSUED_TO_SHOP). Nếu không bật chạy trước Overdrive, lô tạo ra sẽ tạm khóa (LOCKED)."}
                  </div>
                  {[
                    "ADMIN",
                    "OWNER",
                    "PLANNER",
                    "PURCHASING",
                    "WAREHOUSE",
                  ].includes(activeRole) && (
                    <button
                      type="button"
                      onClick={() =>
                        navigate(
                          `/inventory/reconciliation?spaceKey=${encodeURIComponent(activeSpaceKey)}`,
                        )
                      }
                      className="mt-2 inline-flex items-center gap-1 font-bold text-blue-700 hover:underline cursor-pointer"
                    >
                      <span>Kiểm tra Đối chiếu &amp; Khóa vật tư →</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Hiển thị các công đoạn dự kiến từ quy trình động */}
              {productRoutingStages.length > 0 && (
                <div className="max-w-3xl mx-auto">
                  <div className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-3">
                    Quy trình định tuyến dự kiến ({productRoutingStages.length}{" "}
                    công đoạn):
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2 text-left">
                    {productRoutingStages.map((stg) => (
                      <div
                        key={stg.stageId || stg.stageSequence}
                        className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs"
                      >
                        <span className="font-mono font-bold text-blue-600">
                          S-{stg.stageSequence.toString().padStart(2, "0")}
                        </span>
                        <div
                          className="font-semibold text-slate-800 mt-1 truncate"
                          title={stg.stageName}
                        >
                          {stg.stageName}
                        </div>
                        <div className="text-slate-500 text-[11px] mt-0.5 flex items-center justify-between">
                          <span>{stg.workstationCode || "Trạm SX"}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Ô hiển thị khả năng đáp ứng nguyên liệu trong kho (trước khi phát hành lệnh) */}
              {prerequisiteState.hasBomRecord && (
                <div
                  className={`max-w-3xl mx-auto p-4 rounded-xl border text-left flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                    prerequisiteState.hasFullMaterialsForRemaining
                      ? "bg-emerald-50/70 border-emerald-200"
                      : prerequisiteState.producibleNowQty > 0
                        ? "bg-amber-50/70 border-amber-200"
                        : "bg-rose-50/70 border-rose-200"
                  }`}
                >
                  <div className="space-y-0.5">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                      Đối chiếu nguyên liệu hiện có trong kho
                    </div>
                    <div className="text-sm font-extrabold text-slate-900">
                      Đủ nguyên liệu để làm được:{" "}
                      <span
                        className={
                          prerequisiteState.hasFullMaterialsForRemaining
                            ? "text-emerald-700"
                            : prerequisiteState.producibleNowQty > 0
                              ? "text-amber-700"
                              : "text-rose-700"
                        }
                      >
                        {fmtNum(prerequisiteState.maxCumulativeProducibleQty)} /{" "}
                        {fmtNum(releaseSummary.orderedQty)} SP
                      </span>
                    </div>
                    {!prerequisiteState.hasFullMaterialsForRemaining && (
                      <div className="text-xs text-slate-600">
                        Còn thiếu nguyên liệu cho{" "}
                        <strong className="text-rose-700">
                          {fmtNum(
                            Math.max(
                              0,
                              releaseSummary.orderedQty -
                                prerequisiteState.maxCumulativeProducibleQty,
                            ),
                          )}{" "}
                          SP
                        </strong>
                        {prerequisiteState.bottleneckMaterialName && (
                          <>
                            {" "}
                            (giới hạn bởi:{" "}
                            <strong>
                              {prerequisiteState.bottleneckMaterialName}
                            </strong>
                            )
                          </>
                        )}
                      </div>
                    )}
                  </div>
                  <span
                    className={`px-3 py-1 rounded-full text-xs font-bold shrink-0 ${
                      prerequisiteState.hasFullMaterialsForRemaining
                        ? "bg-emerald-100 text-emerald-800 border border-emerald-300"
                        : prerequisiteState.producibleNowQty > 0
                          ? "bg-amber-100 text-amber-800 border border-amber-300"
                          : "bg-rose-100 text-rose-800 border border-rose-300"
                    }`}
                  >
                    {prerequisiteState.hasFullMaterialsForRemaining
                      ? "Đủ 100% nguyên liệu"
                      : prerequisiteState.producibleNowQty > 0
                        ? `Có thể chạy trước ${fmtNum(prerequisiteState.producibleNowQty)} SP`
                        : "Chưa đủ nguyên liệu"}
                  </span>
                </div>
              )}

              <div className="text-center pt-2">
                {isLeaderAuthorized ? (
                  <button
                    type="button"
                    onClick={handleOpenGenerateModal}
                    disabled={!prerequisiteState.hasBomRecord}
                    className="px-6 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-bold text-sm rounded-lg shadow-sm transition inline-flex items-center gap-2 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <span>Thiết lập Chia lô &amp; Phát hành Lệnh sản xuất</span>
                  </button>
                ) : (
                  <div className="text-xs text-slate-500 italic">
                    Chỉ Tổ trưởng sản xuất (Leader), Chủ xưởng hoặc Admin mới có
                    quyền phát hành lệnh sản xuất.
                  </div>
                )}
              </div>
            </div>
          )}

        {/* TRƯỜNG HỢP ĐÃ CÓ LÔ SẢN XUẤT */}
        {currentItemBatches.length > 0 && activeBatch && (
          <div className="space-y-6">
            {/* Thanh chọn lô sản xuất + Nút phát hành bổ sung nếu chưa phát hành hết */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                <span className="text-xs font-bold text-slate-500 uppercase shrink-0">
                  Danh sách lô ({currentItemBatches.length}):
                </span>
                {currentItemBatches.map((b) => {
                  const isSub =
                    b.batchType === "REWORK_SUB_CARD" ||
                    b.batchType === "REPLENISH_LOT";
                  const isSelected = activeBatch.batchId === b.batchId;
                  const meta = getBatchStatusMeta(b.batchStatus);
                  return (
                    <button
                      key={b.batchId}
                      type="button"
                      onClick={() => setSelectedBatchId(b.batchId)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold transition shrink-0 cursor-pointer flex items-center gap-1.5 border ${
                        isSelected
                          ? isSub
                            ? "bg-amber-600 text-white border-amber-700 shadow-2xs"
                            : "bg-blue-600 text-white border-blue-700 shadow-2xs"
                          : isSub
                            ? "bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100"
                            : "bg-white text-slate-700 border-slate-300 hover:bg-slate-50"
                      }`}
                    >
                      {isSub && (
                        <span
                          className={`px-1 py-0.2 rounded text-[10px] font-extrabold ${
                            isSelected
                              ? "bg-amber-800 text-amber-100"
                              : "bg-amber-200 text-amber-900"
                          }`}
                        >
                          {(b as { batchTypeLabel?: string }).batchTypeLabel ||
                            "Lô phụ"}
                        </span>
                      )}
                      <span className="font-mono">{b.batchCode}</span>
                      <span className="opacity-85">
                        ({fmtNum(b.batchQty)} SP)
                      </span>
                      <span
                        className={`w-2 h-2 rounded-full ${
                          b.batchStatus === "DONE"
                            ? "bg-emerald-400"
                            : b.batchStatus === "LOCKED"
                              ? "bg-amber-400"
                              : b.batchStatus === "HOLD_POINT_BLOCKED"
                                ? "bg-rose-500"
                                : "bg-sky-300"
                        }`}
                        title={meta.label}
                      />
                    </button>
                  );
                })}
              </div>

              {releaseSummary.remainingUnreleasedQty > 0 &&
                isLeaderAuthorized && (
                  <button
                    type="button"
                    onClick={handleOpenGenerateModal}
                    className="px-3.5 py-2 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-xs font-bold rounded-lg transition cursor-pointer shrink-0"
                  >
                    + Phát hành bổ sung (
                    {fmtNum(releaseSummary.remainingUnreleasedQty)} SP còn lại)
                  </button>
                )}
            </div>

            {/* Banner thông tin riêng cho Lô phụ tách nhánh theo số lượng sản phẩm thực tế */}
            {isSubBatch && (
              <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-xs flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="font-extrabold uppercase tracking-wide flex items-center gap-2">
                    <span>
                      ⚠️ Thẻ nhánh phụ xử lý lỗi —{" "}
                      {(activeBatch as { batchTypeLabel?: string })
                        .batchTypeLabel ||
                        (activeBatch.batchType === "REWORK"
                          ? "Lô sửa chữa"
                          : activeBatch.batchType === "SCRAP_REPLACEMENT"
                            ? "Lô bù phế phẩm"
                            : activeBatch.batchType)}{" "}
                      ({fmtNum(activeBatch.batchQty)} sản phẩm)
                    </span>
                  </div>
                  <div>
                    {parentMainBatch ? (
                      <>
                        Tách từ Lô gốc:{" "}
                        <strong className="font-mono">
                          {parentMainBatch.batchCode}
                        </strong>{" "}
                        {`(${fmtNum(parentMainBatch.batchQty)} sản phẩm đạt • Đang ở công đoạn S-${parentMainBatch.currentStageSeq} • Trạng thái: ${(parentMainBatch as { batchStatusLabel?: string }).batchStatusLabel || getBatchStatusMeta(parentMainBatch.batchStatus).label})`}
                      </>
                    ) : activeBatch.parentBatchId ? (
                      <>
                        Tách từ Lô gốc:{" "}
                        <strong className="font-mono">
                          #{activeBatch.parentBatchId}
                        </strong>
                      </>
                    ) : (
                      <>
                        Phát hành độc lập từ Trạm 1 để bù sản lượng phế phẩm cho
                        mục đơn hàng{" "}
                        <strong className="font-mono">
                          #{activeBatch.orderItemId}
                        </strong>
                        {searchParams.get("sku")
                          ? ` (${searchParams.get("sku")})`
                          : ""}
                      </>
                    )}
                  </div>
                </div>
                {parentMainBatch && (
                  <button
                    type="button"
                    onClick={() => setSelectedBatchId(parentMainBatch.batchId)}
                    className="px-3 py-1.5 bg-white hover:bg-amber-100 text-amber-900 border border-amber-300 rounded-lg font-bold cursor-pointer"
                  >
                    Xem Lô chính ({parentMainBatch.batchCode})
                  </button>
                )}
              </div>
            )}

            {/* PHẦN 1: THANH TIẾN TRÌNH TRỰC QUAN (HORIZONTAL STEPPER ĐỘNG N BƯỚC) */}
            <div className="bg-white rounded-xl border border-slate-200 p-6 shadow-xs space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    TIẾN TRÌNH SẢN XUẤT THEO QUY TRÌNH ĐỘNG
                  </div>
                  <h2 className="text-lg font-bold text-slate-900 mt-1 flex flex-wrap items-center gap-2">
                    <span>
                      Lô:{" "}
                      <span
                        className={`font-mono ${isSubBatch ? "text-amber-700" : "text-blue-600"}`}
                      >
                        {activeBatch.batchCode}
                      </span>
                    </span>
                    <span>• Số lượng:</span>
                    <strong>{fmtNum(activeBatch.batchQty)} SP</strong>
                    <span>•</span>
                    <span
                      className={`inline-block px-2.5 py-0.5 rounded-md text-xs font-bold uppercase ${activeBatchStatusMeta.badgeClass}`}
                    >
                      {activeBatchStatusMeta.label}
                    </span>
                    {activeBatch.isOverdriver && (
                      <span className="inline-block px-2 py-0.5 rounded-md text-xs font-bold uppercase bg-orange-100 text-orange-800 border border-orange-200">
                        ⚡ OVERDRIVE
                      </span>
                    )}
                  </h2>
                </div>

                <div className="text-xs text-slate-500 text-right">
                  <div>
                    Tổng <strong>{activeBatch.steps.length} công đoạn</strong>{" "}
                    định tuyến
                  </div>
                  <div>Khởi tạo: {fmtDateTime(activeBatch.createdAt)}</div>
                </div>
              </div>

              {/* Stepper Horizontal Scrollable */}
              <div className="overflow-x-auto pb-3 pt-2">
                <div className="flex items-start min-w-[760px] relative">
                  <div className="absolute top-7 left-8 right-8 h-1 bg-slate-200 -z-0" />

                  {activeBatch.steps.map((st) => {
                    const isPassed = st.stepStatus === "PASSED";
                    const isActiveStage =
                      !isBatchDone &&
                      st.stageSequence === activeBatch.currentStageSeq;
                    const isStepBlocked =
                      st.stepStatus === "BLOCKED" ||
                      (isActiveStage && (isBatchLocked || isBatchHoldBlocked));
                    const isExpanded = expandedTimelineStepId === st.batchStepId;

                    return (
                      <div
                        key={st.batchStepId}
                        className="flex-1 flex flex-col items-center relative z-10 px-2"
                      >
                        {/* Circle Indicator: hiển thị số lượng sản phẩm thay cho số thứ tự */}
                        <div
                          className={`w-14 h-14 rounded-full flex items-center justify-center font-bold text-xs transition shadow-sm ${
                            isPassed
                              ? "bg-emerald-600 text-white ring-4 ring-emerald-100"
                              : isStepBlocked
                                ? "bg-amber-500 text-white ring-4 ring-amber-100"
                                : isActiveStage
                                  ? "bg-blue-600 text-white ring-4 ring-blue-100 animate-pulse"
                                  : "bg-white text-slate-700 border-2 border-slate-300"
                          }`}
                          title={`Đạt ${fmtNum(st.passedQty)} / ${fmtNum(st.targetQty)} SP`}
                        >
                          <span className="font-mono text-[11px] font-extrabold leading-none">
                            {fmtNum(st.passedQty)}/{fmtNum(st.targetQty)}
                          </span>
                        </div>

                        {/* Stage Name + Nút Hiển thị chi tiết */}
                        <div className="text-center mt-2.5 space-y-1.5 max-w-[140px]">
                          <div
                            className={`text-xs font-bold truncate ${
                              isStepBlocked
                                ? "text-amber-800"
                                : isActiveStage
                                  ? "text-blue-700"
                                  : isPassed
                                    ? "text-emerald-800"
                                    : "text-slate-600"
                            }`}
                            title={st.stageName}
                          >
                            {st.stageName}
                          </div>

                          <button
                            type="button"
                            onClick={() =>
                              setExpandedTimelineStepId((prev) =>
                                prev === st.batchStepId ? null : st.batchStepId,
                              )
                            }
                            className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border transition cursor-pointer ${
                              isExpanded
                                ? "bg-blue-600 text-white border-blue-600 shadow-xs"
                                : "bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200"
                            }`}
                          >
                            {isExpanded ? "Ẩn chi tiết" : "Hiển thị chi tiết"}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Khung hiển thị chi tiết công đoạn được chọn từ vòng tròn (hiển thị dạng bảng giống ảnh 2) */}
              {expandedTimelineStepId !== null && (() => {
                const selectedIdx = activeBatch.steps.findIndex(
                  (x) => x.batchStepId === expandedTimelineStepId,
                );
                if (selectedIdx < 0) return null;
                const st = activeBatch.steps[selectedIdx];
                const isPassed = st.stepStatus === "PASSED";
                const isActiveStage =
                  !isBatchDone &&
                  st.stageSequence === activeBatch.currentStageSeq;
                const timestamps = getStepTimestamps(
                  activeBatch.steps,
                  selectedIdx,
                  activeBatch,
                );
                const statusMeta = getStepStatusMeta(
                  st,
                  isActiveStage,
                  activeBatch.batchStatus,
                );

                return (
                  <div className="mt-4 border border-slate-200 rounded-xl overflow-hidden bg-white shadow-xs">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-sm">
                        <thead className="bg-slate-50 text-slate-500 uppercase text-[11px] font-bold tracking-wider border-b border-slate-200">
                          <tr>
                            <th className="px-5 py-3">Thứ tự &amp; Công đoạn</th>
                            <th className="px-4 py-3">Trạm gia công</th>
                            <th className="px-4 py-3">
                              Cổng QC Gate &amp; Tiêu chuẩn
                            </th>
                            <th className="px-4 py-3">
                              Thời gian (Bắt đầu / Kết thúc)
                            </th>
                            <th className="px-4 py-3 text-right">
                              Số lượng Đạt / Tổng
                            </th>
                            <th className="px-4 py-3 text-center">Trạng thái</th>
                            <th className="px-5 py-3 text-right">Thao tác</th>
                          </tr>
                        </thead>
                        <tbody>
                          <tr className="bg-white">
                            <td className="px-5 py-4">
                              <div className="flex items-center gap-3">
                                <span
                                  className={`w-7 h-7 rounded-full flex items-center justify-center font-bold text-xs shrink-0 ${
                                    isPassed
                                      ? "bg-emerald-100 text-emerald-800"
                                      : isActiveStage
                                        ? isBatchLocked || isBatchHoldBlocked
                                          ? "bg-amber-500 text-white"
                                          : "bg-blue-600 text-white"
                                        : "bg-slate-100 text-slate-600"
                                  }`}
                                >
                                  {isPassed ? "✓" : st.stageSequence}
                                </span>
                                <div className="font-bold text-slate-900">
                                  {st.stageName}
                                </div>
                              </div>
                            </td>

                            <td className="px-4 py-4">
                              <div className="text-slate-800 font-semibold">
                                {st.workstationName || st.workstationCode}
                              </div>
                              <div className="text-xs text-slate-500 font-mono">
                                {st.workstationCode}
                              </div>
                            </td>

                            <td className="px-4 py-4 max-w-xs">
                              <div className="text-xs font-bold text-slate-800">
                                {st.qualityGateName || st.qualityGateCode}
                              </div>
                              <div
                                className="text-xs text-slate-500 truncate"
                                title={st.inspectionCriteria}
                              >
                                {st.inspectionCriteria ||
                                  "Kiểm định thông số kỹ thuật 100%"}
                              </div>
                            </td>

                            <td className="px-4 py-4 text-xs whitespace-nowrap">
                              <div className="space-y-1">
                                <div className="text-slate-700">
                                  <span className="text-slate-400">Bắt đầu:</span>{" "}
                                  <strong className="font-mono text-slate-800">
                                    {timestamps.startedAt
                                      ? fmtDateTime(timestamps.startedAt)
                                      : "Chưa bắt đầu"}
                                  </strong>
                                </div>
                                <div className="text-slate-700">
                                  <span className="text-slate-400">
                                    Kết thúc:
                                  </span>{" "}
                                  <strong
                                    className={`font-mono ${
                                      timestamps.completedAt
                                        ? "text-emerald-700"
                                        : "text-slate-500"
                                    }`}
                                  >
                                    {timestamps.completedAt
                                      ? fmtDateTime(timestamps.completedAt)
                                      : timestamps.startedAt
                                        ? "Đang thực hiện"
                                        : "—"}
                                  </strong>
                                </div>
                              </div>
                            </td>

                            <td className="px-4 py-4 text-right whitespace-nowrap">
                              <div className="font-bold text-slate-900">
                                <span className="text-emerald-700">
                                  {fmtNum(st.passedQty)}
                                </span>{" "}
                                / {fmtNum(st.targetQty)} SP
                              </div>
                              {st.defectQty > 0 && (
                                <div className="text-xs text-rose-600 font-semibold">
                                  ({fmtNum(st.defectQty)} phôi lỗi)
                                </div>
                              )}
                            </td>

                            <td className="px-4 py-4 text-center whitespace-nowrap">
                              <span
                                className={`inline-block px-2.5 py-1 rounded-md text-xs font-bold uppercase ${statusMeta.badgeClass}`}
                              >
                                {statusMeta.label}
                              </span>
                            </td>

                            <td className="px-5 py-4 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() =>
                                  setDetailModalContext({
                                    step: st,
                                    startedAt: timestamps.startedAt,
                                    completedAt: timestamps.completedAt,
                                  })
                                }
                                className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-lg transition cursor-pointer"
                              >
                                Chi tiết
                              </button>
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* Ô HIỂN THỊ KHẢ NĂNG ĐÁP ỨNG NGUYÊN LIỆU TRONG KHO (DƯỚI KHUNG TIẾN TRÌNH) */}
            {(() => {
              const orderedQty = releaseSummary.orderedQty;
              const replenishLots = currentItemBatches.filter(
                (b) => b.batchType === "REPLENISH_LOT",
              );
              const totalReplenishInitialQty = replenishLots.reduce((sum, b) => {
                const t = b.steps?.[0]?.targetQty;
                return sum + (t && t > b.batchQty ? t : b.batchQty);
              }, 0);
              const totalCumulativeDemand =
                orderedQty + totalReplenishInitialQty;
              const isViewingReplenish =
                activeBatch.batchType === "REPLENISH_LOT";
              const coveredTotal = Math.min(
                totalCumulativeDemand,
                prerequisiteState.rawMaxProducibleQty,
              );

              // Số SP đủ nguyên liệu riêng cho lô hiện tại (có tính phần hao hụt thừa từ SP hỏng & cộng % hao hụt cho lô bù)
              const lockedCheck = computeProducibleForBatch(activeBatch);
              const producibleForCurrentReplenish = lockedCheck.producible;
              const bottleneckMatName =
                lockedCheck.bottleneckName ||
                prerequisiteState.bottleneckMaterialName;

              const displayCovered = isViewingReplenish
                ? producibleForCurrentReplenish
                : prerequisiteState.maxCumulativeProducibleQty;
              const displayTarget = isViewingReplenish
                ? activeBatch.batchQty
                : orderedQty;
              const displayMissing = Math.max(0, displayTarget - displayCovered);
              const pct =
                displayTarget > 0
                  ? Math.min(100, Math.round((displayCovered / displayTarget) * 100))
                  : 100;
              const isFull = displayMissing === 0;

              return (
                <div
                  className={`p-4 rounded-xl border shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4 ${
                    isFull
                      ? "bg-emerald-50/70 border-emerald-200"
                      : displayCovered > 0
                        ? "bg-amber-50/70 border-amber-200"
                        : "bg-rose-50/70 border-rose-200"
                  }`}
                >
                  <div className="space-y-1 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        {isViewingReplenish
                          ? `Đối chiếu nguyên liệu cho lô bù ${activeBatch.batchCode}`
                          : "Đối chiếu nguyên liệu hiện có trong kho"}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                          isFull
                            ? "bg-emerald-100 text-emerald-800 border border-emerald-300"
                            : displayCovered > 0
                              ? "bg-amber-100 text-amber-800 border border-amber-300"
                              : "bg-rose-100 text-rose-800 border border-rose-300"
                        }`}
                      >
                        {pct}% đáp ứng
                      </span>
                    </div>

                    <div className="text-base font-extrabold text-slate-900">
                      Đủ nguyên liệu để làm được:{" "}
                      <span
                        className={
                          isFull
                            ? "text-emerald-700"
                            : displayCovered > 0
                              ? "text-amber-700"
                              : "text-rose-700"
                        }
                      >
                        {fmtNum(displayCovered)} / {fmtNum(displayTarget)} SP
                      </span>
                    </div>

                    <div className="text-xs text-slate-600 flex flex-wrap items-center gap-x-3 gap-y-0.5">
                      {isViewingReplenish ? (
                        <span>
                          Tổng lũy kế đơn hàng (gồm lô bù):{" "}
                          <strong className="text-slate-800">
                            {fmtNum(coveredTotal)} /{" "}
                            {fmtNum(totalCumulativeDemand)} SP
                          </strong>
                        </span>
                      ) : (
                        releaseSummary.remainingUnreleasedQty > 0 && (
                          <span>
                            Có thể phát hành thêm ngay (Overdrive):{" "}
                            <strong className="text-blue-700">
                              {fmtNum(prerequisiteState.producibleNowQty)} /{" "}
                              {fmtNum(releaseSummary.remainingUnreleasedQty)} SP
                            </strong>
                          </span>
                        )
                      )}

                      {displayMissing > 0 && (
                        <span>
                          • Thiếu nguyên liệu:{" "}
                          <strong className="text-rose-700">
                            {fmtNum(displayMissing)} SP
                          </strong>
                          {bottleneckMatName && (
                            <>
                              {" "}
                              (vật tư giới hạn:{" "}
                              <strong>{bottleneckMatName}</strong>)
                            </>
                          )}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="w-full md:w-52 shrink-0 space-y-1">
                    <div className="flex items-center justify-between text-[11px] font-bold text-slate-600">
                      <span>Tỷ lệ đủ vật tư</span>
                      <span>
                        {fmtNum(displayCovered)}/{fmtNum(displayTarget)} SP
                      </span>
                    </div>
                    <div className="w-full h-2.5 bg-white/80 border border-slate-200 rounded-full overflow-hidden">
                      <div
                        className={`h-full transition-all duration-300 ${
                          isFull
                            ? "bg-emerald-600"
                            : displayCovered > 0
                              ? "bg-amber-500"
                              : "bg-rose-500"
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* THÔNG BÁO & NÚT MỞ LẠI ĐƠN ĐỐI CHIẾU PHẾ PHẨM KCS (KHI ĐÃ BẤM "ĐỂ SAU" HOẶC CHƯA GỬI CHỦ XƯỞNG) */}
            {currentLineItem && (() => {
              const sv = scrapVarianceByItem[currentLineItem.orderItemId];
              const remainingScrap = sv?.remainingToReplenishQty ?? 0;
              if (remainingScrap <= 0) return null;
              const pendingSubmitted = sv?.pendingSubmittedReplenishQty ?? 0;
              const unsubmittedScrap = Math.max(0, remainingScrap - pendingSubmitted);
              const alreadySentAll =
                Boolean(sv?.hasSubmittedReplenishRequest) && unsubmittedScrap === 0;
              const canReopen = isQcAuthorized || isLeaderAuthorized || isOwnerOrAdmin;
              if (!canReopen) return null;

              if (alreadySentAll) {
                return (
                  <div className="p-4 rounded-xl border border-blue-200 bg-blue-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-0.5 text-xs">
                      <div className="font-extrabold text-blue-900">
                        ✓ Đã gửi đơn đối chiếu cấp bù ({fmtNum(pendingSubmitted)} SP phế phẩm) lên Chủ xưởng
                      </div>
                      <div className="text-blue-700">
                        Đơn đang chờ Chủ xưởng phê duyệt phát hành lô sản xuất bù (và lập PR mua vật tư nếu kho thiếu).
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        handleOpenReopenScrapModal(
                          currentLineItem.orderItemId,
                          pendingSubmitted,
                          true,
                        )
                      }
                      className="px-3.5 py-2 bg-white hover:bg-blue-50 text-blue-700 border border-blue-300 text-xs font-bold rounded-lg transition cursor-pointer shrink-0"
                    >
                      Xem lại bảng đối chiếu
                    </button>
                  </div>
                );
              }

              return (
                <div className="p-4 rounded-xl border-2 border-amber-300 bg-amber-50/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-0.5 text-xs">
                    <div className="font-extrabold text-amber-950">
                      ⚠ Còn {fmtNum(unsubmittedScrap)} SP phế phẩm hỏng hẳn chưa gửi đơn đối chiếu lên Chủ xưởng
                    </div>
                    <div className="text-amber-800">
                      Chủ xưởng sẽ chưa thể duyệt sản xuất bù cho đến khi KCS/Tổ trưởng mở đơn đối chiếu và bấm gửi phê duyệt.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      handleOpenReopenScrapModal(
                        currentLineItem.orderItemId,
                        unsubmittedScrap,
                      )
                    }
                    className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold rounded-lg shadow-xs transition cursor-pointer shrink-0"
                  >
                    Mở lại Đơn đối chiếu &amp; Gửi Chủ xưởng ({fmtNum(unsubmittedScrap)} SP)
                  </button>
                </div>
              );
            })()}

            {/* PHẦN 2: KHUNG HIGHLIGHTED THEO TRẠNG THÁI LÔ & NGƯỜI ĐƯỢC ỦY QUYỀN */}
            {activeStep && (
              <>
                {/* TRẠNG THÁI A: LÔ ĐÃ HOÀN TẤT (DONE) HOẶC ĐÃ ĐÓNG DO HỎNG HẾT (0 SP) */}
                {isBatchDone && isBatchClosedZeroQty && (
                  <div className="p-6 rounded-xl border-2 border-rose-300 bg-gradient-to-r from-rose-50 via-red-50/40 to-white shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <div className="space-y-1.5">
                      <span className="px-2.5 py-0.5 bg-rose-600 text-white text-xs font-extrabold uppercase rounded-full">
                        ✕ Lô đã đóng (Không còn sản phẩm đạt chuẩn)
                      </span>
                      <h3 className="text-xl font-extrabold text-slate-900">
                        Lô{" "}
                        <span className="font-mono text-rose-700">
                          {activeBatch.batchCode}
                        </span>{" "}
                        đã dừng xử lý do hỏng hết hoặc đã tách hết sang lô phụ (0 SP)
                      </h3>
                      <p className="text-xs text-slate-600">
                        Sản lượng đạt chuẩn:{" "}
                        <strong className="text-rose-700">0 SP</strong> • Lô này{" "}
                        <strong>không được nhập kho thành phẩm</strong>. Vui lòng
                        theo dõi các lô phụ sửa chữa hoặc lô sản xuất bù để đủ
                        100% sản lượng đơn hàng.
                      </p>
                    </div>
                  </div>
                )}

                {isBatchDone && !isBatchClosedZeroQty && (
                  <div className="p-6 rounded-xl border-2 border-emerald-300 bg-gradient-to-r from-emerald-50 via-teal-50/50 to-white shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <div className="space-y-1.5">
                      <span className="px-2.5 py-0.5 bg-emerald-600 text-white text-xs font-extrabold uppercase rounded-full">
                        ✓ Hoàn tất quy trình sản xuất
                      </span>
                      <h3 className="text-xl font-extrabold text-slate-900">
                        Lô{" "}
                        <span className="font-mono text-emerald-700">
                          {activeBatch.batchCode}
                        </span>{" "}
                        đã hoàn tất 100% các công đoạn &amp; nhập kho thành phẩm
                      </h3>
                      <p className="text-xs text-slate-600">
                        Sản lượng hoàn tất:{" "}
                        <strong className="text-emerald-800">
                          {fmtNum(activeBatch.batchQty)} SP
                        </strong>{" "}
                        • Hoàn thành lúc:{" "}
                        <strong>{fmtDateTime(activeStep.completedAt)}</strong>
                      </p>
                    </div>
                  </div>
                )}

                {/* TRẠNG THÁI B: LÔ ĐANG BỊ KHÓA (LOCKED hoặc HOLD_POINT_BLOCKED) */}
                {!isBatchDone && (isBatchLocked || isBatchHoldBlocked) && (() => {
                  const isViewingReplenishLocked =
                    activeBatch.batchType === "REPLENISH_LOT";
                  const lockedCovered = isViewingReplenishLocked
                    ? computeProducibleForBatch(activeBatch).producible
                    : prerequisiteState.maxCumulativeProducibleQty;
                  const lockedTarget = isViewingReplenishLocked
                    ? activeBatch.batchQty
                    : releaseSummary.orderedQty;
                  // Chỉ hiện nút Overdrive khi kho CHƯA đủ 100% nguyên liệu cho toàn bộ sản lượng
                  const hasMaterialShortageForLockedBatch =
                    lockedTarget > 0 && lockedCovered < lockedTarget;

                  return (
                  <div
                    className={`p-6 rounded-xl border-2 shadow-xs space-y-4 ${
                      isBatchHoldBlocked
                        ? "bg-gradient-to-r from-rose-50 via-orange-50/40 to-white border-rose-400"
                        : "bg-gradient-to-r from-amber-50 via-yellow-50/40 to-white border-amber-400"
                    }`}
                  >
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`px-2.5 py-0.5 text-white text-xs font-extrabold uppercase rounded-full ${
                              isBatchHoldBlocked
                                ? "bg-rose-600"
                                : "bg-amber-600"
                            }`}
                          >
                            🔒 ĐANG TẠM KHÓA CHỜ XUẤT KHO VẬT TƯ (LOCKED)
                          </span>
                          <span className="text-xs font-bold text-slate-600">
                            Công đoạn đang chờ: S-
                            {activeStep.stageSequence
                              .toString()
                              .padStart(2, "0")}{" "}
                            {activeStep.stageName}
                          </span>
                        </div>

                        <h3 className="text-lg font-extrabold text-slate-900">
                          Lô sản xuất chưa được mở khóa để kiểm định KCS hoặc gia công
                        </h3>
                        <p className="text-xs text-slate-700">
                          {hasMaterialShortageForLockedBatch
                            ? "Vật tư chưa đủ 100% sản lượng hoặc chưa xác nhận xuất kho ra xưởng. Thủ kho cần xuất kho cấp phát vật tư hoặc Chủ xưởng phê duyệt chạy trước (Overdrive) theo lượng vật tư hiện có."
                            : "Kho đã đủ 100% vật tư nhưng chưa được xác nhận Xuất kho ra xưởng. Thủ kho vui lòng bấm Xác nhận Xuất kho & Mở khóa Sản xuất để bắt đầu gia công."}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                        {hasMaterialShortageForLockedBatch &&
                          isLeaderAuthorized &&
                          !isOwnerOrAdmin && (
                          <button
                            type="button"
                            onClick={() => {
                              setRequestOverdriveBatch(activeBatch);
                              setRequestOverdriveForm({
                                holdPointStageSeq:
                                  activeBatch.holdPointStageSeq ?? 5,
                                justification:
                                  "Đề nghị mở khóa chạy sơ chế gỗ thô trước để đảm bảo tiến độ giao hàng ETD.",
                              });
                            }}
                            className="px-4 py-2.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold rounded-lg shadow-sm transition cursor-pointer"
                          >
                            Gửi yêu cầu Mở khóa (Overdrive)
                          </button>
                        )}

                        {hasMaterialShortageForLockedBatch && isOwnerOrAdmin && (
                          <button
                            type="button"
                            onClick={() => {
                              setApproveOverdriveBatch(activeBatch);
                              setApproveOverdriveForm({
                                approved: true,
                                holdPointStageSeq:
                                  activeBatch.holdPointStageSeq ?? 5,
                                notes:
                                  "Chủ xưởng phê duyệt mở khóa sản xuất cho lô hàng.",
                              });
                            }}
                            className="px-4 py-2.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold rounded-lg shadow-sm transition cursor-pointer"
                          >
                            Phê duyệt Mở khóa Sản xuất (Overdrive)
                          </button>
                        )}

                        {(isWarehouseAuthorized || isOwnerOrAdmin) &&
                          (isBatchHoldBlocked ||
                            !activeBatch.goodsIssuedUnlocked) && (
                            <button
                              type="button"
                              disabled={isSubmittingAction}
                              onClick={() => handleUnlockHoldPoint(activeBatch)}
                              className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-lg shadow-sm transition cursor-pointer disabled:opacity-50"
                            >
                              Xác nhận Xuất kho &amp; Mở khóa Sản xuất
                            </button>
                          )}
                      </div>
                    </div>
                  </div>
                  );
                })()}

                {/* TRẠNG THÁI C: LÔ ĐANG CHẠY BÌNH THƯỜNG (IN_PROGRESS / QC_PENDING) */}
                {!isBatchDone && !isBatchLocked && !isBatchHoldBlocked && (
                  <div
                    className={`p-6 rounded-xl border-2 transition shadow-xs ${
                      isQcAuthorized ||
                      isLeaderAuthorized ||
                      (isFinalStep && isWarehouseAuthorized)
                        ? isSubBatch
                          ? "bg-gradient-to-r from-amber-50/90 via-orange-50/40 to-white border-amber-400 ring-2 ring-amber-100"
                          : "bg-gradient-to-r from-blue-50/80 via-indigo-50/50 to-white border-blue-400 ring-2 ring-blue-100"
                        : "bg-slate-50 border-slate-300"
                    }`}
                  >
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`px-2.5 py-0.5 text-white text-xs font-extrabold uppercase rounded-full ${
                              isSubBatch ? "bg-amber-600" : "bg-blue-600"
                            }`}
                          >
                            Công đoạn đang thực thi: S-
                            {activeStep.stageSequence
                              .toString()
                              .padStart(2, "0")}
                          </span>
                          <span className="text-xs font-bold text-slate-600 uppercase">
                            Trạm:{" "}
                            <strong className="text-slate-900">
                              {activeStep.workstationName ||
                                activeStep.workstationCode}
                            </strong>
                          </span>
                        </div>

                        <h3 className="text-xl font-extrabold text-slate-900">
                          {activeStep.stageName} •{" "}
                          <span className="text-blue-700">
                            {isCurrentStepPassed
                              ? isFinalStep
                                ? "ĐÃ ĐẠT 100% KCS XUẤT XƯỞNG (CHỜ NHẬP KHO THÀNH PHẨM)"
                                : "ĐÃ HOÀN TẤT KCS 100% (SẴN SÀNG CHUYỂN BƯỚC)"
                              : "ĐANG CHỜ NGHIỆM THU CHẤT LƯỢNG KCS"}
                          </span>
                        </h3>

                        <p className="text-xs text-slate-600">
                          Tiêu chuẩn KCS (
                          {activeStep.qualityGateCode || "QC GATE"}):{" "}
                          <strong>
                            {activeStep.inspectionCriteria ||
                              "Kiểm định 100% kích thước & thông số kỹ thuật phôi"}
                          </strong>
                        </p>

                        <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600 pt-0.5">
                          <span>
                            🕒 Bắt đầu:{" "}
                            <strong className="text-slate-800">
                              {activeStepTimestamps.startedAt
                                ? fmtDateTime(activeStepTimestamps.startedAt)
                                : "Chưa ghi nhận"}
                            </strong>
                          </span>
                          <span>
                            🏁 Kết thúc:{" "}
                            <strong className="text-slate-800">
                              {activeStepTimestamps.completedAt
                                ? fmtDateTime(activeStepTimestamps.completedAt)
                                : "Đang thực hiện"}
                            </strong>
                          </span>
                        </div>
                      </div>

                      {/* Cụm nút Thao tác ủy quyền */}
                      <div className="flex flex-wrap items-center gap-3 shrink-0">
                        {/* Trường hợp 1: Chưa đạt 100% KCS */}
                        {!isCurrentStepPassed && isQcAuthorized && (
                          <button
                            type="button"
                            onClick={() => handleOpenQcModal(activeStep)}
                            className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm rounded-lg shadow-sm transition inline-flex items-center gap-2 cursor-pointer"
                          >
                            <svg
                              className="w-4 h-4"
                              fill="none"
                              stroke="currentColor"
                              strokeWidth={2}
                              viewBox="0 0 24 24"
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                d="M5 13l4 4L19 7"
                              />
                            </svg>
                            <span>
                              {isSubBatch
                                ? "Nghiệm thu lại Lô phụ (KCS)"
                                : "Nghiệm thu sản phẩm (Cổng QC)"}
                            </span>
                          </button>
                        )}

                        {/* Trường hợp 2A: Lô phụ đã đạt KCS và có thể Gộp lô chính */}
                        {isSubBatch &&
                          canMergeWithParent &&
                          isLeaderAuthorized &&
                          parentMainBatch && (
                            <button
                              type="button"
                              onClick={() => {
                                setMergeModalBatch(activeBatch);
                                setMergeReasonInput(
                                  `Gộp ${activeBatch.batchQty} SP đã sửa chữa đạt chuẩn vào lô chính ${parentMainBatch.batchCode} tại công đoạn S-${activeBatch.currentStageSeq}.`,
                                );
                              }}
                              className="px-5 py-2.5 bg-amber-600 hover:bg-amber-700 text-white font-bold text-sm rounded-lg shadow-sm transition inline-flex items-center gap-2 cursor-pointer"
                            >
                              <span>
                                Gộp vào Lô chính ({parentMainBatch.batchCode})
                              </span>
                            </button>
                          )}

                        {/* Trường hợp 2B: Đã đạt KCS và chưa phải công đoạn cuối -> Chuyển bước */}
                        {isCurrentStepPassed &&
                          !isFinalStep &&
                          isLeaderAuthorized && (
                            <button
                              type="button"
                              onClick={() => handleOpenAdvanceModal(activeStep)}
                              className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-bold text-sm rounded-lg shadow-sm transition inline-flex items-center gap-2 cursor-pointer"
                            >
                              <span>
                                {isSubBatch
                                  ? `Chuyển bước độc lập S-${(activeStep.stageSequence + 1).toString().padStart(2, "0")} →`
                                  : `Chuyển sang công đoạn S-${(activeStep.stageSequence + 1).toString().padStart(2, "0")} →`}
                              </span>
                            </button>
                          )}

                        {/* Trường hợp 3: Công đoạn cuối cùng đã đạt 100% KCS -> Nhập kho thành phẩm */}
                        {isCurrentStepPassed &&
                          isFinalStep &&
                          (isLeaderAuthorized || isWarehouseAuthorized) && (
                            <button
                              type="button"
                              onClick={() =>
                                handleOpenCompleteModal(activeBatch)
                              }
                              className="px-5 py-2.5 bg-purple-600 hover:bg-purple-700 text-white font-bold text-sm rounded-lg shadow-sm transition inline-flex items-center gap-2 cursor-pointer"
                            >
                              <span>
                                Hoàn tất Lô &amp; Nhập kho thành phẩm ★
                              </span>
                            </button>
                          )}

                        {/* Mở khóa Hold Point sớm nếu là lô Overdrive chưa xuất phụ kiện */}
                        {activeBatch.isOverdriver &&
                          !activeBatch.goodsIssuedUnlocked &&
                          (isWarehouseAuthorized || isOwnerOrAdmin) && (
                            <button
                              type="button"
                              disabled={isSubmittingAction}
                              onClick={() => handleUnlockHoldPoint(activeBatch)}
                              className="px-4 py-2.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 font-bold text-xs rounded-lg transition cursor-pointer disabled:opacity-50"
                            >
                              Xác nhận Xuất kho phụ kiện
                            </button>
                          )}

                        <button
                          type="button"
                          onClick={() =>
                            setDetailModalContext({
                              step: activeStep,
                              startedAt: activeStepTimestamps.startedAt,
                              completedAt: activeStepTimestamps.completedAt,
                            })
                          }
                          className="px-4 py-2.5 bg-white hover:bg-slate-50 text-slate-700 font-semibold text-sm rounded-lg border border-slate-300 transition cursor-pointer"
                        >
                          Chi tiết công đoạn
                        </button>
                      </div>
                    </div>

                    {/* Progress bar của bước hiện tại */}
                    <div className="mt-4 pt-3 border-t border-slate-200/80">
                      <div className="flex items-center justify-between text-xs text-slate-600 mb-1">
                        <span>
                          Số lượng nghiệm thu:{" "}
                          <strong className="text-emerald-700">
                            {fmtNum(activeStep.passedQty)} đạt
                          </strong>{" "}
                          •{" "}
                          <strong className="text-rose-700">
                            {fmtNum(activeStep.defectQty)} lỗi
                          </strong>{" "}
                          / Tổng định mức{" "}
                          <strong>{fmtNum(activeStep.targetQty)} SP</strong>
                        </span>
                        <span className="font-bold text-slate-800">
                          {Math.min(
                            100,
                            Math.round(
                              ((activeStep.passedQty + activeStep.defectQty) /
                                (activeStep.targetQty || 1)) *
                                100,
                            ),
                          )}
                          %
                        </span>
                      </div>
                      <div className="w-full h-2.5 bg-slate-200 rounded-full overflow-hidden flex">
                        <div
                          className="bg-emerald-600 h-full transition-all duration-300"
                          style={{
                            width: `${Math.min(100, Math.round((activeStep.passedQty / (activeStep.targetQty || 1)) * 100))}%`,
                          }}
                        />
                        <div
                          className="bg-rose-500 h-full transition-all duration-300"
                          style={{
                            width: `${Math.min(100, Math.round((activeStep.defectQty / (activeStep.targetQty || 1)) * 100))}%`,
                          }}
                        />
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* MODAL 1: THIẾT LẬP CHIA LÔ & PHÁT HÀNH LỆNH SẢN XUẤT */}
        {isGenerateModalOpen && currentLineItem && (
          <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl max-w-2xl w-full max-h-[90vh] flex flex-col p-6 shadow-2xl overflow-hidden">
              <div className="flex items-center justify-between border-b border-slate-200 pb-3 shrink-0">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Thiết lập Chia lô &amp; Phát hành Lệnh sản xuất
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {currentLineItem.productName} ({currentLineItem.productSku})
                    • Số lượng còn lại cần phát hành:{" "}
                    <strong className="text-blue-700">
                      {fmtNum(releaseSummary.remainingUnreleasedQty)} SP
                    </strong>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setIsGenerateModalOpen(false)}
                  className="text-slate-400 hover:text-slate-600 text-lg font-bold cursor-pointer"
                >
                  ×
                </button>
              </div>

              <form
                onSubmit={handleSubmitGenerateBatches}
                className="space-y-4 text-sm mt-4 overflow-y-auto pr-1 flex-1 min-h-0"
              >
                {/* Chọn chế độ chia lô */}
                <div className="flex items-center gap-2 bg-slate-100 p-1 rounded-xl">
                  <button
                    type="button"
                    onClick={() => setSplitMode("MAX_SIZE")}
                    className={`flex-1 py-2 text-xs font-bold rounded-lg transition cursor-pointer ${
                      splitMode === "MAX_SIZE"
                        ? "bg-white text-blue-700 shadow-2xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Chia tự động theo Kích thước lô (BatchSize)
                  </button>
                  <button
                    type="button"
                    onClick={() => setSplitMode("CUSTOM")}
                    className={`flex-1 py-2 text-xs font-bold rounded-lg transition cursor-pointer ${
                      splitMode === "CUSTOM"
                        ? "bg-white text-blue-700 shadow-2xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Chia lô tùy chỉnh / Phát hành từng đợt
                  </button>
                </div>

                {splitMode === "MAX_SIZE" ? (
                  <div className="space-y-3 p-4 bg-slate-50 border border-slate-200 rounded-xl">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="text-xs font-bold text-slate-700">
                        Kích thước tối đa mỗi lô (MaxBatchSize):
                      </label>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setMaxBatchSizeInput(
                              releaseSummary.remainingUnreleasedQty,
                            )
                          }
                          className="px-2.5 py-1 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 rounded text-[11px] font-bold cursor-pointer"
                        >
                          Gộp 1 lô (
                          {fmtNum(releaseSummary.remainingUnreleasedQty)} SP)
                        </button>
                        {[100, 200, 250].map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => setMaxBatchSizeInput(preset)}
                            className="px-2.5 py-1 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded text-[11px] font-semibold cursor-pointer"
                          >
                            {preset} SP/lô
                          </button>
                        ))}
                      </div>
                    </div>
                    <input
                      type="number"
                      min={1}
                      max={10000}
                      value={maxBatchSizeInput}
                      onChange={(e) =>
                        setMaxBatchSizeInput(Number(e.target.value))
                      }
                      className="w-full px-3 py-2 border border-slate-300 bg-white rounded-lg font-bold text-slate-900"
                      required
                    />
                  </div>
                ) : (
                  <div className="space-y-3 p-4 bg-slate-50 border border-slate-200 rounded-xl">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-slate-700">
                        Nhập số lượng cho từng lô (có thể phát hành một phần):
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setCustomSplitsInput((prev) => [...prev, 50])
                        }
                        className="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded text-xs font-bold cursor-pointer"
                      >
                        + Thêm lô
                      </button>
                    </div>
                    <div className="space-y-2 max-h-40 overflow-y-auto pr-1">
                      {customSplitsInput.map((qty, idx) => (
                        <div key={idx} className="flex items-center gap-2">
                          <span className="text-xs font-mono font-bold text-slate-500 w-16">
                            Lô #{idx + 1}:
                          </span>
                          <input
                            type="number"
                            min={1}
                            max={releaseSummary.remainingUnreleasedQty}
                            value={qty}
                            onChange={(e) => {
                              const next = [...customSplitsInput];
                              next[idx] = Number(e.target.value);
                              setCustomSplitsInput(next);
                            }}
                            className="flex-1 px-3 py-1.5 border border-slate-300 bg-white rounded-lg font-bold text-xs"
                            required
                          />
                          {customSplitsInput.length > 1 && (
                            <button
                              type="button"
                              onClick={() =>
                                setCustomSplitsInput((prev) =>
                                  prev.filter((_, i) => i !== idx),
                                )
                              }
                              className="px-2.5 py-1.5 text-xs font-bold text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer"
                            >
                              Xóa
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Live Preview kết quả chia lô */}
                <div className="p-3.5 bg-blue-50/70 border border-blue-200 rounded-xl space-y-2">
                  <div className="flex items-center justify-between text-xs font-bold text-blue-900">
                    <span>
                      Xem trước danh sách lô sẽ tạo ({previewBatchSplits.length}{" "}
                      lô):
                    </span>
                    <span
                      className={
                        previewSplitsTotal > effectiveReleaseTargetQty
                          ? "text-rose-600"
                          : "text-blue-800"
                      }
                    >
                      Tổng phát hành đợt này: {fmtNum(previewSplitsTotal)} /{" "}
                      {fmtNum(releaseSummary.remainingUnreleasedQty)} SP
                    </span>
                  </div>
                  {previewBatchSplits.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto pr-1">
                      {previewBatchSplits.map((sz, i) => (
                        <span
                          key={i}
                          className="px-2.5 py-1 bg-white border border-blue-200 rounded-md text-xs font-bold text-slate-800"
                        >
                          Lô {releaseSummary.mainBatchesCount + i + 1}:{" "}
                          <span className="text-blue-700">{fmtNum(sz)} SP</span>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <div className="text-xs text-rose-600 font-semibold">
                      Không có sản phẩm nào đủ điều kiện vật tư để phát hành ở chế độ này.
                    </div>
                  )}
                  {allowOverdriveInput &&
                    releaseSummary.remainingUnreleasedQty - previewSplitsTotal > 0 && (
                      <div className="text-[11px] text-amber-800 font-medium">
                        Còn lại{" "}
                        <strong>
                          {fmtNum(
                            releaseSummary.remainingUnreleasedQty -
                              previewSplitsTotal,
                          )}{" "}
                          SP
                        </strong>{" "}
                        chưa được kích hoạt do chưa đủ nguyên liệu trong kho; sẽ
                        được phát hành tiếp khi kho bổ sung đủ vật tư.
                      </div>
                    )}
                </div>

                {/* LỰA CHỌN CHẾ ĐỘ ĐỐI CHIẾU VẬT TƯ:
                    - Đủ 100% SP -> chỉ hiện lựa chọn Đủ 100% vật tư
                    - Đủ 1 phần (> 0 SP) -> chỉ hiện lựa chọn Chạy trước (Overdrive)
                    - Không làm được SP nào (0 SP) -> hiện cả 2 nhưng khóa không cho chọn */}
                {(() => {
                  const isFullReady =
                    prerequisiteState.hasFullMaterialsForRemaining &&
                    releaseSummary.remainingUnreleasedQty > 0;
                  const canPartialOverdrive =
                    !prerequisiteState.hasFullMaterialsForRemaining &&
                    prerequisiteState.producibleNowQty > 0;
                  const cannotProduceAny = !isFullReady && !canPartialOverdrive;

                  return (
                    <div className="space-y-2.5">
                      <div className="text-xs font-bold text-slate-800">
                        Chế độ phát hành theo tồn kho vật tư (Hiện kho đủ nguyên liệu
                        cho{" "}
                        <span className="text-blue-700">
                          {fmtNum(prerequisiteState.producibleNowQty)} /{" "}
                          {fmtNum(releaseSummary.remainingUnreleasedQty)} SP
                        </span>
                        ):
                      </div>

                      {/* Lựa chọn 1: Chỉ hiện khi đủ 100% vật tư HOẶC khi không làm được SP nào (bị khóa) */}
                      {(isFullReady || cannotProduceAny) && (
                        <label
                          className={`flex items-start gap-2.5 p-3.5 rounded-xl border transition ${
                            cannotProduceAny
                              ? "border-slate-200 bg-slate-100/80 opacity-60 cursor-not-allowed"
                              : !allowOverdriveInput
                                ? "border-blue-500 bg-blue-50/70 ring-1 ring-blue-200 cursor-pointer"
                                : "border-slate-200 bg-white hover:bg-slate-50 cursor-pointer"
                          }`}
                        >
                          <input
                            type="radio"
                            name="overdriveMode"
                            disabled={cannotProduceAny}
                            checked={!cannotProduceAny && !allowOverdriveInput}
                            onChange={() => {
                              if (cannotProduceAny) return;
                              setAllowOverdriveInput(false);
                              const rem = releaseSummary.remainingUnreleasedQty;
                              if (splitMode === "MAX_SIZE") {
                                setMaxBatchSizeInput(rem > 0 ? rem : 100);
                              } else {
                                setCustomSplitsInput(rem > 0 ? [rem] : [100]);
                              }
                            }}
                            className="mt-0.5 w-4 h-4 text-blue-600 disabled:cursor-not-allowed"
                          />
                          <div className="text-xs space-y-0.5">
                            <div className="font-bold text-slate-900">
                              Đủ 100% vật tư của{" "}
                              {fmtNum(releaseSummary.remainingUnreleasedQty)} SP để
                              sản xuất
                            </div>
                            <p className="text-slate-600">
                              {isFullReady
                                ? prerequisiteState.isMaterialIssuedToShop
                                  ? "Kho đã đủ 100% nguyên liệu và Thủ kho đã xác nhận xuất kho. Sẵn sàng phát hành và chạy ngay."
                                  : "Kho đã đủ 100% nguyên liệu giữ chỗ. Do Thủ kho chưa xác nhận xuất kho đưa lên xưởng, lô phát hành sẽ tạm khóa (LOCKED) chờ xuất kho."
                                : `Kho hiện chưa đủ vật tư cho sản phẩm nào (0/${fmtNum(
                                    releaseSummary.remainingUnreleasedQty,
                                  )} SP). Không thể chọn phát hành cho đến khi bổ sung nguyên liệu.`}
                            </p>
                          </div>
                        </label>
                      )}

                      {/* Lựa chọn 2: Chỉ hiện khi có thể sản xuất trước 1 phần (Overdrive) HOẶC khi không làm được SP nào (bị khóa) */}
                      {(canPartialOverdrive || cannotProduceAny) && (
                        <label
                          className={`flex items-start gap-2.5 p-3.5 rounded-xl border transition ${
                            cannotProduceAny
                              ? "border-slate-200 bg-slate-100/80 opacity-60 cursor-not-allowed"
                              : allowOverdriveInput
                                ? "border-amber-500 bg-amber-50/70 ring-1 ring-amber-200 cursor-pointer"
                                : "border-slate-200 bg-white hover:bg-slate-50 cursor-pointer"
                          }`}
                        >
                          <input
                            type="radio"
                            name="overdriveMode"
                            disabled={cannotProduceAny}
                            checked={!cannotProduceAny && allowOverdriveInput}
                            onChange={() => {
                              if (cannotProduceAny) return;
                              setAllowOverdriveInput(true);
                              const prodNow = prerequisiteState.producibleNowQty;
                              if (prodNow > 0) {
                                if (splitMode === "MAX_SIZE") {
                                  setMaxBatchSizeInput(prodNow);
                                } else {
                                  setCustomSplitsInput([prodNow]);
                                }
                              }
                            }}
                            className="mt-0.5 w-4 h-4 text-amber-600 disabled:cursor-not-allowed"
                          />
                          <div className="text-xs space-y-0.5">
                            <div className="font-bold text-amber-900">
                              Chạy trước (Overdrive) — Đủ vật tư bao nhiêu sản xuất
                              trước bấy nhiêu ({fmtNum(prerequisiteState.producibleNowQty)}{" "}
                              SP)
                            </div>
                            <p className="text-slate-600">
                              {canPartialOverdrive
                                ? `Đối chiếu tồn kho hiện tại: chỉ phát hành đúng ${fmtNum(
                                    prerequisiteState.producibleNowQty,
                                  )} SP đủ nguyên liệu (phần thiếu ${fmtNum(
                                    Math.max(
                                      0,
                                      releaseSummary.remainingUnreleasedQty -
                                        prerequisiteState.producibleNowQty,
                                    ),
                                  )} SP chưa được kích hoạt). ${
                                    prerequisiteState.isMaterialIssuedToShop
                                      ? "Thủ kho đã xuất kho nên lô sẽ chạy ngay."
                                      : "Lưu ý: Nếu Thủ kho chưa xác nhận xuất kho đưa lên xưởng, lô tạo ra sẽ tạm khóa (LOCKED) chờ Thủ kho xuất kho."
                                  }`
                                : `Hiện kho không đủ nguyên liệu cho sản phẩm nào (0/${fmtNum(
                                    releaseSummary.remainingUnreleasedQty,
                                  )} SP). Không thể kích hoạt chạy trước.`}
                            </p>
                          </div>
                        </label>
                      )}

                      {canPartialOverdrive && allowOverdriveInput && (
                        <div className="pt-1">
                          <label className="block text-xs font-bold text-slate-700 mb-1">
                            Ghi chú phát hành (không bắt buộc):
                          </label>
                          <textarea
                            rows={2}
                            maxLength={500}
                            value={overdriveJustificationInput}
                            onChange={(e) =>
                              setOverdriveJustificationInput(e.target.value)
                            }
                            className="w-full px-3 py-2 border border-amber-300 bg-white rounded-lg text-xs"
                            placeholder="Nhập ghi chú nếu cần (tối đa 500 ký tự)..."
                          />
                        </div>
                      )}
                    </div>
                  );
                })()}

                <div className="p-3 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-800">
                  <strong>Lưu ý quan trọng:</strong> Lệnh sản xuất sau khi phát
                  hành xuống phân xưởng <strong>không thể hủy bỏ</strong> và đơn
                  hàng sẽ chuyển sang trạng thái Đang sản xuất.
                </div>

                <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => setIsGenerateModalOpen(false)}
                    className="px-4 py-2 border border-slate-300 text-slate-700 font-semibold rounded-lg hover:bg-slate-50 cursor-pointer text-xs"
                  >
                    Hủy
                  </button>
                  <button
                    type="submit"
                    disabled={
                      isGeneratingBatches ||
                      previewBatchSplits.length === 0 ||
                      previewSplitsTotal > effectiveReleaseTargetQty ||
                      (!allowOverdriveInput &&
                        !prerequisiteState.hasFullMaterialsForRemaining) ||
                      (allowOverdriveInput &&
                        prerequisiteState.producibleNowQty <= 0)
                    }
                    className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-lg cursor-pointer text-xs disabled:opacity-50"
                  >
                    {isGeneratingBatches
                      ? "Đang phát hành..."
                      : allowOverdriveInput
                        ? `Phát hành trước ${fmtNum(previewSplitsTotal)} SP (Overdrive)`
                        : "Xác nhận Phát hành Lệnh sản xuất"}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* MODAL 2: NGHIỆM THU KCS LÔ CHÍNH (TUÂN THỦ 100% RULE BR-008) */}
        {qcModalStep && activeBatch && (
          <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl max-w-lg w-full p-6 shadow-2xl space-y-4">
              <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                <h3 className="text-base font-bold text-slate-900">
                  Nghiệm thu sản phẩm • S-{qcModalStep.stageSequence} (
                  {qcModalStep.stageName})
                </h3>
                <button
                  type="button"
                  onClick={() => setQcModalStep(null)}
                  className="text-slate-400 hover:text-slate-600 text-lg font-bold cursor-pointer"
                >
                  ×
                </button>
              </div>

              <form
                onSubmit={handleSubmitQcInspection}
                className="space-y-4 text-sm"
              >
                <div className="p-3 bg-blue-50 rounded-lg text-xs text-blue-800 space-y-1">
                  <div>
                    Cổng kiểm tra:{" "}
                    <strong>
                      {qcModalStep.qualityGateName ||
                        qcModalStep.qualityGateCode}
                    </strong>
                  </div>
                  <div>
                    Tiêu chuẩn:{" "}
                    <strong>{qcModalStep.inspectionCriteria}</strong>
                  </div>
                  <div className="text-blue-700 font-semibold pt-0.5">
                    Bắt buộc kiểm định đủ 100% sản lượng lô (
                    {fmtNum(activeBatch.batchQty)} SP).
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">
                      Tổng kiểm định (100%)
                    </label>
                    <input
                      type="number"
                      value={qcForm.inspectedQty}
                      readOnly
                      className="w-full px-3 py-2 border border-slate-300 bg-slate-100 text-slate-700 rounded-lg font-bold cursor-not-allowed"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-emerald-700 mb-1">
                      Số lượng ĐẠT
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={qcForm.inspectedQty}
                      value={qcForm.passQty}
                      onChange={(e) => {
                        const v = Math.max(
                          0,
                          Math.min(qcForm.inspectedQty, Number(e.target.value)),
                        );
                        setQcForm((prev) => ({
                          ...prev,
                          passQty: v,
                          failQty: qcForm.inspectedQty - v,
                        }));
                      }}
                      className="w-full px-3 py-2 border border-emerald-300 bg-emerald-50 text-emerald-900 rounded-lg font-bold"
                      required
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-rose-700 mb-1">
                      Số lượng LỖI
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={qcForm.inspectedQty}
                      value={qcForm.failQty}
                      onChange={(e) => {
                        const v = Math.max(
                          0,
                          Math.min(qcForm.inspectedQty, Number(e.target.value)),
                        );
                        setQcForm((prev) => ({
                          ...prev,
                          failQty: v,
                          passQty: qcForm.inspectedQty - v,
                        }));
                      }}
                      className="w-full px-3 py-2 border border-rose-300 bg-rose-50 text-rose-900 rounded-lg font-bold"
                      required
                    />
                  </div>
                </div>

                {qcForm.failQty > 0 && (
                  <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-lg space-y-3">
                    <div className="text-xs font-bold text-rose-800">
                      Thông tin lỗi &amp; tách lô xử lý (
                      {fmtNum(qcForm.failQty)} / {fmtNum(qcForm.inspectedQty)}{" "}
                      sản phẩm lỗi):
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Phương án xử lý
                      </label>
                      <select
                        value={qcForm.disposition}
                        onChange={(e) =>
                          setQcForm((prev) => ({
                            ...prev,
                            disposition: e.target.value,
                          }))
                        }
                        className="w-full px-3 py-1.5 border border-slate-300 bg-white rounded-lg text-xs font-semibold"
                      >
                        <option value="REWORK_SUB_CARD">
                          Tách lô phụ sửa chữa ({fmtNum(qcForm.failQty)} sản
                          phẩm)
                        </option>
                        <option value="SCRAP_REPLENISH">
                          Hủy phế phẩm &amp; phát hành lô sản xuất bù (
                          {fmtNum(qcForm.failQty)} sản phẩm)
                        </option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Tên / Mô tả chi tiết lỗi
                      </label>
                      <input
                        type="text"
                        placeholder="Ví dụ: Vát mộng không khít, nứt phôi thô, bọt khí sơn PU..."
                        value={qcForm.defectName || ""}
                        onChange={(e) =>
                          setQcForm((prev) => ({
                            ...prev,
                            defectName: e.target.value,
                          }))
                        }
                        className="w-full px-3 py-1.5 border border-slate-300 bg-white rounded-lg text-xs"
                      />
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => setQcModalStep(null)}
                    className="px-4 py-2 border border-slate-300 text-slate-700 font-semibold rounded-lg hover:bg-slate-50 cursor-pointer text-xs"
                  >
                    Hủy
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmittingAction}
                    className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-lg cursor-pointer text-xs disabled:opacity-50"
                  >
                    {isSubmittingAction ? "Đang lưu..." : "Xác nhận Nghiệm thu"}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* MODAL 4: CHUYỂN CÔNG ĐOẠN LÔ CHÍNH */}
        {advanceModalStep && (
          <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
              <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                <h3 className="text-base font-bold text-slate-900">
                  Xác nhận Chuyển công đoạn
                </h3>
                <button
                  type="button"
                  onClick={() => setAdvanceModalStep(null)}
                  className="text-slate-400 hover:text-slate-600 text-lg font-bold cursor-pointer"
                >
                  ×
                </button>
              </div>

              <form
                onSubmit={handleSubmitAdvanceStep}
                className="space-y-4 text-sm"
              >
                <div className="p-3 bg-blue-50 rounded-lg text-xs text-blue-900 space-y-1">
                  <div>
                    Chuyển từ:{" "}
                    <strong>
                      S-{advanceModalStep.stageSequence} (
                      {advanceModalStep.stageName})
                    </strong>
                  </div>
                  <div>
                    Đích đến:{" "}
                    <strong>
                      S-
                      {(advanceModalStep.stageSequence + 1)
                        .toString()
                        .padStart(2, "0")}
                    </strong>
                  </div>
                  <div className="text-slate-600 pt-1">
                    Số lượng đã nghiệm thu đạt chuẩn:{" "}
                    <strong>{fmtNum(advanceModalStep.passedQty)} SP</strong>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Ghi chú chuyển bước / Bàn giao
                  </label>
                  <textarea
                    rows={3}
                    maxLength={500}
                    value={advanceForm.notes || ""}
                    onChange={(e) =>
                      setAdvanceForm((prev) => ({
                        ...prev,
                        notes: e.target.value,
                      }))
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                    placeholder="Ghi chú bàn giao phân xưởng..."
                  />
                </div>

                <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => setAdvanceModalStep(null)}
                    className="px-4 py-2 border border-slate-300 text-slate-700 font-semibold rounded-lg hover:bg-slate-50 cursor-pointer text-xs"
                  >
                    Hủy
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmittingAction}
                    className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-lg cursor-pointer text-xs disabled:opacity-50"
                  >
                    {isSubmittingAction
                      ? "Đang chuyển..."
                      : "Xác nhận Chuyển công đoạn"}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* MODAL 5: GỘP LÔ PHỤ VÀO LÔ CHÍNH (MERGE LOT) */}
        {mergeModalBatch && parentMainBatch && (
          <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
              <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                <h3 className="text-base font-bold text-slate-900">
                  Tái hòa nhập / Gộp vào Lô chính
                </h3>
                <button
                  type="button"
                  onClick={() => setMergeModalBatch(null)}
                  className="text-slate-400 hover:text-slate-600 text-lg font-bold cursor-pointer"
                >
                  ×
                </button>
              </div>

              <form
                onSubmit={handleSubmitMergeSubBatch}
                className="space-y-4 text-sm"
              >
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900 space-y-1">
                  <div>
                    Thẻ phụ:{" "}
                    <strong className="font-mono">
                      {mergeModalBatch.batchCode}
                    </strong>{" "}
                    ({fmtNum(mergeModalBatch.batchQty)} SP đạt chuẩn)
                  </div>
                  <div>
                    Gộp vào thẻ chính:{" "}
                    <strong className="font-mono">
                      {parentMainBatch.batchCode}
                    </strong>{" "}
                    (Hiện tại: {fmtNum(parentMainBatch.batchQty)} SP)
                  </div>
                  <div>
                    Sản lượng sau khi gộp:{" "}
                    <strong className="text-emerald-700">
                      {fmtNum(
                        parentMainBatch.batchQty + mergeModalBatch.batchQty,
                      )}{" "}
                      SP
                    </strong>{" "}
                    tại công đoạn S-{parentMainBatch.currentStageSeq}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Lý do gộp lô
                  </label>
                  <textarea
                    rows={2}
                    maxLength={500}
                    value={mergeReasonInput}
                    onChange={(e) => setMergeReasonInput(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  />
                </div>

                <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => setMergeModalBatch(null)}
                    className="px-4 py-2 border border-slate-300 text-slate-700 font-semibold rounded-lg hover:bg-slate-50 cursor-pointer text-xs"
                  >
                    Hủy
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmittingAction}
                    className="px-5 py-2 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-lg cursor-pointer text-xs disabled:opacity-50"
                  >
                    {isSubmittingAction ? "Đang gộp..." : "Xác nhận Gộp lô"}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* MODAL 6: CHUYỂN TIẾP ĐỘC LẬP LÔ PHỤ */}
        {continueSubModalStep && activeBatch && (
          <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
              <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                <h3 className="text-base font-bold text-slate-900">
                  Chuyển bước độc lập (Lô phụ)
                </h3>
                <button
                  type="button"
                  onClick={() => setContinueSubModalStep(null)}
                  className="text-slate-400 hover:text-slate-600 text-lg font-bold cursor-pointer"
                >
                  ×
                </button>
              </div>

              <form
                onSubmit={handleSubmitContinueSubIndependently}
                className="space-y-4 text-sm"
              >
                <div className="p-3 bg-blue-50 rounded-lg text-xs text-blue-900">
                  Thẻ nhánh phụ{" "}
                  <strong className="font-mono">{activeBatch.batchCode}</strong>{" "}
                  ({fmtNum(activeBatch.batchQty)} SP) sẽ đi tiếp độc lập qua các
                  công đoạn còn lại mà không gộp vào lô chính.
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Ghi chú chuyển tiếp
                  </label>
                  <textarea
                    rows={2}
                    maxLength={500}
                    value={continueSubNotesInput}
                    onChange={(e) => setContinueSubNotesInput(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  />
                </div>

                <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => setContinueSubModalStep(null)}
                    className="px-4 py-2 border border-slate-300 text-slate-700 font-semibold rounded-lg hover:bg-slate-50 cursor-pointer text-xs"
                  >
                    Hủy
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmittingAction}
                    className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-lg cursor-pointer text-xs disabled:opacity-50"
                  >
                    {isSubmittingAction
                      ? "Đang chuyển..."
                      : "Xác nhận Chuyển tiếp"}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* MODAL 7: GỬI YÊU CẦU MỞ KHÓA / OVERDRIVE (TỔ TRƯỞNG) */}
        {requestOverdriveBatch && (
          <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
              <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                <h3 className="text-base font-bold text-slate-900">
                  Gửi yêu cầu Chạy trước (Overdrive)
                </h3>
                <button
                  type="button"
                  onClick={() => setRequestOverdriveBatch(null)}
                  className="text-slate-400 hover:text-slate-600 text-lg font-bold cursor-pointer"
                >
                  ×
                </button>
              </div>

              <form
                onSubmit={handleSubmitRequestOverdrive}
                className="space-y-4 text-sm"
              >
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-900">
                  Gửi đề xuất tới Chủ xưởng phê duyệt mở khóa cho lô{" "}
                  <strong className="font-mono">
                    {requestOverdriveBatch.batchCode}
                  </strong>
                  .
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Lý do giải trình kỹ thuật &amp; Rủi ro ETD (bắt buộc)
                  </label>
                  <textarea
                    rows={3}
                    maxLength={500}
                    value={requestOverdriveForm.justification}
                    onChange={(e) =>
                      setRequestOverdriveForm((prev) => ({
                        ...prev,
                        justification: e.target.value,
                      }))
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                    required
                  />
                </div>

                <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => setRequestOverdriveBatch(null)}
                    className="px-4 py-2 border border-slate-300 text-slate-700 font-semibold rounded-lg hover:bg-slate-50 cursor-pointer text-xs"
                  >
                    Hủy
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmittingAction}
                    className="px-5 py-2 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-lg cursor-pointer text-xs disabled:opacity-50"
                  >
                    {isSubmittingAction ? "Đang gửi..." : "Gửi yêu cầu"}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* MODAL 8: PHÊ DUYỆT / TỪ CHỐI OVERDRIVE (CHỦ XƯỞNG / ADMIN) */}
        {approveOverdriveBatch && (() => {
          const overdriveStockCheck = computeProducibleForBatch(approveOverdriveBatch);
          const canUnlockQty = overdriveStockCheck.producible;
          const totalBatchQty = approveOverdriveBatch.batchQty;
          const remainLockedAfterSplit = Math.max(0, totalBatchQty - canUnlockQty);
          const scrapPct = itemBom?.scrapRatePercent ?? 0;

          return (
          <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
              <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                <h3 className="text-base font-bold text-slate-900">
                  Phê duyệt Mở khóa Overdrive •{" "}
                  {approveOverdriveBatch.batchCode}
                </h3>
                <button
                  type="button"
                  onClick={() => setApproveOverdriveBatch(null)}
                  className="text-slate-400 hover:text-slate-600 text-lg font-bold cursor-pointer"
                >
                  ×
                </button>
              </div>

              <form
                onSubmit={handleSubmitApproveOverdrive}
                className="space-y-4 text-sm"
              >
                {/* Khung đối chiếu tồn kho cho lô đang khóa */}
                <div
                  className={`p-3.5 rounded-xl border text-xs space-y-1 ${
                    canUnlockQty <= 0
                      ? "bg-rose-50 border-rose-200 text-rose-900"
                      : canUnlockQty < totalBatchQty
                        ? "bg-amber-50 border-amber-200 text-amber-900"
                        : "bg-emerald-50 border-emerald-200 text-emerald-900"
                  }`}
                >
                  <div className="font-bold">
                    Đối chiếu nguyên liệu kho (đã cộng {scrapPct}% hao hụt):{" "}
                    <span>
                      Đủ cho {fmtNum(canUnlockQty)} / {fmtNum(totalBatchQty)} SP
                    </span>
                  </div>
                  {canUnlockQty <= 0 ? (
                    <p>
                      Kho hiện không còn nguyên liệu để sản xuất thêm sản phẩm nào.
                      Không thể phê duyệt mở khóa Overdrive cho đến khi bổ sung vật tư.
                    </p>
                  ) : canUnlockQty < totalBatchQty ? (
                    <p>
                      Hệ thống sẽ tự động <strong>tách lô nhỏ {fmtNum(canUnlockQty)} SP</strong>{" "}
                      để sản xuất ngay và giữ lại{" "}
                      <strong>{fmtNum(remainLockedAfterSplit)} SP</strong> ở trạng thái tạm khóa chờ bổ sung nguyên liệu.
                    </p>
                  ) : (
                    <p>
                      Kho đã đủ nguyên liệu cho toàn bộ {fmtNum(totalBatchQty)} SP của lô này.
                    </p>
                  )}
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setApproveOverdriveForm((p) => ({ ...p, approved: true }))
                    }
                    className={`flex-1 py-2 text-xs font-bold rounded-lg border cursor-pointer ${
                      approveOverdriveForm.approved
                        ? "bg-emerald-600 text-white border-emerald-700"
                        : "bg-white text-slate-700 border-slate-300"
                    }`}
                  >
                    {canUnlockQty > 0 && canUnlockQty < totalBatchQty
                      ? `✓ Tách lô ${fmtNum(canUnlockQty)} SP chạy trước`
                      : "✓ Chấp thuận mở khóa"}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setApproveOverdriveForm((p) => ({
                        ...p,
                        approved: false,
                      }))
                    }
                    className={`flex-1 py-2 text-xs font-bold rounded-lg border cursor-pointer ${
                      !approveOverdriveForm.approved
                        ? "bg-rose-600 text-white border-rose-700"
                        : "bg-white text-slate-700 border-slate-300"
                    }`}
                  >
                    ✕ Từ chối (Giữ khóa)
                  </button>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    {approveOverdriveForm.approved
                      ? "Ghi chú chỉ đạo của Chủ xưởng"
                      : "Lý do từ chối (tối thiểu 10 ký tự)"}
                  </label>
                  <textarea
                    rows={3}
                    maxLength={500}
                    value={approveOverdriveForm.notes || ""}
                    onChange={(e) =>
                      setApproveOverdriveForm((prev) => ({
                        ...prev,
                        notes: e.target.value,
                      }))
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                    required={!approveOverdriveForm.approved}
                  />
                </div>

                <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => setApproveOverdriveBatch(null)}
                    className="px-4 py-2 border border-slate-300 text-slate-700 font-semibold rounded-lg hover:bg-slate-50 cursor-pointer text-xs"
                  >
                    Hủy
                  </button>
                  <button
                    type="submit"
                    disabled={
                      isSubmittingAction ||
                      (approveOverdriveForm.approved && canUnlockQty <= 0)
                    }
                    className={`px-5 py-2 text-white font-bold rounded-lg cursor-pointer text-xs disabled:opacity-50 ${
                      approveOverdriveForm.approved
                        ? "bg-emerald-600 hover:bg-emerald-700"
                        : "bg-rose-600 hover:bg-rose-700"
                    }`}
                  >
                    {isSubmittingAction
                      ? "Đang xử lý..."
                      : approveOverdriveForm.approved && canUnlockQty < totalBatchQty
                        ? `Tách & Mở khóa ${fmtNum(canUnlockQty)} SP`
                        : "Xác nhận quyết định"}
                  </button>
                </div>
              </form>
            </div>
          </div>
          );
        })()}

        {/* MODAL 9: HOÀN TẤT & NHẬP KHO THÀNH PHẨM */}
        {completeBatchModal && (
          <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
              <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                <h3 className="text-base font-bold text-slate-900">
                  Hoàn tất Lô &amp; Nhập kho thành phẩm
                </h3>
                <button
                  type="button"
                  onClick={() => setCompleteBatchModal(null)}
                  className="text-slate-400 hover:text-slate-600 text-lg font-bold cursor-pointer"
                >
                  ×
                </button>
              </div>

              <form
                onSubmit={handleSubmitCompleteBatch}
                className="space-y-4 text-sm"
              >
                <div className="p-3 bg-purple-50 rounded-lg text-xs text-purple-900 space-y-1">
                  <div>
                    Mã lô hoàn tất:{" "}
                    <strong className="font-mono">
                      {completeBatchModal.batchCode}
                    </strong>
                  </div>
                  <div>
                    Sản phẩm: <strong>{currentLineItem?.productName}</strong>
                  </div>
                  <div>
                    Số lượng định mức lô:{" "}
                    <strong>{fmtNum(completeBatchModal.batchQty)} SP</strong>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Số lượng nhập kho thực tế
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={completeBatchModal.batchQty}
                    value={
                      completeForm.receivedQty ?? completeBatchModal.batchQty
                    }
                    onChange={(e) =>
                      setCompleteForm((prev) => ({
                        ...prev,
                        receivedQty: Number(e.target.value),
                      }))
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-bold"
                    required
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Vị trí kho lưu trữ
                  </label>
                  <input
                    type="text"
                    value={completeForm.warehouseLocation || ""}
                    onChange={(e) =>
                      setCompleteForm((prev) => ({
                        ...prev,
                        warehouseLocation: e.target.value,
                      }))
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                    placeholder="Ví dụ: KHO-TP-A1"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    Ghi chú bàn giao
                  </label>
                  <textarea
                    rows={2}
                    value={completeForm.handoverNote || ""}
                    onChange={(e) =>
                      setCompleteForm((prev) => ({
                        ...prev,
                        handoverNote: e.target.value,
                      }))
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                    placeholder="Ghi chú bàn giao thủ kho..."
                  />
                </div>

                <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200">
                  <button
                    type="button"
                    onClick={() => setCompleteBatchModal(null)}
                    className="px-4 py-2 border border-slate-300 text-slate-700 font-semibold rounded-lg hover:bg-slate-50 cursor-pointer text-xs"
                  >
                    Hủy
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmittingAction}
                    className="px-5 py-2 bg-purple-600 hover:bg-purple-700 text-white font-bold rounded-lg cursor-pointer text-xs disabled:opacity-50"
                  >
                    {isSubmittingAction
                      ? "Đang nhập kho..."
                      : "Xác nhận Nhập kho thành phẩm"}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* MODAL 10: XEM CHI TIẾT CÔNG ĐOẠN (KÈM NGÀY BẮT ĐẦU & NGÀY KẾT THÚC) */}
        {detailModalContext && (
          <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
              <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                <h3 className="text-base font-bold text-slate-900">
                  Chi tiết Công đoạn S-{detailModalContext.step.stageSequence}:{" "}
                  {detailModalContext.step.stageName}
                </h3>
                <button
                  type="button"
                  onClick={() => setDetailModalContext(null)}
                  className="text-slate-400 hover:text-slate-600 text-lg font-bold cursor-pointer"
                >
                  ×
                </button>
              </div>

              <div className="space-y-3 text-xs">
                <div className="p-3 bg-slate-50 rounded-lg space-y-1">
                  <div>
                    Trạm máy:{" "}
                    <strong>
                      {detailModalContext.step.workstationName ||
                        detailModalContext.step.workstationCode}
                    </strong>{" "}
                    (
                    <span className="font-mono">
                      {detailModalContext.step.workstationCode}
                    </span>
                    )
                  </div>
                  <div>
                    Cổng chất lượng:{" "}
                    <strong>
                      {detailModalContext.step.qualityGateName ||
                        detailModalContext.step.qualityGateCode}
                    </strong>
                  </div>
                </div>

                {/* Ngày bắt đầu & Ngày kết thúc */}
                <div className="grid grid-cols-2 gap-2">
                  <div className="p-2.5 bg-blue-50/70 border border-blue-200 rounded-lg">
                    <span className="text-slate-500">Ngày bắt đầu</span>
                    <div className="font-mono font-bold text-slate-900 mt-0.5">
                      {detailModalContext.startedAt
                        ? fmtDateTime(detailModalContext.startedAt)
                        : "Chưa bắt đầu"}
                    </div>
                  </div>
                  <div className="p-2.5 bg-emerald-50/70 border border-emerald-200 rounded-lg">
                    <span className="text-slate-500">Ngày kết thúc</span>
                    <div className="font-mono font-bold text-emerald-800 mt-0.5">
                      {detailModalContext.completedAt
                        ? fmtDateTime(detailModalContext.completedAt)
                        : detailModalContext.startedAt
                          ? "Đang thực hiện"
                          : "—"}
                    </div>
                  </div>
                </div>

                <div className="space-y-1">
                  <span className="font-bold text-slate-700">
                    Tiêu chuẩn kiểm tra:
                  </span>
                  <p className="p-2.5 bg-slate-100 rounded-lg text-slate-800 font-mono text-[11px]">
                    {detailModalContext.step.inspectionCriteria ||
                      "Chưa có văn bản tiêu chuẩn"}
                  </p>
                </div>

                <div className="grid grid-cols-3 gap-2 text-center pt-1">
                  <div className="p-2 bg-slate-50 border border-slate-200 rounded-lg">
                    <span className="text-slate-500">Định mức</span>
                    <div className="text-sm font-bold text-slate-800">
                      {fmtNum(detailModalContext.step.targetQty)}
                    </div>
                  </div>
                  <div className="p-2 bg-emerald-50 border border-emerald-200 rounded-lg">
                    <span className="text-emerald-700">Đã đạt</span>
                    <div className="text-sm font-bold text-emerald-800">
                      {fmtNum(detailModalContext.step.passedQty)}
                    </div>
                  </div>
                  <div className="p-2 bg-rose-50 border border-rose-200 rounded-lg">
                    <span className="text-rose-700">Phát hiện lỗi</span>
                    <div className="text-sm font-bold text-rose-800">
                      {fmtNum(detailModalContext.step.defectQty)}
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex justify-end pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setDetailModalContext(null)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-lg text-xs cursor-pointer"
                >
                  Đóng
                </button>
              </div>
            </div>
          </div>
        )}

        {/* MODAL 11: BẢNG THỐNG KÊ ĐỐI CHIẾU HAO HỤT & GỬI ĐƠN CẤP BÙ TỚI CHỦ XƯỞNG (SAU KHI QC GHI NHẬN PHẾ PHẨM) */}
        {qcScrapModal && (
          <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl max-w-3xl w-full p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Đơn Đối chiếu Hao hụt &amp; Cấp bù Phế phẩm KCS
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Lô <span className="font-mono font-semibold">{qcScrapModal.batchCode}</span> •{" "}
                    {qcScrapModal.stageName} • Phế phẩm ghi nhận:{" "}
                    <strong className="text-rose-600">{fmtNum(qcScrapModal.scrappedQty)} SP</strong>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setQcScrapModal(null)}
                  className="text-slate-400 hover:text-slate-600 text-lg font-bold cursor-pointer"
                >
                  ×
                </button>
              </div>

              {qcScrapModal.isLoading ? (
                <div className="p-6 text-center text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-xl">
                  Đang lập bảng thống kê đối chiếu định mức ban đầu, tỷ lệ hao hụt BOM và tồn kho...
                </div>
              ) : qcScrapModal.preview ? (
                <ScrapReconciliationTable preview={qcScrapModal.preview} />
              ) : (
                <div className="p-4 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-xl">
                  Không thể tải bảng đối chiếu tự động. Bạn vẫn có thể gửi đơn yêu cầu cấp bù tới Chủ xưởng.
                </div>
              )}

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200">
                {qcScrapModal.readOnly ? (
                  <button
                    type="button"
                    onClick={() => setQcScrapModal(null)}
                    className="px-5 py-2 bg-slate-800 hover:bg-slate-900 text-white font-bold rounded-lg text-xs cursor-pointer"
                  >
                    Đóng
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => setQcScrapModal(null)}
                      className="px-4 py-2 border border-slate-300 text-slate-700 font-semibold rounded-lg hover:bg-slate-50 text-xs cursor-pointer"
                    >
                      Để sau
                    </button>
                    <button
                      type="button"
                      disabled={qcScrapModal.isSubmitting || qcScrapModal.isLoading}
                      onClick={async () => {
                        if (!qcScrapModal) return;
                        setQcScrapModal((c) => (c ? { ...c, isSubmitting: true } : null));
                        try {
                          const reqRes = await dashboardApi.requestScrapReplenishment({
                            orderItemId: qcScrapModal.orderItemId,
                            scrappedQty: qcScrapModal.scrappedQty,
                            reason: qcScrapModal.reason.trim() || undefined,
                            autoCreatePrIfShortage: true,
                          });
                          setToastBanner({
                            type: "success",
                            text:
                              reqRes?.message ||
                              "Đã tạo & gửi đơn đối chiếu cấp bù phế phẩm tới Chủ xưởng phê duyệt!",
                          });
                          setQcScrapModal(null);
                          await loadBatches(activeSpaceKey);
                          if (spaceInfo?.orderId) {
                            loadOrderScrapVariance(spaceInfo.orderId);
                          }
                        } catch (err) {
                          let msg = "Không thể gửi đơn đối chiếu cấp bù phế phẩm.";
                          if (isAxiosError(err)) {
                            msg = err.response?.data?.message || err.message || msg;
                          }
                          setToastBanner({ type: "error", text: msg });
                          setQcScrapModal((c) => (c ? { ...c, isSubmitting: false } : null));
                        }
                      }}
                      className={`px-5 py-2 text-white font-bold rounded-lg text-xs shadow-xs cursor-pointer disabled:opacity-50 ${
                        qcScrapModal.preview && !qcScrapModal.preview.isFullyCoveredByStock
                          ? "bg-amber-600 hover:bg-amber-700"
                          : "bg-blue-600 hover:bg-blue-700"
                      }`}
                    >
                      {qcScrapModal.isSubmitting
                        ? "Đang gửi đơn..."
                        : qcScrapModal.preview && !qcScrapModal.preview.isFullyCoveredByStock
                          ? "Tạo đơn đối chiếu + Đề xuất mua thêm gửi Chủ xưởng"
                          : "Tạo & Gửi Đơn đối chiếu tới Chủ xưởng duyệt"}
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
    </>
  );
}
