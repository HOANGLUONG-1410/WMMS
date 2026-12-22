import { useEffect, useMemo, useRef, useState } from "react";
import { isAxiosError } from "axios";
import { catalogApi } from "../../catalog/api/catalogApi";
import { DEFAULT_MASTER_MATERIALS } from "../../catalog/data/defaultMaterials";
import type { MaterialCatalogDto } from "../../catalog/types";
import type { BomDetailDto, CreatedMasterMaterialInfoDto } from "../types";
import { isDiscreteUom } from "../../../lib/numberFormat";

const MATERIAL_GROUP_OPTIONS = [
  { value: "LUMBER", label: "Gỗ & ván ép (LUMBER)" },
  { value: "HARDWARE", label: "Phụ kiện kim khí (HARDWARE)" },
  { value: "FINISH_PAINT", label: "Sơn & hóa chất hoàn thiện (FINISH_PAINT)" },
  { value: "PACKAGING", label: "Bao bì & đóng gói (PACKAGING)" },
];

const UOM_OPTIONS = [
  { value: "M3", label: "M3 — Mét khối (số thập phân)" },
  { value: "M2", label: "M2 — Mét vuông (số thập phân)" },
  { value: "LITER", label: "LITER — Lít (số thập phân)" },
  { value: "KG", label: "KG — Kilogram (số thập phân)" },
  { value: "PCS", label: "PCS — Cái / Chiếc (số nguyên)" },
  { value: "SET", label: "SET — Bộ (số nguyên)" },
  { value: "SHEET", label: "SHEET — Tấm (số nguyên)" },
  { value: "BOX", label: "BOX — Thùng (số nguyên)" },
  { value: "ROLL", label: "ROLL — Cuộn (số nguyên)" },
];

const getMaterialGroupLabel = (group?: string | null) => {
  const found = MATERIAL_GROUP_OPTIONS.find((g) => g.value === group);
  return found ? found.label : group || "";
};

/**
 * Kiểm tra Quy cách kích thước hợp lệ: chỉ chấp nhận thông số kích thước số học
 * (VD: "26mm x 150mm x 2400mm", "26 x 150 x 2400", "20L", "500ml"), không cho nhập chữ tự do.
 */
const isValidDimensionSpec = (raw: string): boolean => {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  return /^\d+(\.\d+)?\s*(mm|cm|m|l|ml|kg)?(\s*[x×*]\s*\d+(\.\d+)?\s*(mm|cm|m|l|ml|kg)?)*$/i.test(
    trimmed,
  );
};

interface MaterialItemModalProps {
  isOpen: boolean;
  editingItem: BomDetailDto | null;
  onClose: () => void;
  onSave: (
    item: BomDetailDto,
    meta?: { createdMasterMaterial?: CreatedMasterMaterialInfoDto | null },
  ) => void;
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
  const [errorMsg, setErrorMsg] = useState("");

  // State cho chế độ tạo mới vật tư khi không có trong danh mục gốc
  const [isCreatingNewMode, setIsCreatingNewMode] = useState(false);
  const [newMaterialCode, setNewMaterialCode] = useState("");
  const [newMaterialGroup, setNewMaterialGroup] = useState("LUMBER");
  const [newMaterialName, setNewMaterialName] = useState("");
  const [newDimensionSpec, setNewDimensionSpec] = useState("");
  const [newUnitOfMeasure, setNewUnitOfMeasure] = useState("PCS");
  const [newFscCertified, setNewFscCertified] = useState(false);
  const [pendingConfirmCreate, setPendingConfirmCreate] = useState(false);
  const [isCreatingMaterial, setIsCreatingMaterial] = useState(false);
  const [createdMasterInSession, setCreatedMasterInSession] =
    useState<CreatedMasterMaterialInfoDto | null>(null);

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

