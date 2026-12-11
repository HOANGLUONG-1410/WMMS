import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useSession } from "../../auth/store/SessionContext";
import { ROLES } from "../../../constants/roles";
import { useOrdersForIssue } from "../hooks/useWarehouse";
import { useWmmsRealtime } from "../../notifications/hooks/useWmmsRealtime";

const fmtDate = (v?: string | null) => {
  if (!v) return "—";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : d.toLocaleDateString("vi-VN");
};

export default function GoodsIssuePage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { currentUser } = useSession();

  // Quản trị viên chỉ được xem, không được xác nhận xuất kho.
  const readOnly = currentUser?.activeRole === ROLES.ADMIN;
  const canViewCustomer = ([ROLES.ADMIN, ROLES.OWNER, ROLES.SALES] as string[]).includes(
    currentUser?.activeRole || "",
  );
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");

  const { data: orders = [], isLoading, isError, refetch } = useOrdersForIssue(search);

  useWmmsRealtime(
    ["READY_FOR_GOODS_ISSUE", "GRN_", "BOM_", "OVERDRIVE_", "GOODS_ISSUED_", "ORDER_", "SCRAP_"],
    () => {
      void refetch();
    },
  );

  // Tự động điều hướng thẳng vào trang chi tiết xuất kho của đơn hàng nếu mở từ thông báo cũ (/warehouse/issues?poNumber=...&spaceKey=...)
  const targetPoParam = (searchParams.get("poNumber") || "").trim().toLowerCase();
  const targetSpaceParam = (searchParams.get("spaceKey") || "").trim().toLowerCase();
  useEffect(() => {
    if ((!targetPoParam && !targetSpaceParam) || orders.length === 0) return;
    const matched = orders.find(
      (o) =>
        (targetSpaceParam && (o.orderSpaceKey || "").toLowerCase() === targetSpaceParam) ||
        (targetPoParam && (o.poNumber || "").toLowerCase() === targetPoParam),
    );
    if (matched) {
      const query = matched.orderSpaceKey
        ? `?spaceKey=${encodeURIComponent(matched.orderSpaceKey)}`
        : "";
      navigate(`/warehouse/issues/${matched.orderId}${query}`, { replace: true });
    }
  }, [orders, targetPoParam, targetSpaceParam, navigate]);

  const handleOpenOrderIssue = (orderId: number, spaceKey?: string) => {
    const query = spaceKey ? `?spaceKey=${encodeURIComponent(spaceKey)}` : "";
    navigate(`/warehouse/issues/${orderId}${query}`);
  };

  return (
    <div className="max-w-[1400px] mx-auto space-y-6">
      <div>
        <h1 className="text-xl md:text-2xl font-extrabold text-slate-900 tracking-tight">
          Xuất kho cấp phát vật tư
        </h1>
        <p className="text-sm text-slate-500 mt-1">
          Chọn một đơn hàng bên dưới để mở trang chi tiết vật tư cấp phát và xác nhận xuất kho bàn giao xuống xưởng.
        </p>
      </div>

      {readOnly && (
        <div className="px-4 py-3 rounded-xl border bg-slate-50 border-slate-200 text-slate-700 text-sm font-semibold">
          Chế độ chỉ xem: tài khoản Quản trị không được thực hiện xuất kho.
        </div>
      )}

      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Danh sách đơn hàng chờ xuất kho
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Tổng cộng: <span className="font-semibold text-slate-700">{orders.length}</span> đơn hàng
            </p>
          </div>
          <div className="flex gap-2 w-full sm:w-auto sm:min-w-[340px]">
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && setSearch(searchInput.trim())}
              placeholder="Tìm số PO, không gian đơn hàng..."
              className="flex-1 px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <button
              type="button"
              onClick={() => setSearch(searchInput.trim())}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg transition cursor-pointer"
            >
              Tìm
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                <th className="py-3.5 px-6">Mã đơn hàng (PO)</th>
                <th className="py-3.5 px-4">Không gian đơn hàng</th>
                {canViewCustomer && <th className="py-3.5 px-4">Khách hàng</th>}
                <th className="py-3.5 px-4">Ngày giao (ETD)</th>
                <th className="py-3.5 px-6 text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {isLoading && (
                <tr>
                  <td
                    colSpan={canViewCustomer ? 5 : 4}
                    className="py-12 text-center text-slate-400"
                  >
                    Đang tải danh sách đơn hàng...
                  </td>
                </tr>
              )}
              {isError && (
                <tr>
                  <td
                    colSpan={canViewCustomer ? 5 : 4}
                    className="py-12 text-center text-rose-600"
                  >
                    Không tải được danh sách đơn hàng.
                  </td>
                </tr>
              )}
              {!isLoading && !isError && orders.length === 0 && (
                <tr>
                  <td
                    colSpan={canViewCustomer ? 5 : 4}
                    className="py-12 text-center text-slate-500"
                  >
                    Không có đơn hàng nào.
                  </td>
                </tr>
              )}
              {orders.map((o) => (
                <tr
                  key={o.orderId}
                  onClick={() => handleOpenOrderIssue(o.orderId, o.orderSpaceKey)}
                  className="hover:bg-blue-50/50 transition cursor-pointer group"
                >
                  <td className="py-4 px-6 font-mono font-bold text-slate-900 group-hover:text-blue-700">
                    {o.poNumber}
                  </td>
                  <td className="py-4 px-4">
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-100 text-slate-700 font-mono text-xs font-semibold group-hover:bg-blue-100 group-hover:text-blue-700 transition">
                      {o.orderSpaceKey || "—"}
                    </span>
                  </td>
                  {canViewCustomer && (
                    <td className="py-4 px-4 text-slate-700">
                      {o.customerName || "—"}
                    </td>
                  )}
                  <td className="py-4 px-4 text-slate-600 tabular-nums">
                    {fmtDate(o.etdDate)}
                  </td>
                  <td className="py-4 px-6 text-right">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenOrderIssue(o.orderId, o.orderSpaceKey);
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 transition cursor-pointer"
                    >
                      <span>Xem vật tư &amp; xuất kho</span>
                      <svg
                        className="w-3.5 h-3.5"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={2.2}
                        viewBox="0 0 24 24"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          d="M9 5l7 7-7 7"
                        />
                      </svg>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
