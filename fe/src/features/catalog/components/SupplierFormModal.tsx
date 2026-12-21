import { useEffect, useState, type FormEvent } from "react";
import { isAxiosError } from "axios";
import { toast } from "sonner";
import {
  useCreateSupplier,
  useSupplierDetail,
  useUpdateSupplier,
} from "../hooks/useCatalog";
import type { SupplierDto } from "../types";

export type SupplierModalMode = "view" | "create" | "edit";

interface SupplierFormModalProps {
  isOpen: boolean;
  mode: SupplierModalMode;
  supplierId: number | null;
  initialSupplier?: SupplierDto | null;
  canWrite: boolean;
  onClose: () => void;
  onSwitchMode: (mode: SupplierModalMode) => void;
}

const SUPPLY_CATEGORY_OPTIONS = [
  { value: "LUMBER", label: "Gỗ & ván ép" },
  { value: "HARDWARE", label: "Phụ kiện kim khí" },
  { value: "FINISH_PAINT", label: "Sơn & hóa chất hoàn thiện" },
  { value: "PACKAGING", label: "Bao bì & bảo vệ" },
];

export default function SupplierFormModal({
  isOpen,
  mode,
  supplierId,
  initialSupplier,
  canWrite,
  onClose,
  onSwitchMode,
}: SupplierFormModalProps) {
  const isCreate = mode === "create";
  const isView = mode === "view";
  const isEdit = mode === "edit";

  // Khi xem hoặc sửa, luôn gọi API lấy chi tiết mới nhất từ Database
  const {
    data: fetchedDetail,
    isLoading: isLoadingDetail,
    isError: isDetailError,
  } = useSupplierDetail(supplierId, isOpen && !isCreate && Boolean(supplierId));

  const createMutation = useCreateSupplier();
  const updateMutation = useUpdateSupplier();

  const detail = fetchedDetail || initialSupplier || null;

  const [supplierCode, setSupplierCode] = useState("");
  const [supplierName, setSupplierName] = useState("");
  const [supplyCategory, setSupplyCategory] = useState("LUMBER");
  const [contactEmail, setContactEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [status, setStatus] = useState<"ACTIVE" | "INACTIVE">("ACTIVE");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg(null);

    if (isCreate) {
      setSupplierCode("");
      setSupplierName("");
      setSupplyCategory("LUMBER");
      setContactEmail("");
      setPhone("");
      setStatus("ACTIVE");
      return;
    }

    if (detail) {
      setSupplierCode(detail.supplierCode || "");
      setSupplierName(detail.supplierName || "");
      setSupplyCategory(String(detail.supplyCategory || "LUMBER").toUpperCase());
      setContactEmail(detail.contactEmail || "");
      setPhone(detail.phone || "");
      setStatus(
        String(detail.status || "ACTIVE").toUpperCase() === "INACTIVE"
          ? "INACTIVE"
          : "ACTIVE",
      );
    }
  }, [isOpen, isCreate, detail]);

  if (!isOpen) return null;

  const isSaving = createMutation.isPending || updateMutation.isPending;

  const getCategoryLabel = (cat: string) =>
    SUPPLY_CATEGORY_OPTIONS.find((o) => o.value === String(cat || "").toUpperCase())
      ?.label || cat;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isView) return;
    setErrorMsg(null);

    const trimmedCode = supplierCode.trim().toUpperCase();
    const trimmedName = supplierName.trim();
    const trimmedEmail = contactEmail.trim();
    const trimmedPhone = phone.trim();

    if (isCreate && !trimmedCode) {
      setErrorMsg("Mã nhà cung cấp không được để trống.");
      return;
    }
    if (!trimmedName) {
      setErrorMsg("Tên nhà cung cấp không được để trống.");
      return;
    }
    if (
      trimmedEmail &&
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)
    ) {
      setErrorMsg("Định dạng email liên hệ không hợp lệ.");
      return;
    }

    try {
      if (isCreate) {
        const res = await createMutation.mutateAsync({
          supplierCode: trimmedCode,
          supplierName: trimmedName,
          supplyCategory,
          contactEmail: trimmedEmail || null,
          phone: trimmedPhone || null,
          leadTimeDays: 7,
        });
        toast.success(res.message);
        onClose();
      } else if (isEdit && supplierId) {
        const res = await updateMutation.mutateAsync({
          supplierId,
          payload: {
            supplierName: trimmedName,
            supplyCategory,
            contactEmail: trimmedEmail || null,
            phone: trimmedPhone || null,
            leadTimeDays: detail?.leadTimeDays ?? 7,
            status,
          },
        });
        toast.success(res.message);
        onClose();
      }
    } catch (err: unknown) {
      let msg = "Không thể lưu thông tin nhà cung cấp. Vui lòng thử lại.";
      if (isAxiosError(err)) {
        msg = err.response?.data?.message || err.message || msg;
      } else if (err instanceof Error && err.message) {
        msg = err.message;
      }
      setErrorMsg(msg);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-xl overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50">
          <div>
            <h3 className="text-lg font-extrabold text-slate-900">
              {isCreate
                ? "Thêm nhà cung cấp mới"
                : isEdit
                  ? "Cập nhật thông tin nhà cung cấp"
                  : "Chi tiết nhà cung cấp"}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {isCreate
                ? "Thông tin sẽ được lưu trực tiếp vào cơ sở dữ liệu để sử dụng khi lập đơn đặt hàng (PO)."
                : isEdit
                  ? "Mã nhà cung cấp là cố định; các thông tin liên hệ và trạng thái sẽ được cập nhật vào Database."
                  : "Dữ liệu nhà cung cấp được truy vấn trực tiếp từ Database."}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 font-bold text-lg px-2 cursor-pointer"
          >
            ✕
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {!isCreate && isLoadingDetail && !detail && (
            <div className="py-8 text-center text-sm text-slate-500">
              Đang tải thông tin chi tiết nhà cung cấp từ Database...
            </div>
          )}

          {!isCreate && isDetailError && !detail && (
            <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-sm font-semibold">
              Không thể tải thông tin chi tiết nhà cung cấp từ máy chủ.
            </div>
          )}

          {errorMsg && (
            <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-sm font-semibold">
              {errorMsg}
            </div>
          )}

          {(isCreate || detail) && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                    Mã nhà cung cấp {isCreate && <span className="text-rose-500">*</span>}
                  </label>
                  <input
                    type="text"
                    value={supplierCode}
                    onChange={(e) => setSupplierCode(e.target.value)}
                    disabled={!isCreate}
                    maxLength={50}
                    placeholder="VD: SUP-WOOD-01"
                    className={`w-full px-3.5 py-2 text-sm font-mono font-bold rounded-lg border focus:outline-none ${
                      !isCreate
                        ? "bg-slate-100 text-slate-600 border-slate-200 cursor-not-allowed"
                        : "bg-white text-slate-900 border-slate-300 focus:ring-2 focus:ring-blue-500"
                    }`}
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                    Nhóm cung ứng <span className="text-rose-500">*</span>
                  </label>
                  {isView ? (
                    <div className="px-3.5 py-2 text-sm font-semibold text-slate-800 bg-slate-50 border border-slate-200 rounded-lg">
                      {detail?.supplyCategoryLabel || getCategoryLabel(supplyCategory)}
                    </div>
                  ) : (
                    <select
                      value={supplyCategory}
                      onChange={(e) => setSupplyCategory(e.target.value)}
                      className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-900 font-medium"
                    >
                      {SUPPLY_CATEGORY_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                  Tên nhà cung cấp {!isView && <span className="text-rose-500">*</span>}
                </label>
                <input
                  type="text"
                  value={supplierName}
                  onChange={(e) => setSupplierName(e.target.value)}
                  disabled={isView}
                  maxLength={255}
                  placeholder="VD: Công ty CP Chế biến Gỗ Lâm Việt"
                  className={`w-full px-3.5 py-2 text-sm rounded-lg border focus:outline-none ${
                    isView
                      ? "bg-slate-50 text-slate-900 font-semibold border-slate-200"
                      : "bg-white text-slate-900 border-slate-300 focus:ring-2 focus:ring-blue-500"
                  }`}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                    Email liên hệ (nhận đơn PO)
                  </label>
                  <input
                    type="email"
                    value={contactEmail}
                    onChange={(e) => setContactEmail(e.target.value)}
                    disabled={isView}
                    maxLength={100}
                    placeholder="VD: sales@nhacungcap.vn"
                    className={`w-full px-3.5 py-2 text-sm rounded-lg border focus:outline-none ${
                      isView
                        ? "bg-slate-50 text-slate-800 border-slate-200"
                        : "bg-white text-slate-900 border-slate-300 focus:ring-2 focus:ring-blue-500"
                    }`}
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                    Số điện thoại
                  </label>
                  <input
                    type="text"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    disabled={isView}
                    maxLength={20}
                    placeholder="VD: 02838992233"
                    className={`w-full px-3.5 py-2 text-sm rounded-lg border focus:outline-none ${
                      isView
                        ? "bg-slate-50 text-slate-800 border-slate-200"
                        : "bg-white text-slate-900 border-slate-300 focus:ring-2 focus:ring-blue-500"
                    }`}
                  />
                </div>
              </div>

              {!isCreate && (
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                    Trạng thái hợp tác
                  </label>
                  {isView ? (
                    <div className="pt-1">
                      <span
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold uppercase rounded-full border ${
                          status === "ACTIVE"
                            ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                            : "bg-slate-100 text-slate-600 border-slate-300"
                        }`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            status === "ACTIVE" ? "bg-emerald-500" : "bg-slate-400"
                          }`}
                        />
                        {status === "ACTIVE" ? "Đang hợp tác" : "Ngừng hợp tác"}
                      </span>
                    </div>
                  ) : (
                    <select
                      value={status}
                      onChange={(e) =>
                        setStatus(
                          e.target.value === "INACTIVE" ? "INACTIVE" : "ACTIVE",
                        )
                      }
                      className="w-full px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-900 font-medium"
                    >
                      <option value="ACTIVE">Đang hợp tác (ACTIVE)</option>
                      <option value="INACTIVE">Ngừng hợp tác (INACTIVE)</option>
                    </select>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Footer */}
          <div className="pt-4 border-t border-slate-200 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-semibold text-slate-600 hover:text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg transition cursor-pointer"
            >
              {isView ? "Đóng" : "Hủy"}
            </button>

            {isView && canWrite && detail && (
              <button
                type="button"
                onClick={() => onSwitchMode("edit")}
                className="px-4 py-2 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow-xs transition cursor-pointer"
              >
                Chỉnh sửa thông tin
              </button>
            )}

            {!isView && (
              <button
                type="submit"
                disabled={isSaving}
                className="px-4 py-2 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow-xs transition disabled:opacity-60 cursor-pointer"
              >
                {isSaving
                  ? "Đang lưu..."
                  : isCreate
                    ? "Thêm nhà cung cấp"
                    : "Lưu thay đổi"}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
