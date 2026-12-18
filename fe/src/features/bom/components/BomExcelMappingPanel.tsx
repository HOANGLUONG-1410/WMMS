import { useEffect, useRef, useState } from "react";
import type { BomExcelColumnMappingDto } from "../types";

interface BomExcelMappingPanelProps {
  availableSheets: string[];
  currentSheetName?: string;
  appliedMapping?: BomExcelColumnMappingDto;
  isLoading?: boolean;
  onResetAutoDetect: (sheetName?: string) => void;
}

export default function BomExcelMappingPanel({
  availableSheets,
  currentSheetName,
  appliedMapping,
  isLoading = false,
  onResetAutoDetect,
}: BomExcelMappingPanelProps) {
  const [isSheetDropdownOpen, setIsSheetDropdownOpen] = useState<boolean>(false);
  const [sheetSearchTerm, setSheetSearchTerm] = useState<string>("");
  const sheetDropdownRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isSheetDropdownOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (sheetDropdownRef.current && !sheetDropdownRef.current.contains(e.target as Node)) {
        setIsSheetDropdownOpen(false);
        setSheetSearchTerm("");
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [isSheetDropdownOpen]);

  if (!availableSheets || availableSheets.length === 0) {
    return null;
  }

  const activeSheetName = appliedMapping?.sheetName || currentSheetName || availableSheets[0] || "";
  const filteredSheets = sheetSearchTerm.trim()
    ? availableSheets.filter((s) =>
        s.toLowerCase().includes(sheetSearchTerm.trim().toLowerCase()),
      )
    : availableSheets;

  return (
    <div className="px-4 py-2.5 border border-indigo-200 rounded-xl bg-indigo-50/50 flex items-center">
      <div ref={sheetDropdownRef} className="relative flex items-center gap-2">
        <span className="text-xs font-semibold text-indigo-800">Sheet:</span>
        <button
          type="button"
          disabled={isLoading}
          onClick={() => setIsSheetDropdownOpen((prev) => !prev)}
          className="inline-flex items-center justify-between gap-2 min-w-[130px] max-w-[220px] px-3 py-1 text-xs font-bold bg-white hover:bg-indigo-50/60 border border-indigo-300 rounded-lg text-indigo-900 cursor-pointer disabled:opacity-50"
        >
          <span className="truncate">{activeSheetName}</span>
          <span className="text-[10px] text-indigo-600 shrink-0">
            {isSheetDropdownOpen ? "▲" : "▼"}
          </span>
        </button>

        {isSheetDropdownOpen && (
          <div className="absolute left-10 top-full mt-1 z-40 w-56 bg-white border border-indigo-200 rounded-xl shadow-lg overflow-hidden">
            {availableSheets.length > 6 && (
              <div className="p-2 border-b border-slate-100 bg-slate-50">
                <input
                  type="text"
                  value={sheetSearchTerm}
                  onChange={(e) => setSheetSearchTerm(e.target.value)}
                  placeholder="Tìm nhanh Sheet (VD: 880508)..."
                  autoFocus
                  className="w-full px-2.5 py-1 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-500/30 focus:border-indigo-500"
                />
              </div>
            )}
            <div className="max-h-56 overflow-y-auto py-1">
              {filteredSheets.length === 0 ? (
                <div className="px-3 py-2 text-xs text-slate-400 text-center">
                  Không tìm thấy Sheet phù hợp
                </div>
              ) : (
                filteredSheets.map((s) => {
                  const isSelected = s === activeSheetName;
                  return (
                    <button
                      key={s}
                      type="button"
                      onClick={() => {
                        setIsSheetDropdownOpen(false);
                        setSheetSearchTerm("");
                        if (s !== activeSheetName) {
                          onResetAutoDetect(s);
                        }
                      }}
                      className={`w-full text-left px-3 py-1.5 text-xs flex items-center justify-between gap-2 transition cursor-pointer ${
                        isSelected
                          ? "bg-indigo-600 text-white font-bold"
                          : "text-slate-700 hover:bg-indigo-50 font-medium"
                      }`}
                    >
                      <span className="truncate">{s}</span>
                      {isSelected && <span className="text-[10px] shrink-0">✓</span>}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}

        {availableSheets.length > 1 && (
          <span className="text-xs text-indigo-700 font-medium">
            ({availableSheets.length} sheet)
          </span>
        )}
      </div>
    </div>
  );
}
