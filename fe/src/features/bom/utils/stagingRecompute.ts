import type { MaterialCatalogDto } from "../../catalog/types";
import type { BomStagingRowDto } from "../types";

const DISCRETE_UOMS = new Set([
  "PCS",
  "PC",
  "CÁI",
  "CAI",
  "TẤM",
  "TAM",
  "BỘ",
  "BO",
  "CẶP",
  "CAP",
  "THÙNG",
  "THUNG",
  "BOX",
  "CUỘN",
  "CUON",
  "CHAI",
  "CAN",
  "SET",
  "UNIT",
]);

function mapGroupToDefaultSubAssembly(group: string): string {
  switch ((group || "").toUpperCase()) {
    case "PACKAGING":
      return "Bao bì & Đóng gói";
    case "HARDWARE":
      return "Phụ kiện Lắp Ráp";
    case "FINISH_PAINT":
      return "Sơn & Hoàn thiện";
    case "LUMBER":
      return "Cụm chi tiết gỗ";
    default:
      return "";
  }
}

function parseDimNumberToCm(raw: string): number | null {
  const match = raw.match(/(\d+(?:[.,]\d+)?)\s*(mm|li|ly|cm|m)?/i);
  if (!match) return null;
  const val = parseFloat(match[1].replace(",", "."));
  if (Number.isNaN(val) || val <= 0) return null;
  const unit = (match[2] || "cm").toLowerCase();
  if (unit === "mm" || unit === "li" || unit === "ly") return val / 10;
  if (unit === "m") return val * 100;
  return val;
}

