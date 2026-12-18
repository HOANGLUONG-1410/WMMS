import { useEffect, useRef, useState } from "react";
import { isAxiosError } from "axios";
import { ApiError } from "../../../lib/api/apiError";
import { catalogApi } from "../../catalog/api/catalogApi";
import { DEFAULT_MASTER_MATERIALS } from "../../catalog/data/defaultMaterials";
import type { MaterialCatalogDto } from "../../catalog/types";
import { useConfirmBomStaging, usePreviewBomStaging } from "../hooks/useBom";
import type {
  BomDto,
  BomExcelColumnMappingDto,
  BomStagingPreviewDto,
  BomStagingRowDto,
} from "../types";
import BomExcelMappingPanel from "./BomExcelMappingPanel";
import { revalidateAndRecomputeStagingRow } from "../utils/stagingRecompute";

interface BomStagingModalProps {
  isOpen: boolean;
  orderItemId: number;
  productId: number;
  productSku: string;
  productName: string;
  existingBomId?: number | null;
  initialScrapRate: number;
  onClose: () => void;
  onConfirmedBom: (bom: BomDto, message: string) => void;
}

const MATERIAL_GROUP_OPTIONS = [
  { value: "LUMBER", label: "Gỗ nguyên liệu" },
  { value: "HARDWARE", label: "Phụ kiện & Chi tiết" },
  { value: "FINISH_PAINT", label: "Sơn & Keo phủ" },
  { value: "PACKAGING", label: "Bao bì & Giấy dán" },
];

