const ISO_PREFIX_REGEX = /^(\d{4})-(\d{2})-(\d{2})/;
const DDMMYYYY_REGEX = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/;

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1900 || year > 2100) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1) return false;
  const maxDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= maxDay;
}

/**
 * Chuyển chuỗi ngày ISO (yyyy-mm-dd / ISO datetime) hoặc Date sang định dạng hiển thị chuẩn dd/mm/yyyy.
 */
export function formatDateDdMmYyyy(value?: string | Date | null): string {
  if (!value) return "";

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return "";
    const dd = String(value.getDate()).padStart(2, "0");
    const mm = String(value.getMonth() + 1).padStart(2, "0");
    const yyyy = String(value.getFullYear());
    return `${dd}/${mm}/${yyyy}`;
  }

  const trimmed = String(value).trim();
  if (!trimmed) return "";

  const isoMatch = trimmed.match(ISO_PREFIX_REGEX);
  if (isoMatch) {
    const [, yyyy, mm, dd] = isoMatch;
    return `${dd}/${mm}/${yyyy}`;
  }

  const dmyMatch = trimmed.match(DDMMYYYY_REGEX);
  if (dmyMatch) {
    const dd = dmyMatch[1].padStart(2, "0");
    const mm = dmyMatch[2].padStart(2, "0");
    const yyyy = dmyMatch[3];
    return `${dd}/${mm}/${yyyy}`;
  }

  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    const dd = String(parsed.getDate()).padStart(2, "0");
    const mm = String(parsed.getMonth() + 1).padStart(2, "0");
    const yyyy = String(parsed.getFullYear());
    return `${dd}/${mm}/${yyyy}`;
  }

  return trimmed;
}

/**
 * Kiểm tra tính hợp lệ theo lịch thực tế và chuyển chuỗi dd/mm/yyyy (hoặc yyyy-mm-dd) về chuẩn ISO yyyy-mm-dd.
 * Trả về null nếu ngày không hợp lệ (ví dụ: 31/02/2026).
 */
export function parseDdMmYyyyToIso(input?: string | null): string | null {
  if (!input) return null;
  const trimmed = String(input).trim();
  if (!trimmed) return null;

  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (!isValidCalendarDate(year, month, day)) return null;
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }

  const dmyMatch = trimmed.match(DDMMYYYY_REGEX);
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]);
    const year = Number(dmyMatch[3]);
    if (!isValidCalendarDate(year, month, day)) return null;
    const dd = String(day).padStart(2, "0");
    const mm = String(month).padStart(2, "0");
    return `${year}-${mm}-${dd}`;
  }

  return null;
}

/**
 * Tự động chèn dấu '/' khi người dùng gõ dãy số ngày tháng (dd/mm/yyyy), vẫn giữ mượt khi nhấn Backspace.
 */
export function maskDdMmYyyyInput(nextRaw: string, prevDisplay: string): string {
  // Nếu người dùng đang xóa bớt ký tự (Backspace/Delete), không tự ép dấu '/' ở cuối
  if (nextRaw.length < prevDisplay.length) {
    return nextRaw.replace(/[^0-9/]/g, "").slice(0, 10);
  }

  // Nếu người dùng dán chuỗi có sẵn dấu '/' hoặc '-'
  if (nextRaw.includes("/") || nextRaw.includes("-")) {
    const iso = parseDdMmYyyyToIso(nextRaw);
    if (iso) return formatDateDdMmYyyy(iso);
    return nextRaw.replace(/-/g, "/").replace(/[^0-9/]/g, "").slice(0, 10);
  }

  const digits = nextRaw.replace(/\D/g, "").slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
}
