import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import DateInputDdMmYyyy from "../../../components/ui/DateInputDdMmYyyy";
import {
  orderChangeApi,
  type OrderChangeHistoryItem,
} from "../api/orderChangeApi";

const ACTION_OPTIONS = [
  { value: "ALL", label: "Tất cả loại thay đổi" },
  { value: "CONFIRM_PO_STAGING", label: "Khởi tạo Order Space" },
  { value: "ORDER_ITEM_ADDED", label: "Thêm sản phẩm" },
  { value: "ORDER_ITEM_UPDATED", label: "Sửa sản phẩm" },
  { value: "ORDER_ITEM_REMOVED", label: "Xóa sản phẩm" },
  { value: "BOM_EXCEL_APPLIED", label: "Áp dụng BOM Excel" },
  { value: "BOM_ITEM_UPDATED", label: "Sửa / Đổi mã NVL BOM" },
  { value: "BOM_ITEM_ADDED", label: "Thêm NVL BOM" },
  { value: "BOM_ITEM_REMOVED", label: "Xóa NVL BOM" },
  { value: "BOM_MASTER_MATERIAL_SAVED", label: "Lưu mã mới Master Data" },
  { value: "BOM_UPDATED", label: "Cập nhật BOM" },
  { value: "BOM_APPROVED", label: "Duyệt BOM" },
];

function getActionBadgeStyle(actionType: string): string {
  switch (actionType) {
    case "CONFIRM_PO_STAGING":
    case "BOM_EXCEL_APPLIED":
      return "bg-blue-50 text-blue-700 border-blue-200";
    case "ORDER_ITEM_ADDED":
    case "BOM_ITEM_ADDED":
    case "BOM_APPROVED":
      return "bg-emerald-50 text-emerald-700 border-emerald-200";
    case "ORDER_ITEM_UPDATED":
    case "BOM_ITEM_UPDATED":
    case "BOM_UPDATED":
      return "bg-amber-50 text-amber-700 border-amber-200";
    case "BOM_MASTER_MATERIAL_SAVED":
      return "bg-indigo-50 text-indigo-700 border-indigo-200";
    case "ORDER_ITEM_REMOVED":
    case "BOM_ITEM_REMOVED":
      return "bg-rose-50 text-rose-700 border-rose-200";
    default:
      return "bg-slate-100 text-slate-700 border-slate-200";
  }
}

function getRoleBadgeStyle(role: string): string {
  switch (role?.toUpperCase()) {
    case "OWNER":
      return "bg-indigo-50 text-indigo-700 border-indigo-200";
    case "SALES":
      return "bg-sky-50 text-sky-700 border-sky-200";
    case "PLANNER":
      return "bg-teal-50 text-teal-700 border-teal-200";
    default:
      return "bg-slate-100 text-slate-600 border-slate-200";
  }
}

