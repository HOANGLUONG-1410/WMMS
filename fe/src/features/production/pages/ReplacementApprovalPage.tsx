import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { isAxiosError } from "axios";
import {
  dashboardApi,
  type ScrapReplenishmentHistoryItemDto,
  type ScrapReplenishmentPreviewDataDto,
} from "../../dashboard/api/dashboardApi";
import { productionApi } from "../api/productionApi";
import { useWmmsRealtime } from "../../notifications/hooks/useWmmsRealtime";
import { formatDotNumber } from "../../../lib/numberFormat";
import type {
  OrderItemScrapVarianceDto,
  ScrapVarianceReportDto,
} from "../../dashboard/types";

const fmtQty = (v?: number | null) => formatDotNumber(v, 4);

/** Bảng tóm tắt ngắn gọn dành cho Chủ xưởng: chỉ hiển thị cần bù bao nhiêu & thiếu bao nhiêu (không hiện công thức từng bước). */
function OwnerScrapSummaryCard({
  preview,
}: {
  preview: ScrapReplenishmentPreviewDataDto;
}) {
  const details = preview.materialRequirements || [];
  const totalShortage = Number(preview.totalShortageQty || 0);
  const totalAlloc = Number(preview.totalAllocatedFromStock || 0);

  return (
    <div className="space-y-3">
      <div
        className={`p-3 rounded-xl border text-xs ${
          preview.isCoveredByInitialScrapAllowance
            ? "bg-emerald-50 border-emerald-200 text-emerald-900"
            : preview.isFullyCoveredByStock
              ? "bg-blue-50 border-blue-200 text-blue-900"
              : "bg-amber-50 border-amber-200 text-amber-950"
        }`}
      >
        <div className="font-extrabold">
          {preview.isCoveredByInitialScrapAllowance
            ? "✓ ĐỦ TỪ ĐỊNH MỨC HAO HỤT BAN ĐẦU — Không cần nhập thêm vật tư"
            : preview.isFullyCoveredByStock
              ? `✓ KHO ĐỦ VẬT TƯ BÙ — Lấy thêm từ kho: ${fmtQty(totalAlloc)} đơn vị (Thiếu: 0)`
              : `⚠ THIẾU ${fmtQty(totalShortage)} ĐƠN VỊ VẬT TƯ — Cần lập Phiếu mua hàng (PR)`}
        </div>
      </div>

      {details.length > 0 && (
        <div className="border border-slate-200 rounded-xl overflow-hidden">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase text-slate-500">
                <th className="py-2 px-3">Vật tư</th>
                <th className="py-2 px-3 text-right">Cần bù thêm</th>
                <th className="py-2 px-3 text-right">Lấy kho / Bù hao hụt</th>
                <th className="py-2 px-3 text-right">Thiếu cần mua</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {details.map((d) => {
                const needAdd = Number(d.netAdditionalRequiredQty ?? 0);
                const fromStock = Number(d.allocatedFromStockQty ?? 0);
                const fromInitial = Number(d.coveredByInitialScrapQty ?? 0);
                const shortage = Number(d.shortageQty ?? 0);
                return (
                  <tr key={d.materialId} className="hover:bg-slate-50/70">
                    <td className="py-2 px-3">
                      <div className="font-bold text-slate-900">
                        {d.materialName}
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono">
                        {d.materialCode} • {d.unitOfMeasure}
                      </div>
                    </td>
                    <td className="py-2 px-3 text-right font-bold text-slate-900">
                      {needAdd > 0 ? (
                        <>
                          {fmtQty(needAdd)} {d.unitOfMeasure}
                        </>
                      ) : (
                        <span className="text-emerald-700 font-semibold">
                          0 (Đủ hao hụt)
                        </span>
                      )}
                    </td>
                    <td className="py-2 px-3 text-right text-slate-700">
                      {fromInitial > 0 || fromStock > 0 ? (
                        <div className="flex flex-col items-end gap-0.5">
                          {fromInitial > 0 && (
                            <span className="text-emerald-700 font-semibold">
                              Hao hụt: {fmtQty(fromInitial)}
                            </span>
                          )}
                          {fromStock > 0 && (
                            <span className="font-semibold text-blue-700">
                              Kho: {fmtQty(fromStock)}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-400">0</span>
                      )}
                    </td>
                    <td className="py-2 px-3 text-right font-extrabold">
                      {shortage > 0 ? (
                        <span className="text-rose-600">
                          {fmtQty(shortage)} {d.unitOfMeasure}
                        </span>
                      ) : (
                        <span className="text-emerald-600">0</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function ReplacementApprovalPage() {
  const navigate = useNavigate();

  const [report, setReport] = useState<ScrapVarianceReportDto | null>(null);
  const [onlyScrapped, setOnlyScrapped] = useState(false);
  const [searchKeyword, setSearchKeyword] = useState("");
  const [lastApprovedOrderItemId, setLastApprovedOrderItemId] = useState<number | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [banner, setBanner] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  // Modal phê duyệt phát hành lô bù
  const [selectedItem, setSelectedItem] =
    useState<OrderItemScrapVarianceDto | null>(null);
  const [replenishQty, setReplenishQty] = useState<number>(1);
  const [reason, setReason] = useState<string>("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [scrapPreview, setScrapPreview] =
    useState<ScrapReplenishmentPreviewDataDto | null>(null);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);

  // Modal xem chi tiết các dòng Đã duyệt (tách riêng từng đợt sản xuất bù, không cộng dồn)
  const [viewingItem, setViewingItem] =
    useState<OrderItemScrapVarianceDto | null>(null);
  const [viewingRounds, setViewingRounds] = useState<
    Array<{
      roundNumber: number;
      batchCode: string;
      qty: number;
      createdAt?: string;
      approvalNote?: string | null;
      purchaseRequestCode?: string | null;
      hasSavedSnapshot?: boolean;
      preview: ScrapReplenishmentPreviewDataDto | null;
    }>
  >([]);
  const [expandedRoundNumbers, setExpandedRoundNumbers] = useState<number[]>([]);
  const [isLoadingViewDetails, setIsLoadingViewDetails] = useState(false);

  const toggleRoundReconciliation = (roundNumber: number) => {
    setExpandedRoundNumbers((prev) =>
      prev.includes(roundNumber)
        ? prev.filter((n) => n !== roundNumber)
        : [...prev, roundNumber],
    );
  };

  const toggleAllRoundsReconciliation = () => {
    if (expandedRoundNumbers.length >= viewingRounds.length && viewingRounds.length > 0) {
      setExpandedRoundNumbers([]);
    } else {
      setExpandedRoundNumbers(viewingRounds.map((r) => r.roundNumber));
    }
  };

  const handleOpenViewModal = (item: OrderItemScrapVarianceDto) => {
    setViewingItem(item);
    setViewingRounds([]);
    setExpandedRoundNumbers([]);
    setIsLoadingViewDetails(true);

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
      dashboardApi
        .getScrapReplenishmentHistory(item.orderItemId)
        .then((res) => (Array.isArray(res?.data) ? res.data : []))
        .catch(() => [] as ScrapReplenishmentHistoryItemDto[]),
      productionApi
        .getBatchesByOrderItem(item.orderItemId)
        .then((list) => (Array.isArray(list) ? list : []))
        .catch(() => []),
    ])
      .then(async ([historyItems, allBatches]) => {
        if (historyItems.length > 0) {
          let cumulativePriorQty = 0;
          const enriched = await Promise.all(
            historyItems.map(async (h) => {
              const priorQty = cumulativePriorQty;
              cumulativePriorQty += h.scrappedQty || 0;
              if (h.hasSavedSnapshot && h.allocations && h.allocations.length > 0) {
                return {
                  roundNumber: h.roundNumber,
                  batchCode: h.batchCode || `Đợt #${h.roundNumber}`,
                  qty: h.scrappedQty,
                  createdAt: h.approvedAt,
                  approvalNote: h.approvalNote,
                  purchaseRequestCode: h.purchaseRequestCode,
                  hasSavedSnapshot: true,
                  preview: buildPreviewFromHistory(h),
                };
              }
              try {
                const prevRes = await dashboardApi.getScrapReplenishmentPreview(
                  item.orderItemId,
                  h.scrappedQty,
                  priorQty,
                );
                return {
                  roundNumber: h.roundNumber,
                  batchCode: h.batchCode || `Đợt #${h.roundNumber}`,
                  qty: h.scrappedQty,
                  createdAt: h.approvedAt,
                  approvalNote: h.approvalNote,
                  purchaseRequestCode: h.purchaseRequestCode,
                  hasSavedSnapshot: false,
                  preview: prevRes?.data ?? null,
                };
              } catch {
                return {
                  roundNumber: h.roundNumber,
                  batchCode: h.batchCode || `Đợt #${h.roundNumber}`,
                  qty: h.scrappedQty,
                  createdAt: h.approvedAt,
                  approvalNote: h.approvalNote,
                  purchaseRequestCode: h.purchaseRequestCode,
                  hasSavedSnapshot: false,
                  preview: null,
                };
              }
            }),
          );
          setViewingRounds(enriched);
          return;
        }

        // Fallback cho dữ liệu cũ chưa có bản ghi history: nhận diện đúng lô REPLENISH_LOT gốc
        // (ParentBatchId trỏ về Lô chính, KHÔNG phải một REPLENISH_LOT khác)
        const repBatches = allBatches.filter(
          (b) => b.batchType === "REPLENISH_LOT",
        );
        const repBatchIds = new Set(repBatches.map((b) => b.batchId));

        const getInitialQty = (b: (typeof repBatches)[number]) => {
          const t = b.steps?.[0]?.targetQty;
          return t && t > b.batchQty ? t : b.batchQty;
        };

        const rootReps = repBatches
          .filter((b) => !b.parentBatchId || !repBatchIds.has(b.parentBatchId))
          .sort((a, b) => a.batchId - b.batchId);

        let cumulativePriorQty = 0;
        const roundsBase = rootReps.map((root, idx) => {
          const childOvrQty = repBatches
            .filter((c) => c.parentBatchId === root.batchId)
            .reduce((sum, c) => sum + getInitialQty(c), 0);
          const roundQty = getInitialQty(root) + childOvrQty;
          const priorQty = cumulativePriorQty;
          cumulativePriorQty += roundQty;
          return {
            roundNumber: idx + 1,
            batchCode: root.batchCode,
            qty: roundQty,
            priorQty,
            createdAt: root.createdAt,
          };
        });

        const enriched = await Promise.all(
          roundsBase.map(async (r) => {
            try {
              const prevRes = await dashboardApi.getScrapReplenishmentPreview(
                item.orderItemId,
                r.qty,
                r.priorQty,
              );
              return {
                ...r,
                hasSavedSnapshot: false,
                preview: prevRes?.data ?? null,
              };
            } catch {
              return { ...r, hasSavedSnapshot: false, preview: null };
            }
          }),
        );
        setViewingRounds(enriched);
      })
      .catch(() => setViewingRounds([]))
      .finally(() => setIsLoadingViewDetails(false));
  };

  const loadData = useCallback(async () => {
    setIsLoading(true);
    try {
      const data = await dashboardApi.getScrapVariance();
      setReport(data);
    } catch (err) {
      let msg = "Không thể tải danh sách sản phẩm phát sinh phế phẩm.";
      if (isAxiosError(err)) {
        msg = err.response?.data?.message || err.message || msg;
      }
      setBanner({ type: "error", text: msg });
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Đồng bộ real-time qua SignalR cho Chủ xưởng khi QC/Quản đốc gửi đơn đối chiếu phế phẩm hoặc có thay đổi lô bù/PR
  useWmmsRealtime(
    ["SCRAP_", "QC_", "PRODUCTION", "PR_", "GOODS_ISSUED"],
    () => {
      void loadData();
    },
  );

  const items = report?.items || [];
  // Chỉ hiển thị các mục đã được Kiểm tra SP/Tổ trưởng gửi đơn đối chiếu cấp bù lên Chủ xưởng hoặc Chủ xưởng đã duyệt phát hành lô bù
  const approvalQueueItems = items.filter(
    (x) => Boolean(x.hasSubmittedReplenishRequest) || (x.totalReplenishedQty ?? 0) > 0,
  );
  const normalizedKeyword = searchKeyword.trim().toLowerCase();
  const filteredItems = approvalQueueItems
    .filter((x) => {
      if (
        onlyScrapped &&
        !(
          x.totalScrappedQty > 0 ||
          x.isExceedingPlannedScrap ||
          (x.totalReplenishedQty ?? 0) > 0 ||
          (x.canIssueReplenishLot && x.hasSubmittedReplenishRequest)
        )
      ) {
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
      // 1. Dòng vừa mới duyệt luôn ghim ngay dòng đầu tiên để người dùng thấy trạng thái "Đã duyệt"
      if (a.orderItemId === lastApprovedOrderItemId) return -1;
      if (b.orderItemId === lastApprovedOrderItemId) return 1;
      // 2. Dòng đang chờ duyệt phát hành lô bù (đã được Kiểm tra SP gửi đơn)
      const aCan = a.canIssueReplenishLot && a.hasSubmittedReplenishRequest ? 1 : 0;
      const bCan = b.canIssueReplenishLot && b.hasSubmittedReplenishRequest ? 1 : 0;
      if (aCan !== bCan) return bCan - aCan;
      // 3. Dòng đã duyệt phát hành lô bù
      const aRep = (a.totalReplenishedQty ?? 0) > 0 ? 1 : 0;
      const bRep = (b.totalReplenishedQty ?? 0) > 0 ? 1 : 0;
      if (aRep !== bRep) return bRep - aRep;
      return a.orderItemId - b.orderItemId;
    });

  const pendingApprovalCount = approvalQueueItems.filter(
    (x) => x.canIssueReplenishLot && x.hasSubmittedReplenishRequest,
  ).length;
  const totalScrappedUnits = approvalQueueItems.reduce(
    (sum, x) => sum + (x.totalScrappedQty || 0),
    0,
  );

  const handleOpenApproveModal = (item: OrderItemScrapVarianceDto) => {
    const qtyToIssue = Math.max(
      1,
      item.pendingSubmittedReplenishQty ||
        item.remainingToReplenishQty ||
        item.totalScrappedQty,
    );
    setSelectedItem(item);
    setReplenishQty(qtyToIssue);
    setScrapPreview(null);
    setIsLoadingPreview(true);
    dashboardApi
      .getScrapReplenishmentPreview(item.orderItemId, qtyToIssue)
      .then((res) => {
        if (res?.data) setScrapPreview(res.data);
      })
      .catch(() => {
        setScrapPreview(null);
      })
      .finally(() => {
        setIsLoadingPreview(false);
      });
    setReason(
      item.totalScrappedQty > 0
        ? `Chủ xưởng phê duyệt phát hành lô sản xuất bù ${qtyToIssue} SP bị phế phẩm không thể sửa (SCRAP) cho đơn ${item.poNumber}.`
        : `Chủ xưởng phê duyệt bổ sung lô sản xuất bù hao hụt cho ${item.productCode} (${item.poNumber}).`,
    );
  };

  const handleSubmitReplenish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedItem || replenishQty <= 0) return;
    setIsSubmitting(true);
    setBanner(null);
    try {
      // 1. Duyệt cấp bù vật tư phế phẩm: giữ chỗ vật tư nếu kho còn, hoặc tự động gom vào Phiếu PR mua bù nếu kho thiếu
      let materialSummary = "";
      try {
        const mrpRes = await dashboardApi.approveScrapReplenishment(
          selectedItem.orderItemId,
          {
            scrappedQty: replenishQty,
            approvalNote: reason.trim() || undefined,
            autoCreatePrIfShortage: true,
          },
        );
        const mrpData = mrpRes.data;
        if (mrpData?.isCoveredByInitialScrapAllowance) {
          materialSummary =
            " Đủ nguyên liệu từ định mức hao hụt đã tính ban đầu (không cần nhập thêm — xuất kho làm tiếp ngay).";
        } else if (mrpData?.isFullyCoveredByStock) {
          materialSummary =
            " Đã đối chiếu định mức hao hụt ban đầu và giữ chỗ đủ phần cần thêm từ kho (chờ Thủ kho xuất phôi).";
        } else if (mrpData?.purchaseRequestCode) {
          materialSummary = ` Định mức hao hụt ban đầu & kho chưa đủ (thiếu ${mrpData.totalShortageQty}) — đã tự động gom vào Phiếu yêu cầu mua hàng ${mrpData.purchaseRequestCode} để duyệt nhập thêm.`;
        } else if (mrpData?.message) {
          materialSummary = ` ${mrpData.message}`;
        }
      } catch (mrpErr) {
        // Chỉ bỏ qua nếu không có phế phẩm cần cấp bù thêm (NO_SCRAP_DETECTED); mọi lỗi khác báo rõ cho Chủ xưởng
        if (isAxiosError(mrpErr)) {
          const errCodes: string[] = Array.isArray(mrpErr.response?.data?.errors)
            ? mrpErr.response.data.errors
            : [];
          const isNoScrap = errCodes.includes("NO_SCRAP_DETECTED");
          if (!isNoScrap) {
            throw mrpErr;
          }
        }
      }

      // 2. Phát hành thẻ Lô sản xuất bù (REPLENISH_LOT)
      const res = await dashboardApi.issueReplenishLot({
        orderItemId: selectedItem.orderItemId,
        replenishQty,
        reason: reason.trim() || undefined,
      });
      setBanner({
        type: "success",
        text: `${res.message ||
          `Đã phát hành lô sản xuất bù ${res.data?.batchCode || ""} (${replenishQty} SP) thành công!`
          }${materialSummary}`,
      });
      setLastApprovedOrderItemId(selectedItem.orderItemId);
      setSelectedItem(null);
      await loadData();
    } catch (err) {
      let msg = "Không thể phê duyệt phát hành lô sản xuất bù.";
      if (isAxiosError(err)) {
        msg = err.response?.data?.message || err.message || msg;
      }
      setBanner({ type: "error", text: msg });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="max-w-[1400px] mx-auto space-y-6">
      {/* Header */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl md:text-2xl font-extrabold text-slate-900 tracking-tight">
            Duyệt lệnh sản xuất bù phế phẩm
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Theo dõi các dòng sản phẩm phát sinh phế phẩm hủy (SCRAP) hoặc vượt
            hao hụt BOM để Chủ xưởng phê duyệt phát hành lô bù sản lượng từ Trạm
            1.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => navigate("/dashboard")}
            className="px-3.5 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-bold rounded-lg transition cursor-pointer"
          >
            ← Bảng điều hành
          </button>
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

      {banner && (
        <div
          className={`px-4 py-3 rounded-xl border text-sm font-medium flex items-center justify-between ${banner.type === "success"
            ? "bg-emerald-50 border-emerald-200 text-emerald-800"
            : "bg-rose-50 border-rose-200 text-rose-700"
            }`}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="font-bold text-base ml-3 cursor-pointer"
          >
            ×
          </button>
        </div>
      )}

      {/* 3 KPI Cards (đã bỏ khung tỷ lệ lỗi Kiểm tra SP thực tế TB / hao hụt BOM TB) */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
        <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-xs">
          <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Đơn Kiểm tra SP đã gửi chờ duyệt bù
          </span>
          <div className="text-2xl font-extrabold text-amber-600 mt-2">
            {isLoading ? "—" : pendingApprovalCount}
          </div>
          <span className="text-xs text-slate-500 mt-1 block">
            Trên tổng {approvalQueueItems.length} mục đã gửi / đã duyệt
          </span>
        </div>

        <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-xs">
          <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Tổng sản lượng phế phẩm
          </span>
          <div className="text-2xl font-extrabold text-slate-900 mt-2">
            {isLoading ? "—" : totalScrappedUnits}{" "}
            <span className="text-sm font-semibold text-slate-400">SP</span>
          </div>
          <span className="text-xs text-slate-500 mt-1 block">
            Phôi hủy không phục hồi từ Kiểm tra SP
          </span>
        </div>

        <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-xs">
          <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Mục vượt ngưỡng hao hụt BOM
          </span>
          <div className="text-2xl font-extrabold text-amber-700 mt-2">
            {isLoading ? "—" : report?.exceededThresholdItemsCount ?? 0}
          </div>
          <span className="text-xs text-slate-500 mt-1 block">
            Các dòng sản phẩm phát sinh vượt định mức
          </span>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-extrabold text-slate-900">
            Danh sách đề xuất &amp; theo dõi phát hành lô bù
          </h2>
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="text"
              value={searchKeyword}
              onChange={(e) => setSearchKeyword(e.target.value)}
              placeholder="Tìm mã PO, SKU hoặc tên sản phẩm..."
              className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg w-60 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={onlyScrapped}
                onChange={(e) => setOnlyScrapped(e.target.checked)}
                className="rounded border-slate-300 text-blue-600"
              />
              <span>Chỉ hiện mục có phế phẩm hoặc vượt hao hụt BOM</span>
            </label>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                <th className="py-3 px-4">Mã PO</th>
                <th className="py-3 px-4">Mã SKU &amp; Sản phẩm</th>
                <th className="py-3 px-4">SL đặt / Đạt</th>
                <th className="py-3 px-4">Làm lại (Rework)</th>
                <th className="py-3 px-4">Phế phẩm (Scrap)</th>
                <th className="py-3 px-4 min-w-[300px]">Đánh giá</th>
                <th className="py-3 px-4 text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {isLoading ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-slate-500">
                    Đang tải danh sách sản lượng &amp; phế phẩm...
                  </td>
                </tr>
              ) : filteredItems.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-slate-500">
                    Không có dòng sản phẩm nào khớp điều kiện lọc.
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
                    <td className="py-3.5 px-4 font-semibold text-amber-700">
                      {item.totalReworkQty} SP
                    </td>
                    <td className="py-3.5 px-4 font-bold text-rose-600 whitespace-nowrap">
                      {item.totalScrappedQty} SP
                    </td>
                    <td className="py-3.5 px-4">
                      <div
                        className={`px-3 py-1.5 rounded-lg text-xs font-medium leading-relaxed border ${item.totalScrappedQty > 0 ||
                          item.isExceedingPlannedScrap
                          ? "bg-rose-50/80 text-rose-800 border-rose-200"
                          : "bg-emerald-50/80 text-emerald-800 border-emerald-200"
                          }`}
                      >
                        {item.varianceEvaluation || "Ổn định"}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-right whitespace-nowrap">
                      {item.canIssueReplenishLot && item.hasSubmittedReplenishRequest ? (
                        <button
                          type="button"
                          onClick={() => handleOpenApproveModal(item)}
                          className="px-3 py-1.5 text-xs font-bold bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-lg transition cursor-pointer"
                        >
                          Duyệt phát hành lô bù
                        </button>
                      ) : (item.totalReplenishedQty ?? 0) > 0 ? (
                        <button
                          type="button"
                          onClick={() => handleOpenViewModal(item)}
                          className="px-3 py-1.5 text-xs font-bold bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded-lg transition cursor-pointer"
                          title="Nhấn để xem thông tin chi tiết các lô sản xuất bù đã duyệt"
                        >
                          Đã duyệt
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled
                          className="px-3 py-1.5 text-xs font-bold bg-slate-100 text-slate-400 border border-slate-200 rounded-lg cursor-not-allowed"
                        >
                          Chờ QC gửi đơn
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal phê duyệt phát hành lô sản xuất bù */}
      {selectedItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-3xl w-full p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-base font-bold text-slate-900">
                Phê duyệt Lệnh sản xuất bù • {selectedItem.productCode}
              </h3>
              <button
                type="button"
                onClick={() => setSelectedItem(null)}
                className="text-slate-400 hover:text-slate-600 text-lg font-bold cursor-pointer"
              >
                ×
              </button>
            </div>

            <form onSubmit={handleSubmitReplenish} className="space-y-4 text-sm">
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1 text-xs text-slate-700">
                <div>
                  Mã PO:{" "}
                  <strong className="font-mono text-slate-900">
                    {selectedItem.poNumber}
                  </strong>
                </div>
                <div>
                  Sản phẩm: <strong>{selectedItem.productName}</strong>
                </div>
                <div>
                  Phế phẩm Kiểm tra SP ghi nhận:{" "}
                  <strong className="text-rose-600">
                    {selectedItem.totalScrappedQty} SP
                  </strong>
                </div>
              </div>

              {/* Tóm tắt ngắn gọn dành cho Chủ xưởng: Thiếu bao nhiêu & Bù bao nhiêu */}
              <div className="space-y-2">
                <div className="text-xs font-bold text-slate-800">
                  Tóm tắt vật tư cần cấp bù &amp; thiếu hụt:
                </div>
                {isLoadingPreview ? (
                  <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-500">
                    Đang tải tóm tắt nhu cầu vật tư cấp bù...
                  </div>
                ) : scrapPreview ? (
                  <OwnerScrapSummaryCard preview={scrapPreview} />
                ) : null}
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Số lượng sản xuất bù (SP) *
                </label>
                <input
                  type="number"
                  min={1}
                  required
                  readOnly
                  disabled
                  value={replenishQty}
                  className="w-full px-3 py-2 border border-slate-200 bg-slate-100 rounded-lg font-bold text-slate-700 cursor-not-allowed"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Số lượng cố định theo đúng sản lượng thiếu hụt cần bù đủ 100% đơn hàng (không cho chỉnh sửa).
                </p>
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setSelectedItem(null)}
                  className="px-4 py-2 border border-slate-300 text-slate-700 font-semibold rounded-lg hover:bg-slate-50 text-xs cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className={`px-4 py-2 text-white font-bold rounded-lg text-xs shadow-xs cursor-pointer disabled:opacity-50 ${
                    scrapPreview && !scrapPreview.isFullyCoveredByStock
                      ? "bg-amber-600 hover:bg-amber-700"
                      : "bg-emerald-600 hover:bg-emerald-700"
                  }`}
                >
                  {isSubmitting
                    ? "Đang xử lý..."
                    : scrapPreview && !scrapPreview.isFullyCoveredByStock
                      ? "Duyệt lập đơn mua bổ sung (PR) & Tạo lô bù chờ vật tư"
                      : "Phê duyệt Lô cấp bù & Cho chạy tiếp"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal xem chi tiết từng đợt sản xuất bù đã duyệt (kèm bảng đối chiếu đã lưu cố định) */}
      {viewingItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-3xl w-full p-6 shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="text-base font-bold text-slate-900">
                Thông tin Lệnh sản xuất bù đã duyệt • {viewingItem.productCode}
              </h3>
              <button
                type="button"
                onClick={() => setViewingItem(null)}
                className="text-slate-400 hover:text-slate-600 text-lg font-bold cursor-pointer"
              >
                ×
              </button>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-1 text-xs text-slate-700">
              <div>
                Mã PO:{" "}
                <strong className="font-mono text-slate-900">
                  {viewingItem.poNumber}
                </strong>
              </div>
              <div>
                Sản phẩm: <strong>{viewingItem.productName}</strong>
              </div>
              <div>
                Số đợt đã duyệt sản xuất bù:{" "}
                <strong className="text-slate-900">
                  {viewingRounds.length} đợt
                </strong>
              </div>
            </div>

            <div className="space-y-3">
              {isLoadingViewDetails ? (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-500">
                  Đang tải thông tin từng đợt sản xuất bù...
                </div>
              ) : viewingRounds.length > 0 ? (
                viewingRounds.map((round) => {
                  const isExpanded = expandedRoundNumbers.includes(
                    round.roundNumber,
                  );
                  return (
                    <div
                      key={`${round.roundNumber}-${round.batchCode}`}
                      className="border border-slate-200 rounded-xl p-3.5 space-y-2.5 bg-white"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="space-y-0.5">
                          <div>
                            <span className="font-bold text-slate-900">
                              Đợt {round.roundNumber}:{" "}
                            </span>
                            <span className="font-mono font-semibold text-blue-700">
                              {round.batchCode}
                            </span>
                          </div>
                          {round.createdAt && (
                            <div className="text-[11px] text-slate-500">
                              Duyệt lúc:{" "}
                              {new Date(round.createdAt).toLocaleString("vi-VN")}
                              {round.purchaseRequestCode ? (
                                <span className="ml-2 px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 font-mono font-semibold">
                                  PR: {round.purchaseRequestCode}
                                </span>
                              ) : null}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="px-2.5 py-0.5 rounded-full bg-rose-50 border border-rose-200 text-rose-700 font-bold">
                            Bù riêng: {round.qty} SP
                          </span>
                          {round.preview && (
                            <button
                              type="button"
                              onClick={() =>
                                toggleRoundReconciliation(round.roundNumber)
                              }
                              className="px-2.5 py-1 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-700 font-semibold text-[11px] cursor-pointer transition"
                            >
                              {isExpanded ? "Ẩn đối chiếu ▲" : "Xem đối chiếu ▼"}
                            </button>
                          )}
                        </div>
                      </div>

                      {isExpanded && round.preview && (
                        <div className="pt-2 border-t border-slate-100 space-y-1.5">
                          <div className="text-[11px] font-semibold text-slate-500">
                            {round.hasSavedSnapshot
                              ? "Bảng đối chiếu vật tư đã lưu tại thời điểm Chủ xưởng phê duyệt:"
                              : "Bảng đối chiếu vật tư của đợt sản xuất bù:"}
                          </div>
                          <OwnerScrapSummaryCard preview={round.preview} />
                        </div>
                      )}
                    </div>
                  );
                })
              ) : (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-500">
                  Chưa có đợt sản xuất bù nào được phát hành.
                </div>
              )}
            </div>

            <div className="flex items-center justify-between pt-3 border-t border-slate-200">
              {viewingRounds.length > 0 ? (
                <button
                  type="button"
                  onClick={toggleAllRoundsReconciliation}
                  className="text-xs font-bold text-blue-700 hover:text-blue-900 underline underline-offset-2 cursor-pointer"
                >
                  {expandedRoundNumbers.length >= viewingRounds.length
                    ? "Thu gọn bảng đối chiếu vật tư"
                    : "Xem đối chiếu vật tư đã lưu"}
                </button>
              ) : (
                <span />
              )}
              <button
                type="button"
                onClick={() => setViewingItem(null)}
                className="px-4 py-2 border border-slate-300 text-slate-700 font-semibold rounded-lg hover:bg-slate-50 text-xs cursor-pointer"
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
