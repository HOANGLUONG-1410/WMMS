import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { HeaderTopLeft } from "../../../components/layout/WmmsAppShell";
import { useSession } from "../../auth/store/SessionContext";
import { ROLES } from "../../../constants/roles";
import { allocationStatusLabel } from "../../../lib/statusLabels";
import { productionApi } from "../../production/api/productionApi";
import type { ProductionBatchDto } from "../../production/types";
import { useWmmsRealtime } from "../../notifications/hooks/useWmmsRealtime";
import { formatDotNumber } from "../../../lib/numberFormat";
import {
  useIssueOrderAllocations,
  useOrderAllocations,
  useOrdersForIssue,
} from "../hooks/useWarehouse";

const fmtNum = (n?: number | null) => formatDotNumber(n, 4);
const fmtDate = (v?: string | null) => {
  if (!v) return "—";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : d.toLocaleDateString("vi-VN");
};

export default function GoodsIssueDetailPage() {
  const navigate = useNavigate();
  const { orderId: orderIdParam } = useParams<{ orderId: string }>();
  const [searchParams] = useSearchParams();
  const { currentUser } = useSession();

  const parsedId = Number(orderIdParam);
  const numericOrderId = Number.isFinite(parsedId) && parsedId > 0 ? parsedId : null;

  // Quản trị viên chỉ được xem, không được xác nhận xuất kho.
  const readOnly = currentUser?.activeRole === ROLES.ADMIN;
  const canViewCustomer = ([ROLES.ADMIN, ROLES.OWNER, ROLES.SALES] as string[]).includes(
    currentUser?.activeRole || "",
  );

  const { data: orders = [] } = useOrdersForIssue("");
  const {
    data: allocations = [],
    isLoading: loadingAlloc,
    isError: allocError,
    refetch: refetchAllocations,
  } = useOrderAllocations(numericOrderId);
  const issueMutation = useIssueOrderAllocations();

  const matchedOrder = orders.find((o) => o.orderId === numericOrderId) ?? null;
  const firstAlloc = allocations[0] ?? null;

  const displayPoNumber =
    matchedOrder?.poNumber || firstAlloc?.poNumber || (numericOrderId ? `#${numericOrderId}` : "—");
  const displaySpaceKey =
    searchParams.get("spaceKey") ||
    matchedOrder?.orderSpaceKey ||
    firstAlloc?.spaceKey ||
    "";
  const displayCustomerName = matchedOrder?.customerName || firstAlloc?.customerName || "";
  const displayEtd = matchedOrder?.etdDate || null;

  // Kiểm tra Tổ trưởng/Chủ xưởng đã phát hành lệnh chạy trước (Overdrive) cho đơn này hay chưa
  const [orderBatches, setOrderBatches] = useState<ProductionBatchDto[]>([]);
  const loadOrderBatches = useCallback(async () => {
    if (!displaySpaceKey) {
      setOrderBatches([]);
      return;
    }
    try {
      const batches = await productionApi.getBatchesBySpace(displaySpaceKey);
      setOrderBatches(Array.isArray(batches) ? batches : []);
    } catch {
      setOrderBatches([]);
    }
  }, [displaySpaceKey]);

  useEffect(() => {
    void loadOrderBatches();
  }, [loadOrderBatches]);

  // Đồng bộ real-time qua SignalR khi Tổ trưởng phát hành lệnh Overdrive hoặc có cập nhật nhập/xuất kho
  useWmmsRealtime(
    ["OVERDRIVE_GOODS_ISSUE_REQUIRED", "PRODUCTION", "GOODS_ISSUED", "GRN"],
    () => {
      void loadOrderBatches();
      void refetchAllocations();
    },
    Boolean(numericOrderId),
  );

  const totalReserved = allocations.reduce((s, a) => s + a.reservedQty, 0);
  const totalIssued = allocations.reduce((s, a) => s + a.issuedQty, 0);
  const totalShortage = allocations.reduce((s, a) => s + a.shortageQty, 0);
  // Chỉ những dòng đang thực sự ở trạng thái RESERVED mới có thể bấm Xuất kho (các dòng ISSUED_TO_SHOP chỉ còn giữ lại quỹ hao hụt BOM)
  const issuableAllocations = allocations.filter(
    (a) =>
      String(a.allocationStatus || "").toUpperCase() === "RESERVED" &&
      a.reservedQty > 0,
  );
  const issuableReservedQty = issuableAllocations.reduce(
    (s, a) => s + a.reservedQty,
    0,
  );
  const isAllIssuedToShop =
    allocations.length > 0 &&
    issuableAllocations.length === 0 &&
    totalIssued > 0 &&
    totalShortage <= 0;

  // Chỉ cho phép xuất kho MỘT PHẦN (Overdrive) khi Tổ trưởng ĐÃ phát hành lệnh Overdrive
  const hasOverdriveOrder = orderBatches.some(
    (b) => b.isOverdriver && b.batchStatus !== "DONE",
  );
  const isPartialIssue = totalShortage > 0 && issuableReservedQty > 0;
  const canIssuePartialOverdrive = isPartialIssue && hasOverdriveOrder;
  const isIssueDisabled =
    issueMutation.isPending ||
    issuableAllocations.length === 0 ||
    (isPartialIssue && !hasOverdriveOrder);

  const handleConfirmIssue = () => {
    if (!numericOrderId) return;
    if (issuableAllocations.length === 0) {
      toast.info(
        "Toàn bộ vật tư định mức của đơn hàng đã được xuất kho xuống phân xưởng.",
      );
      return;
    }
    if (isPartialIssue && !hasOverdriveOrder) {
      toast.error(
        "Đơn hàng vẫn còn thiếu vật tư và Tổ trưởng chưa phát hành lệnh chạy trước (Overdrive). Chỉ xuất kho trước khi có yêu cầu Overdrive từ Tổ trưởng.",
      );
      return;
    }

    issueMutation.mutate(
      { orderId: numericOrderId },
      {
        onSuccess: (res) => {
          toast.success(
            res.message || "Đã xuất kho cấp phát vật tư thành công cho đơn hàng!",
          );
        },
        onError: (err: any) => {
          const msg =
            err?.message ||
            err?.response?.data?.message ||
            "Không thể thực hiện xuất kho.";
          toast.error(msg);
        },
      },
    );
  };

  return (
    <>
      <HeaderTopLeft>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => navigate("/warehouse/issues")}
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 transition shadow-2xs cursor-pointer"
          >
            <svg
              className="w-4 h-4 text-slate-500"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              viewBox="0 0 24 24"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M10 19l-7-7m0 0l7-7m-7 7h18"
              />
            </svg>
            <span>Xuất kho &amp; bàn giao</span>
          </button>
        </div>
      </HeaderTopLeft>

      <div className="max-w-[1400px] mx-auto space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl md:text-2xl font-extrabold text-slate-900 tracking-tight">
                Cấp phát vật tư cho đơn{" "}
                <span className="font-mono text-blue-700">{displayPoNumber}</span>
              </h1>
              {displaySpaceKey && (
                <span className="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-mono font-bold bg-blue-50 text-blue-700 border border-blue-200">
                  {displaySpaceKey}
                </span>
              )}
            </div>
            <p className="text-sm text-slate-500 mt-1">
              Kiểm tra danh sách vật tư đã được giữ chỗ và xác nhận xuất kho bàn giao xuống phân xưởng.
              {displayEtd ? ` • ETD: ${fmtDate(displayEtd)}` : ""}
              {canViewCustomer && displayCustomerName
                ? ` • Khách hàng: ${displayCustomerName}`
                : ""}
            </p>
          </div>
        </div>

        {readOnly && (
          <div className="px-4 py-3 rounded-xl border bg-slate-50 border-slate-200 text-slate-700 text-sm font-semibold">
            Chế độ chỉ xem: tài khoản Quản trị không được thực hiện xuất kho.
          </div>
        )}

        <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 p-6 pb-2 text-sm">
            <div className="p-4 bg-slate-50 rounded-xl border border-slate-200">
              <div className="text-xs font-medium text-slate-500">Đã giữ chỗ</div>
              <div className="text-xl font-extrabold text-slate-900 mt-1 tabular-nums">
                {fmtNum(totalReserved)}
              </div>
            </div>
            <div className="p-4 bg-slate-50 rounded-xl border border-slate-200">
              <div className="text-xs font-medium text-slate-500">Đã xuất kho</div>
              <div className="text-xl font-extrabold text-emerald-700 mt-1 tabular-nums">
                {fmtNum(totalIssued)}
              </div>
            </div>
            <div className="p-4 bg-slate-50 rounded-xl border border-slate-200">
              <div className="text-xs font-medium text-slate-500">Còn thiếu</div>
              <div
                className={`text-xl font-extrabold mt-1 tabular-nums ${
                  totalShortage > 0 ? "text-rose-600" : "text-slate-900"
                }`}
              >
                {fmtNum(totalShortage)}
              </div>
            </div>
          </div>

          <div className="overflow-x-auto mt-4">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-y border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                  <th className="py-3.5 px-6">Sản phẩm &amp; Nguyên vật liệu</th>
                  <th className="py-3.5 px-4 text-right">Cần</th>
                  <th className="py-3.5 px-4 text-right">Giữ chỗ</th>
                  <th className="py-3.5 px-4 text-right">Đã xuất</th>
                  <th className="py-3.5 px-4 text-right">Thiếu</th>
                  <th className="py-3.5 px-6">Trạng thái</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {loadingAlloc && (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-slate-400">
                      Đang tải thông tin cấp phát...
                    </td>
                  </tr>
                )}
                {allocError && (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-rose-600">
                      Không tải được thông tin cấp phát vật tư.
                    </td>
                  </tr>
                )}
                {!loadingAlloc && !allocError && allocations.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-slate-500">
                      Đơn hàng này chưa có vật tư nào được cấp phát.
                    </td>
                  </tr>
                )}
                {allocations.map((a) => (
                  <tr key={a.allocationId} className="hover:bg-slate-50/70">
                    <td className="py-3.5 px-6">
                      <div className="font-semibold text-slate-900">
                        {a.materialName || a.productName}
                        {a.unitOfMeasure ? ` (${a.unitOfMeasure})` : ""}
                      </div>
                      <div className="font-mono text-xs text-slate-500 mt-0.5">
                        {a.materialCode ? `${a.materialCode} • ` : ""}
                        SP: {a.productName} ({a.productSku})
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-right tabular-nums">
                      {fmtNum(a.requiredQty)}
                    </td>
                    <td className="py-3.5 px-4 text-right tabular-nums">
                      {fmtNum(a.reservedQty)}
                    </td>
                    <td className="py-3.5 px-4 text-right text-emerald-700 font-semibold tabular-nums">
                      {fmtNum(a.issuedQty)}
                    </td>
                    <td
                      className={`py-3.5 px-4 text-right font-semibold tabular-nums ${
                        a.shortageQty > 0 ? "text-rose-600" : "text-slate-700"
                      }`}
                    >
                      {fmtNum(a.shortageQty)}
                    </td>
                    <td className="py-3.5 px-6 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 text-xs font-bold rounded-full border ${
                          a.allocationStatus === "ISSUED" ||
                          a.allocationStatus === "ISSUED_TO_SHOP"
                            ? "bg-blue-50 text-blue-700 border-blue-200"
                            : a.allocationStatus === "RESERVED" ||
                                a.allocationStatus === "FULL" ||
                                a.allocationStatus === "FULLY_ALLOCATED"
                              ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                              : "bg-amber-50 text-amber-800 border-amber-200"
                        }`}
                      >
                        {a.allocationStatusLabel ||
                          allocationStatusLabel(a.allocationStatus)}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {!readOnly && (
            <div className="px-6 py-4 border-t border-slate-200 bg-slate-50/50 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="text-xs text-slate-600">
                {isAllIssuedToShop ? (
                  <span className="text-emerald-700 font-semibold">
                    ✓ Toàn bộ vật tư định mức của đơn hàng đã được xuất kho xuống phân xưởng (phần giữ chỗ còn lại là quỹ hao hụt BOM dự phòng).
                  </span>
                ) : issuableAllocations.length === 0 ? (
                  <span>
                    Tất cả vật tư giữ chỗ đã được xuất kho hoặc chưa phân bổ giữ chỗ.
                  </span>
                ) : canIssuePartialOverdrive ? (
                  <span className="text-amber-700 font-semibold">
                    ⚡ Tổ trưởng đã phát hành lệnh chạy trước (Overdrive). Bạn có thể xuất trước phần vật tư đã giữ chỗ ({fmtNum(issuableReservedQty)}) xuống phân xưởng (còn thiếu {fmtNum(totalShortage)}).
                  </span>
                ) : isPartialIssue ? (
                  <span className="text-rose-600 font-semibold">
                    ⚠ Đơn hàng vẫn còn vật tư thiếu ({fmtNum(totalShortage)}) và Tổ trưởng chưa phát hành lệnh chạy trước (Overdrive). Chưa thể xuất kho trước cho đến khi có thông báo/lệnh Overdrive từ Tổ trưởng.
                  </span>
                ) : (
                  <span>
                    Sẵn sàng xuất kho toàn bộ vật tư theo định mức Net đã giữ chỗ xuống phân xưởng.
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={handleConfirmIssue}
                disabled={isIssueDisabled}
                className={`px-5 py-2.5 text-white text-sm font-semibold rounded-lg shadow-xs transition flex items-center justify-center gap-2 shrink-0 ${
                  isIssueDisabled
                    ? "bg-slate-400 cursor-not-allowed opacity-70"
                    : canIssuePartialOverdrive
                      ? "bg-amber-600 hover:bg-amber-700 cursor-pointer"
                      : "bg-emerald-600 hover:bg-emerald-700 cursor-pointer"
                }`}
              >
                {issueMutation.isPending
                  ? "Đang xử lý xuất kho..."
                  : canIssuePartialOverdrive
                    ? "Xuất kho trước phần đã giữ chỗ (Overdrive)"
                    : "Xác nhận xuất kho"}
              </button>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