export default function BomStagingModal({
  isOpen,
  orderItemId,
  productId,
  productSku,
  productName,
  initialScrapRate,
  onClose,
  onConfirmedBom,
}: BomStagingModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const selectedFileRef = useRef<File | null>(null);
  const previewMutation = usePreviewBomStaging();
  const confirmMutation = useConfirmBomStaging();

  const [masterMaterials, setMasterMaterials] = useState<MaterialCatalogDto[]>(
    DEFAULT_MASTER_MATERIALS,
  );
  const [selectedFileName, setSelectedFileName] = useState<string>("");
  const [previewMeta, setPreviewMeta] = useState<BomStagingPreviewDto | null>(null);
  const [scrapRate, setScrapRate] = useState<number>(initialScrapRate || 3.5);
  const [rows, setRows] = useState<BomStagingRowDto[]>([]);
  const [savingMasterRowIdx, setSavingMasterRowIdx] = useState<number | null>(null);
  const [serverBanner, setServerBanner] = useState<{
    type: "info" | "success" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setScrapRate(initialScrapRate >= 3 && initialScrapRate <= 15 ? initialScrapRate : 3.5);
    setServerBanner(null);

    catalogApi
      .getMaterials()
      .then((list) => {
        if (list && list.length > 0) {
          setMasterMaterials(list);
        }
      })
      .catch(() => {
        setMasterMaterials(DEFAULT_MASTER_MATERIALS);
      });
  }, [isOpen, initialScrapRate]);

  if (!isOpen) return null;

  // Kiểm tra tính hợp lệ & tự động tính lại Định mức / Cụm BTP / Quy cách khi đổi Mã NVL hoặc ĐVT
  const revalidateRowLocally = (
    row: BomStagingRowDto,
    materialsPool: MaterialCatalogDto[] = masterMaterials,
    changedField?: keyof BomStagingRowDto,
    previousRow?: BomStagingRowDto,
  ): BomStagingRowDto =>
    revalidateAndRecomputeStagingRow(row, materialsPool, changedField, previousRow);

  // Hàm dùng chung để chạy preview trên file đang giữ (upload mới, đổi Sheet hoặc đổi ánh xạ cột)
  const runPreviewWithFile = async (
    file: File,
    columnMapping?: BomExcelColumnMappingDto | null,
  ) => {
    setServerBanner(null);
    try {
      const res = await previewMutation.mutateAsync({
        file,
        orderItemId,
        productId,
        columnMapping: columnMapping ?? null,
        targetProductSku: productSku || null,
      });

      if (res?.data) {
        const incomingRows = (res.data.rows || []).map((r, idx) => ({
          ...r,
          rowIndex: r.rowIndex ?? r.rowNumber ?? idx + 1,
        }));
        setRows(incomingRows);
        setPreviewMeta(res.data);

        const errCount = res.data.errorRows ?? incomingRows.filter((r) => !r.isValid).length;
        const newCount = res.data.newMaterialsCount ?? incomingRows.filter((r) => r.isNewMaterial).length;
        const isReady = !res.data.hasErrors && errCount === 0 && incomingRows.length > 0;

        setServerBanner({
          type: isReady ? (newCount > 0 ? "info" : "success") : "error",
          text:
            res.message ||
            `Đã đọc ${res.data.totalRows} dòng từ sheet "${res.data.sheetName || "Sheet1"}": ${res.data.validRows} hợp lệ, ${errCount} dòng lỗi.`,
        });
      }
    } catch (err) {
      let msg = "Không thể phân tích file Excel BOM trên máy chủ.";
      if (err instanceof ApiError) {
        msg = err.message || msg;
      } else if (isAxiosError(err)) {
        msg = err.response?.data?.message || err.message || msg;
      }
      setServerBanner({ type: "error", text: msg });
    }
  };

  // Upload file Excel lên POST /api/v1/bom/staging-preview
  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    selectedFileRef.current = file;
    setSelectedFileName(file.name);
    await runPreviewWithFile(file, null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const handleResetAutoDetect = async (sheetName?: string) => {
    if (!selectedFileRef.current) return;
    await runPreviewWithFile(
      selectedFileRef.current,
      sheetName ? { sheetName, parseMode: "AUTO" } : null,
    );
  };

  // Lưu ngay 1 vật tư lạ vào Master Data từ nút trên dòng Staging
  const handleSaveSingleNewMaterialToMaster = async (rowIndexInList: number) => {
    const row = rows[rowIndexInList];
    if (!row || !row.materialCode.trim() || !row.materialName.trim()) {
      setServerBanner({
        type: "error",
        text: "Vui lòng nhập đầy đủ Mã vật tư và Tên vật tư trước khi lưu vào Master Data.",
      });
      return;
    }

    setSavingMasterRowIdx(rowIndexInList);
    setServerBanner(null);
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
      setRows((prev) => prev.map((r) => revalidateRowLocally(r, nextPool)));
      setServerBanner({
        type: "success",
        text: `Đã lưu vật tư mới "${created.materialCode} — ${created.materialName}" (${created.unitOfMeasure}) vào danh mục Master Data thành công!`,
      });
    } catch (err) {
      let msg = "Không thể lưu vật tư mới vào Master Data.";
      if (err instanceof ApiError) {
        msg = err.message || msg;
      } else if (isAxiosError(err)) {
        msg = err.response?.data?.message || err.message || msg;
      }
      setServerBanner({ type: "error", text: msg });
    } finally {
      setSavingMasterRowIdx(null);
    }
  };

  // Thêm 1 dòng mới trực tiếp trên bảng Staging nếu người dùng muốn bổ sung
  const handleAddBlankStagingRow = () => {
    const defaultMat = masterMaterials[0] || DEFAULT_MASTER_MATERIALS[0];
    const nextRowIndex =
      rows.length > 0
        ? Math.max(...rows.map((r, i) => r.rowIndex ?? r.rowNumber ?? i + 1)) + 1
        : 1;
    const newRow: BomStagingRowDto = revalidateRowLocally({
      rowIndex: nextRowIndex,
      materialCode: defaultMat.materialCode,
      materialName: defaultMat.materialName,
      materialGroup: defaultMat.materialGroup,
      unitOfMeasure: defaultMat.unitOfMeasure,
      netQtyPerUnit: 0.015,
      subAssemblyName: "",
      componentPartName: "",
      componentDimensionSpec: "",
      availableStock: defaultMat.currentStockQty ?? 0,
      notes: "",
      resolvedMaterialId: defaultMat.materialId,
      isNewMaterial: false,
      isValid: true,
      errors: [],
    });
    setRows((prev) => [...prev, newRow]);
  };

  const handleUpdateRowField = (
    index: number,
    field: keyof BomStagingRowDto,
    value: string | number,
  ) => {
    setRows((prev) =>
      prev.map((r, idx) => {
        if (idx !== index) return r;
        const updated = { ...r, [field]: value };
        if (field === "materialCode") {
          return revalidateRowLocally(
            { ...updated, resolvedMaterialId: null },
            masterMaterials,
            "materialCode",
            r,
          );
        }
        return revalidateRowLocally(updated, masterMaterials, field, r);
      }),
    );
  };

  const handleRemoveRow = (index: number) => {
    setRows((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleClearAllRows = () => {
    selectedFileRef.current = null;
    setRows([]);
    setPreviewMeta(null);
    setSelectedFileName("");
    setServerBanner(null);
  };

  const totalRows = rows.length;
  const validRows = rows.filter((r) => r.isValid).length;
  const errorRows = totalRows - validRows;
  const newMaterialsCount = rows.filter((r) => r.isNewMaterial).length;
  const isReadyToConfirm = totalRows > 0 && errorRows === 0;

  // Xác nhận lưu BOM từ bảng Staging (POST /api/v1/bom/staging-confirm) — Backend tự động tạo mới mọi vật tư lạ vào Master Data
  const handleConfirmStaging = async () => {
    if (rows.length === 0) {
      setServerBanner({
        type: "error",
        text: "Bảng BOM Staging chưa có dòng dữ liệu nào. Vui lòng tải file Excel hoặc thêm dòng vật tư.",
      });
      return;
    }

    if (errorRows > 0) {
      setServerBanner({
        type: "error",
        text: `Còn ${errorRows} dòng lỗi trên bảng Staging. Vui lòng sửa Mã NVL / Định mức > 0 hoặc xóa dòng lỗi trước khi xác nhận.`,
      });
      return;
    }

    setServerBanner(null);

    try {
      const res = await confirmMutation.mutateAsync({
        orderItemId,
        productId,
        scrapRatePercent: scrapRate,
        rows,
      });

      if (res?.data) {
        onConfirmedBom(
          res.data,
          res.message ||
            (newMaterialsCount > 0
              ? `Đã lưu BOM và bổ sung ${newMaterialsCount} vật tư mới vào danh mục Master Data thành công!`
              : "Xác nhận dữ liệu BOM Staging và khởi tạo BOM thành công!"),
        );
        onClose();
        return;
      }
    } catch (err) {
      let msg = "Xác nhận BOM Staging thất bại.";
      if (err instanceof ApiError) {
        msg = err.message || msg;
      } else if (isAxiosError(err)) {
        msg = err.response?.data?.message || err.message || msg;
      }
      setServerBanner({ type: "error", text: msg });
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-[1px]">
      <div className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-6xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-white">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="px-2.5 py-0.5 text-xs font-bold uppercase rounded bg-blue-50 text-blue-700 border border-blue-200">
                STAGING BOM DYNAMIC
              </span>
              <h2 className="text-base font-bold text-slate-900">
                Nhập &amp; ánh xạ động dữ liệu BOM Excel (.xlsx / .xls)
              </h2>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Dòng hàng mục tiêu #{orderItemId} • SKU:{" "}
              <strong className="font-mono text-slate-800">{productSku}</strong> ({productName})
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 text-xl font-bold leading-none px-2 py-1 rounded cursor-pointer"
          >
            ×
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-4 overflow-y-auto flex-1">
          {/* Thanh chọn file linh hoạt */}
          <div className="bg-blue-50/60 border border-blue-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="text-sm font-bold text-blue-900">
                Hỗ trợ mọi cấu trúc file Excel BOM theo thói quen xưởng
              </div>
              <div className="text-xs text-blue-800 space-y-0.5">
                <div>
                  • Tự động khớp <strong>Sheet</strong> theo mã SKU sản phẩm (hoặc đổi Sheet ngay trên giao diện), cho phép tùy chỉnh dòng tiêu đề &amp; ánh xạ cột bất kỳ.
                </div>
                <div>
                  • Vật tư lạ chưa có trong danh mục (như <strong>Gương</strong>, <strong>Giấy Dán</strong>, khung sắt...) tự nhận ĐVT <strong>Tấm / Cái</strong> và cho phép <strong>lưu thêm vào Master Data</strong>.
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls"
                onChange={handleFileChange}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={previewMutation.isPending}
                className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg shadow-xs transition disabled:opacity-60 cursor-pointer"
              >
                {previewMutation.isPending
                  ? "Đang phân tích..."
                  : "Chọn file Excel (.xlsx / .xls)"}
              </button>
              <button
                type="button"
                onClick={handleAddBlankStagingRow}
                className="px-3.5 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-sm font-semibold rounded-lg transition cursor-pointer"
              >
                Thêm dòng thủ công
              </button>
              {rows.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearAllRows}
                  className="px-3.5 py-2 bg-white hover:bg-rose-50 text-rose-600 border border-rose-200 text-sm font-semibold rounded-lg transition cursor-pointer"
                >
                  Xóa trắng bảng
                </button>
              )}
            </div>
          </div>

          {/* Thanh chọn Sheet nhanh (hiện ngay sau khi chọn file) */}
          {previewMeta && selectedFileRef.current && (
            <BomExcelMappingPanel
              availableSheets={previewMeta.availableSheets || [previewMeta.sheetName]}
              currentSheetName={previewMeta.sheetName}
              appliedMapping={previewMeta.appliedMapping}
              isLoading={previewMutation.isPending}
              onResetAutoDetect={handleResetAutoDetect}
            />
          )}

          {/* Thông báo từ Server */}
          {serverBanner && (
            <div
              className={`px-4 py-3 rounded-lg border text-sm font-medium flex items-center justify-between ${
                serverBanner.type === "success"
                  ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                  : serverBanner.type === "error"
                    ? "bg-rose-50 border-rose-200 text-rose-700"
                    : "bg-indigo-50 border-indigo-200 text-indigo-800"
              }`}
            >
              <span>{serverBanner.text}</span>
              <button
                type="button"
                onClick={() => setServerBanner(null)}
                className="text-slate-400 hover:text-slate-600 ml-3 font-bold cursor-pointer"
              >
                ×
              </button>
            </div>
          )}

          {/* Thanh KPI thống kê Staging & Scrap Rate */}
          <div className="flex flex-wrap items-center justify-between gap-3 bg-[#F8FAFC] border border-slate-200 rounded-xl px-4 py-3">
            <div className="flex flex-wrap items-center gap-3 text-sm">
              {selectedFileName && (
                <span className="font-semibold text-slate-700">
                  Tệp: <code className="font-mono text-blue-700">{selectedFileName}</code>
                </span>
              )}
              {previewMeta?.sheetName && (
                <span className="text-slate-600">
                  Sheet: <strong className="text-slate-800">{previewMeta.sheetName}</strong>
                </span>
              )}
              {previewMeta?.detectedProductSku && (
                <span className="px-2.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 font-mono text-xs font-bold">
                  Mã SP: {previewMeta.detectedProductSku}
                  {previewMeta.detectedProductDimensions
                    ? ` (${previewMeta.detectedProductDimensions})`
                    : ""}
                </span>
              )}
              <span className="text-slate-600">
                Tổng dòng: <strong className="text-slate-900">{totalRows}</strong>
              </span>
              <span className="text-emerald-700">
                Hợp lệ: <strong>{validRows}</strong>
              </span>
              {newMaterialsCount > 0 && (
                <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-bold">
                  + {newMaterialsCount} vật tư mới (Master Data)
                </span>
              )}
              <span className="text-rose-600">
                Lỗi: <strong>{errorRows}</strong>
              </span>
              <span
                className={`px-2.5 py-0.5 text-xs font-bold uppercase rounded border ${
                  isReadyToConfirm
                    ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                    : "bg-amber-50 text-amber-800 border-amber-200"
                }`}
              >
                {isReadyToConfirm ? "SẴN SÀNG XÁC NHẬN" : "CHỜ KIỂM TRA"}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <label className="text-sm font-semibold text-slate-700">
                Tỷ lệ hao hụt % (3,0% - 15,0%):
              </label>
              <input
                type="number"
                step="0.1"
                min="3"
                max="15"
                value={scrapRate}
                onChange={(e) => setScrapRate(parseFloat(e.target.value) || 3.0)}
                className="w-20 px-2.5 py-1.5 text-sm font-bold text-slate-900 bg-white border border-slate-300 rounded-lg text-center"
              />
              <span className="text-sm text-slate-500">%</span>
            </div>
          </div>

          {/* Bảng BOM Staging Grid */}
          <div className="border border-slate-200 rounded-xl overflow-x-auto bg-white">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="bg-[#F8FAFC] border-b border-slate-200 text-xs uppercase tracking-wider font-bold text-slate-500">
                  <th className="py-3 px-3 w-12">Dòng</th>
                  <th className="py-3 px-3 w-48">Cụm BTP / Quy cách</th>
                  <th className="py-3 px-3 w-52">Mã NVL</th>
                  <th className="py-3 px-3 min-w-[180px]">Tên nguyên vật liệu</th>
                  <th className="py-3 px-2.5 w-36">Nhóm</th>
                  <th className="py-3 px-2.5 w-24 text-center">ĐVT</th>
                  <th className="py-3 px-3 w-28 text-right">Định mức / SP</th>
                  <th className="py-3 px-3 w-56">Đối chiếu Master Data</th>
                  <th className="py-3 px-2.5 w-14 text-right">Xóa</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-12 text-center text-slate-500 text-sm">
                      Chưa có dữ liệu Staging. Nhấn{" "}
                      <strong>Chọn file Excel (.xlsx / .xls)</strong> để tải lên hoặc nhấn{" "}
                      <strong>Thêm dòng thủ công</strong>.
                    </td>
                  </tr>
                ) : (
                  rows.map((row, idx) => {
                    const displayRowNum = row.rowIndex ?? row.rowNumber ?? idx + 1;
                    return (
                      <tr
                        key={`${displayRowNum}-${idx}`}
                        className={
                          !row.isValid
                            ? "bg-rose-50/60"
                            : row.isNewMaterial
                              ? "bg-indigo-50/30 hover:bg-indigo-50/50"
                              : "bg-white hover:bg-slate-50"
                        }
                      >
                        <td className="py-3 px-3 font-mono text-slate-500 font-semibold">
                          #{displayRowNum}
                        </td>

                        <td className="py-3 px-3">
                          <div className="space-y-1.5">
                            <input
                              type="text"
                              value={row.subAssemblyName || ""}
                              onChange={(e) =>
                                handleUpdateRowField(idx, "subAssemblyName", e.target.value)
                              }
                              placeholder="Cụm BTP (VD: Phụ kiện sồi)"
                              className="w-full px-2.5 py-1 text-xs font-semibold border border-slate-300 rounded-md bg-white text-slate-800"
                            />
                            <input
                              type="text"
                              value={row.componentDimensionSpec || row.componentPartName || ""}
                              onChange={(e) =>
                                handleUpdateRowField(idx, "componentDimensionSpec", e.target.value)
                              }
                              placeholder="Quy cách phôi (Dài x Bản x Dày)"
                              className="w-full px-2.5 py-1 text-xs font-mono border border-slate-200 rounded-md bg-slate-50 text-slate-600"
                            />
                          </div>
                        </td>

                        <td className="py-3 px-3">
                          <div className="space-y-1.5">
                            <input
                              type="text"
                              value={row.materialCode}
                              onChange={(e) =>
                                handleUpdateRowField(idx, "materialCode", e.target.value)
                              }
                              className={`w-full px-2.5 py-1 text-sm font-mono font-bold rounded-md border ${
                                row.isValid
                                  ? row.isNewMaterial
                                    ? "border-indigo-300 bg-white text-indigo-900"
                                    : "border-slate-300 bg-white text-slate-900"
                                  : "border-rose-400 bg-white text-rose-800"
                              }`}
                            />
                            <select
                              value={row.resolvedMaterialId ? row.materialCode.toUpperCase() : ""}
                              onChange={(e) => {
                                if (e.target.value) {
                                  handleUpdateRowField(idx, "materialCode", e.target.value);
                                }
                              }}
                              className="w-full px-2 py-1 text-xs bg-slate-50 border border-slate-200 rounded-md text-slate-600"
                            >
                              <option value="">-- Hoặc chọn vật tư sẵn có --</option>
                              {masterMaterials.map((m) => (
                                <option key={m.materialId} value={m.materialCode}>
                                  {m.materialCode} ({m.materialName})
                                </option>
                              ))}
                            </select>
                          </div>
                        </td>

                        <td className="py-3 px-3">
                          <input
                            type="text"
                            value={row.materialName}
                            onChange={(e) =>
                              handleUpdateRowField(idx, "materialName", e.target.value)
                            }
                            className="w-full px-2.5 py-1 text-sm font-medium border border-slate-300 rounded-md bg-white text-slate-800"
                          />
                        </td>

                        <td className="py-3 px-2.5">
                          <select
                            value={row.materialGroup || "HARDWARE"}
                            onChange={(e) =>
                              handleUpdateRowField(idx, "materialGroup", e.target.value)
                            }
                            className="w-full px-2 py-1 text-xs font-semibold border border-slate-300 rounded-md bg-white text-slate-700"
                          >
                            {MATERIAL_GROUP_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </td>

                        <td className="py-3 px-2.5">
                          <input
                            type="text"
                            list="wmms-bom-uom-options"
                            value={row.unitOfMeasure}
                            onChange={(e) =>
                              handleUpdateRowField(idx, "unitOfMeasure", e.target.value)
                            }
                            className="w-full px-2 py-1 text-xs font-semibold border border-slate-300 rounded-md bg-white text-slate-700 text-center"
                          />
                        </td>

                        <td className="py-3 px-3">
                          <input
                            type="number"
                            step="any"
                            value={row.netQtyPerUnit}
                            onChange={(e) =>
                              handleUpdateRowField(
                                idx,
                                "netQtyPerUnit",
                                parseFloat(e.target.value) || 0,
                              )
                            }
                            className={`w-full px-2.5 py-1 text-sm font-bold rounded-md border text-right ${
                              row.netQtyPerUnit > 0
                                ? "border-slate-300 bg-white text-slate-900"
                                : "border-rose-400 bg-white text-rose-700"
                            }`}
                          />
                          {row.rawPiecesPerUnit !== undefined && row.rawPiecesPerUnit !== null && (
                            <div className="text-[11px] text-slate-500 text-right mt-0.5">
                              (Tỷ lệ: {row.rawPiecesPerUnit})
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-3">
                          {!row.isValid ? (
                            <div className="space-y-0.5">
                              {row.errors.map((errText, i) => (
                                <div key={i} className="text-xs font-semibold text-rose-700">
                                  • {errText}
                                </div>
                              ))}
                            </div>
                          ) : row.isNewMaterial ? (
                            <div className="space-y-1.5">
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-xs font-bold">
                                + Vật tư mới (Master Data)
                              </span>
                              <div>
                                <button
                                  type="button"
                                  disabled={savingMasterRowIdx === idx}
                                  onClick={() => handleSaveSingleNewMaterialToMaster(idx)}
                                  className="px-2 py-0.5 text-[11px] font-semibold text-indigo-700 bg-white hover:bg-indigo-100 border border-indigo-300 rounded cursor-pointer disabled:opacity-50"
                                >
                                  {savingMasterRowIdx === idx
                                    ? "Đang lưu..."
                                    : "+ Lưu ngay vào Master Data"}
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="space-y-1">
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-bold">
                                ✓ Khớp danh mục
                              </span>
                              {row.availableStock !== undefined && (
                                <div className="text-xs text-slate-600 font-medium">
                                  Tồn khả dụng:{" "}
                                  <strong className="text-slate-900">
                                    {row.availableStock} {row.unitOfMeasure}
                                  </strong>
                                </div>
                              )}
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => handleRemoveRow(idx)}
                            className="px-2 py-1 text-rose-600 hover:bg-rose-50 rounded-md text-xs font-bold transition cursor-pointer"
                            title="Xóa dòng này"
                          >
                            ×
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
            <datalist id="wmms-bom-uom-options">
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

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-200 bg-[#F8FAFC] flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-600">
            {newMaterialsCount > 0 ? (
              <span>
                Hệ thống sẽ tự động thêm{" "}
                <strong className="text-indigo-700">{newMaterialsCount} vật tư mới</strong> vào danh mục Master Data (tồn kho ban đầu = 0) khi bạn xác nhận lưu BOM.
              </span>
            ) : (
              <span>Tất cả vật tư đã đối chiếu với danh mục Master Data.</span>
            )}
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-sm font-semibold rounded-lg transition cursor-pointer"
            >
              Đóng
            </button>
            <button
              type="button"
              onClick={handleConfirmStaging}
              disabled={!isReadyToConfirm || confirmMutation.isPending}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg shadow-xs transition disabled:opacity-50 cursor-pointer"
            >
              {confirmMutation.isPending
                ? "Đang lưu BOM..."
                : newMaterialsCount > 0
                  ? `Xác nhận & Lưu BOM + ${newMaterialsCount} VT mới`
                  : `Xác nhận & Lưu BOM (${validRows} dòng)`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
