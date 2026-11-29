import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { isAxiosError } from "axios";
import { dashboardApi } from "../../dashboard/api/dashboardApi";
import type {
  OrderItemScrapVarianceDto,
  ScrapVarianceReportDto,
} from "../../dashboard/types";

const fmtPct = (v: number) => `${Number(v || 0).toFixed(1)}%`;

export default function ReplacementApprovalPage() {
  const navigate = useNavigate();

  const [report, setReport] = useState<ScrapVarianceReportDto | null>(null);
  const [onlyScrapped, setOnlyScrapped] = useState(false);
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

  const items = report?.items || [];
  const filteredItems = onlyScrapped
    ? items.filter((x) => x.totalScrappedQty > 0 || x.isExceedingPlannedScrap)
    : items;

  const totalScrappedUnits = items.reduce(
    (sum, x) => sum + (x.totalScrappedQty || 0),
    0,
  );
  const itemsWithScrap = items.filter((x) => x.totalScrappedQty > 0).length;

  const handleOpenApproveModal = (item: OrderItemScrapVarianceDto) => {
    setSelectedItem(item);
    setReplenishQty(Math.max(1, item.totalScrappedQty));
    setReason(
      item.totalScrappedQty > 0
        ? `Chủ xưởng phê duyệt phát hành lô sản xuất bù ${item.totalScrappedQty} SP bị phế phẩm không thể sửa (SCRAP) cho đơn ${item.poNumber}.`
        : `Chủ xưởng phê duyệt bổ sung lô sản xuất bù hao hụt cho ${item.productCode} (${item.poNumber}).`,
    );
  };

  const handleSubmitReplenish = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedItem || replenishQty <= 0) return;
    setIsSubmitting(true);
    setBanner(null);
    try {
      const res = await dashboardApi.issueReplenishLot({
        orderItemId: selectedItem.orderItemId,
        replenishQty,
        reason: reason.trim() || undefined,
      });
      setBanner({
        type: "success",
        text:
          res.message ||
          `Đã phát hành lô sản xuất bù ${res.data?.batchCode || ""} (${replenishQty} SP) thành công!`,
      });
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
          className={`px-4 py-3 rounded-xl border text-sm font-medium flex items-center justify-between ${
            banner.type === "success"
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

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-xs">
          <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Dòng hàng phát sinh phế phẩm
          </span>
          <div className="text-2xl font-extrabold text-rose-600 mt-2">
            {isLoading ? "—" : itemsWithScrap}
          </div>
          <span className="text-xs text-slate-500 mt-1 block">
            Trên tổng {report?.totalAnalyzedOrderItems ?? 0} mục đang sản xuất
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
            Phôi hủy không phục hồi từ KCS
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
            Hao hụt BOM TB:{" "}
            {fmtPct(report?.averagePlannedBomScrapRatePercent ?? 0)}
          </span>
        </div>

        <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-xs">
          <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Tỷ lệ lỗi KCS thực tế TB
          </span>
          <div className="text-2xl font-extrabold text-blue-700 mt-2">
            {isLoading
              ? "—"
              : fmtPct(report?.averageActualDefectScrapRatePercent ?? 0)}
          </div>
          <span className="text-xs text-slate-500 mt-1 block">
            Chênh lệch tổng: {fmtPct(report?.overallScrapVariancePercent ?? 0)}
          </span>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-extrabold text-slate-900">
            Danh sách đề xuất &amp; theo dõi phát hành lô bù
          </h2>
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

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                <th className="py-3 px-4">Mã PO</th>
                <th className="py-3 px-4">Mã SKU &amp; Sản phẩm</th>
                <th className="py-3 px-4">SL đặt / Đạt</th>
                <th className="py-3 px-4">Làm lại (Rework)</th>
                <th className="py-3 px-4">Phế phẩm (Scrap)</th>
                <th className="py-3 px-4">Hao hụt BOM / Thực tế</th>
                <th className="py-3 px-4">Đánh giá</th>
                <th className="py-3 px-4 text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {isLoading ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-slate-500">
                    Đang tải danh sách sản lượng &amp; phế phẩm...
                  </td>
                </tr>
              ) : filteredItems.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-slate-500">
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
                    <td className="py-3.5 px-4 font-bold text-rose-600">
                      {item.totalScrappedQty} SP
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-700">
                      BOM: {fmtPct(item.plannedBomScrapRatePercent)} • Thực tế:{" "}
                      <strong>{fmtPct(item.actualDefectRatePercent)}</strong>
                    </td>
                    <td className="py-3.5 px-4">
                      <span
                        className={`inline-flex px-2.5 py-0.5 rounded-full text-xs font-bold border ${
                          item.totalScrappedQty > 0 ||
                          item.isExceedingPlannedScrap
                            ? "bg-rose-50 text-rose-700 border-rose-200"
                            : "bg-emerald-50 text-emerald-700 border-emerald-200"
                        }`}
                      >
                        {item.varianceEvaluation || "Ổn định"}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleOpenApproveModal(item)}
                        className="px-3 py-1.5 text-xs font-bold bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-lg transition cursor-pointer"
                      >
                        Duyệt phát hành lô bù
                      </button>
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
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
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
                  Phế phẩm KCS ghi nhận:{" "}
                  <strong className="text-rose-600">
                    {selectedItem.totalScrappedQty} SP
                  </strong>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Số lượng sản xuất bù (SP) *
                </label>
                <input
                  type="number"
                  min={1}
                  required
                  value={replenishQty}
                  onChange={(e) => setReplenishQty(Number(e.target.value))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-bold text-slate-900"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Lý do phê duyệt &amp; chỉ đạo xưởng
                </label>
                <textarea
                  rows={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm"
                  placeholder="Nhập lý do phát hành lô bù..."
                />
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
                  className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-lg text-xs shadow-xs cursor-pointer disabled:opacity-50"
                >
                  {isSubmitting
                    ? "Đang phát hành..."
                    : "Phê duyệt & Phát hành lô bù"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
