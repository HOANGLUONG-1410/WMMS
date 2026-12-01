import { useEffect, useRef, useState } from "react";
import {
  formatDateDdMmYyyy,
  maskDdMmYyyyInput,
  parseDdMmYyyyToIso,
} from "../../lib/dateFormat";

interface DateInputDdMmYyyyProps {
  value?: string;
  onChange: (isoValue: string) => void;
  min?: string;
  max?: string;
  placeholder?: string;
  disabled?: boolean;
  id?: string;
  ariaLabel?: string;
  className?: string;
  /** Cho phép đẩy chuỗi thô chưa hợp lệ lên parent để phục vụ tô đỏ ô lỗi inline (ví dụ Staging Grid). */
  allowRawInvalid?: boolean;
}

const LAYOUT_TOKEN_REGEX = /^(?:(?:sm|md|lg|xl):)?(?:w-|min-w-|max-w-|flex-|shrink)/;

export default function DateInputDdMmYyyy({
  value = "",
  onChange,
  min,
  max,
  placeholder = "dd/mm/yyyy",
  disabled = false,
  id,
  ariaLabel,
  className = "",
  allowRawInvalid = false,
}: DateInputDdMmYyyyProps) {
  const pickerRef = useRef<HTMLInputElement | null>(null);
  const normalizedIso = parseDdMmYyyyToIso(value?.includes("T") ? value.slice(0, 10) : value);

  const [displayText, setDisplayText] = useState<string>(() =>
    normalizedIso ? formatDateDdMmYyyy(normalizedIso) : value ? formatDateDdMmYyyy(value) : "",
  );
  const [isFocused, setIsFocused] = useState(false);

  useEffect(() => {
    if (isFocused) return;
    if (!value) {
      setDisplayText("");
      return;
    }
    const iso = parseDdMmYyyyToIso(value.includes("T") ? value.slice(0, 10) : value);
    setDisplayText(iso ? formatDateDdMmYyyy(iso) : value);
  }, [value, isFocused]);

  const tokens = className.split(/\s+/).filter(Boolean);
  const layoutTokens = tokens.filter((t) => LAYOUT_TOKEN_REGEX.test(t));
  const inputVisualTokens = tokens.filter((t) => !LAYOUT_TOKEN_REGEX.test(t));
  const wrapperLayoutClass =
    layoutTokens.length > 0 ? layoutTokens.join(" ") : "w-[148px]";

  const handleTextChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const masked = maskDdMmYyyyInput(e.target.value, displayText);
    setDisplayText(masked);

    if (!masked.trim()) {
      onChange("");
      return;
    }

    const parsedIso = parseDdMmYyyyToIso(masked);
    if (parsedIso) {
      if (min && parsedIso < min) {
        if (allowRawInvalid) onChange(masked);
        return;
      }
      if (max && parsedIso > max) {
        if (allowRawInvalid) onChange(masked);
        return;
      }
      onChange(parsedIso);
    } else if (allowRawInvalid) {
      onChange(masked);
    }
  };

  const handleBlur = () => {
    setIsFocused(false);
    if (!displayText.trim()) return;

    const parsedIso = parseDdMmYyyyToIso(displayText);
    if (parsedIso) {
      if ((min && parsedIso < min) || (max && parsedIso > max)) {
        if (!allowRawInvalid) {
          setDisplayText(normalizedIso ? formatDateDdMmYyyy(normalizedIso) : "");
        }
        return;
      }
      setDisplayText(formatDateDdMmYyyy(parsedIso));
      if (parsedIso !== value) {
        onChange(parsedIso);
      }
    } else if (!allowRawInvalid) {
      // Khôi phục về giá trị hợp lệ gần nhất nếu người dùng gõ dở trên thanh bộ lọc
      setDisplayText(normalizedIso ? formatDateDdMmYyyy(normalizedIso) : "");
    }
  };

  const handleOpenPicker = () => {
    if (disabled || !pickerRef.current) return;
    const inputEl = pickerRef.current as HTMLInputElement & { showPicker?: () => void };
    if (typeof inputEl.showPicker === "function") {
      try {
        inputEl.showPicker();
        return;
      } catch {
        // Fallback focus/click bên dưới
      }
    }
    pickerRef.current.focus();
    pickerRef.current.click();
  };

  return (
    <div className={`relative inline-flex items-center ${wrapperLayoutClass}`}>
      <input
        ref={pickerRef}
        type="date"
        tabIndex={-1}
        aria-hidden="true"
        disabled={disabled}
        min={min}
        max={max}
        value={normalizedIso || ""}
        onChange={(e) => {
          const pickedIso = e.target.value;
          setDisplayText(pickedIso ? formatDateDdMmYyyy(pickedIso) : "");
          onChange(pickedIso);
        }}
        className="absolute inset-0 w-full h-full opacity-0 pointer-events-none"
      />
      <input
        id={id}
        type="text"
        inputMode="numeric"
        disabled={disabled}
        aria-label={ariaLabel}
        placeholder={placeholder}
        value={displayText}
        onFocus={() => setIsFocused(true)}
        onChange={handleTextChange}
        onBlur={handleBlur}
        style={{ paddingRight: "2.15rem" }}
        className={`w-full ${inputVisualTokens.join(" ")}`}
      />
      <button
        type="button"
        tabIndex={-1}
        disabled={disabled}
        onClick={handleOpenPicker}
        title="Chọn ngày từ lịch"
        className="absolute inset-y-0 right-1 my-1 w-7 flex items-center justify-center rounded-md text-slate-400 hover:text-blue-600 hover:bg-slate-100 disabled:opacity-40 transition-colors cursor-pointer"
      >
        <svg
          className="w-4 h-4 block shrink-0"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          viewBox="0 0 24 24"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"
          />
        </svg>
      </button>
    </div>
  );
}