  const applySelectedMaterial = (mat: MaterialCatalogDto) => {
    setSelectedMaterialId(mat.materialId);
    setSearchQuery(`[${mat.materialCode}] ${mat.materialName}`);
    setMaterialCode(mat.materialCode);
    setMaterialGroup(mat.materialGroup);
    setMaterialName(mat.materialName);
    setDimensionSpec(mat.dimensionSpec || "");
    setUnitOfMeasure(mat.unitOfMeasure);
    // Nếu chọn vật tư đếm rời rạc (đinh, vít, cái, thùng, PCS...) mà định mức hiện tại đang là số thập phân -> tự đặt về 1
    if (isDiscreteUom(mat.unitOfMeasure)) {
      const curr = Number(netQtyPerUnit);
      if (!Number.isInteger(curr) || curr < 1) {
        setNetQtyPerUnit("1");
      }
    }
  };

  // Khởi tạo dữ liệu form mỗi khi mở modal hoặc đổi dòng đang sửa
  useEffect(() => {
    if (!isOpen) return;
    setPendingConfirmCreate(false);
    setIsCreatingMaterial(false);
    setIsDropdownOpen(false);
    setErrorMsg("");
    setCreatedMasterInSession(null);

    if (editingItem && (editingItem.isNewMaterial || editingItem.materialId <= 0)) {
      // Dòng nguyên liệu mới từ Excel chưa có trong Master Data -> mở sẵn chế độ chỉnh sửa & lưu vào Master Data (có thể bấm Quay lại để chọn mã có sẵn)
      setIsCreatingNewMode(true);
      setSelectedMaterialId(null);
      setSearchQuery("");
      setMaterialCode("");
      setMaterialGroup("");
      setMaterialName("");
      setDimensionSpec("");
      setUnitOfMeasure("");
      setNewMaterialCode((editingItem.materialCode || "").trim().toUpperCase());
      setNewMaterialGroup(editingItem.materialGroup || "HARDWARE");
      setNewMaterialName(editingItem.materialName || "");
      setNewDimensionSpec(editingItem.dimensionSpec || editingItem.componentDimensionSpec || "");
      setNewUnitOfMeasure(editingItem.unitOfMeasure || "PCS");
      setNewFscCertified(Boolean(editingItem.fscCertified));
      setNetQtyPerUnit(String(editingItem.netQtyPerUnit || 1));
    } else if (editingItem) {
      setIsCreatingNewMode(false);
      setSelectedMaterialId(editingItem.materialId > 0 ? editingItem.materialId : null);
      setSearchQuery(`[${editingItem.materialCode}] ${editingItem.materialName}`);
      setMaterialCode(editingItem.materialCode);
      setMaterialGroup(editingItem.materialGroup || "");
      setMaterialName(editingItem.materialName);
      setDimensionSpec(editingItem.dimensionSpec || "");
      setUnitOfMeasure(editingItem.unitOfMeasure || "");
      setNetQtyPerUnit(String(editingItem.netQtyPerUnit));
    } else {
      setIsCreatingNewMode(false);
      setSelectedMaterialId(null);
      setSearchQuery("");
      setMaterialCode("");
      setMaterialGroup("");
      setMaterialName("");
      setDimensionSpec("");
      setUnitOfMeasure("");
      setNetQtyPerUnit("0.025");
    }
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

  const selectedMaterial = useMemo(
    () => masterMaterials.find((m) => m.materialId === selectedMaterialId),
    [masterMaterials, selectedMaterialId],
  );

  const filteredMaterials = useMemo(() => {
    const kw = searchQuery.trim().toLowerCase();
    if (!kw) return masterMaterials;
    // Khi ô tìm kiếm đang hiển thị đúng nhãn của vật tư vừa chọn -> hiển thị toàn bộ danh sách để người dùng dễ đổi sang vật tư khác
    if (
      selectedMaterial &&
      kw === `[${selectedMaterial.materialCode}] ${selectedMaterial.materialName}`.toLowerCase()
    ) {
      return masterMaterials;
    }
    return masterMaterials.filter(
      (m) =>
        m.materialCode.toLowerCase().includes(kw) ||
        m.materialName.toLowerCase().includes(kw) ||
        m.materialGroup.toLowerCase().includes(kw) ||
        (m.dimensionSpec || "").toLowerCase().includes(kw),
    );
  }, [masterMaterials, searchQuery, selectedMaterial]);

  if (!isOpen) return null;

  const canSubmit = Boolean(selectedMaterial && selectedMaterialId);

  const handleSelectMaterialOption = (mat: MaterialCatalogDto) => {
    applySelectedMaterial(mat);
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

  const handleStartCreateFromSearch = () => {
    setIsDropdownOpen(false);
    setIsCreatingNewMode(true);
    setPendingConfirmCreate(false);
    setErrorMsg("");
    setNewMaterialCode("");
    setNewMaterialGroup("LUMBER");
    const isFormattedSelected =
      selectedMaterial &&
      searchQuery.trim().toLowerCase() ===
        `[${selectedMaterial.materialCode}] ${selectedMaterial.materialName}`.toLowerCase();
    setNewMaterialName(isFormattedSelected ? "" : searchQuery.trim());
    setNewDimensionSpec("");
    setNewUnitOfMeasure("M3");
    setNewFscCertified(false);
  };

  const handleBackToCombobox = () => {
    setIsCreatingNewMode(false);
    setPendingConfirmCreate(false);
    setErrorMsg("");
  };

  const handleValidateBeforeCreateNew = () => {
    const code = newMaterialCode.trim().toUpperCase();
    const name = newMaterialName.trim();
    const uom = newUnitOfMeasure.trim();

    if (!code) {
      setErrorMsg("Vui lòng nhập Mã vật tư mới.");
      return;
    }
    if (!name) {
      setErrorMsg("Vui lòng nhập Tên vật tư mới.");
      return;
    }
    if (!uom) {
      setErrorMsg("Vui lòng chọn Đơn vị tính (ĐVT) / Quy ước cách tính.");
      return;
    }
    if (newDimensionSpec.trim() && !isValidDimensionSpec(newDimensionSpec)) {
      setErrorMsg(
        "Quy cách kích thước không được nhập chữ tự do. Vui lòng nhập theo dạng số kích thước (VD: 26mm x 150mm x 2400mm hoặc 20L).",
      );
      return;
    }

    const matchedByCode = masterMaterials.find(
      (m) => m.materialCode.toUpperCase() === code,
    );
    if (matchedByCode) {
      setErrorMsg(
        `Mã vật tư "${code}" đã tồn tại trong Master Data (${matchedByCode.materialName}). Vui lòng quay lại và chọn trong danh mục gốc.`,
      );
      return;
    }

    setErrorMsg("");
    setPendingConfirmCreate(true);
  };

  const handleConfirmCreateNewMaterial = async () => {
    setIsCreatingMaterial(true);
    setErrorMsg("");
    try {
      const created = await catalogApi.createMaterial({
        materialCode: newMaterialCode.trim().toUpperCase(),
        materialName: newMaterialName.trim(),
        materialGroup: newMaterialGroup,
        unitOfMeasure: newUnitOfMeasure.trim() || "PCS",
        dimensionSpec: newDimensionSpec.trim() || null,
        fscCertified: newFscCertified,
        safetyStockQty: 0,
      });

      // Bảo toàn quy cách kích thước người dùng vừa nhập (tránh trường hợp API rút gọn DTO)
      const createdMat: MaterialCatalogDto = {
        ...created,
        dimensionSpec: newDimensionSpec.trim() || created.dimensionSpec || null,
        fscCertified: created.fscCertified ?? newFscCertified,
        currentStockQty: created.currentStockQty ?? 0,
      };

      setMasterMaterials((prev) => [createdMat, ...prev]);
      setCreatedMasterInSession({
        materialCode: createdMat.materialCode,
        materialName: createdMat.materialName,
        materialGroup: createdMat.materialGroup,
        unitOfMeasure: createdMat.unitOfMeasure,
        dimensionSpec: createdMat.dimensionSpec ?? null,
      });
      setPendingConfirmCreate(false);
      setIsCreatingNewMode(false);
      applySelectedMaterial(createdMat);
      setErrorMsg("");
    } catch (err: unknown) {
      const msg = isAxiosError(err)
        ? err.response?.data?.message ||
          err.message ||
          "Không thể thêm vật tư mới vào Master Data. Vui lòng kiểm tra lại dữ liệu hoặc phân quyền tài khoản."
        : err instanceof Error
          ? err.message
          : "Không thể thêm vật tư mới vào Master Data. Vui lòng kiểm tra lại dữ liệu hoặc phân quyền tài khoản.";
      setErrorMsg(msg);
      setPendingConfirmCreate(false);
    } finally {
      setIsCreatingMaterial(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isCreatingNewMode) {
      handleValidateBeforeCreateNew();
      return;
    }

    if (!selectedMaterial || !selectedMaterialId) {
      setErrorMsg("Vui lòng chọn nguyên vật liệu có sẵn trong danh mục gốc.");
      return;
    }

    const trimmedQty = netQtyPerUnit.trim();
    if (!trimmedQty || !/^\d+(\.\d+)?$/.test(trimmedQty)) {
      setErrorMsg("Định mức trên 1 sản phẩm phải là số dương hợp lệ, không được chứa chữ cái.");
      return;
    }
    const parsedQty = Number(trimmedQty);
    if (Number.isNaN(parsedQty) || parsedQty <= 0) {
      setErrorMsg("Định mức thực trên mỗi sản phẩm phải lớn hơn 0.");
      return;
    }

    if (
      isDiscreteUom(selectedMaterial.unitOfMeasure) &&
      (!Number.isInteger(parsedQty) || parsedQty < 1)
    ) {
      setErrorMsg(
        `Vật tư "${selectedMaterial.materialName}" tính theo đơn vị "${selectedMaterial.unitOfMeasure}" bắt buộc nhập số nguyên dương (1, 2, 3...), không được nhập số thập phân.`,
      );
      return;
    }

    onSave(
      {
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
        subAssemblyName: editingItem?.subAssemblyName ?? null,
        componentDimensionSpec: editingItem?.componentDimensionSpec ?? null,
        notes: editingItem?.notes ?? null,
        isNewMaterial: false,
      },
      {
        createdMasterMaterial:
          createdMasterInSession &&
          createdMasterInSession.materialCode.toUpperCase() ===
            selectedMaterial.materialCode.toUpperCase()
            ? createdMasterInSession
            : null,
      },
    );
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-[1px]">
      <div className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-lg overflow-visible">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between rounded-t-xl bg-white">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              {isCreatingNewMode
                ? "Tạo vật tư mới vào Danh mục gốc"
                : editingItem
                  ? "Chỉnh sửa dòng vật tư trong BOM"
                  : "Thêm dòng vật tư vào BOM"}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {isCreatingNewMode
                ? "Nhập thông tin vật tư mới — sau khi lưu vào Master Data sẽ tự động chọn vào BOM."
                : "Tìm và chọn nguyên vật liệu từ danh mục gốc của xưởng."}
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

          {isCreatingNewMode ? (
            <>
              <div className="flex items-center justify-between px-3 py-2 rounded-lg bg-emerald-50 border border-emerald-200">
                <span className="text-xs font-semibold text-emerald-800">
                  Đang tạo nguyên vật liệu mới (tồn kho ban đầu = 0)
                </span>
                <button
                  type="button"
                  onClick={handleBackToCombobox}
                  className="text-xs font-bold text-blue-700 hover:underline cursor-pointer"
                >
                  ← Quay lại chọn từ danh mục gốc
                </button>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">
                    Mã vật tư <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={newMaterialCode}
                    onChange={(e) => {
                      setNewMaterialCode(e.target.value);
                      setErrorMsg("");
                    }}
                    className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 font-mono bg-white uppercase"
                    placeholder="VD: WOOD_WALNUT_01"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">
                    Nhóm nguyên liệu <span className="text-rose-500">*</span>
                  </label>
                  <select
                    value={newMaterialGroup}
                    onChange={(e) => {
                      setNewMaterialGroup(e.target.value);
                      setErrorMsg("");
                    }}
                    className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 bg-white"
                  >
                    {MATERIAL_GROUP_OPTIONS.map((grp) => (
                      <option key={grp.value} value={grp.value}>
                        {grp.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">
                  Tên vật tư <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  value={newMaterialName}
                  onChange={(e) => {
                    setNewMaterialName(e.target.value);
                    setErrorMsg("");
                  }}
                  className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 bg-white"
                  placeholder="VD: Gỗ óc chó Bắc Mỹ xẻ sấy (Walnut)"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">
                    Quy cách kích thước (chỉ nhập số)
                  </label>
                  <input
                    type="text"
                    value={newDimensionSpec}
                    onChange={(e) => {
                      setNewDimensionSpec(e.target.value);
                      setErrorMsg("");
                    }}
                    className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 bg-white"
                    placeholder="VD: 26mm x 150mm x 2400mm"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">
                    Đơn vị tính / Quy ước tính <span className="text-rose-500">*</span>
                  </label>
                  <select
                    value={newUnitOfMeasure}
                    onChange={(e) => {
                      setNewUnitOfMeasure(e.target.value);
                      setErrorMsg("");
                    }}
                    className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 bg-white"
                  >
                    {UOM_OPTIONS.map((uom) => (
                      <option key={uom.value} value={uom.value}>
                        {uom.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={newFscCertified}
                  onChange={(e) => setNewFscCertified(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                />
                <span>Đạt chứng chỉ gỗ bền vững FSC</span>
              </label>
            </>
          ) : (
            <>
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
                    onClick={() => setIsDropdownOpen(true)}
                    onChange={(e) => handleSearchInputChange(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") setIsDropdownOpen(false);
                    }}
                    placeholder="Nhập mã hoặc tên vật tư để tìm kiếm..."
                    className="w-full pl-3.5 pr-16 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 font-medium text-slate-800"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={() => {
                        handleSearchInputChange("");
                        setIsDropdownOpen(true);
                      }}
                      aria-label="Xóa vật tư đang chọn"
                      className="absolute inset-y-0 right-8 my-1 w-6 flex items-center justify-center rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors cursor-pointer text-xs font-bold"
                    >
                      ✕
                    </button>
                  )}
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
                  <div className="absolute z-30 mt-1 w-full rounded-lg border border-slate-200 bg-white shadow-lg overflow-hidden">
                    <div className="max-h-56 overflow-y-auto overscroll-contain divide-y divide-slate-100">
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
                        <div className="px-3.5 py-2.5 text-xs text-rose-600 font-medium bg-rose-50/60">
                          Không tìm thấy vật tư nào phù hợp trong danh mục gốc.
                        </div>
                      )}
                    </div>

                    {/* Nút tạo vật tư mới luôn ghim cố định ở cuối thanh dropdown */}
                    {!editingItem && (
                      <button
                        type="button"
                        onClick={handleStartCreateFromSearch}
                        className="w-full px-3.5 py-2.5 text-left text-xs font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border-t border-emerald-200 transition cursor-pointer flex items-center gap-1.5"
                      >
                        <span>
                          {searchQuery.trim() && !selectedMaterial
                            ? `+ Tạo vật tư mới "${searchQuery.trim()}" vào danh mục gốc`
                            : "+ Tạo vật tư mới vào danh mục gốc"}
                        </span>
                      </button>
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
                    Nhóm nguyên liệu
                  </label>
                  <input
                    type="text"
                    readOnly
                    value={getMaterialGroupLabel(materialGroup)}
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

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">
                  Định mức trên 1 sản phẩm <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  inputMode={isDiscreteUom(unitOfMeasure) ? "numeric" : "decimal"}
                  value={netQtyPerUnit}
                  onKeyDown={(e) => {
                    const allowedControl = [
                      "Backspace",
                      "Delete",
                      "Tab",
                      "ArrowLeft",
                      "ArrowRight",
                      "Home",
                      "End",
                    ];
                    if (allowedControl.includes(e.key) || e.ctrlKey || e.metaKey) return;
                    if (isDiscreteUom(unitOfMeasure)) {
                      if (!/^\d$/.test(e.key)) e.preventDefault();
                    } else {
                      if (!/^[\d.]$/.test(e.key) || (e.key === "." && netQtyPerUnit.includes("."))) {
                        e.preventDefault();
                      }
                    }
                  }}
                  onChange={(e) => {
                    const raw = e.target.value;
                    if (isDiscreteUom(unitOfMeasure)) {
                      const cleaned = raw.replace(/\D/g, "");
                      setNetQtyPerUnit(cleaned);
                    } else {
                      const cleaned = raw.replace(/[^0-9.]/g, "").replace(/(\..*)\./g, "$1");
                      setNetQtyPerUnit(cleaned);
                    }
                    setErrorMsg("");
                  }}
                  placeholder={isDiscreteUom(unitOfMeasure) ? "VD: 2" : "VD: 0.025"}
                  className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 font-bold"
                />
                {isDiscreteUom(unitOfMeasure) && (
                  <p className="text-[11px] text-slate-500 mt-1">
                    Đơn vị {unitOfMeasure}: chỉ nhập số nguyên (1, 2, 3...).
                  </p>
                )}
              </div>
            </>
          )}

          <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={isCreatingNewMode ? handleBackToCombobox : onClose}
              className="px-4 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-sm font-semibold rounded-lg transition cursor-pointer"
            >
              {isCreatingNewMode
                ? editingItem && (editingItem.isNewMaterial || editingItem.materialId <= 0)
                  ? "Đổi sang mã sẵn có"
                  : "Quay lại"
                : "Hủy"}
            </button>
            {isCreatingNewMode ? (
              <button
                type="submit"
                disabled={isCreatingMaterial}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold rounded-lg shadow-xs transition cursor-pointer disabled:opacity-50"
              >
                Kiểm tra &amp; Tạo vật tư mới
              </button>
            ) : (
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
            )}
          </div>
        </form>
      </div>

      {/* Popup xác nhận thêm vật tư mới vào Master Data */}
      {pendingConfirmCreate && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-[2px]">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-amber-200 bg-amber-50 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <span className="inline-flex items-center justify-center w-8 h-8 rounded-full bg-amber-100 text-amber-700 font-bold text-sm">
                  !
                </span>
                <h3 className="text-sm font-bold text-amber-950">
                  Mục này chưa có trong Master Data
                </h3>
              </div>
              <button
                type="button"
                disabled={isCreatingMaterial}
                onClick={() => setPendingConfirmCreate(false)}
                className="text-amber-700/70 hover:text-amber-900 text-xl font-bold leading-none px-1 cursor-pointer disabled:opacity-50"
              >
                ×
              </button>
            </div>

            <div className="p-5 space-y-3">
              <p className="text-sm text-slate-700 leading-relaxed">
                Vật tư{" "}
                <strong className="font-mono text-slate-900">
                  [{newMaterialCode.trim().toUpperCase()}]
                </strong>{" "}
                — <strong className="text-slate-900">{newMaterialName.trim()}</strong> (
                {newUnitOfMeasure.trim()} / {newMaterialGroup}) chưa tồn tại trong Danh
                mục vật tư gốc (Master Data).
              </p>
              <p className="text-sm font-medium text-slate-800">
                Bạn có muốn thêm vật tư này vào Master Data không?
              </p>
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2.5">
              <button
                type="button"
                disabled={isCreatingMaterial}
                onClick={() => setPendingConfirmCreate(false)}
                className="px-4 py-2 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-sm font-semibold rounded-lg transition cursor-pointer disabled:opacity-50"
              >
                Không, quay lại sửa
              </button>
              <button
                type="button"
                disabled={isCreatingMaterial}
                onClick={handleConfirmCreateNewMaterial}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold rounded-lg shadow-xs transition cursor-pointer disabled:opacity-50"
              >
                {isCreatingMaterial ? "Đang thêm..." : "Có, thêm vào Master Data"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
