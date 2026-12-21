import { useMemo, useState } from "react";
import { useSuppliers } from "../hooks/useCatalog";
import type { SupplierDto } from "../types";
import SupplierFormModal, { type SupplierModalMode } from "./SupplierFormModal";

interface SupplierCatalogTabProps {
  canWrite: boolean;
}

const SUPPLIER_GROUPS = [
  { key: "ALL", label: "Tất cả nhóm", icon: "🏢" },
  { key: "LUMBER", label: "Gỗ & ván ép", icon: "🪵" },
  { key: "HARDWARE", label: "Phụ kiện kim khí", icon: "🔩" },
  { key: "FINISH_PAINT", label: "Sơn & hóa chất hoàn thiện", icon: "🎨" },
  { key: "PACKAGING", label: "Bao bì & bảo vệ", icon: "📦" },
];

export default function SupplierCatalogTab({ canWrite }: SupplierCatalogTabProps) {
  const [selectedGroup, setSelectedGroup] = useState("ALL");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [searchTerm, setSearchTerm] = useState("");

  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<SupplierModalMode>("view");
  const [selectedSupplier, setSelectedSupplier] = useState<SupplierDto | null>(null);

  const { data, isLoading, isError, error } = useSuppliers({
    page: 1,
    pageSize: 100,
    status: statusFilter,
    search: searchTerm.trim() || undefined,
  });

  const suppliers = data?.items ?? [];

  const filteredSuppliers = useMemo(() => {
    if (selectedGroup === "ALL") return suppliers;
    return suppliers.filter(
      (s) => String(s.supplyCategory || "").toUpperCase() === selectedGroup,
    );
  }, [suppliers, selectedGroup]);

  const getCategoryBadge = (cat: string) => {
    switch (String(cat || "").toUpperCase()) {
      case "LUMBER":
        return "bg-amber-100 text-amber-900 border-amber-200";
      case "HARDWARE":
        return "bg-slate-100 text-slate-800 border-slate-300";
      case "FINISH_PAINT":
        return "bg-purple-100 text-purple-800 border-purple-200";
      case "PACKAGING":
        return "bg-blue-100 text-blue-800 border-blue-200";
      default:
        return "bg-slate-100 text-slate-700 border-slate-200";
    }
  };

  const getCategoryLabel = (s: SupplierDto) => {
    if (s.supplyCategoryLabel) return s.supplyCategoryLabel;
    const found = SUPPLIER_GROUPS.find(
      (g) => g.key === String(s.supplyCategory || "").toUpperCase(),
    );
    return found ? found.label : s.supplyCategory;
  };

  const openModal = (mode: SupplierModalMode, supplier: SupplierDto | null = null) => {
    setSelectedSupplier(supplier);
    setModalMode(mode);
    setModalOpen(true);
  };

  return (
    <div className="space-y-4">
      {/* Thanh bộ lọc, tìm kiếm & nút thêm NCC */}
      <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Group Filter Pills */}
          <div className="flex flex-wrap items-center gap-2">
            {SUPPLIER_GROUPS.map((grp) => {
              const isActive = selectedGroup === grp.key;
              return (
                <button
                  key={grp.key}
                  type="button"
                  onClick={() => setSelectedGroup(grp.key)}
                  className={`px-3.5 py-2 text-sm font-semibold rounded-lg transition flex items-center gap-1.5 cursor-pointer ${
                    isActive
                      ? "bg-blue-600 text-white shadow-xs"
                      : "bg-slate-100 hover:bg-slate-200 text-slate-700"
                  }`}
                >
                  <span>{grp.icon}</span>
                  <span>{grp.label}</span>
                </button>
              );
            })}
          </div>

          {canWrite && (
            <button
              type="button"
              onClick={() => openModal("create", null)}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg shadow-xs transition inline-flex items-center gap-2 self-start lg:self-auto shrink-0 cursor-pointer"
            >
              <svg
                className="w-4 h-4 stroke-[2.5]"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
              <span>Thêm nhà cung cấp</span>
            </button>
          )}
        </div>

        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-2 border-t border-slate-100">
          <div className="flex items-center gap-2 w-full sm:w-auto">
            <span className="text-xs font-semibold text-slate-500 whitespace-nowrap">
              Trạng thái:
            </span>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-800 font-medium"
            >
              <option value="ALL">Tất cả trạng thái</option>
              <option value="ACTIVE">Đang hợp tác</option>
              <option value="INACTIVE">Ngừng hợp tác</option>
            </select>
          </div>

          {/* Search Bar */}
          <div className="relative w-full sm:w-80">
            <svg
              className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
            >
              <circle cx="11" cy="11" r="8" strokeWidth="2" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" strokeWidth="2" />
            </svg>
            <input
              type="text"
              placeholder="Tìm mã NCC, tên, email hoặc SĐT..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-10 pr-4 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white transition"
            />
          </div>
        </div>
      </div>

      {/* Error */}
      {isError && (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-sm">
          Không thể tải danh sách nhà cung cấp:{" "}
          {(error as Error)?.message || "Vui lòng kiểm tra kết nối máy chủ."}
        </div>
      )}

      {/* Bảng dữ liệu nhà cung cấp */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-[#F8FAFC] border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500">
                <th className="py-3.5 px-4 whitespace-nowrap">Mã NCC</th>
                <th className="py-3.5 px-4 min-w-[220px]">Tên nhà cung cấp</th>
                <th className="py-3.5 px-3 whitespace-nowrap">Nhóm cung ứng</th>
                <th className="py-3.5 px-3 min-w-[180px]">Email liên hệ</th>
                <th className="py-3.5 px-3 whitespace-nowrap">Số điện thoại</th>
                <th className="py-3.5 px-3 text-center whitespace-nowrap">Trạng thái</th>
                {canWrite && (
                  <th className="py-3.5 px-4 text-right whitespace-nowrap">Thao tác</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {isLoading && (
                <tr>
                  <td colSpan={canWrite ? 7 : 6} className="py-10 text-center text-slate-400">
                    Đang tải danh sách nhà cung cấp từ cơ sở dữ liệu...
                  </td>
                </tr>
              )}

              {!isLoading && filteredSuppliers.length === 0 && (
                <tr>
                  <td colSpan={canWrite ? 7 : 6} className="py-10 text-center text-slate-500">
                    Không tìm thấy nhà cung cấp nào phù hợp.
                  </td>
                </tr>
              )}

              {!isLoading &&
                filteredSuppliers.map((sup) => {
                  const isActive = String(sup.status || "").toUpperCase() === "ACTIVE";
                  return (
                    <tr key={sup.supplierId} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3.5 px-4 font-mono text-xs font-bold text-blue-700 whitespace-nowrap">
                        {sup.supplierCode}
                      </td>
                      <td className="py-3.5 px-4 font-semibold text-slate-900">
                        {sup.supplierName}
                      </td>
                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <span
                          className={`inline-flex px-2 py-0.5 text-[11px] font-bold uppercase rounded border ${getCategoryBadge(
                            sup.supplyCategory,
                          )}`}
                        >
                          {getCategoryLabel(sup)}
                        </span>
                      </td>
                      <td className="py-3.5 px-3 text-slate-700">
                        {sup.contactEmail ? (
                          <span className="font-medium text-slate-800">{sup.contactEmail}</span>
                        ) : (
                          <span className="text-xs italic text-amber-600">Chưa có email</span>
                        )}
                      </td>
                      <td className="py-3.5 px-3 text-slate-600 whitespace-nowrap font-mono text-xs">
                        {sup.phone || "—"}
                      </td>
                      <td className="py-3.5 px-3 text-center whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 text-[11px] font-bold uppercase rounded-full border ${
                            isActive
                              ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                              : "bg-slate-100 text-slate-600 border-slate-300"
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              isActive ? "bg-emerald-500" : "bg-slate-400"
                            }`}
                          />
                          {isActive ? "Đang hợp tác" : "Ngừng hợp tác"}
                        </span>
                      </td>
                      {canWrite && (
                        <td className="py-3.5 px-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => openModal("edit", sup)}
                            className="px-3 py-1.5 text-xs font-semibold text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 transition cursor-pointer"
                          >
                            Chỉnh sửa
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      </div>

      <SupplierFormModal
        isOpen={modalOpen}
        mode={modalMode}
        supplierId={selectedSupplier?.supplierId ?? null}
        initialSupplier={selectedSupplier}
        canWrite={canWrite}
        onClose={() => setModalOpen(false)}
        onSwitchMode={(nextMode) => setModalMode(nextMode)}
      />
    </div>
  );
}
