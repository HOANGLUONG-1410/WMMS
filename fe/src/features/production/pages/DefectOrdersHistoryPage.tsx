import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { isAxiosError } from "axios";
import {
  dashboardApi,
  type ScrapReplenishmentHistoryItemDto,
  type ScrapReplenishmentPreviewDataDto,
} from "../../dashboard/api/dashboardApi";
import { productionApi } from "../api/productionApi";
import ScrapReconciliationTable from "../components/ScrapReconciliationTable";
import { useWmmsRealtime } from "../../notifications/hooks/useWmmsRealtime";
import { useSession } from "../../auth/store/SessionContext";
import { ROLES } from "../../../constants/roles";
import type {
  OrderItemScrapVarianceDto,
  ScrapVarianceReportDto,
} from "../../dashboard/types";
import type { BatchStepDefectDetailDto, ProductionBatchDto } from "../types";

const fmtDateTime = (v?: string | null) => {
  if (!v) return "—";
  const d = new Date(v);
  return Number.isNaN(d.getTime())
    ? v
    : d.toLocaleString("vi-VN", {
        hour: "2-digit",
        minute: "2-digit",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      });
};

export default function DefectOrdersHistoryPage() {
  const navigate = useNavigate();
  const { currentUser } = useSession();
  const activeRole = currentUser?.activeRole;
  const canOpenDashboard =
    activeRole === ROLES.OWNER || activeRole === ROLES.LEADER;

  const [report, setReport] = useState<ScrapVarianceReportDto | null>(null);
  const [searchKeyword, setSearchKeyword] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Modal xem lại các Đơn Đối chiếu Hao hụt & Cấp bù Phế phẩm đã duyệt + các lô lỗi 3% (Rework)
  const [viewingItem, setViewingItem] =
    useState<OrderItemScrapVarianceDto | null>(null);
  const [isLoadingHistoryDetail, setIsLoadingHistoryDetail] = useState(false);
  const [approvedRounds, setApprovedRounds] = useState<
    Array<{
      roundNumber: number;
      batchCode: string;
      qty: number;
      batchStatus: string;
      createdAt?: string;
      purchaseRequestCode?: string | null;
      hasSavedSnapshot?: boolean;
      preview: ScrapReplenishmentPreviewDataDto | null;
    }>
  >([]);
  const [expandedRoundNumbers, setExpandedRoundNumbers] = useState<number[]>([]);
  const [expandedDefectKeys, setExpandedDefectKeys] = useState<string[]>([]);
  const [recordedDefects, setRecordedDefects] = useState<
    Array<BatchStepDefectDetailDto & { stageName?: string; batchCode?: string }>
  >([]);
  const [pendingPreview, setPendingPreview] =
    useState<ScrapReplenishmentPreviewDataDto | null>(null);

  const toggleRoundDetail = (roundNumber: number) => {
    setExpandedRoundNumbers((prev) =>
      prev.includes(roundNumber)
        ? prev.filter((n) => n !== roundNumber)
        : [...prev, roundNumber],
    );
  };

  const toggleDefectDetail = (defectKey: string) => {
    setExpandedDefectKeys((prev) =>
      prev.includes(defectKey)
        ? prev.filter((k) => k !== defectKey)
        : [...prev, defectKey],
    );
  };

  const handleOpenHistoryDetail = (item: OrderItemScrapVarianceDto) => {
    setViewingItem(item);
    setApprovedRounds([]);
    setExpandedRoundNumbers([]);
    setExpandedDefectKeys([]);
    setRecordedDefects([]);
    setPendingPreview(null);
    setIsLoadingHistoryDetail(true);

    const buildPreviewFromHistory = (
      h: ScrapReplenishmentHistoryItemDto,
    ): ScrapReplenishmentPreviewDataDto => ({
      orderItemId: item.orderItemId,
      poNumber: item.poNumber,
      productSku: item.productCode,
      productName: item.productName,
      scrapRatePercent: h.scrapRatePercent,
      scrappedQty: h.scrappedQty,
      isFullyCoveredByStock: h.isFullyCoveredByStock,
      isCoveredByInitialScrapAllowance: h.isCoveredByInitialScrapAllowance,
      totalCoveredByInitialScrap: h.totalCoveredByInitialScrap,
      totalAllocatedFromStock: h.totalAllocatedFromStock,
      totalShortageQty: h.totalShortageQty,
      recommendation: "",
      materialRequirements: h.allocations || [],
    });

    Promise.all([
      productionApi
        .getBatchesByOrderItem(item.orderItemId)
        .then((res) => (Array.isArray(res) ? res : []))
        .catch(() => [] as ProductionBatchDto[]),
      dashboardApi
        .getScrapReplenishmentHistory(item.orderItemId)
        .then((res) => (Array.isArray(res?.data) ? res.data : []))
        .catch(() => [] as ScrapReplenishmentHistoryItemDto[]),
    ])
      .then(async ([list, historyItems]) => {
        const repBatches = list.filter((b) => b.batchType === "REPLENISH_LOT");

        // Gom toàn bộ chi tiết lỗi Kiểm tra SP đã ghi nhận trên các công đoạn (cả Rework và Scrap)
        const allDefects: Array<
          BatchStepDefectDetailDto & { stageName?: string; batchCode?: string }
        > = [];
        for (const b of list) {
          for (const st of b.steps || []) {
            for (const dl of st.defectDetails || []) {
              allDefects.push({
                ...dl,
                stageName: st.stageName,
                batchCode: b.batchCode,
              });
            }
          }
        }
        allDefects.sort(
          (a, b) =>
            new Date(b.inspectedAt).getTime() - new Date(a.inspectedAt).getTime(),
        );
        setRecordedDefects(allDefects);

        const getInitialQty = (b: ProductionBatchDto) => {
          const t = b.steps?.[0]?.targetQty;
          return t && t > b.batchQty ? t : b.batchQty;
        };

        // Nhận diện đúng lô REPLENISH_LOT gốc của từng đợt duyệt:
        // ParentBatchId trỏ về Lô chính (KHÔNG phải một REPLENISH_LOT khác)
        const repBatchIds = new Set(repBatches.map((b) => b.batchId));
        const rootReps = repBatches
          .filter((b) => !b.parentBatchId || !repBatchIds.has(b.parentBatchId))
          .sort((a, b) => a.batchId - b.batchId);

        const batchByCode = new Map(rootReps.map((b) => [b.batchCode, b]));
        const totalRounds = Math.max(rootReps.length, historyItems.length);

        let cumulativePriorQty = 0;
        const enriched = await Promise.all(
          Array.from({ length: totalRounds }, async (_, idx) => {
            const hist = idx < historyItems.length ? historyItems[idx] : undefined;
            const root =
              (hist?.batchCode ? batchByCode.get(hist.batchCode) : undefined) ??
              (idx < rootReps.length ? rootReps[idx] : undefined);

            const childOvrQty = root
              ? repBatches
                  .filter((c) => c.parentBatchId === root.batchId)
                  .reduce((sum, c) => sum + getInitialQty(c), 0)
              : 0;
            const roundQty = root
              ? getInitialQty(root) + childOvrQty
              : hist?.scrappedQty || 0;
            const priorQty = cumulativePriorQty;
            cumulativePriorQty += roundQty;

            const baseInfo = {
              roundNumber: hist?.roundNumber ?? idx + 1,
              batchCode: root?.batchCode || hist?.batchCode || `Đợt #${idx + 1}`,
              qty: roundQty,
              batchStatus: root?.batchStatus || "DONE",
              createdAt: root?.createdAt || hist?.approvedAt,
              purchaseRequestCode: hist?.purchaseRequestCode ?? null,
            };

            if (hist?.hasSavedSnapshot && hist.allocations && hist.allocations.length > 0) {
              return {
                ...baseInfo,
                hasSavedSnapshot: true,
                preview: buildPreviewFromHistory(hist),
              };
            }

            try {
              const prevRes = await dashboardApi.getScrapReplenishmentPreview(
                item.orderItemId,
                roundQty,
                priorQty,
              );
              return {
                ...baseInfo,
                hasSavedSnapshot: false,
                preview: prevRes?.data ?? null,
              };
            } catch {
              return {
                ...baseInfo,
                hasSavedSnapshot: false,
                preview: null,
              };
            }
          }),
        );
        setApprovedRounds(enriched);

        // Nếu còn đợt phế phẩm đang chờ duyệt -> tải kèm đơn đối chiếu hiện tại
        const remaining = item.remainingToReplenishQty ?? 0;
        if (remaining > 0) {
          try {
            const pendRes = await dashboardApi.getScrapReplenishmentPreview(
              item.orderItemId,
              remaining,
            );
            setPendingPreview(pendRes?.data ?? null);
          } catch {
            setPendingPreview(null);
          }
        }
      })
      .catch(() => {
        setApprovedRounds([]);
      })
      .finally(() => setIsLoadingHistoryDetail(false));
  };

  const loadData = useCallback(async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const data = await dashboardApi.getScrapVariance();
      setReport(data);
    } catch (err) {
      let msg = "Không thể tải lịch sử đơn sản phẩm lỗi.";
      if (isAxiosError(err)) {
        msg = err.response?.data?.message || err.message || msg;
      }
      setErrorMsg(msg);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Đồng bộ real-time qua SignalR khi Kiểm tra SP ghi nhận lỗi 3% (Rework), phế phẩm hỏng hẳn (Scrap) hoặc duyệt lô bù
  useWmmsRealtime(["QC_", "SCRAP_", "PRODUCTION"], () => {
    void loadData();
  });

  const items = report?.items || [];
  const itemsWithAnyDefect = items.filter(
    (x) => x.totalReworkQty > 0 || x.totalScrappedQty > 0 || x.totalDefectQty > 0,
  );
  const totalReworkUnits = items.reduce(
    (sum, x) => sum + (x.totalReworkQty || 0),
    0,
  );
  const totalScrappedUnits = items.reduce(
    (sum, x) => sum + (x.totalScrappedQty || 0),
    0,
  );

  const normalizedKeyword = searchKeyword.trim().toLowerCase();
  const filteredItems = items
    .filter((x) => {
      if (!(x.totalReworkQty > 0 || x.totalScrappedQty > 0 || x.totalDefectQty > 0)) {
        return false;
      }

      if (!normalizedKeyword) return true;
      return (
        (x.poNumber || "").toLowerCase().includes(normalizedKeyword) ||
        (x.productCode || "").toLowerCase().includes(normalizedKeyword) ||
        (x.productName || "").toLowerCase().includes(normalizedKeyword)
      );
    })
    .sort((a, b) => {
      // Ưu tiên dòng có phế phẩm hỏng hẳn & lỗi sửa lại lên đầu
      const aScore = (a.totalScrappedQty > 0 ? 2 : 0) + (a.totalReworkQty > 0 ? 1 : 0);
      const bScore = (b.totalScrappedQty > 0 ? 2 : 0) + (b.totalReworkQty > 0 ? 1 : 0);
      if (aScore !== bScore) return bScore - aScore;
      return b.orderItemId - a.orderItemId;
    });

  const renderHandlingStatus = (item: OrderItemScrapVarianceDto) => {
    const remaining = item.remainingToReplenishQty ?? 0;
    const replenished = item.totalReplenishedQty ?? 0;

    if (remaining > 0) {
      if (item.hasSubmittedReplenishRequest) {
        return (
          <span className="inline-flex px-2.5 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-800 border border-amber-200">
            Chờ Chủ xưởng duyệt bù ({remaining} SP)
          </span>
        );
      }
      return (
        <span className="inline-flex px-2.5 py-1 rounded-full text-xs font-bold bg-rose-50 text-rose-700 border border-rose-200">
          Chờ QC gửi đơn đối chiếu ({remaining} SP)
        </span>
      );
    }

    if (replenished > 0) {
      return (
        <span className="inline-flex px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
          Đã phát hành lô bù ({replenished} SP)
        </span>
      );
    }

    if (item.totalReworkQty > 0) {
      return (
        <span className="inline-flex px-2.5 py-1 rounded-full text-xs font-bold bg-blue-50 text-blue-700 border border-blue-200">
          Tách nhánh sửa lại ({item.totalReworkQty} SP)
        </span>
      );
    }

    return (
      <span className="inline-flex px-2.5 py-1 rounded-full text-xs font-bold bg-slate-100 text-slate-600 border border-slate-200">
        Không phát sinh lỗi
      </span>
    );
  };

  return (
    <div className="max-w-[1400px] mx-auto space-y-6">
      {/* Header */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl md:text-2xl font-extrabold text-slate-900 tracking-tight">
            Lịch sử đơn sản phẩm lỗi
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Theo dõi toàn bộ lịch sử đơn hàng phát sinh sản phẩm lỗi làm lại (lỗi 3% Rework) và phế phẩm hỏng hẳn không phục hồi (Scrap).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {canOpenDashboard && (
            <button
              type="button"
              onClick={() => navigate("/dashboard")}
              className="px-3.5 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-bold rounded-lg transition cursor-pointer"
            >
              ← Bảng điều hành
            </button>
          )}
          <button
            type="button"
            onClick={loadData}
            disabled={isLoading}
            className="px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-lg transition cursor-pointer disabled:opacity-50"
          >
            {isLoading ? "Đang tải..." : "Làm mới dữ liệu"}
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="px-4 py-3 rounded-xl border bg-rose-50 border-rose-200 text-rose-700 text-sm font-medium flex items-center justify-between">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="font-bold text-base ml-3 cursor-pointer"
          >
            ×
          </button>
        </div>
      )}

      {/* 3 KPI Cards (đã bỏ khung tỷ lệ hao hụt BOM trung bình) */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
        <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-xs">
          <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Dòng hàng phát sinh lỗi
          </span>
          <div className="text-2xl font-extrabold text-rose-600 mt-2">
            {isLoading ? "—" : itemsWithAnyDefect.length}
          </div>
          <span className="text-xs text-slate-500 mt-1 block">
            Trên tổng {report?.totalAnalyzedOrderItems ?? 0} mục đang sản xuất
          </span>
        </div>

        <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-xs">
          <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Tổng lỗi làm lại (3% Rework)
          </span>
          <div className="text-2xl font-extrabold text-amber-700 mt-2">
            {isLoading ? "—" : totalReworkUnits}{" "}
            <span className="text-sm font-semibold text-slate-400">SP</span>
          </div>
          <span className="text-xs text-slate-500 mt-1 block">
            Tách thẻ nhánh phụ sửa chữa tại xưởng
          </span>
        </div>

        <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-xs">
          <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Tổng phế phẩm hỏng hẳn (Scrap)
          </span>
          <div className="text-2xl font-extrabold text-rose-700 mt-2">
            {isLoading ? "—" : totalScrappedUnits}{" "}
            <span className="text-sm font-semibold text-slate-400">SP</span>
          </div>
          <span className="text-xs text-slate-500 mt-1 block">
            Phôi hủy không phục hồi từ Kiểm tra SP
          </span>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-extrabold text-slate-900">
            Danh sách lịch sử sản phẩm lỗi
          </h2>

          <input
            type="text"
            value={searchKeyword}
            onChange={(e) => setSearchKeyword(e.target.value)}
            placeholder="Tìm mã PO, SKU hoặc tên sản phẩm..."
            className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg w-64 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                <th className="py-3 px-4">Mã PO</th>
                <th className="py-3 px-4">Mã SKU &amp; Sản phẩm</th>
                <th className="py-3 px-4">SL đặt / Đạt</th>
                <th className="py-3 px-4">Làm lại (3% Rework)</th>
                <th className="py-3 px-4">Phế phẩm hỏng hẳn (Scrap)</th>
                <th className="py-3 px-4 min-w-[300px]">Đánh giá</th>
                <th className="py-3 px-4 text-right">Trạng thái xử lý</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {isLoading ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-slate-500">
                    Đang tải lịch sử đơn sản phẩm lỗi...
                  </td>
                </tr>
              ) : filteredItems.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-slate-500">
                    Không có đơn sản phẩm lỗi nào khớp điều kiện tìm kiếm.
                  </td>
                </tr>
              ) : (
                filteredItems.map((item) => (
                  <tr key={item.orderItemId} className="hover:bg-slate-50/80">
                    <td className="py-3.5 px-4 font-mono font-bold text-slate-900">
                      {item.poNumber}
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="font-mono text-xs font-bold text-slate-800">
                        {item.productCode}
                      </div>
                      <div className="text-xs text-slate-600">
                        {item.productName}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      {item.orderedQty} /{" "}
                      <strong className="text-emerald-700">
                        {item.totalGoodCompletedQty}
                      </strong>
                    </td>
                    <td className="py-3.5 px-4 font-bold text-amber-700 whitespace-nowrap">
                      {item.totalReworkQty} SP
                    </td>
                    <td className="py-3.5 px-4 font-bold text-rose-600 whitespace-nowrap">
                      {item.totalScrappedQty} SP
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="flex flex-wrap gap-1 mb-1.5">
                        {item.totalReworkQty > 0 && (
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                            Lỗi 3% (Rework)
                          </span>
                        )}
                        {item.totalScrappedQty > 0 && (
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                            Hỏng hẳn (Scrap)
                          </span>
                        )}
                      </div>
                      <div
                        className={`px-3 py-1.5 rounded-lg text-xs font-medium leading-relaxed border ${
                          item.totalScrappedQty > 0 ||
                          item.isExceedingPlannedScrap
                            ? "bg-rose-50/80 text-rose-800 border-rose-200"
                            : "bg-amber-50/80 text-amber-900 border-amber-200"
                        }`}
                      >
                        {item.varianceEvaluation || "Ổn định"}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex flex-col items-end gap-1.5">
                        {renderHandlingStatus(item)}
                        {((item.totalReplenishedQty ?? 0) > 0 ||
                          item.totalScrappedQty > 0 ||
                          item.totalReworkQty > 0) && (
                          <button
                            type="button"
                            onClick={() => handleOpenHistoryDetail(item)}
                            className="px-2.5 py-1 text-[11px] font-bold bg-white hover:bg-blue-50 text-blue-700 border border-blue-200 rounded-md transition cursor-pointer"
                          >
                            Xem đơn đối chiếu
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal xem lại Đơn Đối chiếu Hao hụt & Cấp bù Phế phẩm đã lưu theo từng đợt duyệt + Lô sửa lại 3% */}
      {viewingItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-4xl w-full max-h-[90vh] flex flex-col p-6 shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3 shrink-0">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Lịch sử Đơn Đối chiếu Hao hụt &amp; Xử lý Lỗi •{" "}
                  <span className="font-mono text-blue-700">
                    {viewingItem.productCode}
                  </span>
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Mã PO: <strong className="font-mono">{viewingItem.poNumber}</strong> •{" "}
                  {viewingItem.productName} • Làm lại 3%:{" "}
                  <strong className="text-amber-700">{viewingItem.totalReworkQty} SP</strong> •
                  Hỏng hẳn:{" "}
                  <strong className="text-rose-600">{viewingItem.totalScrappedQty} SP</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setViewingItem(null)}
                className="text-slate-400 hover:text-slate-600 text-lg font-bold cursor-pointer"
              >
                ×
              </button>
            </div>

            <div className="space-y-4 mt-4 overflow-y-auto pr-1 flex-1 min-h-0">
              {isLoadingHistoryDetail ? (
                <div className="p-6 text-center text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-xl">
                  Đang tải dữ liệu đơn đối chiếu đã lưu...
                </div>
              ) : (
                <>
                  {/* 1. Lịch sử thẻ hỏng hẳn / cấp bù (REPLENISH_LOT) kèm nút Hiển thị chi tiết mở đơn đối chiếu như Ảnh 2 */}
                  {approvedRounds.length > 0 && (
                    <div className="space-y-2.5">
                      <div className="text-xs font-extrabold uppercase tracking-wider text-emerald-800">
                        Lịch sử thẻ hỏng hẳn / cấp bù (Scrap Replenish — {approvedRounds.length} thẻ)
                      </div>
                      <div className="border border-emerald-200 rounded-xl overflow-hidden">
                        <table className="w-full text-left text-xs">
                          <thead className="bg-emerald-50/70 text-emerald-900 uppercase text-[11px] font-bold border-b border-emerald-200">
                            <tr>
                              <th className="py-2 px-3">Mã thẻ lô bù</th>
                              <th className="py-2 px-3 text-right">SL hỏng bù</th>
                              <th className="py-2 px-3 text-right">Thời điểm tạo</th>
                              <th className="py-2 px-3 text-right">Chi tiết</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-emerald-100">
                            {approvedRounds.map((round) => {
                              const isExpanded = expandedRoundNumbers.includes(
                                round.roundNumber,
                              );
                              return (
                                <tr
                                  key={`row-${round.roundNumber}-${round.batchCode}`}
                                  className="hover:bg-emerald-50/30"
                                >
                                  <td className="py-2.5 px-3">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                                        Đợt {round.roundNumber}
                                      </span>
                                      <span className="font-mono font-bold text-blue-700">
                                        {round.batchCode}
                                      </span>
                                      {round.purchaseRequestCode && (
                                        <span className="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 text-[10px] font-mono font-semibold">
                                          PR: {round.purchaseRequestCode}
                                        </span>
                                      )}
                                    </div>
                                  </td>
                                  <td className="py-2.5 px-3 text-right font-bold text-rose-600 whitespace-nowrap">
                                    {round.qty} SP
                                  </td>
                                  <td className="py-2.5 px-3 text-right text-slate-500 font-mono whitespace-nowrap">
                                    {fmtDateTime(round.createdAt)}
                                  </td>
                                  <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                    <button
                                      type="button"
                                      onClick={() => toggleRoundDetail(round.roundNumber)}
                                      className={`px-2.5 py-1 rounded-md text-[11px] font-bold border transition cursor-pointer ${
                                        isExpanded
                                          ? "bg-emerald-700 text-white border-emerald-700 hover:bg-emerald-800"
                                          : "bg-white text-emerald-700 border-emerald-300 hover:bg-emerald-50"
                                      }`}
                                    >
                                      {isExpanded ? "Ẩn chi tiết ▲" : "Hiển thị chi tiết ▼"}
                                    </button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>

                      {/* Các thẻ đơn đối chiếu chi tiết được mở khi bấm "Hiển thị chi tiết" */}
                      {approvedRounds
                        .filter((round) =>
                          expandedRoundNumbers.includes(round.roundNumber),
                        )
                        .map((round) => (
                          <div
                            key={`detail-${round.roundNumber}-${round.batchCode}`}
                            className="border border-emerald-200 rounded-xl p-4 space-y-3 bg-emerald-50/20"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold">
                                  Đợt {round.roundNumber} • Đã duyệt
                                </span>
                                <span className="font-mono font-bold text-blue-700">
                                  {round.batchCode}
                                </span>
                                <span className="text-slate-500">
                                  ({fmtDateTime(round.createdAt)})
                                </span>
                              </div>
                              <span className="px-2.5 py-0.5 rounded-full bg-rose-50 border border-rose-200 text-rose-700 font-bold">
                                Phế phẩm bù: {round.qty} SP
                              </span>
                            </div>
                            {round.preview ? (
                              <ScrapReconciliationTable preview={round.preview} />
                            ) : (
                              <div className="text-xs text-slate-500 bg-white border border-slate-200 rounded-lg p-3">
                                Không có dữ liệu bảng đối chiếu vật tư cho đợt cấp bù này.
                              </div>
                            )}
                          </div>
                        ))}
                    </div>
                  )}

                  {/* 2. Đợt phế phẩm hiện tại đang chờ gửi / chờ duyệt (nếu có) */}
                  {(viewingItem.remainingToReplenishQty ?? 0) > 0 && pendingPreview && (
                    <div className="space-y-3">
                      <div className="text-xs font-extrabold uppercase tracking-wider text-amber-800">
                        Đơn đối chiếu đang chờ duyệt ({viewingItem.remainingToReplenishQty} SP)
                      </div>
                      <div className="border border-amber-200 rounded-xl p-4 bg-amber-50/20">
                        <ScrapReconciliationTable preview={pendingPreview} />
                      </div>
                    </div>
                  )}

                  {/* 3. Danh sách chi tiết lỗi Kiểm tra SP đã ghi nhận (mặc định thu gọn từng lỗi, bấm Hiển thị chi tiết để xem tránh tràn dữ liệu) */}
                  {recordedDefects.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-xs font-extrabold uppercase tracking-wider text-rose-800">
                        Chi tiết lỗi Kiểm tra SP đã ghi nhận ({recordedDefects.length} lỗi)
                      </div>
                      <div className="p-3 rounded-xl bg-rose-50/70 border border-rose-200 max-h-72 overflow-y-auto overscroll-contain pr-1.5 space-y-2">
                        {recordedDefects.map((dl, idx) => {
                          const defectKey = `${dl.defectLogId}-${idx}`;
                          const isExpanded = expandedDefectKeys.includes(defectKey);
                          return (
                            <div
                              key={defectKey}
                              className="bg-white px-3.5 py-2.5 rounded-lg border border-rose-200 text-slate-800 space-y-1.5 min-w-0 overflow-hidden"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                                <div className="text-xs font-extrabold text-slate-900 break-words [overflow-wrap:anywhere] min-w-0">
                                  Lỗi {String(idx + 1).padStart(2, "0")} – {dl.defectName}
                                </div>
                                <div className="flex flex-wrap items-center gap-2 text-[11px] shrink-0">
                                  <span
                                    className={`px-2 py-0.5 rounded font-bold ${
                                      dl.disposition === "SCRAP_REPLENISH"
                                        ? "bg-rose-100 text-rose-700"
                                        : "bg-amber-100 text-amber-800"
                                    }`}
                                  >
                                    {dl.disposition === "SCRAP_REPLENISH"
                                      ? "Hỏng hẳn / Cấp bù"
                                      : "Tách sửa lại Rework"}
                                  </span>
                                  <span className="font-mono text-slate-500">
                                    Kiểm tra: {fmtDateTime(dl.inspectedAt)}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => toggleDefectDetail(defectKey)}
                                    className={`px-2 py-0.5 rounded-md text-[11px] font-bold border transition cursor-pointer ${
                                      isExpanded
                                        ? "bg-rose-700 text-white border-rose-700 hover:bg-rose-800"
                                        : "bg-white text-rose-700 border-rose-300 hover:bg-rose-50"
                                    }`}
                                  >
                                    {isExpanded ? "Ẩn chi tiết ▲" : "Hiển thị chi tiết ▼"}
                                  </button>
                                </div>
                              </div>
                              {isExpanded && (
                                <div className="pt-1.5 border-t border-rose-100 text-xs text-slate-600 space-y-0.5 leading-relaxed break-words [overflow-wrap:anywhere]">
                                  <div>
                                    Số lượng sản phẩm:{" "}
                                    <strong className="text-slate-900">{dl.defectQty}</strong>
                                  </div>
                                  {dl.handlingMethod && (
                                    <div>
                                      Phương án xử lý:{" "}
                                      <span className="text-slate-800 font-medium">
                                        {dl.handlingMethod}
                                      </span>
                                    </div>
                                  )}
                                  {dl.defectLocation && (
                                    <div>
                                      Vị trí lỗi:{" "}
                                      <span className="text-slate-800 font-medium">
                                        {dl.defectLocation}
                                      </span>
                                    </div>
                                  )}
                                  {dl.stageName && (
                                    <div className="text-[11px] text-slate-500">
                                      Công đoạn: <strong className="text-slate-700">{dl.stageName}</strong>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {approvedRounds.length === 0 &&
                    recordedDefects.length === 0 &&
                    !pendingPreview && (
                      <div className="p-4 text-center text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-xl">
                        Chưa có đơn đối chiếu nào được lưu cho dòng sản phẩm này.
                      </div>
                    )}
                </>
              )}
            </div>

            <div className="flex items-center justify-end pt-3 mt-3 border-t border-slate-200 shrink-0">
              <button
                type="button"
                onClick={() => setViewingItem(null)}
                className="px-5 py-2 bg-slate-800 hover:bg-slate-900 text-white font-bold rounded-lg text-xs cursor-pointer"
              >
                Đóng
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
