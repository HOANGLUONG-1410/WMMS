import { useEffect, useState } from "react";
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

const CATEGORIES = ["LUMBER", "HARDWARE", "FINISH_PAINT", "PACKAGING"];

export default function MaterialItemModal({
  isOpen,
  editingItem,
  onClose,
  onSave,
}: MaterialItemModalProps) {
  const [mode, setMode] = useState<"EXISTING" | "NEW">("EXISTING");
  const [masterMaterials, setMasterMaterials] = useState<MaterialCatalogDto[]>(
    DEFAULT_MASTER_MATERIALS,
  );
  const [selectedMaterialId, setSelectedMaterialId] = useState<number>(
    DEFAULT_MASTER_MATERIALS[0]?.materialId || 1,
  );
  const [materialCode, setMaterialCode] = useState("");
  const [materialGroup, setMaterialGroup] = useState("LUMBER");
  const [materialName, setMaterialName] = useState("");
  const [dimensionSpec, setDimensionSpec] = useState("");
  const [unitOfMeasure, setUnitOfMeasure] = useState("M3");
  const [fscCertified, setFscCertified] = useState(true);
  const [netQtyPerUnit, setNetQtyPerUnit] = useState("0.018");
  const [notes, setNotes] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [pendingConfirmCreate, setPendingConfirmCreate] = useState(false);
  const [isCreatingMaterial, setIsCreatingMaterial] = useState(false);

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

  const applyExistingMaterial = (mat?: MaterialCatalogDto) => {
    if (!mat) return;
    setSelectedMaterialId(mat.materialId);
    setMaterialCode(mat.materialCode);
    setMaterialGroup(mat.materialGroup);
    setMaterialName(mat.materialName);
    setDimensionSpec(mat.dimensionSpec || "");
    setUnitOfMeasure(mat.unitOfMeasure);
    setFscCertified(mat.fscCertified);
  };

  useEffect(() => {
    if (!isOpen) return;
    setPendingConfirmCreate(false);
    setIsCreatingMaterial(false);
    setErrorMsg("");

    if (editingItem) {
      setMode("EXISTING");
      const matched =
        masterMaterials.find(
          (m) =>
            m.materialId === editingItem.materialId ||
            m.materialCode.toUpperCase() === editingItem.materialCode.toUpperCase(),
        ) || masterMaterials[0];
      setSelectedMaterialId(editingItem.materialId || matched?.materialId || 1);
      setMaterialCode(editingItem.materialCode);
      setMaterialGroup(editingItem.materialGroup || matched?.materialGroup || "LUMBER");
      setMaterialName(editingItem.materialName);
      setDimensionSpec(editingItem.dimensionSpec || matched?.dimensionSpec || "");
      setUnitOfMeasure(editingItem.unitOfMeasure || matched?.unitOfMeasure || "M3");
      setFscCertified(editingItem.fscCertified ?? matched?.fscCertified ?? false);
      setNetQtyPerUnit(String(editingItem.netQtyPerUnit));
      setNotes(editingItem.notes || "");
    } else {
      setMode("EXISTING");
      const first = masterMaterials[0] || DEFAULT_MASTER_MATERIALS[0];
      applyExistingMaterial(first);
      setNetQtyPerUnit("0.025");
      setNotes("");
    }
  }, [isOpen, editingItem, masterMaterials]);

  if (!isOpen) return null;

  const handleSwitchMode = (nextMode: "EXISTING" | "NEW") => {
    setMode(nextMode);
    setErrorMsg("");
    setPendingConfirmCreate(false);
    if (nextMode === "EXISTING") {
      const current =
        masterMaterials.find((m) => m.materialId === selectedMaterialId) ||
        masterMaterials[0] ||
        DEFAULT_MASTER_MATERIALS[0];
      applyExistingMaterial(current);
    } else {
      setMaterialCode("");
      setMaterialName("");
      setMaterialGroup("LUMBER");
      setDimensionSpec("");
      setUnitOfMeasure("PCS");
      setFscCertified(false);
    }
  };

  const handleSelectMasterMaterial = (matIdStr: string) => {
    const id = Number(matIdStr);
    const mat = masterMaterials.find((m) => m.materialId === id);
    if (mat) {
      applyExistingMaterial(mat);
      setErrorMsg("");
    }
  };

  const handleConfirmCreateNewMaterial = async () => {
    const parsedQty = Number(netQtyPerUnit);
    if (Number.isNaN(parsedQty) || parsedQty <= 0) {
      setErrorMsg("Định mức thực trên mỗi sản phẩm phải lớn hơn 0.");
      setPendingConfirmCreate(false);
      return;
    }

    setIsCreatingMaterial(true);
    setErrorMsg("");
    try {
      const created = await catalogApi.createMaterial({
        materialCode: materialCode.trim().toUpperCase(),
        materialName: materialName.trim(),
        materialGroup,
        unitOfMeasure: unitOfMeasure.trim() || "PCS",
        dimensionSpec: dimensionSpec.trim() || null,
        fscCertified,
        safetyStockQty: 0,
      });

      setMasterMaterials((prev) => [created, ...prev]);
      onSave({
        bomDetailId: Date.now(),
        materialId: created.materialId,
        materialCode: created.materialCode,
        materialGroup: created.materialGroup,
        materialName: created.materialName,
        dimensionSpec: created.dimensionSpec || null,
        fscCertified: created.fscCertified,
        unitOfMeasure: created.unitOfMeasure,
        netQtyPerUnit: parsedQty,
        grossTotalDemand: 0,
        notes: notes.trim() || null,
      });
      setPendingConfirmCreate(false);
      onClose();
    } catch (err: any) {
      const msg =
        err?.response?.data?.message ||
        err?.message ||
        "Không thể thêm vật tư mới vào Master Data. Vui lòng kiểm tra lại dữ liệu hoặc phân quyền tài khoản.";
      setErrorMsg(msg);
      setPendingConfirmCreate(false);
    } finally {
      setIsCreatingMaterial(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsedQty = Number(netQtyPerUnit);
    if (!materialCode.trim() || !materialName.trim()) {
      setErrorMsg("Bắt buộc nhập mã vật tư và tên vật tư.");
      return;
    }
    if (!unitOfMeasure.trim()) {
      setErrorMsg("Bắt buộc nhập đơn vị tính (ĐVT).");
      return;
    }
    if (Number.isNaN(parsedQty) || parsedQty <= 0) {
      setErrorMsg("Định mức thực trên mỗi sản phẩm phải lớn hơn 0.");
      return;
    }

    const normalizedCode = materialCode.trim().toUpperCase();
    const matchedByCode = masterMaterials.find(
      (m) => m.materialCode.toUpperCase() === normalizedCode,
    );

    if (mode === "NEW" && !editingItem) {
      if (matchedByCode) {
        setErrorMsg(
          `Mã vật tư "${normalizedCode}" đã có trong Master Data (${matchedByCode.materialName}). Vui lòng chọn ở thẻ "Chọn từ danh mục gốc".`,
        );
        return;
      }
      // Mở thông báo xác nhận thêm vào Master Data trước khi gọi API
      setErrorMsg("");
      setPendingConfirmCreate(true);
      return;
    }

    const resolvedMat =
      matchedByCode ||
      masterMaterials.find((m) => m.materialId === selectedMaterialId) ||
      masterMaterials[0];
    const resolvedMatId =
      resolvedMat?.materialId || editingItem?.materialId || 1;

    onSave({
      bomDetailId: editingItem?.bomDetailId || Date.now(),
      materialId: resolvedMatId,
      materialCode: resolvedMat?.materialCode || normalizedCode,
      materialGroup: resolvedMat?.materialGroup || materialGroup,
      materialName: resolvedMat?.materialName || materialName.trim(),
      dimensionSpec: resolvedMat?.dimensionSpec ?? (dimensionSpec.trim() || null),
      fscCertified: resolvedMat?.fscCertified ?? fscCertified,
      unitOfMeasure: resolvedMat?.unitOfMeasure || unitOfMeasure.trim() || "PCS",
      netQtyPerUnit: parsedQty,
      grossTotalDemand: editingItem?.grossTotalDemand || 0,
      notes: notes.trim() || null,
    });
    onClose();
  };

  const isExistingReadOnly = mode === "EXISTING";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-[1px]">
      <div className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              {editingItem ? "Chỉnh sửa dòng vật tư trong BOM" : "Thêm dòng vật tư vào BOM"}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {mode === "NEW"
                ? "Nhập thông tin vật tư mới — hệ thống sẽ hỏi xác nhận lưu vào Master Data."
                : "Chọn vật tư đã có trong danh mục gốc của xưởng."}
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

        {/* Thanh 2 thẻ chuyển đổi: Chọn từ danh mục gốc / Tạo vật tư mới */}
        {!editingItem && (
          <div className="px-6 pt-4">
            <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 rounded-lg border border-slate-200">
              <button
                type="button"
                onClick={() => handleSwitchMode("EXISTING")}
                className={`py-2 px-3 text-xs font-semibold rounded-md transition cursor-pointer ${
                  mode === "EXISTING"
                    ? "bg-white text-blue-700 shadow-xs border border-slate-200"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Chọn từ danh mục gốc
              </button>
              <button
                type="button"
                onClick={() => handleSwitchMode("NEW")}
                className={`py-2 px-3 text-xs font-semibold rounded-md transition cursor-pointer ${
                  mode === "NEW"
                    ? "bg-white text-emerald-700 shadow-xs border border-slate-200"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                + Tạo vật tư mới
              </button>
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {errorMsg && (
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-sm font-medium">
              {errorMsg}
            </div>
          )}

          {mode === "EXISTING" && (
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">
                Tra cứu danh mục vật tư gốc
              </label>
              <select
                value={selectedMaterialId}
                onChange={(e) => handleSelectMasterMaterial(e.target.value)}
                className="w-full px-3.5 py-2 text-sm bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 font-semibold text-slate-800"
              >
                {masterMaterials.map((mat) => (
                  <option key={mat.materialId} value={mat.materialId}>
                    [{mat.materialCode}] {mat.materialName} ({mat.unitOfMeasure} - {mat.materialGroup})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">
                Mã vật tư {mode === "NEW" && <span className="text-rose-500">*</span>}
              </label>
              <input
                type="text"
                value={materialCode}
                readOnly={isExistingReadOnly}
                onChange={(e) => {
                  setMaterialCode(e.target.value);
                  setPendingConfirmCreate(false);
                }}
                className={`w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 font-mono ${
                  isExistingReadOnly ? "bg-slate-50 text-slate-600 cursor-not-allowed" : "bg-white"
                }`}
                placeholder="VD: WOOD_WALNUT_01"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">
                Nhóm vật tư
              </label>
              <select
                value={materialGroup}
                disabled={isExistingReadOnly}
                onChange={(e) => {
                  setMaterialGroup(e.target.value);
                  setPendingConfirmCreate(false);
                }}
                className={`w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 ${
                  isExistingReadOnly ? "bg-slate-50 text-slate-600 cursor-not-allowed" : "bg-white"
                }`}
              >
                {CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">
              Tên vật tư {mode === "NEW" && <span className="text-rose-500">*</span>}
            </label>
            <input
              type="text"
              value={materialName}
              readOnly={isExistingReadOnly}
              onChange={(e) => {
                setMaterialName(e.target.value);
                setPendingConfirmCreate(false);
              }}
              className={`w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 ${
                isExistingReadOnly ? "bg-slate-50 text-slate-600 cursor-not-allowed" : "bg-white"
              }`}
              placeholder="VD: Gỗ óc chó Bắc Mỹ xẻ sấy (Walnut)"
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">
                Quy cách kích thước
              </label>
              <input
                type="text"
                value={dimensionSpec}
                readOnly={isExistingReadOnly}
                onChange={(e) => {
                  setDimensionSpec(e.target.value);
                  setPendingConfirmCreate(false);
                }}
                className={`w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 ${
                  isExistingReadOnly ? "bg-slate-50 text-slate-600 cursor-not-allowed" : "bg-white"
                }`}
                placeholder="VD: 26mm x 150mm x 2400mm"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">
                Đơn vị tính (ĐVT) {mode === "NEW" && <span className="text-rose-500">*</span>}
              </label>
              <input
                type="text"
                value={unitOfMeasure}
                readOnly={isExistingReadOnly}
                onChange={(e) => {
                  setUnitOfMeasure(e.target.value);
                  setPendingConfirmCreate(false);
                }}
                className={`w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 ${
                  isExistingReadOnly ? "bg-slate-50 text-slate-600 cursor-not-allowed" : "bg-white"
                }`}
                placeholder="M3, M2, PCS, LITER"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">
                Định mức trên 1 sản phẩm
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
              disabled={isCreatingMaterial}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg shadow-xs transition cursor-pointer disabled:opacity-50"
            >
              {editingItem
                ? "Lưu thay đổi"
                : mode === "NEW"
                  ? "Kiểm tra & Thêm vật tư"
                  : "Thêm vật tư"}
            </button>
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
                Vật tư <strong className="font-mono text-slate-900">[{materialCode.trim().toUpperCase()}]</strong> —{" "}
                <strong className="text-slate-900">{materialName.trim()}</strong> ({unitOfMeasure.trim()} / {materialGroup})
                chưa tồn tại trong Danh mục vật tư gốc (Master Data).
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
