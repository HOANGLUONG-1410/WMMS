import { useMemo, useState } from "react";
import { useFinishedGoodsInventory } from "../../inventory/hooks/useInventory";
import { useWmmsRealtime } from "../../notifications/hooks/useWmmsRealtime";
import type { FinishedGoodsInventoryEntryDto } from "../../inventory/types";

const parseUtcDate = (v?: string | null): Date | null => {
  if (!v) return null;
  const trimmed = v.trim();
  const hasTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
  const normalized = hasTz ? trimmed : `${trimmed}Z`;
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? null : d;
};

const fmtDateTime = (v?: string | null) => {
  if (!v) return "—";
  const d = parseUtcDate(v);
  return !d
    ? v
    : d.toLocaleString("vi-VN", {
        timeZone: "Asia/Ho_Chi_Minh",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
};

const fmtDate = (v?: string | null) => {
  if (!v) return "—";
  const d = parseUtcDate(v);
  return !d
    ? v
    : d.toLocaleDateString("vi-VN", {
        timeZone: "Asia/Ho_Chi_Minh",
      });
};

export default function FinishedGoodsWarehousePage() {
  const [activeTab, setActiveTab] = useState<"orders" | "skus">("orders");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [selectedOrderKey, setSelectedOrderKey] = useState<string | null>(null);

  const { data, isLoading, isError, refetch } = useFinishedGoodsInventory(search);

  // Đồng bộ real-time qua SignalR khi Tổ trưởng xác nhận hoàn tất & nhập kho thành phẩm hoặc có cập nhật QC/đơn hàng
  useWmmsRealtime(["FINISHED_GOODS", "QC_", "PRODUCTION", "GOODS_", "ORDER_"], () => {
    void refetch();
  });

  const orderGroups = useMemo(() => {
    const receipts = data?.receipts ?? [];
    const map = new Map<
      string,
      {
        orderKey: string;
        orderId: number;
        poNumber: string;
        customerName: string;
        orderStatus: string;
        totalQty: number;
        batchCount: number;
        latestReceivedAt: string;
        entries: FinishedGoodsInventoryEntryDto[];
      }
    >();

    for (const r of receipts) {
      const key = `${r.orderId}-${r.poNumber}`;
      const existing = map.get(key);
      if (!existing) {
        map.set(key, {
          orderKey: key,
          orderId: r.orderId,
          poNumber: r.poNumber || `ORDER-${r.orderId}`,
          customerName: r.customerName,
          orderStatus: r.orderStatus,
          totalQty: r.quantity,
          batchCount: 1,
          latestReceivedAt: r.receivedAt,
          entries: [r],
        });
      } else {
        existing.totalQty += r.quantity;
        existing.batchCount += 1;
        existing.entries.push(r);
        if (new Date(r.receivedAt) > new Date(existing.latestReceivedAt)) {
          existing.latestReceivedAt = r.receivedAt;
        }
      }
    }

    return Array.from(map.values()).sort(
      (a, b) => new Date(b.latestReceivedAt).getTime() - new Date(a.latestReceivedAt).getTime(),
    );
  }, [data?.receipts]);

  const effectiveSelectedKey =
    selectedOrderKey !== null && orderGroups.some((g) => g.orderKey === selectedOrderKey)
      ? selectedOrderKey
      : orderGroups[0]?.orderKey ?? null;

  const selectedOrder = orderGroups.find((g) => g.orderKey === effectiveSelectedKey) ?? null;

  return (
    <div className="max-w-[1400px] mx-auto space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl md:text-2xl font-extrabold text-slate-900 tracking-tight">
            Kho thành phẩm
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Quản lý các đơn hàng và lô sản phẩm đã hoàn tất sản xuất (DONE) và nhập vào kho lưu trữ thành phẩm.
          </p>
        </div>

        <button
          type="button"
          onClick={() => refetch()}
          className="px-4 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-sm font-semibold rounded-lg transition shadow-2xs cursor-pointer"
        >
          Làm mới dữ liệu
        </button>
      </div>

      {/* KPI tổng quan */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
          <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Tổng thành phẩm đã nhập kho
          </div>
          <div className="text-2xl font-extrabold text-emerald-700 mt-2">
            {(data?.totalFinishedQty ?? 0).toLocaleString("vi-VN")} SP
          </div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
          <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Số đơn hàng có thành phẩm
          </div>
          <div className="text-2xl font-extrabold text-slate-900 mt-2">
            {orderGroups.length} đơn
          </div>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
          <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
            Số lô thành phẩm đã nhập
          </div>
          <div className="text-2xl font-extrabold text-slate-900 mt-2">
            {data?.totalCompletedBatchesCount ?? 0} lô ({data?.totalSkuCount ?? 0} SKU)
          </div>
        </div>
      </div>

      {/* Tabs + Tìm kiếm */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setActiveTab("orders")}
            className={`px-4 py-2 rounded-lg text-sm font-bold transition cursor-pointer ${
              activeTab === "orders"
                ? "bg-blue-600 text-white shadow-xs"
                : "bg-white text-slate-600 border border-slate-200 hover:bg-slate-50"
            }`}
          >
            Nhập kho theo Đơn hàng ({orderGroups.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("skus")}
            className={`px-4 py-2 rounded-lg text-sm font-bold transition cursor-pointer ${
              activeTab === "skus"
                ? "bg-blue-600 text-white shadow-xs"
                : "bg-white text-slate-600 border border-slate-200 hover:bg-slate-50"
            }`}
          >
            Tồn kho theo mã SKU ({data?.totalSkuCount ?? 0})
          </button>
        </div>

        <div className="flex gap-2 w-full sm:w-auto">
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && setSearch(searchInput.trim())}
            placeholder="Tìm mã PO, mã lô, SKU..."
            className="flex-1 sm:w-64 px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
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

      {activeTab === "orders" ? (
        <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
          {/* Cột trái: Danh sách đơn hàng đã có lô DONE nhập kho */}
          <div className="lg:col-span-2 bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h2 className="text-base font-bold text-slate-900">Đơn hàng đã nhập kho thành phẩm</h2>
            </div>

            <div className="max-h-[580px] overflow-y-auto divide-y divide-slate-200">
              {isLoading && (
                <div className="py-10 text-center text-slate-400 text-sm">Đang tải danh sách đơn hàng...</div>
              )}
              {isError && (
                <div className="py-10 text-center text-rose-600 text-sm">Không tải được dữ liệu kho thành phẩm.</div>
              )}
              {!isLoading && !isError && orderGroups.length === 0 && (
                <div className="py-10 text-center text-slate-500 text-sm">
                  Chưa có đơn hàng hoặc lô sản xuất nào hoàn tất nhập kho thành phẩm.
                </div>
              )}
              {orderGroups.map((ord) => (
                <button
                  key={ord.orderKey}
                  type="button"
                  onClick={() => setSelectedOrderKey(ord.orderKey)}
                  className={`w-full text-left px-5 py-4 transition hover:bg-slate-50 cursor-pointer ${
                    ord.orderKey === effectiveSelectedKey
                      ? "bg-blue-50 border-l-4 border-blue-600"
                      : "border-l-4 border-transparent"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-bold text-slate-900">{ord.poNumber}</span>
                    <span className="text-xs font-bold px-2 py-0.5 rounded-full border bg-emerald-50 text-emerald-800 border-emerald-200">
                      {ord.totalQty.toLocaleString("vi-VN")} SP
                    </span>
                  </div>
                  <div className="text-sm text-slate-700 mt-1">{ord.customerName || "Khách hàng"}</div>
                  <div className="text-xs text-slate-500 mt-1 flex items-center justify-between">
                    <span>Nhập gần nhất: {fmtDate(ord.latestReceivedAt)}</span>
                    <span className="font-semibold text-blue-700">{ord.batchCount} lô đã nhập</span>
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* Cột phải: Chi tiết các lô thành phẩm của đơn hàng đã chọn */}
          <div className="lg:col-span-3 bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
            {!selectedOrder ? (
              <div className="h-full min-h-[320px] flex items-center justify-center text-slate-400 text-sm px-6 text-center">
                Chọn một đơn hàng ở bên trái để xem chi tiết các lô thành phẩm đã nhập kho.
              </div>
            ) : (
              <div>
                <div className="px-6 py-4 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">
                      Chi tiết nhập kho thành phẩm — <span className="font-mono">{selectedOrder.poNumber}</span>
                    </h2>
                    <p className="text-sm text-slate-500 mt-0.5">
                      Khách hàng: {selectedOrder.customerName || "—"} · Tổng đã nhập{" "}
                      <strong className="text-emerald-700">{selectedOrder.totalQty.toLocaleString("vi-VN")} SP</strong>
                    </p>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-sm">
                    <thead>
                      <tr className="border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                        <th className="py-3 px-5">Ngày nhập kho</th>
                        <th className="py-3 px-4">Sản phẩm</th>
                        <th className="py-3 px-4">Vị trí lưu trữ</th>
                        <th className="py-3 px-4">Ghi chú bàn giao</th>
                        <th className="py-3 px-5 text-right">SL nhập kho</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {selectedOrder.entries.map((entry) => (
                        <tr key={entry.batchId} className="hover:bg-slate-50">
                          <td className="py-3 px-5 text-slate-600 whitespace-nowrap">
                            {fmtDateTime(entry.receivedAt)}
                          </td>
                          <td className="py-3 px-4">
                            <div className="font-semibold text-slate-900">{entry.productName}</div>
                            <div className="font-mono text-xs text-slate-500">{entry.productCode}</div>
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <span className="px-2 py-0.5 text-xs font-mono font-semibold bg-slate-100 text-slate-800 border border-slate-200 rounded">
                              {entry.warehouseLocation}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-xs text-slate-600 max-w-xs">
                            {entry.handoverNote || "—"}
                          </td>
                          <td className="py-3 px-5 text-right font-bold text-emerald-700 whitespace-nowrap">
                            +{entry.quantity.toLocaleString("vi-VN")} SP
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* Tab 2: Tồn kho thành phẩm theo SKU */
        <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 bg-slate-50">
            <h2 className="text-base font-bold text-slate-900">Tồn kho thành phẩm theo mã sản phẩm (SKU)</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                  <th className="py-3 px-6">Mã SKU</th>
                  <th className="py-3 px-4">Tên sản phẩm</th>
                  <th className="py-3 px-4">Vị trí kho</th>
                  <th className="py-3 px-4 text-center">Số lô đã nhập</th>
                  <th className="py-3 px-4">Nhập gần nhất</th>
                  <th className="py-3 px-6 text-right">Tổng tồn thành phẩm</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {isLoading ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-400">Đang tải dữ liệu...</td>
                  </tr>
                ) : (data?.skuSummaries.length ?? 0) === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-500">Chưa có thành phẩm nào nhập kho.</td>
                  </tr>
                ) : (
                  data?.skuSummaries.map((sku) => (
                    <tr key={sku.productCode} className="hover:bg-slate-50">
                      <td className="py-3.5 px-6 font-mono font-bold text-slate-900">{sku.productCode}</td>
                      <td className="py-3.5 px-4 font-semibold text-slate-800">{sku.productName}</td>
                      <td className="py-3.5 px-4">
                        <div className="flex flex-wrap gap-1">
                          {sku.warehouseLocations.map((loc) => (
                            <span key={loc} className="px-2 py-0.5 text-xs font-mono font-semibold bg-slate-100 text-slate-800 border border-slate-200 rounded">
                              {loc}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-center font-semibold text-slate-700">{sku.batchCount}</td>
                      <td className="py-3.5 px-4 text-slate-600">{fmtDateTime(sku.latestReceivedAt)}</td>
                      <td className="py-3.5 px-6 text-right font-extrabold text-emerald-700">
                        +{sku.totalQty.toLocaleString("vi-VN")} SP
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
