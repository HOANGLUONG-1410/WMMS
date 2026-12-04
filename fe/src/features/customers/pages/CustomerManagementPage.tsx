import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  customerApi,
  type CreateCustomerPayload,
  type CustomerItem,
  type UpdateCustomerPayload,
} from "../api/customerApi";

interface CustomerFormState {
  customerCode: string;
  companyName: string;
  contactPerson: string;
  email: string;
  country: string;
}

const EMPTY_FORM: CustomerFormState = {
  customerCode: "",
  companyName: "",
  contactPerson: "",
  email: "",
  country: "",
};

export default function CustomerManagementPage() {
  const queryClient = useQueryClient();

  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const [modalMode, setModalMode] = useState<"create" | "edit" | null>(null);
  const [editingCustomer, setEditingCustomer] = useState<CustomerItem | null>(null);
  const [form, setForm] = useState<CustomerFormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<CustomerItem | null>(null);

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ["customers-management", search, page, pageSize],
    queryFn: () => customerApi.list({ search: search.trim(), page, pageSize }),
  });

  const items = data?.items ?? [];
  const totalCount = data?.totalCount ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  const invalidateCustomers = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["customers-management"] }),
      queryClient.invalidateQueries({ queryKey: ["customers"] }),
    ]);
  };

  const createMutation = useMutation({
    mutationFn: (payload: CreateCustomerPayload) => customerApi.create(payload),
    onSuccess: async (res) => {
      toast.success(res.message || "Thêm mới khách hàng thành công.");
      setModalMode(null);
      setForm(EMPTY_FORM);
      await invalidateCustomers();
    },
    onError: (err: any) => {
      const msg = err?.message || "Không thể thêm khách hàng mới.";
      setFormError(msg);
      toast.error(msg);
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, payload }: { id: number; payload: UpdateCustomerPayload }) =>
      customerApi.update(id, payload),
    onSuccess: async (res) => {
      toast.success(res.message || "Cập nhật thông tin khách hàng thành công.");
      setModalMode(null);
      setEditingCustomer(null);
      setForm(EMPTY_FORM);
      await invalidateCustomers();
    },
    onError: (err: any) => {
      const msg = err?.message || "Không thể cập nhật thông tin khách hàng.";
      setFormError(msg);
      toast.error(msg);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => customerApi.remove(id),
    onSuccess: async (res) => {
      toast.success(res.message || "Đã xóa khách hàng thành công.");
      setDeleteTarget(null);
      await invalidateCustomers();
    },
    onError: (err: any) => {
      toast.error(err?.message || "Không thể xóa khách hàng.");
    },
  });

  const openCreateModal = () => {
    setEditingCustomer(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setModalMode("create");
  };

  const openEditModal = (customer: CustomerItem) => {
    setEditingCustomer(customer);
    setForm({
      customerCode: customer.customerCode || "",
      companyName: customer.companyName || "",
      contactPerson: customer.contactPerson || "",
      email: customer.email || "",
      country: customer.country || "",
    });
    setFormError(null);
    setModalMode("edit");
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (modalMode === "create" && !form.customerCode.trim()) {
      setFormError("Vui lòng nhập Mã khách hàng.");
      return;
    }
    if (!form.companyName.trim()) {
      setFormError("Vui lòng nhập Tên công ty / khách hàng.");
      return;
    }

    if (modalMode === "create") {
      createMutation.mutate({
        customerCode: form.customerCode.trim().toUpperCase(),
        companyName: form.companyName.trim(),
        contactPerson: form.contactPerson.trim() || null,
        email: form.email.trim() || null,
        country: form.country.trim() || null,
      });
    } else if (modalMode === "edit" && editingCustomer) {
      updateMutation.mutate({
        id: editingCustomer.customerId,
        payload: {
          companyName: form.companyName.trim(),
          contactPerson: form.contactPerson.trim() || null,
          email: form.email.trim() || null,
          country: form.country.trim() || null,
        },
      });
    }
  };

  const isSaving = createMutation.isPending || updateMutation.isPending;

  return (
    <div className="max-w-[1400px] mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl md:text-2xl font-extrabold text-slate-900 tracking-tight">
            Quản lý khách hàng
          </h1>
        </div>

        <button
          type="button"
          onClick={openCreateModal}
          className="px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg shadow-xs transition inline-flex items-center gap-2 cursor-pointer"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2.2} viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
          </svg>
          <span>Thêm khách hàng</span>
        </button>
      </div>

      {/* Thanh tìm kiếm */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Tìm theo mã KH, tên công ty, người liên hệ, email, quốc gia..."
            className="w-full pl-3.5 pr-9 py-2 text-sm rounded-lg border border-slate-300 bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
          {search && (
            <button
              type="button"
              onClick={() => {
                setSearch("");
                setPage(1);
              }}
              aria-label="Xóa từ khóa tìm kiếm"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-sm cursor-pointer"
            >
              ×
            </button>
          )}
        </div>

        <div className="text-sm text-slate-600">
          Tổng số: <span className="font-semibold text-slate-900">{totalCount}</span> khách hàng
        </div>
      </div>

      {/* Bảng danh sách khách hàng */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                <th className="py-3.5 px-4">Mã khách hàng</th>
                <th className="py-3.5 px-4">Tên công ty</th>
                <th className="py-3.5 px-4">Quốc gia</th>
                <th className="py-3.5 px-4">Người liên hệ</th>
                <th className="py-3.5 px-4">Email</th>
                <th className="py-3.5 px-4 text-right">Số đơn hàng</th>
                <th className="py-3.5 px-4 text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm text-slate-700">
              {isLoading ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-500">
                    Đang tải danh sách khách hàng...
                  </td>
                </tr>
              ) : isError ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-rose-600">
                    {(error as any)?.message || "Không thể tải danh sách khách hàng."}
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-500">
                    Chưa có khách hàng phù hợp.
                  </td>
                </tr>
              ) : (
                items.map((c) => (
                  <tr key={c.customerId} className="hover:bg-slate-50/80">
                    <td className="py-3 px-4 font-mono font-semibold text-slate-900 whitespace-nowrap">
                      {c.customerCode}
                    </td>
                    <td className="py-3 px-4 font-semibold text-slate-900">
                      {c.companyName}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      {c.country || "—"}
                    </td>
                    <td className="py-3 px-4">
                      {c.contactPerson || "—"}
                    </td>
                    <td className="py-3 px-4">
                      {c.email || "—"}
                    </td>
                    <td className="py-3 px-4 text-right font-semibold tabular-nums">
                      {c.totalOrdersCount}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openEditModal(c)}
                          className="px-2.5 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition cursor-pointer"
                        >
                          Sửa
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(c)}
                          disabled={c.totalOrdersCount > 0}
                          title={
                            c.totalOrdersCount > 0
                              ? "Không thể xóa khách hàng đã phát sinh đơn hàng"
                              : "Xóa khách hàng"
                          }
                          className={`px-2.5 py-1.5 text-xs font-semibold rounded-lg border transition ${
                            c.totalOrdersCount > 0
                              ? "text-slate-400 bg-slate-50 border-slate-200 cursor-not-allowed"
                              : "text-rose-600 bg-white border-rose-200 hover:bg-rose-50 cursor-pointer"
                          }`}
                        >
                          Xóa
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Phân trang */}
        {totalPages > 1 && (
          <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-sm text-slate-600 bg-[#F8FAFC]">
            <span>
              Trang {page} / {totalPages}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
              >
                Trước
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
              >
                Sau
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Modal Thêm / Sửa khách hàng */}
      {modalMode && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white rounded-xl border border-slate-200 shadow-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">
                {modalMode === "create" ? "Thêm khách hàng mới" : "Cập nhật thông tin khách hàng"}
              </h2>
              <button
                type="button"
                onClick={() => setModalMode(null)}
                className="text-slate-400 hover:text-slate-600 text-xl font-bold leading-none px-1 cursor-pointer"
              >
                ×
              </button>
            </div>

            <form onSubmit={handleSubmit} className="p-6 space-y-4">
              {formError && (
                <div className="px-3.5 py-2.5 rounded-lg bg-rose-50 border border-rose-200 text-sm text-rose-700">
                  {formError}
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">
                  Mã khách hàng <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  value={form.customerCode}
                  disabled={modalMode === "edit"}
                  onChange={(e) => setForm((f) => ({ ...f, customerCode: e.target.value }))}
                  placeholder="VD: CUST-ASHLEY-US"
                  className="w-full px-3.5 py-2 text-sm rounded-lg border border-slate-300 bg-white disabled:bg-slate-100 disabled:text-slate-500 font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">
                  Tên công ty / khách hàng <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  value={form.companyName}
                  onChange={(e) => setForm((f) => ({ ...f, companyName: e.target.value }))}
                  placeholder="VD: Ashley Furniture Industries"
                  className="w-full px-3.5 py-2 text-sm rounded-lg border border-slate-300 bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">
                    Quốc gia
                  </label>
                  <input
                    type="text"
                    value={form.country}
                    onChange={(e) => setForm((f) => ({ ...f, country: e.target.value }))}
                    placeholder="VD: USA / EU / Việt Nam"
                    className="w-full px-3.5 py-2 text-sm rounded-lg border border-slate-300 bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">
                    Người liên hệ
                  </label>
                  <input
                    type="text"
                    value={form.contactPerson}
                    onChange={(e) => setForm((f) => ({ ...f, contactPerson: e.target.value }))}
                    placeholder="Tên đại diện"
                    className="w-full px-3.5 py-2 text-sm rounded-lg border border-slate-300 bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">
                  Email liên hệ
                </label>
                <input
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))}
                  placeholder="contact@company.com"
                  className="w-full px-3.5 py-2 text-sm rounded-lg border border-slate-300 bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2.5 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setModalMode(null)}
                  className="px-4 py-2 text-sm font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={isSaving}
                  className="px-4 py-2 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 rounded-lg cursor-pointer"
                >
                  {isSaving ? "Đang lưu..." : modalMode === "create" ? "Thêm mới" : "Lưu thay đổi"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal xác nhận xóa */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-xl border border-slate-200 shadow-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200">
              <h2 className="text-base font-bold text-slate-900">Xác nhận xóa khách hàng</h2>
            </div>
            <div className="p-6 text-sm text-slate-600">
              Bạn có chắc chắn muốn xóa khách hàng{" "}
              <span className="font-semibold text-slate-900">{deleteTarget.companyName}</span>{" "}
              (<span className="font-mono">{deleteTarget.customerCode}</span>)? Thao tác này không thể hoàn tác.
            </div>
            <div className="px-6 py-3.5 border-t border-slate-200 bg-[#F8FAFC] flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 text-sm font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={deleteMutation.isPending}
                onClick={() => deleteMutation.mutate(deleteTarget.customerId)}
                className="px-4 py-2 text-sm font-semibold text-white bg-rose-600 hover:bg-rose-700 disabled:bg-rose-400 rounded-lg cursor-pointer"
              >
                {deleteMutation.isPending ? "Đang xóa..." : "Xác nhận xóa"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