function formatDateTimeVn(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function OrderChangeHistoryPage() {
  const [actionType, setActionType] = useState("ALL");
  const [searchKeyword, setSearchKeyword] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [pageNumber, setPageNumber] = useState(1);
  const [pageSize, setPageSize] = useState(6);
  const [selectedItem, setSelectedItem] =
    useState<OrderChangeHistoryItem | null>(null);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: [
      "order-change-history",
      actionType,
      searchKeyword,
      fromDate,
      toDate,
      pageNumber,
      pageSize,
    ],
    queryFn: () =>
      orderChangeApi.getChangeHistory({
        actionType,
        searchKeyword,
        fromDate,
        toDate,
        pageNumber,
        pageSize,
      }),
  });

  const items = data?.items ?? [];
  const totalCount = data?.totalCount ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  const handleResetFilters = () => {
    setActionType("ALL");
    setSearchKeyword("");
    setFromDate("");
    setToDate("");
    setPageNumber(1);
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] px-5 py-4">
      <div className="max-w-7xl mx-auto space-y-3.5">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-xl font-bold tracking-tight text-slate-900">
            Lịch sử thay đổi đơn hàng
          </h1>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => refetch()}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition cursor-pointer"
            >
              Làm mới
            </button>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-xs px-4 py-3">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
            <div className="md:col-span-4">
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Tìm kiếm
              </label>
              <input
                type="text"
                value={searchKeyword}
                onChange={(e) => {
                  setSearchKeyword(e.target.value);
                  setPageNumber(1);
                }}
                placeholder="Mã PO, SpaceKey, SKU, mã NVL, file Excel, người thực hiện..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              />
            </div>

            <div className="md:col-span-3">
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Loại thay đổi
              </label>
              <select
                value={actionType}
                onChange={(e) => {
                  setActionType(e.target.value);
                  setPageNumber(1);
                }}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
              >
                {ACTION_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-2">
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Từ ngày
              </label>
              <DateInputDdMmYyyy
                value={fromDate}
                onChange={(val) => {
                  setFromDate(val);
                  setPageNumber(1);
                }}
                placeholder="dd/mm/yyyy"
              />
            </div>

            <div className="md:col-span-2">
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Đến ngày
              </label>
              <DateInputDdMmYyyy
                value={toDate}
                onChange={(val) => {
                  setToDate(val);
                  setPageNumber(1);
                }}
                placeholder="dd/mm/yyyy"
              />
            </div>

            <div className="md:col-span-1">
              <button
                type="button"
                onClick={handleResetFilters}
                className="w-full px-3 py-2 text-sm font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition cursor-pointer"
              >
                Đặt lại
              </button>
            </div>
          </div>
        </div>

        {/* Data Table */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
          {isLoading ? (
            <div className="p-12 flex flex-col items-center justify-center text-slate-500 gap-3">
              <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
              <span className="text-sm">Đang tải lịch sử thay đổi...</span>
            </div>
          ) : isError ? (
            <div className="p-10 text-center text-rose-600 text-sm">
              Không thể tải lịch sử thay đổi đơn hàng. Vui lòng thử lại.
            </div>
          ) : items.length === 0 ? (
            <div className="p-12 text-center text-slate-500 text-sm">
              Chưa có bản ghi lịch sử thay đổi đơn hàng phù hợp với bộ lọc.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                    <th className="py-2.5 px-3 whitespace-nowrap">Thời gian</th>
                    <th className="py-2.5 px-3 whitespace-nowrap">
                      Đơn hàng / Space
                    </th>
                    <th className="py-2.5 px-3 whitespace-nowrap">
                      Người thực hiện
                    </th>
                    <th className="py-2.5 px-3 whitespace-nowrap">
                      Loại thay đổi
                    </th>
                    <th className="py-2.5 px-3 whitespace-nowrap">Sản phẩm</th>
                    <th className="py-2.5 px-3">Chi tiết thay đổi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs">
                  {items.map((item) => (
                    <tr
                      key={item.logId}
                      className="hover:bg-slate-50/70 transition align-middle"
                    >
                      <td className="py-2 px-3 whitespace-nowrap text-slate-600 font-mono text-[11px]">
                        {formatDateTimeVn(item.createdAt)}
                      </td>

                      <td className="py-2 px-3 whitespace-nowrap">
                        <div className="font-semibold text-slate-900 leading-tight">
                          {item.poNumber || "—"}
                        </div>
                        {(item.recordCategory === "BOM" ||
                          item.actionType.startsWith("BOM_")) &&
                        item.productSku ? (
                          item.spaceKey && item.orderItemId ? (
                            <Link
                              to={`/bom?spaceKey=${encodeURIComponent(item.spaceKey)}&orderItemId=${item.orderItemId}&sku=${encodeURIComponent(item.productSku)}`}
                              className="text-[11px] font-mono text-blue-600 hover:text-blue-800 hover:underline"
                            >
                              {item.productSku}
                            </Link>
                          ) : (
                            <span className="text-[11px] font-mono text-blue-700">
                              {item.productSku}
                            </span>
                          )
                        ) : item.spaceKey ? (
                          <Link
                            to={`/orders/spaces/${encodeURIComponent(item.spaceKey)}`}
                            className="text-[11px] font-mono text-blue-600 hover:text-blue-800 hover:underline"
                          >
                            {item.spaceKey}
                          </Link>
                        ) : null}
                      </td>

                      <td className="py-2 px-3 whitespace-nowrap">
                        <div className="font-medium text-slate-800 leading-tight">
                          {item.actorName}
                        </div>
                        {item.actorRole ? (
                          <span
                            className={`inline-flex mt-0.5 px-1.5 py-0 text-[10px] font-semibold rounded border ${getRoleBadgeStyle(
                              item.actorRole,
                            )}`}
                          >
                            {item.actorRole}
                          </span>
                        ) : null}
                      </td>

                      <td className="py-2 px-3 whitespace-nowrap">
                        <span
                          className={`inline-flex px-2 py-0.5 text-[11px] font-semibold rounded-md border ${getActionBadgeStyle(
                            item.actionType,
                          )}`}
                        >
                          {item.actionLabel}
                        </span>
                      </td>

                      <td className="py-2 px-3 min-w-[140px] max-w-[190px]">
                        {item.productSku ? (
                          <div>
                            <div className="font-mono text-[11px] font-semibold text-slate-900 leading-tight">
                              {item.productSku}
                            </div>
                            {item.productName ? (
                              <div className="text-[11px] text-slate-500 truncate mt-0.5" title={item.productName}>
                                {item.productName}
                              </div>
                            ) : null}
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>

                      <td className="py-2 px-3 min-w-[260px]">
                        <div className="flex items-center justify-between gap-2">
                          <div className="text-slate-800 text-xs font-medium line-clamp-1" title={item.summary}>
                            {item.summary}
                          </div>
                          <button
                            type="button"
                            onClick={() => setSelectedItem(item)}
                            className="text-[11px] font-semibold text-blue-600 hover:text-blue-800 hover:underline cursor-pointer shrink-0"
                          >
                            Xem chi tiết
                          </button>
                        </div>

                        {item.fieldChanges && item.fieldChanges.length > 0 ? (
                          <div className="mt-1 flex flex-wrap items-center gap-1">
                            {item.fieldChanges.slice(0, 2).map((diff, idx) => (
                              <span
                                key={`${item.logId}-${diff.fieldName}-${idx}`}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-[10px] text-slate-700 max-w-[260px] truncate"
                              >
                                <span className="font-semibold shrink-0">
                                  {diff.fieldLabel}:
                                </span>
                                {diff.oldValue ? (
                                  <span className="line-through text-rose-600 truncate">
                                    {diff.oldValue}
                                  </span>
                                ) : null}
                                {diff.oldValue && diff.newValue ? (
                                  <span className="text-slate-400 shrink-0">→</span>
                                ) : null}
                                {diff.newValue ? (
                                  <span className="font-medium text-emerald-700 truncate">
                                    {diff.newValue}
                                  </span>
                                ) : null}
                              </span>
                            ))}
                            {item.fieldChanges.length > 2 ? (
                              <span className="text-[10px] text-slate-500">
                                +{item.fieldChanges.length - 2}
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Pagination Footer */}
          <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
            <div className="flex items-center gap-3">
              <span>
                Tổng <strong className="text-slate-900">{totalCount}</strong>{" "}
                bản ghi
              </span>
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPageNumber(1);
                }}
                className="px-2 py-1 border border-slate-300 rounded bg-white text-xs"
              >
                <option value={6}>6 / trang</option>
                <option value={10}>10 / trang</option>
                <option value={20}>20 / trang</option>
                <option value={50}>50 / trang</option>
              </select>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={pageNumber <= 1}
                onClick={() => setPageNumber((p) => Math.max(1, p - 1))}
                className="px-3 py-1.5 rounded border border-slate-300 bg-white font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                Trước
              </button>
              <span className="px-2 font-medium text-slate-700">
                Trang {pageNumber} / {totalPages}
              </span>
              <button
                type="button"
                disabled={pageNumber >= totalPages}
                onClick={() =>
                  setPageNumber((p) => Math.min(totalPages, p + 1))
                }
                className="px-3 py-1.5 rounded border border-slate-300 bg-white font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              >
                Sau
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Read-only Detail Diff Modal */}
      {selectedItem ? (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          onClick={() => setSelectedItem(null)}
        >
          <div
            className="bg-white rounded-xl border border-slate-200 shadow-xl max-w-2xl w-full max-h-[85vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Chi tiết thay đổi đơn hàng
                </h2>
                <div className="text-xs text-slate-500 mt-0.5 font-mono">
                  {selectedItem.poNumber} · {selectedItem.spaceKey} ·{" "}
                  {formatDateTimeVn(selectedItem.createdAt)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedItem(null)}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 text-sm">
              <div className="grid grid-cols-2 gap-3 bg-slate-50 p-3.5 rounded-lg border border-slate-200 text-xs">
                <div>
                  <span className="text-slate-500">Người thực hiện:</span>{" "}
                  <strong className="text-slate-900">
                    {selectedItem.actorName} ({selectedItem.actorRole})
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500">Loại thay đổi:</span>{" "}
                  <span
                    className={`inline-flex px-2 py-0.5 font-semibold rounded border ${getActionBadgeStyle(
                      selectedItem.actionType,
                    )}`}
                  >
                    {selectedItem.actionLabel}
                  </span>
                </div>
                {selectedItem.productSku ? (
                  <div className="col-span-2">
                    <span className="text-slate-500">Sản phẩm:</span>{" "}
                    <strong className="font-mono text-slate-900">
                      {selectedItem.productSku}
                    </strong>
                    {selectedItem.productName
                      ? ` — ${selectedItem.productName}`
                      : ""}
                  </div>
                ) : null}
                <div className="col-span-2">
                  <span className="text-slate-500">Tóm tắt:</span>{" "}
                  <span className="text-slate-800">{selectedItem.summary}</span>
                </div>
              </div>

              {selectedItem.fieldChanges &&
              selectedItem.fieldChanges.length > 0 ? (
                <div className="border border-slate-200 rounded-lg overflow-hidden">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600">
                        <th className="py-2.5 px-3">Trường dữ liệu</th>
                        <th className="py-2.5 px-3">Giá trị gốc</th>
                        <th className="py-2.5 px-3">Giá trị mới</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {selectedItem.fieldChanges.map((diff, idx) => (
                        <tr key={`${diff.fieldName}-${idx}`}>
                          <td className="py-2.5 px-3 font-semibold text-slate-800">
                            {diff.fieldLabel}
                          </td>
                          <td className="py-2.5 px-3 text-rose-700 bg-rose-50/40">
                            {diff.oldValue || "—"}
                          </td>
                          <td className="py-2.5 px-3 text-emerald-700 bg-emerald-50/40 font-medium">
                            {diff.newValue || "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="text-xs text-slate-500 italic">
                  Không có dữ liệu so sánh từng trường cho bản ghi này.
                </div>
              )}
            </div>

            <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex justify-end">
              <button
                type="button"
                onClick={() => setSelectedItem(null)}
                className="px-4 py-2 text-sm font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 cursor-pointer"
              >
                Đóng
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
