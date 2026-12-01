import { useEffect, useMemo, useRef, useState } from "react";
import { catalogApi } from "../../catalog/api/catalogApi";
import { DEFAULT_MASTER_MATERIALS } from "../../catalog/data/defaultMaterials";
import type { MaterialCatalogDto } from "../../catalog/types";
import type { BomDetailDto } from "../types";

interface MaterialItemModalProps {
  isOpen: boolean;
  editingItem: BomDetailDto | null;
  onClose: () => void;
  onSave: (item: BomDetailDto) => void;
}

export default function MaterialItemModal({
  isOpen,
  editingItem,
  onClose,
  onSave,
}: MaterialItemModalProps) {
  const [masterMaterials, setMasterMaterials] = useState<MaterialCatalogDto[]>(
    DEFAULT_MASTER_MATERIALS,
  );
  const [selectedMaterialId, setSelectedMaterialId] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const [materialCode, setMaterialCode] = useState("");
  const [materialGroup, setMaterialGroup] = useState("");
  const [materialName, setMaterialName] = useState("");
  const [dimensionSpec, setDimensionSpec] = useState("");
  const [unitOfMeasure, setUnitOfMeasure] = useState("");
  const [netQtyPerUnit, setNetQtyPerUnit] = useState("0.025");
  const [notes, setNotes] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    if (!isOpen) return;
    catalogApi
      .getMaterials()
      .then((list) => {
        if (list && list.length > 0) {
          setMasterMaterials(list);
        }
      })
      .catch(() => {
        setMasterMaterials(DEFAULT_MASTER_MATERIALS);
      });
  }, [isOpen]);

  // Khởi tạo dữ liệu form mỗi khi mở modal hoặc đổi dòng đang sửa
  useEffect(() => {
    if (!isOpen) return;
    if (editingItem) {
      setSelectedMaterialId(editingItem.materialId > 0 ? editingItem.materialId : null);
      setSearchQuery(`[${editingItem.materialCode}] ${editingItem.materialName}`);
      setMaterialCode(editingItem.materialCode);
      setMaterialGroup(editingItem.materialGroup || "");
      setMaterialName(editingItem.materialName);
      setDimensionSpec(editingItem.dimensionSpec || "");
      setUnitOfMeasure(editingItem.unitOfMeasure || "");
      setNetQtyPerUnit(String(editingItem.netQtyPerUnit));
      setNotes(editingItem.notes || "");
    } else {
      setSelectedMaterialId(null);
      setSearchQuery("");
      setMaterialCode("");
      setMaterialGroup("");
      setMaterialName("");
      setDimensionSpec("");
      setUnitOfMeasure("");
      setNetQtyPerUnit("0.025");
      setNotes("");
    }
    setIsDropdownOpen(false);
    setErrorMsg("");
  }, [isOpen, editingItem]);

  // Đồng bộ lại thông tin từ Master Data nếu đang sửa dòng cũ mà danh sách vừa tải xong
  useEffect(() => {
    if (!isOpen || !editingItem || masterMaterials.length === 0) return;
    const matched = masterMaterials.find(
      (m) =>
        m.materialId === editingItem.materialId ||
        m.materialCode.toUpperCase() === editingItem.materialCode.toUpperCase(),
    );
    if (matched) {
      setSelectedMaterialId((prev) => prev ?? matched.materialId);
      setDimensionSpec((prev) => prev || matched.dimensionSpec || "");
      setUnitOfMeasure((prev) => prev || matched.unitOfMeasure || "");
      setMaterialGroup((prev) => prev || matched.materialGroup || "");
    }
  }, [isOpen, editingItem, masterMaterials]);

  // Đóng dropdown khi click ra ngoài
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const filteredMaterials = useMemo(() => {
    const kw = searchQuery.trim().toLowerCase();
    if (!kw) return masterMaterials;
    return masterMaterials.filter(
      (m) =>
        m.materialCode.toLowerCase().includes(kw) ||
        m.materialName.toLowerCase().includes(kw) ||
        m.materialGroup.toLowerCase().includes(kw) ||
        (m.dimensionSpec || "").toLowerCase().includes(kw),
    );
  }, [masterMaterials, searchQuery]);

  if (!isOpen) return null;

  const selectedMaterial = masterMaterials.find(
    (m) => m.materialId === selectedMaterialId,
  );

  const handleSelectMaterialOption = (mat: MaterialCatalogDto) => {
    setSelectedMaterialId(mat.materialId);
    setSearchQuery(`[${mat.materialCode}] ${mat.materialName}`);
    setMaterialCode(mat.materialCode);
    setMaterialGroup(mat.materialGroup);
    setMaterialName(mat.materialName);
    setDimensionSpec(mat.dimensionSpec || "");
    setUnitOfMeasure(mat.unitOfMeasure);
    setIsDropdownOpen(false);
    setErrorMsg("");
  };

  const handleSearchInputChange = (val: string) => {
    setSearchQuery(val);
    setIsDropdownOpen(true);

    const trimmed = val.trim().toLowerCase();
    if (!trimmed) {
      setSelectedMaterialId(null);
      setMaterialCode("");
      setMaterialGroup("");
      setMaterialName("");
      setDimensionSpec("");
      setUnitOfMeasure("");
      return;
    }

    const exactMatch = masterMaterials.find(
      (m) =>
        m.materialCode.trim().toLowerCase() === trimmed ||
        m.materialName.trim().toLowerCase() === trimmed ||
        `[${m.materialCode}] ${m.materialName}`.toLowerCase() === trimmed,
    );

    if (exactMatch) {
      setSelectedMaterialId(exactMatch.materialId);
      setMaterialCode(exactMatch.materialCode);
      setMaterialGroup(exactMatch.materialGroup);
      setMaterialName(exactMatch.materialName);
      setDimensionSpec(exactMatch.dimensionSpec || "");
      setUnitOfMeasure(exactMatch.unitOfMeasure);
      setErrorMsg("");
    } else {
      setSelectedMaterialId(null);
      setMaterialCode("");
      setMaterialGroup("");
      setMaterialName("");
      setDimensionSpec("");
      setUnitOfMeasure("");
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMaterial || !selectedMaterialId) {
      setErrorMsg("Vui lòng chọn nguyên vật liệu có sẵn trong danh mục gốc.");
      return;
    }

    const parsedQty = Number(netQtyPerUnit);
    if (Number.isNaN(parsedQty) || parsedQty <= 0) {
      setErrorMsg("Định mức thực trên mỗi sản phẩm phải lớn hơn 0.");
      return;
    }

    onSave({
      bomDetailId: editingItem?.bomDetailId || Date.now(),
      materialId: selectedMaterial.materialId,
      materialCode: selectedMaterial.materialCode,
      materialGroup: selectedMaterial.materialGroup,
      materialName: selectedMaterial.materialName,
      dimensionSpec: selectedMaterial.dimensionSpec || null,
      fscCertified: selectedMaterial.fscCertified,
      unitOfMeasure: selectedMaterial.unitOfMeasure || "PCS",
      netQtyPerUnit: parsedQty,
      grossTotalDemand: editingItem?.grossTotalDemand || 0,
      availableStock: selectedMaterial.currentStockQty ?? editingItem?.availableStock,
      notes: notes.trim() || null,
    });
    onClose();
  };

  const canSubmit = Boolean(selectedMaterial && selectedMaterialId);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-[1px]">
      <div className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-lg overflow-visible">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between rounded-t-xl bg-white">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              {editingItem ? "Chỉnh sửa dòng vật tư trong BOM" : "Thêm dòng vật tư vào BOM"}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Tìm và chọn nguyên vật liệu từ danh mục gốc của xưởng.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-600 text-xl font-bold leading-none px-1 cursor-pointer"
          >
            ×
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {errorMsg && (
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-sm font-medium">
              {errorMsg}
            </div>
          )}

          {/* Combobox tra cứu danh mục vật tư gốc */}
          <div ref={dropdownRef} className="relative">
            <div className="flex items-center justify-between h-5 mb-1.5">
              <label className="block text-sm font-medium text-slate-700">
                Tra cứu danh mục vật tư gốc <span className="text-rose-500">*</span>
              </label>
              {!canSubmit && searchQuery.trim() && (
                <span className="px-2 py-0.5 text-[11px] leading-none font-bold rounded-full bg-rose-50 text-rose-700 border border-rose-200">
                  Chưa chọn vật tư
                </span>
              )}
            </div>

            <div className="relative flex items-center">
              <input
                type="text"
                value={searchQuery}
                onFocus={() => setIsDropdownOpen(true)}
                onChange={(e) => handleSearchInputChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setIsDropdownOpen(false);
                }}
                placeholder="Nhập mã hoặc tên vật tư để tìm kiếm..."
                className="w-full pl-3.5 pr-9 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 font-medium text-slate-800"
              />
              <button
                type="button"
                tabIndex={-1}
                onClick={() => setIsDropdownOpen((prev) => !prev)}
                aria-label="Mở danh sách vật tư gợi ý"
                className="absolute inset-y-0 right-1 my-1 w-7 flex items-center justify-center rounded-md text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <svg
                  className="w-3.5 h-3.5 block shrink-0 transition-transform duration-150"
                  style={{
                    transform: isDropdownOpen ? "rotate(180deg)" : "rotate(0deg)",
                  }}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                  viewBox="0 0 24 24"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 9l6 6 6-6" />
                </svg>
              </button>
            </div>

            {isDropdownOpen && (
              <div className="absolute z-30 mt-1 w-full max-h-60 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg divide-y divide-slate-100">
                {filteredMaterials.length > 0 ? (
                  filteredMaterials.map((mat) => {
                    const isSelected = selectedMaterialId === mat.materialId;
                    return (
                      <button
                        key={mat.materialId}
                        type="button"
                        onClick={() => handleSelectMaterialOption(mat)}
                        className={`w-full px-3.5 py-2.5 text-left text-sm flex items-center justify-between gap-2 transition cursor-pointer ${
                          isSelected
                            ? "bg-blue-50 text-blue-700 font-semibold"
                            : "hover:bg-slate-50 text-slate-800"
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="truncate">{mat.materialName}</div>
                          <div className="text-[11px] text-slate-400 font-mono truncate">
                            {mat.materialCode}
                            {mat.dimensionSpec ? ` • ${mat.dimensionSpec}` : ""}
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="text-xs font-semibold text-slate-600">
                            {mat.unitOfMeasure} • {mat.materialGroup}
                          </div>
                          {mat.currentStockQty !== undefined && (
                            <div className="text-[11px] text-slate-400">
                              Tồn: {mat.currentStockQty}
                            </div>
                          )}
                        </div>
                      </button>
                    );
                  })
                ) : (
                  <div className="px-3.5 py-3 text-xs text-rose-600 font-medium bg-rose-50/60">
                    Không tìm thấy vật tư nào phù hợp trong danh mục gốc.
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">
                Mã vật tư
              </label>
              <input
                type="text"
                readOnly
                value={materialCode}
                className="w-full px-3.5 py-2 text-sm border border-slate-200 bg-slate-50 text-slate-600 rounded-lg font-mono focus:outline-none"
                placeholder="Tự động điền khi chọn"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">
                Nhóm vật tư
              </label>
              <input
                type="text"
                readOnly
                value={materialGroup}
                className="w-full px-3.5 py-2 text-sm border border-slate-200 bg-slate-50 text-slate-600 rounded-lg focus:outline-none"
                placeholder="Tự động điền khi chọn"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">
              Tên vật tư
            </label>
            <input
              type="text"
              readOnly
              value={materialName}
              className="w-full px-3.5 py-2 text-sm border border-slate-200 bg-slate-50 text-slate-600 rounded-lg focus:outline-none"
              placeholder="Tự động điền khi chọn vật tư từ danh mục"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">
                Quy cách kích thước
              </label>
              <input
                type="text"
                readOnly
                value={dimensionSpec}
                className="w-full px-3.5 py-2 text-sm border border-slate-200 bg-slate-50 text-slate-600 rounded-lg focus:outline-none"
                placeholder="—"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">
                Đơn vị tính (ĐVT)
              </label>
              <input
                type="text"
                readOnly
                value={unitOfMeasure}
                className="w-full px-3.5 py-2 text-sm border border-slate-200 bg-slate-50 text-slate-600 rounded-lg focus:outline-none"
                placeholder="—"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">
                Định mức trên 1 sản phẩm <span className="text-rose-500">*</span>
              </label>
              <input
                type="number"
                step="any"
                min="0.0001"
                value={netQtyPerUnit}
                onChange={(e) => setNetQtyPerUnit(e.target.value)}
                className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 font-bold"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">
                Ghi chú kỹ thuật
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                placeholder="VD: Khung chính / Sơn phủ"
              />
            </div>
          </div>

          <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-sm font-semibold rounded-lg transition cursor-pointer"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              className={`px-4 py-2 text-sm font-semibold rounded-lg shadow-xs transition ${
                canSubmit
                  ? "bg-blue-600 hover:bg-blue-700 text-white cursor-pointer"
                  : "bg-slate-200 text-slate-400 cursor-not-allowed"
              }`}
            >
              {editingItem ? "Lưu thay đổi" : "Thêm vật tư"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
