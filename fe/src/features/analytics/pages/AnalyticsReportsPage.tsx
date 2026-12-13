import { useCallback, useEffect, useState } from "react";
import { isAxiosError } from "axios";
import DateInputDdMmYyyy from "../../../components/ui/DateInputDdMmYyyy";
import { ROLES } from "../../../constants/roles";
import { useSession } from "../../auth/store/SessionContext";
import { useWmmsRealtime } from "../../notifications/hooks/useWmmsRealtime";
import {
  dashboardApi,
  type ExcelReportEndpoint,
} from "../../dashboard/api/dashboardApi";
import type {
  DefectAnalyticsReportDto,
  OverdriveAnalyticsReportDto,
  QualityAnalyticsFilterDto,
  ScrapVarianceReportDto,
} from "../../dashboard/types";

type AnalyticsTab = "defects" | "scrap" | "overdrive";

const fmtPct = (v: number) => `${Number(v || 0).toFixed(1)}%`;

const fmtDateTime = (iso: string | null | undefined) => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("vi-VN");
};

export default function AnalyticsReportsPage() {
  const { currentUser } = useSession();
  const activeRole = currentUser?.activeRole || ROLES.OWNER;
  const canExportComprehensive = (
    [ROLES.ADMIN, ROLES.OWNER, ROLES.PLANNER] as string[]
  ).includes(activeRole);

  const [activeTab, setActiveTab] = useState<AnalyticsTab>("defects");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [woodType, setWoodType] = useState("");

  const [defectReport, setDefectReport] =
    useState<DefectAnalyticsReportDto | null>(null);
  const [overdriveReport, setOverdriveReport] =
    useState<OverdriveAnalyticsReportDto | null>(null);
  const [scrapReport, setScrapReport] =
    useState<ScrapVarianceReportDto | null>(null);

  const [isLoading, setIsLoading] = useState(true);
  const [exportingKey, setExportingKey] = useState<string | null>(null);
  const [banner, setBanner] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  const currentFilter = (): QualityAnalyticsFilterDto => ({
    fromDate: fromDate || undefined,
    toDate: toDate || undefined,
    woodType: woodType.trim() || undefined,
    topN: 20,
  });

  const loadAnalytics = useCallback(async (filter?: QualityAnalyticsFilterDto) => {
    setIsLoading(true);
    setBanner(null);
    try {
      const [defData, ovData, scrapData] = await Promise.all([
        dashboardApi.getDefectAnalytics(filter),
        dashboardApi.getOverdriveAnalytics(filter),
        dashboardApi.getScrapVariance(filter?.orderId),
      ]);
      setDefectReport(defData);
      setOverdriveReport(ovData);
      setScrapReport(scrapData);
    } catch (err) {
      let msg = "Không thể tải dữ liệu phân tích sản xuất & chất lượng.";
      if (isAxiosError(err)) {
        msg = err.response?.data?.message || err.message || msg;
      }
      setBanner({ type: "error", text: msg });
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAnalytics();
  }, [loadAnalytics]);

  useWmmsRealtime(["QC_", "SCRAP_", "HOLD_POINT_", "OVERDRIVE_", "PRODUCTION"], () => {
    void loadAnalytics(currentFilter());
  });

  const handleApplyFilter = (e: React.FormEvent) => {
    e.preventDefault();
    loadAnalytics(currentFilter());
  };

  const handleExport = async (endpoint: ExcelReportEndpoint, label: string) => {
    setExportingKey(endpoint);
    setBanner(null);
    try {
      const fileName = await dashboardApi.exportExcel(endpoint, currentFilter());
      setBanner({
        type: "success",
        text: `Đã xuất báo cáo "${label}" thành công (${fileName}).`,
      });
    } catch (err) {
      let msg = `Không thể xuất tệp báo cáo "${label}".`;
      if (isAxiosError(err)) {
        msg = err.response?.data?.message || err.message || msg;
      }
      setBanner({ type: "error", text: msg });
    } finally {
      setExportingKey(null);
    }
  };

  return (
    <div className="max-w-[1400px] mx-auto space-y-6">
      {/* Header + Export Buttons */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl md:text-2xl font-extrabold text-slate-900 tracking-tight">
            Báo cáo phân tích sản xuất &amp; chất lượng Kiểm tra SP
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Phân tích lỗi theo công đoạn, loại gỗ, mã lỗi chuẩn, đối chiếu hao
            hụt BOM thực tế và kiểm soát ngoại lệ Overdrive.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() =>
              handleExport("production-statistics-excel", "Thống kê sản xuất")
            }
            disabled={exportingKey !== null}
            className="px-3 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-bold rounded-lg transition cursor-pointer disabled:opacity-50"
          >
            {exportingKey === "production-statistics-excel"
              ? "Đang xuất..."
              : "Xuất Thống kê SX (.xlsx)"}
          </button>
          <button
            type="button"
            onClick={() =>
              handleExport("quality-inspection-excel", "Phiếu kiểm tra SP")
            }
            disabled={exportingKey !== null}
            className="px-3 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-bold rounded-lg transition cursor-pointer disabled:opacity-50"
          >
            {exportingKey === "quality-inspection-excel"
              ? "Đang xuất..."
              : "Xuất Phiếu Kiểm tra SP (.xlsx)"}
          </button>
          <button
            type="button"
            onClick={() =>
              handleExport(
                "workshop-dispatch-history-excel",
                "Lịch sử điều độ & Overdrive",
              )
            }
            disabled={exportingKey !== null}
            className="px-3 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-bold rounded-lg transition cursor-pointer disabled:opacity-50"
          >
            {exportingKey === "workshop-dispatch-history-excel"
              ? "Đang xuất..."
              : "Xuất Lịch sử Điều độ SX (.xlsx)"}
          </button>
          {canExportComprehensive && (
            <button
              type="button"
              onClick={() =>
                handleExport(
                  "comprehensive-workbook-excel",
                  "Sổ tay tổng hợp 6 sheets",
                )
              }
              disabled={exportingKey !== null}
              className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-lg shadow-xs transition cursor-pointer disabled:opacity-50"
            >
              {exportingKey === "comprehensive-workbook-excel"
                ? "Đang xuất..."
                : "Xuất Sổ tay tổng hợp (.xlsx)"}
            </button>
          )}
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

      {/* Filter Bar */}
      <form
        onSubmit={handleApplyFilter}
        className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs flex flex-wrap items-end gap-4"
      >
        <div>
          <label className="block text-xs font-bold text-slate-600 mb-1">
            Từ ngày
          </label>
          <DateInputDdMmYyyy
            value={fromDate}
            onChange={(val) => setFromDate(val)}
            className="px-3 py-1.5 border border-slate-300 rounded-lg text-sm"
          />
        </div>
        <div>
          <label className="block text-xs font-bold text-slate-600 mb-1">
            Đến ngày
          </label>
          <DateInputDdMmYyyy
            value={toDate}
            onChange={(val) => setToDate(val)}
            className="px-3 py-1.5 border border-slate-300 rounded-lg text-sm"
          />
        </div>
        <div className="min-w-[200px] flex-1 max-w-xs">
          <label className="block text-xs font-bold text-slate-600 mb-1">
            Loại gỗ nguyên liệu
          </label>
          <input
            type="text"
            value={woodType}
            onChange={(e) => setWoodType(e.target.value)}
            placeholder="VD: Gỗ sồi, Ash, Cao su..."
            className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-sm"
          />
        </div>
        <button
          type="submit"
          disabled={isLoading}
          className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-lg cursor-pointer disabled:opacity-50"
        >
          {isLoading ? "Đang lọc..." : "Áp dụng bộ lọc"}
        </button>
      </form>

      {/* 4 KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
        <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-xs">
          <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Tổng lỗi Kiểm tra SP ghi nhận
          </span>
          <div className="text-2xl font-extrabold text-slate-900 mt-2">
            {isLoading ? "—" : defectReport?.totalDefectUnits ?? 0}{" "}
            <span className="text-sm font-semibold text-slate-400">SP</span>
          </div>
          <span className="text-xs text-slate-500 mt-1 block">
            Trong {defectReport?.totalDefectEventsCount ?? 0} lượt kiểm định
          </span>
        </div>

        <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-xs">
          <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Tỷ lệ Sửa lại / Phế phẩm
          </span>
          <div className="text-2xl font-extrabold text-amber-700 mt-2">
            {isLoading ? "—" : fmtPct(defectReport?.reworkSharePercent ?? 0)}{" "}
            <span className="text-sm font-semibold text-slate-400">
              / {fmtPct(defectReport?.scrapSharePercent ?? 0)}
            </span>
          </div>
          <span className="text-xs text-slate-500 mt-1 block">
            Rework: {defectReport?.totalReworkUnits ?? 0} SP • Hủy bù:{" "}
            {defectReport?.totalScrapReplenishUnits ?? 0} SP
          </span>
        </div>

        <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-xs">
          <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Trạm phát sinh lỗi cao nhất
          </span>
          <div className="text-lg font-extrabold text-rose-700 mt-2 truncate">
            {isLoading
              ? "—"
              : defectReport?.topDefectStationName || "Chưa có dữ liệu"}
          </div>
          <span className="text-xs text-slate-500 mt-1 block">
            {defectReport?.topDefectStationQty ?? 0} SP (
            {fmtPct(defectReport?.topDefectStationSharePercent ?? 0)})
          </span>
        </div>

        <div className="bg-white p-5 rounded-xl border border-slate-200 shadow-xs">
          <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Phá khóa Overdrive
          </span>
          <div className="text-2xl font-extrabold text-blue-700 mt-2">
            {isLoading ? "—" : overdriveReport?.totalOverdriveApprovalsCount ?? 0}{" "}
            <span className="text-sm font-semibold text-slate-400">lần</span>
          </div>
          <span className="text-xs text-slate-500 mt-1 block">
            Chiếm {fmtPct(overdriveReport?.overdrivenBatchRatePercent ?? 0)}{" "}
            ({overdriveReport?.totalOverdrivenBatchesCount ?? 0}/
            {overdriveReport?.totalSystemBatchesCount ?? 0} lô)
          </span>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex border-b border-slate-200 gap-2 bg-white px-5 pt-2 rounded-xl border shadow-xs">
        <button
          type="button"
          onClick={() => setActiveTab("defects")}
          className={`px-4 py-3 text-sm font-bold border-b-2 -mb-px cursor-pointer ${
            activeTab === "defects"
              ? "border-blue-600 text-blue-700 bg-blue-50/40 rounded-t-lg"
              : "border-transparent text-slate-500 hover:text-slate-800"
          }`}
        >
          Phân tích lỗi Kiểm tra SP theo Công đoạn &amp; Mã lỗi
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("scrap")}
          className={`px-4 py-3 text-sm font-bold border-b-2 -mb-px cursor-pointer ${
            activeTab === "scrap"
              ? "border-blue-600 text-blue-700 bg-blue-50/40 rounded-t-lg"
              : "border-transparent text-slate-500 hover:text-slate-800"
          }`}
        >
          Đối chiếu Hao hụt BOM vs Thực tế (
          {scrapReport?.totalAnalyzedOrderItems ?? 0})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("overdrive")}
          className={`px-4 py-3 text-sm font-bold border-b-2 -mb-px cursor-pointer ${
            activeTab === "overdrive"
              ? "border-blue-600 text-blue-700 bg-blue-50/40 rounded-t-lg"
              : "border-transparent text-slate-500 hover:text-slate-800"
          }`}
        >
          Thống kê Ngoại lệ Overdrive (
          {overdriveReport?.totalOverdriveApprovalsCount ?? 0})
        </button>
      </div>

      {/* Tab 1: Defects */}
      {activeTab === "defects" && (
        <div className="space-y-6">
          {defectReport?.summaryAssessment && (
            <div className="bg-blue-50/70 border border-blue-200 rounded-xl px-4 py-3 text-sm text-blue-900">
              <strong>Đánh giá tổng quan Kiểm tra SP:</strong>{" "}
              {defectReport.summaryAssessment}
            </div>
          )}

          {/* Table 1: By Station */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h2 className="text-base font-extrabold text-slate-900">
                Hiệu suất chất lượng theo từng trạm công đoạn
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                    <th className="py-3 px-4">Trạm công đoạn</th>
                    <th className="py-3 px-4">Số lần lỗi</th>
                    <th className="py-3 px-4">Tổng SL lỗi</th>
                    <th className="py-3 px-4">Làm lại / Hủy</th>
                    <th className="py-3 px-4">Tỷ trọng</th>
                    <th className="py-3 px-4">Mã lỗi phổ biến</th>
                    <th className="py-3 px-4">Khuyến nghị xử lý</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-sm">
                  {(defectReport?.defectsByStation?.length ?? 0) === 0 ? (
                    <tr>
                      <td
                        colSpan={7}
                        className="py-8 text-center text-slate-500"
                      >
                        Chưa có dữ liệu lỗi phát sinh theo trạm.
                      </td>
                    </tr>
                  ) : (
                    defectReport!.defectsByStation.map((st) => (
                      <tr
                        key={`${st.stageSequence}-${st.stationName}`}
                        className="hover:bg-slate-50/80"
                      >
                        <td className="py-3 px-4 font-bold text-slate-900">
                          S-{st.stageSequence}: {st.stationName}
                        </td>
                        <td className="py-3 px-4">{st.totalDefectEventsCount}</td>
                        <td className="py-3 px-4 font-bold text-rose-600">
                          {st.totalDefectQty}
                        </td>
                        <td className="py-3 px-4 text-slate-600">
                          {st.reworkQty} / {st.scrapReplenishQty}
                        </td>
                        <td className="py-3 px-4 font-semibold">
                          {fmtPct(st.shareOfTotalDefectsPercent)}
                        </td>
                        <td className="py-3 px-4">
                          <span className="font-mono text-xs font-bold text-slate-800">
                            {st.topDefectCode}
                          </span>{" "}
                          <span className="text-xs text-slate-500 block">
                            {st.topDefectName}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-600">
                          {st.recommendedAction || st.rootCauseSummary || "—"}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Table 2: By Catalog Code */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h2 className="text-base font-extrabold text-slate-900">
                Phân bố lỗi theo Danh mục mã lỗi Kiểm tra SP chuẩn
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                    <th className="py-3 px-4">Mã lỗi</th>
                    <th className="py-3 px-4">Mô tả lỗi</th>
                    <th className="py-3 px-4">Công đoạn chuẩn</th>
                    <th className="py-3 px-4">Số lần</th>
                    <th className="py-3 px-4">Tổng SL</th>
                    <th className="py-3 px-4">Tỷ lệ %</th>
                    <th className="py-3 px-4">Nguyên nhân gốc</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-sm">
                  {(defectReport?.defectsByCatalogCode?.length ?? 0) === 0 ? (
                    <tr>
                      <td
                        colSpan={7}
                        className="py-8 text-center text-slate-500"
                      >
                        Chưa có bản ghi mã lỗi nào.
                      </td>
                    </tr>
                  ) : (
                    defectReport!.defectsByCatalogCode.map((c) => (
                      <tr key={c.defectCode} className="hover:bg-slate-50/80">
                        <td className="py-3 px-4 font-mono font-bold text-slate-900">
                          {c.defectCode}
                        </td>
                        <td className="py-3 px-4 font-medium text-slate-800">
                          {c.defectName}
                        </td>
                        <td className="py-3 px-4 text-slate-600">
                          {c.standardStage}
                        </td>
                        <td className="py-3 px-4">{c.occurrencesCount}</td>
                        <td className="py-3 px-4 font-bold text-rose-600">
                          {c.totalDefectQty}
                        </td>
                        <td className="py-3 px-4">
                          {fmtPct(c.shareOfTotalDefectsPercent)}
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-600">
                          {c.rootCause}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: Scrap Variance */}
      {activeTab === "scrap" && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-extrabold text-slate-900">
                Đối chiếu tỷ lệ hao hụt BOM dự kiến &amp; thực tế
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Hao hụt BOM TB:{" "}
                <strong>
                  {fmtPct(scrapReport?.averagePlannedBomScrapRatePercent ?? 0)}
                </strong>{" "}
                • Thực tế TB:{" "}
                <strong>
                  {fmtPct(scrapReport?.averageActualDefectScrapRatePercent ?? 0)}
                </strong>{" "}
                • Chênh lệch:{" "}
                <strong>
                  {fmtPct(scrapReport?.overallScrapVariancePercent ?? 0)}
                </strong>
              </p>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                  <th className="py-3 px-4">Mã PO</th>
                  <th className="py-3 px-4">Sản phẩm</th>
                  <th className="py-3 px-4">SL đặt / Đạt</th>
                  <th className="py-3 px-4">Làm lại / Phế phẩm</th>
                  <th className="py-3 px-4">Hao hụt BOM</th>
                  <th className="py-3 px-4">Lỗi thực tế</th>
                  <th className="py-3 px-4">Đánh giá</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {(scrapReport?.items?.length ?? 0) === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-slate-500">
                      Chưa có dữ liệu đối chiếu hao hụt.
                    </td>
                  </tr>
                ) : (
                  scrapReport!.items.map((it) => (
                    <tr key={it.orderItemId} className="hover:bg-slate-50/80">
                      <td className="py-3 px-4 font-mono font-bold text-slate-900">
                        {it.poNumber}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-mono text-xs font-bold text-slate-700">
                          {it.productCode}
                        </div>
                        <div className="text-slate-600 text-xs">
                          {it.productName}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        {it.orderedQty} /{" "}
                        <strong className="text-emerald-700">
                          {it.totalGoodCompletedQty}
                        </strong>
                      </td>
                      <td className="py-3 px-4">
                        <span className="text-amber-700 font-semibold">
                          {it.totalReworkQty}
                        </span>{" "}
                        /{" "}
                        <span className="text-rose-600 font-bold">
                          {it.totalScrappedQty}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        {fmtPct(it.plannedBomScrapRatePercent)}
                      </td>
                      <td className="py-3 px-4 font-bold">
                        {fmtPct(it.actualDefectRatePercent)}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex px-2.5 py-0.5 rounded-full text-xs font-bold border ${
                            it.isExceedingPlannedScrap
                              ? "bg-rose-50 text-rose-700 border-rose-200"
                              : "bg-emerald-50 text-emerald-700 border-emerald-200"
                          }`}
                        >
                          {it.varianceEvaluation ||
                            (it.isExceedingPlannedScrap
                              ? "Vượt định mức BOM"
                              : "Trong ngưỡng cho phép")}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 3: Overdrive */}
      {activeTab === "overdrive" && (
        <div className="space-y-6">
          {overdriveReport?.governanceEvaluation && (
            <div className="bg-amber-50/70 border border-amber-200 rounded-xl px-4 py-3 text-sm text-amber-900">
              <strong>Đánh giá kiểm soát Overdrive:</strong>{" "}
              {overdriveReport.governanceEvaluation}
            </div>
          )}

          <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h2 className="text-base font-extrabold text-slate-900">
                Nhật ký phê duyệt phá khóa Overdrive gần nhất
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                    <th className="py-3 px-4">Thời gian duyệt</th>
                    <th className="py-3 px-4">Mã lô / PO</th>
                    <th className="py-3 px-4">Trạm Hold Point</th>
                    <th className="py-3 px-4">Người yêu cầu</th>
                    <th className="py-3 px-4">Chủ xưởng duyệt</th>
                    <th className="py-3 px-4">Lý do giải trình</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-sm">
                  {(overdriveReport?.recentOverdriveLogs?.length ?? 0) === 0 ? (
                    <tr>
                      <td
                        colSpan={6}
                        className="py-8 text-center text-slate-500"
                      >
                        Chưa có bản ghi phê duyệt Overdrive nào.
                      </td>
                    </tr>
                  ) : (
                    overdriveReport!.recentOverdriveLogs.map((ev) => (
                      <tr key={ev.overdriveId} className="hover:bg-slate-50/80">
                        <td className="py-3 px-4 whitespace-nowrap text-xs text-slate-600">
                          {fmtDateTime(ev.approvedAt)}
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-mono font-bold text-slate-900 text-xs">
                            {ev.batchCode}
                          </div>
                          <div className="text-xs text-slate-500">
                            {ev.poNumber} • {ev.productCode}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-xs font-bold text-amber-700">
                          S-{ev.holdPointStageSeq}: {ev.stageName}
                        </td>
                        <td className="py-3 px-4 text-slate-700">
                          {ev.requesterName}
                        </td>
                        <td className="py-3 px-4 font-semibold text-slate-900">
                          {ev.approverName}
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-600">
                          {ev.justification || "—"}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
