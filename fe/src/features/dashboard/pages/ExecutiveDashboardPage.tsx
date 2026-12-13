import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { isAxiosError } from "axios";
import { ROLES } from "../../../constants/roles";
import { useSession } from "../../auth/store/SessionContext";
import { useWmmsRealtime } from "../../notifications/hooks/useWmmsRealtime";
import { dashboardApi } from "../api/dashboardApi";
import type {
  ProductionOverviewDashboardDto,
  ScrapVarianceReportDto,
} from "../types";

const fmtDate = (iso: string) => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("vi-VN");
};

const fmtPct = (v: number) => `${Number(v || 0).toFixed(1)}%`;

function getRiskBadgeStyle(risk: string) {
  switch (risk) {
    case "OVERDUE":
      return "bg-rose-50 text-rose-700 border-rose-200";
    case "WARNING":
      return "bg-amber-50 text-amber-700 border-amber-200";
    case "COMPLETED":
      return "bg-emerald-50 text-emerald-700 border-emerald-200";
    default:
      return "bg-blue-50 text-blue-700 border-blue-200";
  }
}

export default function ExecutiveDashboardPage() {
  const navigate = useNavigate();
  const { currentUser } = useSession();
  const activeRole = currentUser?.activeRole || ROLES.OWNER;
  const canViewCustomer = (
    [ROLES.ADMIN, ROLES.OWNER, ROLES.SALES] as string[]
  ).includes(activeRole);
  const canAccessPr = (
    [ROLES.ADMIN, ROLES.OWNER, ROLES.PLANNER, ROLES.PURCHASING] as string[]
  ).includes(activeRole);
  const canApproveReplenish = (
    [ROLES.ADMIN, ROLES.OWNER] as string[]
  ).includes(activeRole);

  const [overview, setOverview] =
    useState<ProductionOverviewDashboardDto | null>(null);
  const [scrapReport, setScrapReport] =
    useState<ScrapVarianceReportDto | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const [ov, sc] = await Promise.all([
        dashboardApi.getOverview(),
        dashboardApi.getScrapVariance(),
      ]);
      setOverview(ov);
      setScrapReport(sc);
    } catch (err) {
      let msg = "Không thể tải dữ liệu bảng điều hành từ máy chủ.";
      if (isAxiosError(err)) {
        msg = err.response?.data?.message || err.message || msg;
      }
      setErrorMsg(msg);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  useWmmsRealtime(["*"], () => {
    void loadDashboard();
  });

  const urgentOrders =
    overview?.priorityOrders?.filter(
      (o) => o.etdRiskLevel === "OVERDUE" || o.etdRiskLevel === "WARNING",
    ) || [];

  return (
    <div className="max-w-[1400px] mx-auto space-y-6">
      {/* Header */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl md:text-2xl font-extrabold text-slate-900 tracking-tight">
            Bảng điều hành &amp; Cảnh báo rủi ro ETD
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Trung tâm giám sát tiến độ sản xuất, cảnh báo chậm hạn giao (ETD),
            mật độ bán thành phẩm (WIP) theo trạm và chất lượng Kiểm tra SP toàn xưởng.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {canAccessPr && (
            <button
              type="button"
              onClick={() => navigate("/purchasing/requisitions")}
              className="px-3.5 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-bold rounded-lg shadow-2xs transition cursor-pointer"
            >
              Duyệt yêu cầu mua hàng (PR)
            </button>
          )}
          {canApproveReplenish && (
            <button
              type="button"
              onClick={() => navigate("/production/replacement-approvals")}
              className="px-3.5 py-2 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-xs font-bold rounded-lg shadow-2xs transition cursor-pointer"
            >
              Duyệt lệnh sản xuất bù
            </button>
          )}
          <button
            type="button"
            onClick={() => navigate("/analytics/reports")}
            className="px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-lg shadow-xs transition cursor-pointer"
          >
            Báo cáo Kiểm tra SP &amp; Overdrive →
          </button>
          <button
            type="button"
            onClick={loadDashboard}
            disabled={isLoading}
            className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-lg transition cursor-pointer disabled:opacity-50"
          >
            {isLoading ? "Đang tải..." : "Làm mới"}
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="bg-rose-50 border border-rose-200 text-rose-700 px-4 py-3 rounded-xl text-sm font-medium">
          {errorMsg}
        </div>
      )}

      {/* 4 KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Đơn đang triển khai
            </span>
            <span className="px-2 py-0.5 text-[11px] font-bold rounded-md bg-blue-50 text-blue-700 border border-blue-200">
              Đang chạy
            </span>
          </div>
          <div className="text-2xl font-extrabold text-slate-900 mt-2">
            {isLoading ? "—" : overview?.totalInProductionOrders ?? 0}{" "}
            <span className="text-sm font-semibold text-slate-400">
              / {overview?.totalActiveOrders ?? 0} đơn mở
            </span>
          </div>
          <span className="text-xs text-slate-500 mt-1 block">
            Hoàn tất: {overview?.totalCompletedOrders ?? 0} đơn hàng
          </span>
        </div>

        <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Cảnh báo rủi ro ETD
            </span>
            <span className="px-2 py-0.5 text-[11px] font-bold rounded-md bg-rose-50 text-rose-700 border border-rose-200">
              Ưu tiên cao
            </span>
          </div>
          <div className="text-2xl font-extrabold text-rose-600 mt-2">
            {isLoading
              ? "—"
              : (overview?.overdueOrdersCount ?? 0) +
                (overview?.etdWarningOrdersCount ?? 0)}
          </div>
          <span className="text-xs text-slate-500 mt-1 block">
            Trễ hạn: {overview?.overdueOrdersCount ?? 0} • Cảnh báo:{" "}
            {overview?.etdWarningOrdersCount ?? 0}
          </span>
        </div>

        <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Lô bị chặn / Thẻ phụ
            </span>
            <span className="px-2 py-0.5 text-[11px] font-bold rounded-md bg-amber-50 text-amber-700 border border-amber-200">
              Tạm khóa
            </span>
          </div>
          <div className="text-2xl font-extrabold text-amber-700 mt-2">
            {isLoading ? "—" : overview?.holdPointBlockedBatchesCount ?? 0}{" "}
            <span className="text-sm font-semibold text-slate-400">
              lô khóa
            </span>
          </div>
          <span className="text-xs text-slate-500 mt-1 block">
            Làm lại &amp; sản xuất bù:{" "}
            {overview?.reworkAndReplenishBatchesCount ?? 0} thẻ • Tổng:{" "}
            {overview?.totalBatches ?? 0} lô
          </span>
        </div>

        <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Tỷ lệ đạt chuẩn Kiểm tra SP
            </span>
            <span className="px-2 py-0.5 text-[11px] font-bold rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200">
              Yield Rate
            </span>
          </div>
          <div className="text-2xl font-extrabold text-emerald-700 mt-2">
            {isLoading ? "—" : fmtPct(overview?.overallYieldRatePercent ?? 0)}
          </div>
          <span className="text-xs text-slate-500 mt-1 block">
            Tỷ lệ lỗi phát sinh:{" "}
            {fmtPct(overview?.overallDefectRatePercent ?? 0)}
            {scrapReport &&
              ` • Vượt hao hụt BOM: ${scrapReport.exceededThresholdItemsCount} mục`}
          </span>
        </div>
      </div>

      {/* ETD Alert Banner (if any urgent order exists) */}
      {!isLoading && urgentOrders.length > 0 && (
        <div className="bg-rose-50/70 border border-rose-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-sm text-rose-900">
            <strong className="font-bold">
              Cảnh báo giao hàng ({urgentOrders.length} đơn cần chú ý):
            </strong>{" "}
            {urgentOrders
              .slice(0, 3)
              .map(
                (o) =>
                  `${o.poNumber} (${o.daysUntilEtd < 0 ? `trễ ${Math.abs(o.daysUntilEtd)} ngày` : `còn ${o.daysUntilEtd} ngày`} - đạt ${fmtPct(o.overallCompletionPercent)})`,
              )
              .join(" • ")}
          </div>
          <button
            type="button"
            onClick={() => navigate("/orders")}
            className="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-lg shrink-0 cursor-pointer"
          >
            Kiểm tra danh sách đơn →
          </button>
        </div>
      )}

      {/* Priority Orders & ETD Progress Table */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-base font-extrabold text-slate-900">
              Tiến độ đơn hàng ưu tiên &amp; Rủi ro ETD
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Sắp xếp theo hạn giao hàng ETD gần nhất và mức độ hoàn thành trên
              xưởng.
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate("/orders")}
            className="text-xs font-bold text-blue-600 hover:text-blue-700 cursor-pointer"
          >
            Xem tất cả đơn hàng →
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                <th className="py-3 px-4">Mã PO</th>
                {canViewCustomer && <th className="py-3 px-4">Khách hàng</th>}
                <th className="py-3 px-4">Hạn giao (ETD)</th>
                <th className="py-3 px-4">Mức rủi ro</th>
                <th className="py-3 px-4">Sản lượng hoàn tất</th>
                <th className="py-3 px-4 min-w-[180px]">Tiến độ xưởng</th>
                <th className="py-3 px-4 text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {isLoading ? (
                <tr>
                  <td
                    colSpan={canViewCustomer ? 7 : 6}
                    className="py-8 px-4 text-center text-slate-500"
                  >
                    Đang tổng hợp tiến độ các đơn hàng...
                  </td>
                </tr>
              ) : (overview?.priorityOrders?.length ?? 0) === 0 ? (
                <tr>
                  <td
                    colSpan={canViewCustomer ? 7 : 6}
                    className="py-8 px-4 text-center text-slate-500"
                  >
                    Chưa có đơn hàng nào đang theo dõi.
                  </td>
                </tr>
              ) : (
                overview!.priorityOrders.map((ord) => (
                  <tr key={ord.orderId} className="hover:bg-slate-50/80">
                    <td className="py-3.5 px-4 font-mono font-bold text-slate-900">
                      {ord.poNumber}
                    </td>
                    {canViewCustomer && (
                      <td className="py-3.5 px-4 text-slate-700">
                        {ord.customerName || "—"}
                      </td>
                    )}
                    <td className="py-3.5 px-4 text-slate-700 whitespace-nowrap">
                      <div>{fmtDate(ord.etdDate)}</div>
                      <div className="text-xs text-slate-500">
                        {ord.daysUntilEtd < 0
                          ? `Quá hạn ${Math.abs(ord.daysUntilEtd)} ngày`
                          : `Còn ${ord.daysUntilEtd} ngày`}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold border ${getRiskBadgeStyle(ord.etdRiskLevel)}`}
                      >
                        {ord.etdRiskLevelLabel || ord.etdRiskLevel}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-slate-700 whitespace-nowrap">
                      <strong>{ord.totalCompletedUnits}</strong> /{" "}
                      {ord.totalOrderedUnits} SP
                      <div className="text-xs text-slate-400">
                        {ord.completedOrderItems}/{ord.totalOrderItems} dòng hàng
                      </div>
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="flex items-center gap-2.5">
                        <div className="flex-1 h-2 bg-slate-100 rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              ord.etdRiskLevel === "OVERDUE"
                                ? "bg-rose-500"
                                : ord.etdRiskLevel === "WARNING"
                                  ? "bg-amber-500"
                                  : "bg-emerald-500"
                            }`}
                            style={{
                              width: `${Math.min(100, Math.max(0, ord.overallCompletionPercent))}%`,
                            }}
                          />
                        </div>
                        <span className="text-xs font-bold text-slate-700 w-12 text-right">
                          {fmtPct(ord.overallCompletionPercent)}
                        </span>
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => navigate("/orders")}
                        className="px-2.5 py-1.5 text-xs font-semibold text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 cursor-pointer"
                      >
                        Mở đơn hàng →
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Work In Progress (WIP) By Workstation Grid */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div>
          <h2 className="text-base font-extrabold text-slate-900">
            Mật độ bán thành phẩm đang gia công (WIP) theo trạm
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Theo dõi phân bố thẻ lô đang sản xuất hoặc đang tạm khóa chờ vật tư
            tại các công đoạn trên xưởng.
          </p>
        </div>

        {(overview?.workInProgressByStage?.length ?? 0) === 0 ? (
          <div className="py-6 text-center text-sm text-slate-500 border border-dashed border-slate-200 rounded-lg">
            Hiện không có thẻ lô nào đang gia công dở dang tại các trạm.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {overview!.workInProgressByStage.map((st) => (
              <div
                key={st.stageCode}
                className={`p-4 rounded-xl border ${
                  st.blockedBatchesCount > 0
                    ? "bg-amber-50/50 border-amber-200"
                    : "bg-slate-50/70 border-slate-200"
                }`}
              >
                <div className="text-xs font-bold text-slate-700 truncate">
                  {st.stageCode}
                </div>
                <div className="mt-2 flex items-baseline justify-between">
                  <span className="text-xl font-extrabold text-slate-900">
                    {st.totalUnitsInStage}{" "}
                    <span className="text-xs font-semibold text-slate-500">
                      SP
                    </span>
                  </span>
                  <span className="text-xs font-semibold text-blue-700">
                    {st.activeBatchesCount} lô
                  </span>
                </div>
                {st.blockedBatchesCount > 0 && (
                  <div className="mt-1.5 text-xs font-bold text-rose-600">
                    ⚠ {st.blockedBatchesCount} lô đang tạm khóa chờ vật tư
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
