import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { orderIntakeApi } from "../../../services/wmmsApi";
import { bomApi } from "../../bom/api/bomApi";
import type { BomDto } from "../../bom/types";
import { usePurchaseRequestDetail } from "../hooks/usePurchaseRequests";

interface PrBomViewerModalProps {
  prId: number | null;
  onClose: () => void;
}

interface ResolvedBomEntry {
  orderItemId: number;
  poNumber: string;
  spaceKey: string;
  productSku: string;
  bom: BomDto | null;
  error?: string;
}

const fmtNum = (n?: number | null) => (n ?? 0).toLocaleString("vi-VN");

/**
 * Modal cho Chủ xưởng / Planner xem trực tiếp định mức BOM & quy trình sản xuất
 * của các đơn hàng/sản phẩm phát sinh từ Phiếu yêu cầu mua hàng (PR).
 */
export default function PrBomViewerModal({ prId, onClose }: PrBomViewerModalProps) {
  const navigate = useNavigate();
  const { data: pr, isLoading: loadingPr, isError: prError } = usePurchaseRequestDetail(prId);

  const [entries, setEntries] = useState<ResolvedBomEntry[]>([]);
  const [loadingBoms, setLoadingBoms] = useState(false);

  useEffect(() => {
    if (prId === null || !pr) {
      setEntries([]);
      return;
    }

    let cancelled = false;

    const loadBoms = async () => {
      setLoadingBoms(true);
      try {
        // 1. Gom các dòng sản phẩm nguồn (orderItemId) duy nhất từ tất cả dòng vật tư trong PR
        const uniqueMap = new Map<
          number,
          { orderItemId: number; poNumber: string; spaceKey: string; productSku: string }
        >();

        for (const item of pr.items || []) {
          for (const src of item.sourceOrders || []) {
            if (src.orderItemId && src.orderItemId > 0 && !uniqueMap.has(src.orderItemId)) {
              uniqueMap.set(src.orderItemId, {
                orderItemId: src.orderItemId,
                poNumber: src.poNumber || "",
                spaceKey: src.spaceKey || "",
                productSku: src.productSku || "",
              });
            }
          }
        }

        // 2. Fallback: nếu sourceOrders chưa có orderItemId nhưng có contributingSpaceKeys -> lấy lineItems từ Space
        if (uniqueMap.size === 0 && (pr.contributingSpaceKeys || []).length > 0) {
          for (const spaceKey of pr.contributingSpaceKeys) {
            try {
              const spaceRes = await orderIntakeApi.getOrderSpaceDetail(spaceKey);
              const detail = spaceRes?.data;
              const lineItems = Array.isArray(detail?.lineItems) ? detail.lineItems : [];
              for (const li of lineItems) {
                if (li.orderItemId && !uniqueMap.has(li.orderItemId)) {
                  uniqueMap.set(li.orderItemId, {
                    orderItemId: li.orderItemId,
                    poNumber: detail?.poNumber || "",
                    spaceKey,
                    productSku: li.productSku || "",
                  });
                }
              }
            } catch {
              // Bỏ qua space không tải được
            }
          }
        }

        const targets = Array.from(uniqueMap.values());
        if (targets.length === 0) {
          if (!cancelled) setEntries([]);
          return;
        }

        const results = await Promise.all(
          targets.map(async (t): Promise<ResolvedBomEntry> => {
            try {
              const res = await bomApi.getBomByOrderItemId(t.orderItemId);
              return {
                ...t,
                bom: res?.data ?? null,
              };
            } catch (err: any) {
              return {
                ...t,
                bom: null,
                error:
                  err?.response?.data?.message ||
                  err?.message ||
                  "Không tải được dữ liệu BOM cho dòng sản phẩm này.",
              };
            }
          }),
        );

        if (!cancelled) {
          setEntries(results);
        }
      } finally {
        if (!cancelled) setLoadingBoms(false);
      }
    };

    loadBoms();
    return () => {
      cancelled = true;
    };
  }, [prId, pr]);

  if (prId === null) return null;

  const isLoading = loadingPr || loadingBoms;

  const handleOpenBomPage = (entry: ResolvedBomEntry) => {
    const params = new URLSearchParams();
    if (entry.spaceKey) params.set("spaceKey", entry.spaceKey);
    if (entry.orderItemId) params.set("orderItemId", String(entry.orderItemId));
    const sku = entry.bom?.productSku || entry.productSku;
    if (sku) params.set("sku", sku);
    onClose();
    navigate(`/bom?${params.toString()}`);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-[1px]">
      <div className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-6xl max-h-[90vh] flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Định mức BOM của phiếu{" "}
              {pr ? <span className="font-mono text-blue-700">{pr.prCode}</span> : ""}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Xem chi tiết BOM do bộ phận Kế hoạch (Planner) đã lập cho các đơn hàng liên quan đến yêu cầu mua hàng này.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 text-lg font-bold leading-none px-2 py-1 rounded-lg hover:bg-slate-200/60 transition cursor-pointer"
          >
            ✕
          </button>
        </div>

        <div className="p-6 space-y-6 overflow-y-auto">
          {isLoading && (
            <div className="py-12 text-center text-slate-400 text-sm">
              Đang tải dữ liệu BOM từ hệ thống...
            </div>
          )}

          {!isLoading && prError && (
            <div className="py-12 text-center text-rose-600 text-sm">
              Không tải được thông tin phiếu yêu cầu mua hàng.
            </div>
          )}

          {!isLoading && !prError && entries.length === 0 && (
            <div className="py-12 text-center text-slate-500 text-sm">
              Phiếu yêu cầu mua hàng này chưa có thông tin đơn hàng / BOM nguồn để hiển thị.
            </div>
          )}

          {!isLoading &&
            !prError &&
            entries.map((entry) => {
              const bom = entry.bom;
              return (
                <div
                  key={entry.orderItemId}
                  className="border border-slate-200 rounded-xl overflow-hidden bg-white shadow-2xs"
                >
                  <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-slate-900 text-sm">
                          {bom?.productName || `Sản phẩm #${entry.orderItemId}`}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 font-mono text-xs font-semibold">
                          SKU: {bom?.productSku || entry.productSku || "—"}
                        </span>
                        {entry.poNumber && (
                          <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 font-mono text-xs font-semibold">
                            {entry.poNumber}
                          </span>
                        )}
                        {entry.spaceKey && (
                          <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-600 font-mono text-xs">
                            {entry.spaceKey}
                          </span>
                        )}
                      </div>
                      {bom && (
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                          <span>
                            Số lượng đặt:{" "}
                            <strong className="text-slate-900">{fmtNum(bom.orderedQty)}</strong>
                          </span>
                          <span>
                            Hao hụt:{" "}
                            <strong className="text-amber-700">
                              {fmtNum(bom.scrapRatePercent)}%
                            </strong>
                          </span>
                          {bom.dimensionsCm && (
                            <span>
                              Kích thước:{" "}
                              <strong className="text-slate-800">{bom.dimensionsCm}</strong>
                            </span>
                          )}
                          <span>
                            Người lập BOM:{" "}
                            <strong className="text-slate-800">
                              {bom.creatorName || "Kế hoạch"}
                            </strong>
                          </span>
                          {bom.bomStatusText && (
                            <span>
                              Trạng thái:{" "}
                              <strong className="text-blue-700">{bom.bomStatusText}</strong>
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => handleOpenBomPage(entry)}
                      className="px-3.5 py-1.5 bg-white hover:bg-blue-50 text-blue-700 border border-blue-200 text-xs font-semibold rounded-lg transition shrink-0 cursor-pointer"
                    >
                      Mở trang BOM chi tiết →
                    </button>
                  </div>

                  {!bom ? (
                    <div className="p-5 text-sm text-rose-600">
                      {entry.error || "Chưa có định mức BOM cho sản phẩm này."}
                    </div>
                  ) : (
                    <>
                      <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse">
                          <thead>
                            <tr className="border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                              <th className="py-3 px-4">Nguyên vật liệu</th>
                              <th className="py-3 px-4">Nhóm</th>
                              <th className="py-3 px-4">Chi tiết / Cấu kiện</th>
                              <th className="py-3 px-4 text-right">Định mức Net / 1 SP</th>
                              <th className="py-3 px-4 text-right">Tổng nhu cầu (có hao hụt)</th>
                              <th className="py-3 px-4 text-right">Tồn khả dụng</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200 text-sm">
                            {(bom.bomDetails || []).length === 0 ? (
                              <tr>
                                <td colSpan={6} className="py-6 text-center text-slate-500">
                                  BOM chưa có dòng nguyên vật liệu nào.
                                </td>
                              </tr>
                            ) : (
                              bom.bomDetails.map((d) => (
                                <tr key={d.bomDetailId} className="hover:bg-slate-50/70">
                                  <td className="py-3 px-4">
                                    <div className="font-semibold text-slate-900">
                                      {d.materialName}
                                    </div>
                                    <div className="font-mono text-xs text-slate-500">
                                      {d.materialCode}
                                    </div>
                                  </td>
                                  <td className="py-3 px-4 text-xs text-slate-600">
                                    {d.materialGroup || "—"}
                                  </td>
                                  <td className="py-3 px-4 text-xs text-slate-600">
                                    {d.subAssemblyName || d.componentDimensionSpec || "—"}
                                  </td>
                                  <td className="py-3 px-4 text-right tabular-nums text-slate-800">
                                    {fmtNum(d.netQtyPerUnit)} {d.unitOfMeasure}
                                  </td>
                                  <td className="py-3 px-4 text-right tabular-nums font-bold text-slate-900">
                                    {fmtNum(d.grossTotalDemand)} {d.unitOfMeasure}
                                  </td>
                                  <td
                                    className={`py-3 px-4 text-right tabular-nums font-semibold ${
                                      d.isShortage ? "text-rose-600" : "text-emerald-700"
                                    }`}
                                  >
                                    {d.availableStock !== undefined
                                      ? `${fmtNum(d.availableStock)} ${d.unitOfMeasure}`
                                      : "—"}
                                  </td>
                                </tr>
                              ))
                            )}
                          </tbody>
                        </table>
                      </div>

                      {(bom.routingStages || []).length > 0 && (
                        <div className="px-5 py-3 bg-slate-50/70 border-t border-slate-200">
                          <div className="text-xs font-semibold text-slate-500 mb-2">
                            Quy trình sản xuất ({bom.routingStages.length} công đoạn):
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {bom.routingStages.map((st, idx) => (
                              <span
                                key={`${st.stageId}-${st.stageSequence}`}
                                className="inline-flex items-center gap-1 text-xs"
                              >
                                <span
                                  className={`px-2 py-0.5 rounded-full font-medium border ${
                                    st.isHoldPoint
                                      ? "bg-amber-50 text-amber-800 border-amber-200 font-semibold"
                                      : "bg-white text-slate-700 border-slate-200"
                                  }`}
                                >
                                  {st.stageSequence}. {st.stageName}
                                  {st.isHoldPoint ? " (Hold Point)" : ""}
                                </span>
                                {idx < bom.routingStages.length - 1 && (
                                  <span className="text-slate-400">→</span>
                                )}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            })}
        </div>

        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex items-center justify-end shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-sm font-semibold rounded-lg transition cursor-pointer"
          >
            Đóng
          </button>
        </div>
      </div>
    </div>
  );
}