function tryRecalculateFromSpec(
  targetUom: string,
  specText: string | null | undefined,
  piecesPerUnit: number,
): number | null {
  if (!specText || piecesPerUnit <= 0) return null;
  const uom = targetUom.trim().toUpperCase();

  const lenMatch = specText.match(/Dài\s+([^\sx(]+)/i);
  const widMatch = specText.match(/Bản\s+((?:phi|ø|vuông|vuong)?\s*[\d.,]+(?:mm|li|cm)?)/i);
  const thickMatch = specText.match(/D[àầ]y\s+([^\sx(]+)/i);

  const lengthCm = lenMatch ? parseDimNumberToCm(lenMatch[1]) : null;
  const thickCm = thickMatch ? parseDimNumberToCm(thickMatch[1]) : null;

  let widthCm: number | null = null;
  let isSquareOrRound = false;
  if (widMatch) {
    const rawW = widMatch[1].trim();
    if (/^(?:phi|ø|vuông|vuong)/i.test(rawW)) {
      isSquareOrRound = true;
    }
    widthCm = parseDimNumberToCm(rawW);
  }

  if (uom === "M3" || uom === "M³" || uom === "CBM") {
    if (lengthCm && widthCm && isSquareOrRound) {
      return Math.max(0.0001, Number((((lengthCm * widthCm * widthCm) / 1_000_000) * piecesPerUnit).toFixed(4)));
    }
    if (!lengthCm && widthCm && isSquareOrRound && thickCm) {
      return Math.max(0.0001, Number((((widthCm * widthCm * thickCm) / 1_000_000) * piecesPerUnit).toFixed(4)));
    }
    if (lengthCm && widthCm && thickCm) {
      return Math.max(0.0001, Number((((lengthCm * widthCm * thickCm) / 1_000_000) * piecesPerUnit).toFixed(4)));
    }
    return null;
  }

  if (uom === "M2" || uom === "M²") {
    if (lengthCm && widthCm) {
      return Math.max(0.0001, Number((((lengthCm * widthCm) / 10_000) * piecesPerUnit).toFixed(4)));
    }
    if (!lengthCm && widthCm && isSquareOrRound) {
      return Math.max(0.0001, Number((((widthCm * widthCm) / 10_000) * piecesPerUnit).toFixed(4)));
    }
    return null;
  }

  return null;
}

/**
 * Chuẩn hóa & tự động tính lại Định mức / Cụm BTP / Quy cách khi người dùng thay đổi Mã NVL hoặc ĐVT trên lưới BOM Staging.
 * - Khi đổi sang vật tư khác nhóm (VD: Gỗ sồi LUMBER -> Thùng carton PACKAGING): cập nhật Cụm BTP & Quy cách theo vật tư mới.
 * - Khi đổi sang ĐVT rời rạc (PCS, Cái, Tấm...): tự khôi phục Định mức theo số lượng chi tiết/SP (rawPiecesPerUnit, tối thiểu 1) thay vì giữ số lẻ M3 cũ (0.002).
 * - Khi đổi giữa M3 <-> M2: tự quy đổi lại theo kích thước phôi nếu có.
 */
export function revalidateAndRecomputeStagingRow(
  row: BomStagingRowDto,
  materialsPool: MaterialCatalogDto[],
  changedField?: keyof BomStagingRowDto,
  previousRow?: BomStagingRowDto,
): BomStagingRowDto {
  const errors: string[] = [];
  const codeUpper = (row.materialCode || "").trim().toUpperCase();
  const matchedMat = materialsPool.find(
    (m) => m.materialCode.toUpperCase() === codeUpper,
  );

  let resolvedMaterialId = row.resolvedMaterialId ?? null;
  let isNewMaterial = false;
  let materialName = row.materialName;
  let materialGroup = row.materialGroup;
  let unitOfMeasure = row.unitOfMeasure;
  let availableStock = row.availableStock ?? 0;
  let subAssemblyName = row.subAssemblyName;
  let componentDimensionSpec = row.componentDimensionSpec;
  let dimensionSpec = row.dimensionSpec;
  let netQtyPerUnit = Number(row.netQtyPerUnit);

  const prevGroup = (previousRow?.materialGroup || row.materialGroup || "").toUpperCase();
  const prevUom = (previousRow?.unitOfMeasure || row.unitOfMeasure || "").trim().toUpperCase();

  if (!codeUpper) {
    errors.push("Mã nguyên vật liệu không được để trống.");
    resolvedMaterialId = null;
  } else if (matchedMat) {
    resolvedMaterialId = matchedMat.materialId;
    isNewMaterial = false;
    materialName = matchedMat.materialName;
    materialGroup = matchedMat.materialGroup;
    unitOfMeasure = matchedMat.unitOfMeasure;
    availableStock = matchedMat.currentStockQty ?? availableStock;

    // Nếu người dùng vừa đổi Mã NVL sang 1 vật tư có sẵn trong Master Data
    if (changedField === "materialCode") {
      const nextGroup = (matchedMat.materialGroup || "").toUpperCase();
      const nextUom = (matchedMat.unitOfMeasure || "").trim().toUpperCase();

      // 1. Nếu đổi sang NHÓM vật tư khác (VD: LUMBER -> PACKAGING / HARDWARE / FINISH_PAINT)
      //    cập nhật Cụm BTP & Quy cách theo vật tư mới để không còn hiển thị "Phụ Kiện Sồi / Dài 35x25..." cho Thùng carton
      if (nextGroup && prevGroup && nextGroup !== prevGroup) {
        subAssemblyName = mapGroupToDefaultSubAssembly(nextGroup);
        componentDimensionSpec = matchedMat.dimensionSpec || "";
        dimensionSpec = matchedMat.dimensionSpec || null;
      }

      // 2. Tính lại Định mức / SP khi ĐVT thay đổi (VD: M3 -> PCS / Cái / Tấm / M2 / LITER)
      if (nextUom !== prevUom) {
        const pieces =
          row.rawPiecesPerUnit && row.rawPiecesPerUnit > 0 ? row.rawPiecesPerUnit : 1;

        if (DISCRETE_UOMS.has(nextUom)) {
          netQtyPerUnit = Math.max(1, Math.ceil(pieces));
        } else {
          const recalculated = tryRecalculateFromSpec(
            nextUom,
            previousRow?.componentDimensionSpec || row.componentDimensionSpec,
            pieces,
          );
          if (recalculated !== null) {
            netQtyPerUnit = recalculated;
          } else if (nextUom === "LITER" || nextUom === "KG") {
            netQtyPerUnit = netQtyPerUnit < 0.01 ? 0.1 : netQtyPerUnit;
          }
        }
      }
    }
  } else {
    // Vật tư lạ chưa có trong Master Data -> hợp lệ & sẽ tự lưu thêm vào Master Data
    resolvedMaterialId = null;
    isNewMaterial = true;
    availableStock = 0;
    if (!materialName || !materialName.trim()) {
      errors.push("Vật tư mới cần có Tên nguyên vật liệu.");
    }
    if (!materialGroup || !materialGroup.trim()) {
      materialGroup = "HARDWARE";
    }
    if (!unitOfMeasure || !unitOfMeasure.trim()) {
      unitOfMeasure = "Cái";
    }
  }

  // Khi người dùng tự sửa cột ĐVT trực tiếp (VD đổi sang Cái / Tấm / PCS hoặc M2 / M3)
  if (changedField === "unitOfMeasure") {
    const nextUom = (unitOfMeasure || "").trim().toUpperCase();
    const pieces =
      row.rawPiecesPerUnit && row.rawPiecesPerUnit > 0 ? row.rawPiecesPerUnit : 1;
    if (DISCRETE_UOMS.has(nextUom)) {
      netQtyPerUnit = Math.max(1, Math.ceil(pieces));
    } else {
      const recalculated = tryRecalculateFromSpec(
        nextUom,
        row.componentDimensionSpec,
        pieces,
      );
      if (recalculated !== null) {
        netQtyPerUnit = recalculated;
      }
    }
  }

  if (Number.isNaN(netQtyPerUnit) || netQtyPerUnit <= 0) {
    errors.push("Định mức 1 sản phẩm phải lớn hơn 0.");
  }

  return {
    ...row,
    materialCode: codeUpper,
    materialName,
    materialGroup,
    unitOfMeasure,
    subAssemblyName,
    componentDimensionSpec,
    dimensionSpec,
    netQtyPerUnit,
    availableStock,
    resolvedMaterialId,
    isNewMaterial,
    isValid: errors.length === 0,
    errors,
  };
}
