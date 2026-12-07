import { useEffect, useState } from "react";
import { useSession } from "../../auth/store/SessionContext";
import { ROLES } from "../../../constants/roles";
import { prStatusLabel } from "../../../lib/statusLabels";
import { useApprovePr, usePurchaseRequestDetail } from "../hooks/usePurchaseRequests";
import { prStatusBadgeClass } from "../types";
import RejectPrModal from "./RejectPrModal";

interface PrDetailModalProps {
  prId: number | null;
  onClose: () => void;
  onSuccess: (message: string) => void;
  onOpenBom?: (prId: number) => void;
}

const fmtDate = (v?: string | null) => {
  if (!v) return "—";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : d.toLocaleDateString("vi-VN");
};
const fmtNum = (n?: number | null) => (n ?? 0).toLocaleString("vi-VN");

/** Chi tiết PR: thông tin chung, vật tư thiếu hụt; Chủ xưởng có thể duyệt / từ chối. */
export default function PrDetailModal({ prId, onClose, onSuccess, onOpenBom }: PrDetailModalProps) {
  const { currentUser } = useSession();
  const { data: pr, isLoading, isError } = usePurchaseRequestDetail(prId);
  const approveMutation = useApprovePr();
  const [notes, setNotes] = useState("");
  const [rejectOpen, setRejectOpen] = useState(false);

  useEffect(() => {
    setNotes("");
    setRejectOpen(false);
  }, [prId]);

  if (prId === null) return null;

  const canReview = currentUser?.activeRole === ROLES.OWNER && pr?.prStatus === "PENDING_APPROVAL";

  const handleApprove = async () => {
    try {
      const res = await approveMutation.mutateAsync({ id: prId, notes: notes.trim() || undefined });
      onSuccess(`Đã duyệt phiếu yêu cầu mua hàng ${res.prCode} và chuyển sang bộ phận Thu mua.`);
      onClose();
    } catch {
      // Lỗi đã được hiển thị bởi bộ xử lý lỗi toàn cục.
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-[1px]">
      <div className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between shrink-0">
          <h2 className="text-base font-bold text-slate-900">
            Chi tiết phiếu yêu cầu mua hàng {pr ? <span className="font-mono">{pr.prCode}</span> : ""}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 text-lg font-bold leading-none px-2 py-1 rounded-lg hover:bg-slate-200/60 transition"
          >
            ✕
          </button>
        </div>

        <div className="p-6 space-y-5 overflow-y-auto">
          {isLoading && <div className="py-10 text-center text-slate-400 text-sm">Đang tải chi tiết phiếu...</div>}
          {isError && (
            <div className="py-10 text-center text-rose-600 text-sm">Không tải được chi tiết phiếu yêu cầu mua hàng.</div>
          )}

          {pr && (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
                  <div className="text-xs text-slate-500">Trạng thái</div>
                  <span
                    className={`inline-flex mt-1 px-2.5 py-0.5 text-xs font-bold uppercase rounded-full border ${prStatusBadgeClass(pr.prStatus)}`}
                  >
                    {prStatusLabel(pr.prStatus)}
                  </span>
                </div>
                <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
                  <div className="text-xs text-slate-500">Ngày gom</div>
                  <div className="font-semibold text-slate-900 mt-1">{fmtDate(pr.aggregationDate)}</div>
                </div>
                <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
                  <div className="text-xs text-slate-500">Người lập</div>
                  <div className="font-semibold text-slate-900 mt-1">{pr.creatorName || "Hệ thống"}</div>
                </div>
                <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
                  <div className="text-xs text-slate-500">Người duyệt / ngày duyệt</div>
                  <div className="font-semibold text-slate-900 mt-1">
                    {pr.approverName ? `${pr.approverName} · ${fmtDate(pr.reviewedAt)}` : "—"}
                  </div>
                </div>
              </div>

              {pr.prStatus === "REJECTED" && pr.rejectionReason && (
                <div className="px-4 py-3 rounded-lg border border-rose-200 bg-rose-50 text-sm text-rose-800">
                  <strong>Lý do từ chối:</strong> {pr.rejectionReason}
                </div>
              )}

              {pr.contributingSpaceKeys.length > 0 && (
                <div className="text-sm text-slate-600">
                  <span className="text-slate-500">Không gian đơn hàng liên quan:</span>{" "}
                  {pr.contributingSpaceKeys.map((k) => (
                    <span key={k} className="inline-block mr-1.5 px-2 py-0.5 bg-slate-100 rounded font-mono text-xs">
                      {k}
                    </span>
                  ))}
                </div>
              )}

              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                      <th className="py-3 px-4">Vật tư</th>
                      <th className="py-3 px-4 text-right">Tồn khả dụng</th>
                      <th className="py-3 px-4 text-right">Thiếu hụt</th>
                      <th className="py-3 px-4 text-right">Đề xuất đặt</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-sm">
                    {pr.items.map((it) => (
                      <tr key={it.prItemId} className="hover:bg-slate-50/80">
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900">{it.materialName}</div>
                          <div className="font-mono text-xs text-slate-500">{it.materialCode}</div>
                        </td>
                        <td className="py-3 px-4 text-right text-slate-700">
                          {fmtNum(it.availableStockQty)} {it.unitOfMeasure}
                        </td>
                        <td className="py-3 px-4 text-right font-semibold text-rose-600">
                          {fmtNum(it.totalShortageQty)} {it.unitOfMeasure}
                        </td>
                        <td className="py-3 px-4 text-right font-bold text-slate-900">
                          {fmtNum(it.suggestedOrderQty)} {it.unitOfMeasure}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {canReview && pr?.isScrapReplenishmentPr && (
                <div className="px-3.5 py-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 font-medium">
                  Phiếu yêu cầu mua bù nguyên vật liệu cho lô sản xuất bù phế phẩm đã phê duyệt — chỉ hỗ trợ <strong>Duyệt phiếu</strong> để đảm bảo cấp đủ vật tư hoàn thành 100% đơn hàng.
                </div>
              )}

              {canReview && (
                <div>
                  <label className="block text-sm font-semibold text-slate-700 mb-1.5">
                    Ghi chú phê duyệt (không bắt buộc)
                  </label>
                  <textarea
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    rows={2}
                    maxLength={500}
                    className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none"
                  />
                </div>
              )}
            </>
          )}
        </div>

        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-2.5 shrink-0">
          <div>
            {onOpenBom && prId !== null && (
              <button
                type="button"
                onClick={() => onOpenBom(prId)}
                className="px-4 py-2.5 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-sm font-semibold rounded-lg transition cursor-pointer"
              >
                Xem BOM
              </button>
            )}
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-sm font-semibold rounded-lg transition cursor-pointer"
            >
              Đóng
            </button>
            {canReview && (
              <>
                {pr?.canReject !== false && !pr?.isScrapReplenishmentPr && (
                  <button
                    type="button"
                    onClick={() => setRejectOpen(true)}
                    disabled={approveMutation.isPending}
                    className="px-4 py-2.5 bg-white hover:bg-rose-50 text-rose-600 border border-rose-300 text-sm font-semibold rounded-lg transition disabled:opacity-60 cursor-pointer"
                  >
                    Từ chối
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleApprove}
                  disabled={approveMutation.isPending}
                  className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold rounded-lg shadow-xs transition disabled:opacity-60 cursor-pointer"
                >
                  {approveMutation.isPending ? "Đang duyệt..." : "Duyệt phiếu"}
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      <RejectPrModal
        prId={rejectOpen ? prId : null}
        prCode={pr?.prCode}
        onClose={() => setRejectOpen(false)}
        onSuccess={(msg) => {
          onSuccess(msg);
          onClose();
        }}
      />
    </div>
  );
}
