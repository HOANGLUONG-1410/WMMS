import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { poStatusLabel } from "../../../lib/statusLabels";
import { useGoodsReceiptHistory, useWarehouseDailyHistory } from "../hooks/useWarehouse";
import { useWmmsRealtime } from "../../notifications/hooks/useWmmsRealtime";
import { formatDotNumber } from "../../../lib/numberFormat";
import type { GoodsReceiptHistoryItem } from "../types";

const fmtNum = (n?: number | null) => formatDotNumber(n, 6);

const parseUtcDate = (v?: string | null): Date | null => {
  if (!v) return null;
  const trimmed = v.trim();
  const hasTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
  const normalized = hasTz ? trimmed : `${trimmed}Z`;
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? null : d;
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

export default function WarehouseHistoryPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const initialTab = searchParams.get("tab") === "daily" ? "daily" : "receipts";
  const initialTxParam = searchParams.get("txType");
  const initialTxType: "" | "IN_RECEIPT" | "OUT_ISSUE" | "IN_RETURN" =
    initialTxParam === "IN_RECEIPT" ||
    initialTxParam === "OUT_ISSUE" ||
    initialTxParam === "IN_RETURN"
      ? initialTxParam
      : "";
  const [activeTab, setActiveTab] = useState<"receipts" | "daily">(initialTab);

  // Đồng bộ real-time qua SignalR khi Thủ kho xác nhận nhập kho (GRN), xuất kho vật tư, trả nguyên liệu hoặc có cập nhật PO/kho
  useWmmsRealtime(
    ["GRN", "GOODS_ISSUED", "PO_", "INVENTORY", "READY_FOR_GOODS_ISSUE", "PRODUCTION", "UNUSED_SCRAP_RETURNED"],
    () => {
      void queryClient.invalidateQueries({ queryKey: ["warehouse", "goods-receipts-history"] });
      void queryClient.invalidateQueries({ queryKey: ["warehouse", "daily-history"] });
    },
  );

  // Bộ lọc Tab 1: Lịch sử nhận hàng theo đơn PO
  const [receiptSearchInput, setReceiptSearchInput] = useState("");
  const [receiptSearch, setReceiptSearch] = useState("");
  const [selectedPoId, setSelectedPoId] = useState<number | null>(null);

  // Bộ lọc Tab 2: Nhật ký nhập/xuất/trả vật liệu theo ngày (mặc định thu gọn, bấm vào ngày mới xổ xuống)
  const [expandedDates, setExpandedDates] = useState<Record<string, boolean>>({});
  const toggleDateGroup = (dateKey: string) => {
    setExpandedDates((prev) => ({ ...prev, [dateKey]: !prev[dateKey] }));
  };
  const [dailyTxType, setDailyTxType] = useState<"" | "IN_RECEIPT" | "OUT_ISSUE" | "IN_RETURN">(initialTxType);

  useEffect(() => {
    const tabParam = searchParams.get("tab");
    const txParam = searchParams.get("txType");
    if (tabParam === "daily") {
      setActiveTab("daily");
    }
    if (txParam === "IN_RECEIPT" || txParam === "OUT_ISSUE" || txParam === "IN_RETURN") {
      setDailyTxType(txParam);
      setDailyPage(1);
    }
  }, [searchParams]);
  const [dailySearchInput, setDailySearchInput] = useState("");
  const [dailySearch, setDailySearch] = useState("");
  const [dailyFromDate, setDailyFromDate] = useState("");
  const [dailyToDate, setDailyToDate] = useState("");
  const [dailyPage, setDailyPage] = useState(1);

  const {
    data: receiptPaged,
    isLoading: isLoadingReceipts,
    isError: isErrorReceipts,
  } = useGoodsReceiptHistory({
    search: receiptSearch || undefined,
    page: 1,
    pageSize: 100,
  });

  const {
    data: dailyPaged,
    isLoading: isLoadingDaily,
    isError: isErrorDaily,
  } = useWarehouseDailyHistory({
    txType: dailyTxType || undefined,
    search: dailySearch || undefined,
    fromDate: dailyFromDate || undefined,
    toDate: dailyToDate || undefined,
    page: dailyPage,
    pageSize: 10,
  });

  // Gom nhóm các phiếu GRN theo từng đơn PO ở danh sách bên trái
  const poSummaries = useMemo(() => {
    const items = receiptPaged?.items ?? [];
    const map = new Map<
      number,
      {
        poId: number;
        poCode: string;
        supplierName: string;
        poStatus: string;
        poStatusLabel?: string;
        latestCommittedAt: string;
        receiptCount: number;
        receipts: GoodsReceiptHistoryItem[];
      }
    >();

    for (const r of items) {
      const existing = map.get(r.poId);
      if (!existing) {
        map.set(r.poId, {
          poId: r.poId,
          poCode: r.poCode,
          supplierName: r.supplierName,
          poStatus: r.poStatus,
          poStatusLabel: r.poStatusLabel,
          latestCommittedAt: r.committedAt,
          receiptCount: 1,
          receipts: [r],
        });
      } else {
        existing.receiptCount += 1;
        existing.receipts.push(r);
        if (new Date(r.committedAt) > new Date(existing.latestCommittedAt)) {
          existing.latestCommittedAt = r.committedAt;
        }
      }
    }

    return Array.from(map.values());
  }, [receiptPaged?.items]);

  const effectiveSelectedPoId =
    selectedPoId !== null && poSummaries.some((p) => p.poId === selectedPoId)
      ? selectedPoId
      : poSummaries[0]?.poId ?? null;

  const selectedPoGroup =
    poSummaries.find((p) => p.poId === effectiveSelectedPoId) ?? null;

  const dailyGroups = dailyPaged?.items ?? [];
  const dailyTotalCount = dailyPaged?.totalCount ?? 0;
  const dailyTotalPages = Math.max(1, Math.ceil(dailyTotalCount / 10));

  return (
    <div className="max-w-[1400px] mx-auto space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl md:text-2xl font-extrabold text-slate-900 tracking-tight">
            Lịch sử nhận hàng &amp; xuất vật liệu kho
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Theo dõi từng đợt nhận hàng theo đơn mua hàng (PO/GRN) và nhật ký nhập – xuất vật liệu chi tiết theo từng ngày.
          </p>
        </div>
        <button
          type="button"
          onClick={() => navigate("/warehouse/receipts")}
          className="px-4 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-sm font-semibold rounded-lg transition shadow-2xs cursor-pointer"
        >
          ← Quay lại Nhập kho &amp; xác nhận
        </button>
      </div>

      {/* Tabs chuyển chế độ xem */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        <button
          type="button"
          onClick={() => setActiveTab("receipts")}
          className={`px-4 py-2 rounded-lg text-sm font-bold transition cursor-pointer ${
            activeTab === "receipts"
              ? "bg-blue-600 text-white shadow-xs"
              : "bg-white text-slate-600 border border-slate-200 hover:bg-slate-50"
          }`}
        >
          Lịch sử nhận hàng theo đơn (PO)
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("daily")}
          className={`px-4 py-2 rounded-lg text-sm font-bold transition cursor-pointer ${
            activeTab === "daily"
              ? "bg-blue-600 text-white shadow-xs"
              : "bg-white text-slate-600 border border-slate-200 hover:bg-slate-50"
          }`}
        >
          Nhật ký nhập &amp; xuất vật liệu theo ngày
        </button>
      </div>

      {activeTab === "receipts" ? (
        <div className="grid grid-cols-1 lg:grid-cols-5 gap-6">
          {/* Cột trái: Danh sách đơn PO đã nhận hàng */}
          <div className="lg:col-span-2 bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 space-y-3">
              <h2 className="text-base font-bold text-slate-900">Đơn mua hàng đã có lịch sử nhận</h2>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={receiptSearchInput}
                  onChange={(e) => setReceiptSearchInput(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && setReceiptSearch(receiptSearchInput.trim())}
                  placeholder="Tìm mã PO, mã GRN, NCC..."
                  className="flex-1 px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <button
                  type="button"
                  onClick={() => setReceiptSearch(receiptSearchInput.trim())}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg transition cursor-pointer"
                >
                  Tìm
                </button>
              </div>
            </div>

            <div className="max-h-[580px] overflow-y-auto divide-y divide-slate-200">
              {isLoadingReceipts && (
                <div className="py-10 text-center text-slate-400 text-sm">Đang tải lịch sử nhận hàng...</div>
              )}
              {isErrorReceipts && (
                <div className="py-10 text-center text-rose-600 text-sm">Không tải được dữ liệu lịch sử nhận hàng.</div>
              )}
              {!isLoadingReceipts && !isErrorReceipts && poSummaries.length === 0 && (
                <div className="py-10 text-center text-slate-500 text-sm">Chưa có phiếu nhận hàng nào khớp điều kiện lọc.</div>
              )}
              {poSummaries.map((po) => (
                <button
                  key={po.poId}
                  type="button"
                  onClick={() => setSelectedPoId(po.poId)}
                  className={`w-full text-left px-5 py-4 transition hover:bg-slate-50 cursor-pointer ${
                    po.poId === effectiveSelectedPoId
                      ? "bg-blue-50 border-l-4 border-blue-600"
                      : "border-l-4 border-transparent"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-bold text-slate-900">{po.poCode}</span>
                    <span className="text-xs font-bold px-2 py-0.5 rounded-full border bg-emerald-50 text-emerald-800 border-emerald-200">
                      {po.poStatusLabel || poStatusLabel(po.poStatus)}
                    </span>
                  </div>
                  <div className="text-sm text-slate-700 mt-1">{po.supplierName}</div>
                  <div className="text-xs text-slate-500 mt-1 flex items-center justify-between">
                    <span>Nhận gần nhất: {fmtDate(po.latestCommittedAt)}</span>
                    <span className="font-semibold text-blue-700">{po.receiptCount} lần nhận</span>
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* Cột phải: Chi tiết lịch sử từng ngày nhận đơn */}
          <div className="lg:col-span-3 bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
            {!selectedPoGroup ? (
              <div className="h-full min-h-[320px] flex items-center justify-center text-slate-400 text-sm px-6 text-center">
                Chọn một đơn mua hàng bên trái để xem lịch sử từng ngày nhận hàng.
              </div>
            ) : (
              <div>
                <div className="px-6 py-4 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">
                      Lịch sử nhận hàng đơn <span className="font-mono">{selectedPoGroup.poCode}</span>
                    </h2>
                    <p className="text-sm text-slate-500 mt-0.5">
                      Nhà cung cấp: {selectedPoGroup.supplierName} · Tổng cộng {selectedPoGroup.receiptCount} đợt nhận
                    </p>
                  </div>
                </div>

                <div className="p-6 space-y-5 max-h-[600px] overflow-y-auto">
                  {selectedPoGroup.receipts.map((grn) => (
                    <div key={grn.grnId} className="border border-slate-200 rounded-xl overflow-hidden">
                      <div className="px-4 py-3 bg-[#F8FAFC] border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <span className="px-2.5 py-1 rounded-md bg-blue-100 text-blue-800 font-mono text-xs font-bold">
                            {grn.grnCode}
                          </span>
                          <span className="text-sm font-bold text-slate-900">
                            Ngày nhận: {fmtDateTime(grn.committedAt)}
                          </span>
                        </div>
                        <div className="text-xs text-slate-600">
                          Thủ kho: <span className="font-semibold text-slate-800">{grn.warehouseKeeperName}</span>
                        </div>
                      </div>

                      <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse text-sm">
                          <thead>
                            <tr className="border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500">
                              <th className="py-2.5 px-4">Mã vật tư</th>
                              <th className="py-2.5 px-4">Tên vật tư</th>
                              <th className="py-2.5 px-3 text-center">ĐVT</th>
                              <th className="py-2.5 px-4 text-right">SL thực nhận</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200">
                            {grn.lines.length === 0 ? (
                              <tr>
                                <td colSpan={4} className="py-4 px-4 text-center text-slate-400 text-xs">
                                  Không có dòng vật tư chi tiết.
                                </td>
                              </tr>
                            ) : (
                              grn.lines.map((line, idx) => (
                                <tr key={`${grn.grnId}-${line.materialId}-${idx}`}>
                                  <td className="py-2.5 px-4 font-mono text-xs font-bold text-slate-800">
                                    {line.materialCode}
                                  </td>
                                  <td className="py-2.5 px-4 text-slate-800">{line.materialName}</td>
                                  <td className="py-2.5 px-3 text-center text-slate-600">{line.unitOfMeasure}</td>
                                  <td className="py-2.5 px-4 text-right font-bold text-emerald-700">
                                    +{fmtNum(line.receivedQty)}
                                  </td>
                                </tr>
                              ))
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* Tab 2: Nhật ký nhập & xuất vật liệu theo từng ngày */
        <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-end gap-3 bg-slate-50">
            <div className="flex-1 min-w-[220px]">
              <label className="block text-xs font-semibold text-slate-600 mb-1">Tìm chứng từ / vật tư</label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={dailySearchInput}
                  onChange={(e) => setDailySearchInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      setDailyPage(1);
                      setDailySearch(dailySearchInput.trim());
                    }
                  }}
                  placeholder="Mã GRN, mã đơn hàng, mã/tên vật tư..."
                  className="flex-1 px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <button
                  type="button"
                  onClick={() => {
                    setDailyPage(1);
                    setDailySearch(dailySearchInput.trim());
                  }}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg transition cursor-pointer"
                >
                  Lọc
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Loại biến động</label>
              <select
                value={dailyTxType}
                onChange={(e) => {
                  setDailyPage(1);
                  setDailyTxType(e.target.value as "" | "IN_RECEIPT" | "OUT_ISSUE" | "IN_RETURN");
                }}
                className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
              >
                <option value="">Tất cả (Nhập, Xuất &amp; Trả)</option>
                <option value="IN_RECEIPT">Nhập vật liệu (GRN)</option>
                <option value="OUT_ISSUE">Xuất vật liệu sản xuất</option>
                <option value="IN_RETURN">Trả nguyên liệu</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Từ ngày</label>
              <input
                type="date"
                value={dailyFromDate}
                onChange={(e) => {
                  setDailyPage(1);
                  setDailyFromDate(e.target.value);
                }}
                className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Đến ngày</label>
              <input
                type="date"
                value={dailyToDate}
                onChange={(e) => {
                  setDailyPage(1);
                  setDailyToDate(e.target.value);
                }}
                className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          <div className="p-6 space-y-5">
            {isLoadingDaily && (
              <div className="py-10 text-center text-slate-400 text-sm">Đang tải nhật ký theo ngày...</div>
            )}
            {isErrorDaily && (
              <div className="py-10 text-center text-rose-600 text-sm">Không tải được nhật ký nhập xuất kho.</div>
            )}
            {!isLoadingDaily && !isErrorDaily && dailyGroups.length === 0 && (
              <div className="py-10 text-center text-slate-500 text-sm">
                Không có lịch sử nhập hoặc xuất vật liệu nào khớp điều kiện lọc.
              </div>
            )}

            {dailyGroups.map((group) => {
              const isExpanded = Boolean(expandedDates[group.date]);
              return (
                <div key={group.date} className="border border-slate-200 rounded-xl overflow-hidden">
                  <button
                    type="button"
                    onClick={() => toggleDateGroup(group.date)}
                    aria-expanded={isExpanded}
                    className={`w-full px-4 py-3 bg-[#F8FAFC] hover:bg-slate-100/80 transition flex flex-wrap items-center justify-between gap-2 text-left cursor-pointer ${
                      isExpanded ? "border-b border-slate-200" : ""
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <svg
                        className={`w-4 h-4 text-slate-500 transition-transform duration-150 ${
                          isExpanded ? "rotate-90" : ""
                        }`}
                        fill="none"
                        stroke="currentColor"
                        strokeWidth={2.2}
                        viewBox="0 0 24 24"
                      >
                        <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                      </svg>
                      <span className="text-sm font-extrabold text-slate-900">
                        Ngày {fmtDate(group.date)}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-xs font-bold">
                      <span className="px-2.5 py-1 rounded-full bg-blue-100 text-blue-800 border border-blue-200">
                        +{group.totalReceiptsCount} lượt nhập
                      </span>
                      <span className="px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 border border-amber-200">
                        −{group.totalIssuesCount} lượt xuất
                      </span>
                      {(group.totalReturnsCount ?? 0) > 0 && (
                        <span className="px-2.5 py-1 rounded-full bg-teal-100 text-teal-800 border border-teal-200">
                          +{group.totalReturnsCount} lượt trả nguyên liệu
                        </span>
                      )}
                    </div>
                  </button>

                  {isExpanded && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-sm">
                        <thead>
                          <tr className="border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500">
                            <th className="py-2.5 px-4">Thời gian</th>
                            <th className="py-2.5 px-4">Loại</th>
                            <th className="py-2.5 px-4">Chứng từ / Đơn</th>
                            <th className="py-2.5 px-4">Vật tư</th>
                            <th className="py-2.5 px-4">Người thực hiện</th>
                            <th className="py-2.5 px-4 text-right">Số lượng</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {group.items.map((item) => {
                            const isReceipt = item.txType === "IN_RECEIPT";
                            const isReturn = item.txType === "IN_RETURN";
                            const isInbound = isReceipt || isReturn;
                            return (
                              <tr key={item.transactionId} className="hover:bg-slate-50">
                                <td className="py-2.5 px-4 text-slate-600 whitespace-nowrap">
                                  {fmtDateTime(item.createdAt)}
                                </td>
                                <td className="py-2.5 px-4 whitespace-nowrap">
                                  <span
                                    className={`inline-block px-2 py-0.5 text-xs font-bold rounded-full border ${
                                      isReturn
                                        ? "bg-teal-100 text-teal-800 border-teal-200"
                                        : isReceipt
                                          ? "bg-blue-100 text-blue-800 border-blue-200"
                                          : "bg-amber-100 text-amber-800 border-amber-200"
                                    }`}
                                  >
                                    {item.txTypeLabel}
                                  </span>
                                </td>
                                <td className="py-2.5 px-4 whitespace-nowrap">
                                  <span className="font-mono text-xs font-bold text-slate-800">
                                    {item.referenceCode || "—"}
                                  </span>
                                  {item.poCode && (
                                    <span className="ml-2 text-xs text-slate-500">(PO: {item.poCode})</span>
                                  )}
                                </td>
                                <td className="py-2.5 px-4">
                                  <div className="font-semibold text-slate-900">{item.materialName}</div>
                                  <div className="font-mono text-xs text-slate-500">{item.materialCode}</div>
                                </td>
                                <td className="py-2.5 px-4 text-slate-600 text-xs">
                                  {item.actorName || "Thủ kho"}
                                </td>
                                <td
                                  className={`py-2.5 px-4 text-right font-bold whitespace-nowrap ${
                                    isInbound ? "text-emerald-700" : "text-rose-600"
                                  }`}
                                >
                                  {isInbound ? "+" : "−"}
                                  {fmtNum(item.quantity)} {item.unitOfMeasure}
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
            })}

            {dailyTotalPages > 1 && (
              <div className="flex items-center justify-between pt-2 border-t border-slate-200 text-sm">
                <span className="text-slate-500">
                  Trang {dailyPage} / {dailyTotalPages} ({dailyTotalCount} ngày có phát sinh)
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={dailyPage <= 1}
                    onClick={() => setDailyPage((p) => Math.max(1, p - 1))}
                    className="px-3 py-1.5 border border-slate-300 rounded-lg disabled:opacity-40"
                  >
                    Trước
                  </button>
                  <button
                    type="button"
                    disabled={dailyPage >= dailyTotalPages}
                    onClick={() => setDailyPage((p) => Math.min(dailyTotalPages, p + 1))}
                    className="px-3 py-1.5 border border-slate-300 rounded-lg disabled:opacity-40"
                  >
                    Sau
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
