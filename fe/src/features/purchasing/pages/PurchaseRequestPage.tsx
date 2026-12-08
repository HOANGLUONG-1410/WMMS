import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useSession } from "../../auth/store/SessionContext";
import { ROLES } from "../../../constants/roles";
import { prStatusLabel } from "../../../lib/statusLabels";
import { formatDateDdMmYyyy } from "../../../lib/dateFormat";
import DateInputDdMmYyyy from "../../../components/ui/DateInputDdMmYyyy";
import { usePurchaseRequests } from "../hooks/usePurchaseRequests";
import { useWmmsRealtime } from "../../notifications/hooks/useWmmsRealtime";
import { prStatusBadgeClass } from "../types";
import PrDetailModal from "../components/PrDetailModal";
import PrBomViewerModal from "../components/PrBomViewerModal";

const STATUS_OPTIONS = ["PENDING_APPROVAL", "APPROVED", "REJECTED", "PO_ISSUED"];
// Nhân viên Thu mua chỉ được xem PR đã duyệt (backend ép quy tắc này).
const PURCHASING_STATUS_OPTIONS = ["APPROVED", "PO_ISSUED"];

const fmtDate = (v?: string | null) => formatDateDdMmYyyy(v) || "—";

export default function PurchaseRequestPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { currentUser } = useSession();
  const purchasingOnly = currentUser?.activeRole === ROLES.PURCHASING;
  const canViewBom = ([ROLES.OWNER, ROLES.PLANNER] as string[]).includes(
    currentUser?.activeRole || "",
  );
  const statusOptions = purchasingOnly ? PURCHASING_STATUS_OPTIONS : STATUS_OPTIONS;

  const [searchInput, setSearchInput] = useState("");
  const [keyword, setKeyword] = useState("");
  const [status, setStatus] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [pageNumber, setPageNumber] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [bomPrId, setBomPrId] = useState<number | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Tự động mở Modal nếu có ?prId= trên URL (khi chuyển từ Bước 1 sang)
  useEffect(() => {
    const urlPrId = Number(searchParams.get("prId")) || 0;
    if (urlPrId > 0) {
      setSelectedId(urlPrId);
    }
  }, [searchParams]);

  const handleCloseModal = () => {
    setSelectedId(null);
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("prId");
      return next;
    });
  };

  const invalidRange = !!fromDate && !!toDate && fromDate > toDate;

  const { data, isLoading, isError, refetch } = usePurchaseRequests({
    status,
    fromDate: invalidRange ? undefined : fromDate,
    toDate: invalidRange ? undefined : toDate,
    searchKeyword: keyword,
    pageNumber,
    pageSize,
  });

  // Đồng bộ real-time qua SignalR khi có phiếu PR mới hoặc Chủ xưởng phê duyệt/từ chối PR
  useWmmsRealtime(["PR_", "SCRAP_", "BOM"], () => {
    void refetch();
  });

  const items = data?.items ?? [];
  const total = data?.totalCount ?? 0;
  const startItem = total === 0 ? 0 : (pageNumber - 1) * pageSize + 1;
  const endItem = Math.min(pageNumber * pageSize, total);

  const applySearch = () => {
    setKeyword(searchInput.trim());
    setPageNumber(1);
  };

  return (
    <>
      <div className="max-w-[1400px] mx-auto space-y-6">
        {toast && (
          <div className="px-4 py-3 rounded-xl border bg-emerald-50 border-emerald-200 text-emerald-800 text-sm font-semibold flex items-center justify-between">
            <span>{toast}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="text-slate-400 hover:text-slate-600 ml-3 font-bold"
            >
              ✕
            </button>
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-xl md:text-2xl font-extrabold text-slate-900 tracking-tight">
              Yêu cầu mua hàng gộp theo ngày
            </h1>
            <p className="text-sm text-slate-500 mt-1">
              Theo dõi các phiếu yêu cầu mua vật tư được gom theo ngày từ phần thiếu hụt tồn kho.
              {currentUser?.activeRole === ROLES.OWNER
                ? " Chủ xưởng xem chi tiết để duyệt hoặc từ chối."
                : purchasingOnly
                ? " Bộ phận Thu mua chỉ xem được các phiếu đã được Chủ xưởng duyệt."
                : ""}
            </p>
          </div>

          {!purchasingOnly && (
            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => navigate("/inventory/reconciliation")}
                className="px-4 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-bold rounded-lg transition shadow-2xs flex items-center gap-2 cursor-pointer"
              >
                <svg
                  className="w-4 h-4 text-slate-500"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                  viewBox="0 0 24 24"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M10 19l-7-7m0 0l7-7m-7 7h18" />
                </svg>
                <span>Về Đối chiếu tồn kho</span>
              </button>
            </div>
          )}
        </div>

        <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-end gap-3">
            <div className="relative flex-1 min-w-[200px]">
              <label className="block text-xs font-semibold text-slate-500 mb-1">Tìm kiếm</label>
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && applySearch()}
                placeholder="Mã phiếu, tên vật tư..."
                className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-500 mb-1">Trạng thái</label>
              <select
                value={status}
                onChange={(e) => {
                  setStatus(e.target.value);
                  setPageNumber(1);
                }}
                className="w-full lg:w-44 px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="">Tất cả</option>
                {statusOptions.map((s) => (
                  <option key={s} value={s}>
                    {prStatusLabel(s)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-500 mb-1">Từ ngày</label>
              <DateInputDdMmYyyy
                value={fromDate}
                onChange={(val) => {
                  setFromDate(val);
                  setPageNumber(1);
                }}
                className="px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-500 mb-1">Đến ngày</label>
              <DateInputDdMmYyyy
                value={toDate}
                onChange={(val) => {
                  setToDate(val);
                  setPageNumber(1);
                }}
                className="px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <button
              type="button"
              onClick={applySearch}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg shadow-xs transition"
            >
              Lọc
            </button>
          </div>
          {invalidRange && (
            <div className="px-6 py-2 text-xs text-rose-600 bg-rose-50 border-b border-rose-100">
              Ngày bắt đầu không được lớn hơn ngày kết thúc.
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                  <th className="py-3.5 px-6">Mã phiếu</th>
                  <th className="py-3.5 px-4">Ngày gom</th>
                  <th className="py-3.5 px-4 text-right">Số vật tư</th>
                  <th className="py-3.5 px-4 text-right">Tổng thiếu hụt</th>
                  <th className="py-3.5 px-4 text-right">Tổng đề xuất đặt</th>
                  <th className="py-3.5 px-4">Người lập</th>
                  <th className="py-3.5 px-4">Trạng thái</th>
                  <th className="py-3.5 px-6 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {isLoading && (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-slate-400">
                      Đang tải danh sách phiếu yêu cầu mua hàng...
                    </td>
                  </tr>
                )}
                {isError && (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-rose-600">
                      Không tải được danh sách phiếu yêu cầu mua hàng.
                    </td>
                  </tr>
                )}
                {!isLoading && !isError && items.length === 0 && (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-slate-500">
                      Không có phiếu yêu cầu mua hàng nào khớp với bộ lọc.
                    </td>
                  </tr>
                )}
                {items.map((pr) => (
                  <tr key={pr.prId} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-4 px-6 font-mono font-bold text-slate-900 whitespace-nowrap">{pr.prCode}</td>
                    <td className="py-4 px-4 text-slate-600 whitespace-nowrap">{fmtDate(pr.aggregationDate)}</td>
                    <td className="py-4 px-4 text-right text-slate-800">{pr.itemsCount}</td>
                    <td className="py-4 px-4 text-right font-semibold text-rose-600">
                      {pr.totalShortageQty.toLocaleString("vi-VN")}
                    </td>
                    <td className="py-4 px-4 text-right font-bold text-slate-900">
                      {pr.totalSuggestedOrderQty.toLocaleString("vi-VN")}
                    </td>
                    <td className="py-4 px-4 text-slate-600 whitespace-nowrap">{pr.creatorName || "Hệ thống"}</td>
                    <td className="py-4 px-4 whitespace-nowrap">
                      <span
                        className={`inline-flex px-2.5 py-1 text-xs font-bold uppercase rounded-full border ${prStatusBadgeClass(pr.prStatus)}`}
                      >
                        {prStatusLabel(pr.prStatus)}
                      </span>
                    </td>
                    <td className="py-4 px-6 text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-2">
                        {canViewBom && (
                          <button
                            type="button"
                            onClick={() => setBomPrId(pr.prId)}
                            className="px-3.5 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-xs font-semibold rounded-lg shadow-2xs transition cursor-pointer"
                          >
                            Xem BOM
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setSelectedId(pr.prId)}
                          className="px-3.5 py-1.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-semibold rounded-lg shadow-2xs transition cursor-pointer"
                        >
                          {currentUser?.activeRole === ROLES.OWNER && pr.prStatus === "PENDING_APPROVAL"
                            ? "Xem & duyệt"
                            : "Xem chi tiết"}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="px-6 py-3.5 border-t border-slate-200 bg-[#F8FAFC] flex flex-col sm:flex-row items-center justify-between gap-3 text-sm text-slate-600">
            <span>
              Hiển thị {startItem}–{endItem} / {total} phiếu
            </span>
            <div className="flex items-center gap-2">
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPageNumber(1);
                }}
                className="px-2 py-1.5 text-sm bg-white border border-slate-300 rounded-lg"
              >
                {[10, 20, 50].map((n) => (
                  <option key={n} value={n}>
                    {n} / trang
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={!data?.hasPreviousPage}
                onClick={() => setPageNumber((p) => Math.max(1, p - 1))}
                className="px-3 py-1.5 bg-white border border-slate-300 rounded-lg font-semibold disabled:opacity-40"
              >
                Trước
              </button>
              <span className="font-semibold">
                {pageNumber}/{Math.max(1, data?.totalPages ?? 1)}
              </span>
              <button
                type="button"
                disabled={!data?.hasNextPage}
                onClick={() => setPageNumber((p) => p + 1)}
                className="px-3 py-1.5 bg-white border border-slate-300 rounded-lg font-semibold disabled:opacity-40"
              >
                Sau
              </button>
            </div>
          </div>
        </div>
      </div>

      <PrDetailModal
        prId={selectedId}
        onClose={handleCloseModal}
        onSuccess={(msg) => setToast(msg)}
        onOpenBom={canViewBom ? (id) => setBomPrId(id) : undefined}
      />

      <PrBomViewerModal
        prId={bomPrId}
        onClose={() => setBomPrId(null)}
      />
    </>
  );
}
