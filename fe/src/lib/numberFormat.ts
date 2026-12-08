const DISCRETE_UOMS = new Set([
  "PCS",
  "PC",
  "PIECE",
  "PIECES",
  "CÁI",
  "CAI",
  "CHIẾC",
  "CHIEC",
  "CẶP",
  "CAP",
  "PAIR",
  "PAIRS",
  "BỘ",
  "BO",
  "SET",
  "SETS",
  "THÙNG",
  "THUNG",
  "BOX",
  "CARTON",
  "TẤM",
  "TAM",
  "SHEET",
  "SHEETS",
  "THANH",
  "BAR",
  "UNIT",
  "UNITS",
  "EA",
  "EACH",
  "CHAI",
  "CAN",
  "LON",
  "CUỘN",
  "CUON",
  "ROLL",
]);

/**
 * Kiểm tra đơn vị tính (UOM) có phải dạng đếm rời rạc (đinh, vít, cái, bộ, thùng, PCS...) hay không.
 * Vật tư đếm rời rạc bắt buộc là số nguyên dương (1, 2, 3...), không cho phép phần thập phân.
 */
export function isDiscreteUom(uom?: string | null): boolean {
  if (!uom) return false;
  return DISCRETE_UOMS.has(uom.trim().toUpperCase());
}

/**
 * Định dạng số theo chuẩn dùng dấu chấm (.) làm dấu thập phân và KHÔNG dùng dấu phẩy (,),
 * tránh nhầm lẫn giữa số lẻ gỗ (m³) và dấu ngăn cách hàng nghìn.
 */
export function formatDotNumber(
  value?: number | null,
  maxDecimals = 4,
): string {
  if (value === undefined || value === null || Number.isNaN(Number(value))) {
    return "0";
  }
  const num = Number(value);
  if (!Number.isFinite(num)) return "0";
  const rounded = Number(num.toFixed(maxDecimals));
  return Object.is(rounded, -0) ? "0" : rounded.toString();
}

/**
 * Định dạng số lượng vật tư theo đúng ĐVT:
 * - ĐVT rời rạc (PCS, Cái, Bộ, Thùng...): luôn hiển thị số nguyên (không phần thập phân, không dấu phẩy).
 * - ĐVT đo liên tục (Gỗ m³, m², Sơn Lít, Kg...): hiển thị tối đa 4 chữ số thập phân với dấu chấm (.).
 */
export function formatMaterialQty(
  value?: number | null,
  uom?: string | null,
): string {
  if (value === undefined || value === null || Number.isNaN(Number(value))) {
    return "0";
  }
  const num = Number(value);
  if (!Number.isFinite(num)) return "0";
  if (isDiscreteUom(uom)) {
    return Math.round(num).toString();
  }
  return formatDotNumber(num, 4);
}
