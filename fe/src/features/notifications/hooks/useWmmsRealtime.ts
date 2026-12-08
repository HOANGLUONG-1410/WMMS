import { useEffect, useRef } from "react";

export interface WmmsRealtimeEventPayload {
  eventType?: string;
  targetRole?: string;
  spaceKey?: string | null;
  referenceCode?: string | null;
  actionUrl?: string | null;
  timestamp?: string;
}

const REALTIME_EVENT_NAME = "wmms:realtime";

/**
 * Phát sự kiện đồng bộ thời gian thực nội bộ trên trình duyệt khi SignalR nhận được cập nhật từ máy chủ.
 */
export function emitWmmsRealtimeEvent(payload: WmmsRealtimeEventPayload): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<WmmsRealtimeEventPayload>(REALTIME_EVENT_NAME, {
      detail: payload,
    }),
  );
}

/**
 * Hook lắng nghe sự kiện SignalR thời gian thực cho từng màn hình (BOM, QC, Tiến trình SX, Owner duyệt, Leader).
 * Tự động gộp (debounce) các sự kiện liên tiếp trong 350ms để tránh gọi trùng API.
 *
 * @param eventPrefixes Danh sách tiền tố EventType cần theo dõi (ví dụ: ["BOM", "QC_", "PRODUCTION", "SCRAP_"]). Truyền ["*"] để nhận mọi sự kiện.
 * @param onEvent Hàm làm mới dữ liệu khi có sự kiện phù hợp.
 * @param enabled Bật/tắt lắng nghe (mặc định: true).
 */
export function useWmmsRealtime(
  eventPrefixes: string[],
  onEvent: (payload: WmmsRealtimeEventPayload) => void,
  enabled = true,
): void {
  const callbackRef = useRef(onEvent);
  callbackRef.current = onEvent;

  const prefixesKey = eventPrefixes.join("|");

  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;

    const prefixes = prefixesKey
      .split("|")
      .map((p) => p.trim().toUpperCase())
      .filter(Boolean);

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let lastPayload: WmmsRealtimeEventPayload = {};

    const handler = (ev: Event) => {
      const customEv = ev as CustomEvent<WmmsRealtimeEventPayload>;
      const payload = customEv.detail || {};
      const evType = (payload.eventType || "").toUpperCase();

      const matched =
        prefixes.includes("*") ||
        prefixes.length === 0 ||
        prefixes.some((prefix) => evType.startsWith(prefix));

      if (!matched) return;

      lastPayload = payload;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        callbackRef.current(lastPayload);
      }, 350);
    };

    window.addEventListener(REALTIME_EVENT_NAME, handler);
    return () => {
      window.removeEventListener(REALTIME_EVENT_NAME, handler);
      if (debounceTimer) clearTimeout(debounceTimer);
    };
  }, [prefixesKey, enabled]);
}
