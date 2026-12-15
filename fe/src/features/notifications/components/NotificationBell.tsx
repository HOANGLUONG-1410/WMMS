import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  HubConnectionBuilder,
  HubConnectionState,
  LogLevel,
  type HubConnection,
} from "@microsoft/signalr";
import { toast } from "sonner";
import { env } from "../../../constants/env";
import { ROLE_CONFIG } from "../../../constants/wmmsConstants";
import { useSession } from "../../auth/store/SessionContext";
import { getAccessToken } from "../../auth/store/tokenStore";
import { notificationApi } from "../api/notificationApi";
import {
  emitWmmsRealtimeEvent,
  type WmmsRealtimeEventPayload,
} from "../hooks/useWmmsRealtime";
import type { SystemNotificationItemDto } from "../types";

export interface NotificationBellProps {
  activeRole: string;
}

function getEventBadgeMeta(eventType: string): {
  label: string;
  badgeClass: string;
  dotClass: string;
} {
  const normalized = (eventType || "").toUpperCase();
  if (normalized === "ORDER_CONFIRMED") {
    return {
      label: "Đơn hàng mới",
      badgeClass: "bg-blue-50 text-blue-700 border-blue-200",
      dotClass: "bg-blue-600",
    };
  }
  if (normalized === "PR_CREATED") {
    return {
      label: "Duyệt PR",
      badgeClass: "bg-amber-50 text-amber-800 border-amber-200",
      dotClass: "bg-amber-500",
    };
  }
  if (normalized === "PR_APPROVED") {
    return {
      label: "Mua sắm PO",
      badgeClass: "bg-emerald-50 text-emerald-700 border-emerald-200",
      dotClass: "bg-emerald-500",
    };
  }
  if (normalized === "PR_REJECTED") {
    return {
      label: "Làm lại BOM",
      badgeClass: "bg-rose-50 text-rose-700 border-rose-200",
      dotClass: "bg-rose-500",
    };
  }
  if (normalized === "PO_ISSUED" || normalized === "PO_ETA_UPDATED") {
    return {
      label: "Chờ nhập kho",
      badgeClass: "bg-teal-50 text-teal-700 border-teal-200",
      dotClass: "bg-teal-500",
    };
  }
  if (
    normalized === "READY_FOR_GOODS_ISSUE" ||
    normalized === "GRN_READY_FOR_ISSUE" ||
    normalized === "BOM_READY_FOR_ISSUE" ||
    normalized === "SCRAP_REPLENISH_GOODS_ISSUE"
  ) {
    return {
      label:
        normalized === "SCRAP_REPLENISH_GOODS_ISSUE"
          ? "Xuất nguyên liệu bù"
          : "Xuất kho vật tư",
      badgeClass: "bg-indigo-50 text-indigo-700 border-indigo-200",
      dotClass: "bg-indigo-500",
    };
  }
  if (normalized === "GOODS_ISSUED_TO_SHOP") {
    return {
      label: "Bắt đầu SX",
      badgeClass: "bg-orange-50 text-orange-700 border-orange-200",
      dotClass: "bg-orange-500",
    };
  }
  if (normalized === "QC_INSPECTION_REQUIRED") {
    return {
      label: "Đơn hoàn thiện • Chờ QC",
      badgeClass: "bg-purple-50 text-purple-700 border-purple-200",
      dotClass: "bg-purple-600",
    };
  }
  if (normalized === "QC_PASSED" || normalized === "QC_BRANCHED_REWORK") {
    return {
      label: "Kết quả kiểm tra SP",
      badgeClass: "bg-emerald-50 text-emerald-700 border-emerald-200",
      dotClass: "bg-emerald-600",
    };
  }
  if (normalized === "FINISHED_GOODS_RECEIVED") {
    return {
      label: "Nhập kho thành phẩm",
      badgeClass: "bg-purple-50 text-purple-700 border-purple-200",
      dotClass: "bg-purple-600",
    };
  }
  if (normalized === "SCRAP_REPLENISH_REQUIRED") {
    return {
      label: "Phế phẩm / Bù lô",
      badgeClass: "bg-rose-50 text-rose-700 border-rose-200",
      dotClass: "bg-rose-600",
    };
  }
  return {
    label: "Nhiệm vụ",
    badgeClass: "bg-slate-100 text-slate-700 border-slate-200",
    dotClass: "bg-slate-500",
  };
}

function formatNotificationTimestamp(isoString?: string | null): string {
  if (!isoString) return "";
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toLocaleString("vi-VN", {
    hour: "2-digit",
    minute: "2-digit",
    day: "2-digit",
    month: "2-digit",
  });
}

function resolveNotificationActionUrl(
  item: Pick<SystemNotificationItemDto, "actionUrl" | "referenceCode" | "spaceKey">,
): string | null {
  const raw = (item.actionUrl || "").trim();
  if (!raw) return null;

  if (raw === "/warehouse/issues") {
    const params = new URLSearchParams();
    if (item.referenceCode) params.set("poNumber", item.referenceCode);
    if (item.spaceKey) params.set("spaceKey", item.spaceKey);
    const qs = params.toString();
    return qs ? `/warehouse/issues?${qs}` : raw;
  }

  if (raw === "/warehouse/receipts" && item.referenceCode) {
    return `/warehouse/receipts?poCode=${encodeURIComponent(item.referenceCode)}`;
  }

  return raw;
}

export default function NotificationBell({ activeRole }: NotificationBellProps) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { currentUser } = useSession();

  const [isOpen, setIsOpen] = useState(false);
  const [filterMode, setFilterMode] = useState<"ALL" | "UNREAD">("ALL");
  const [isRinging, setIsRinging] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const connectionRef = useRef<HubConnection | null>(null);

  const normalizedRole = (activeRole || "").trim().toUpperCase();
  const isAdminRole = normalizedRole === "ADMIN";
  const isEnabled = Boolean(currentUser && normalizedRole && !isAdminRole);

  const queryKey = [
    "wmms-notifications",
    currentUser?.userId ?? 0,
    normalizedRole,
    filterMode,
  ] as const;

  const feedQuery = useQuery({
    queryKey,
    queryFn: () =>
      notificationApi.getNotifications({
        role: normalizedRole,
        unreadOnly: filterMode === "UNREAD",
        pageNumber: 1,
        pageSize: 25,
      }),
    enabled: isEnabled,
    refetchInterval: 30000,
    staleTime: 10000,
  });

  const markReadMutation = useMutation({
    mutationFn: (notificationId: number) => notificationApi.markAsRead(notificationId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["wmms-notifications"] });
    },
  });

  const markAllReadMutation = useMutation({
    mutationFn: () => notificationApi.markAllAsRead(normalizedRole),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["wmms-notifications"] });
    },
  });

  // Đóng dropdown khi bấm ra ngoài hoặc nhấn phím Escape
  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsOpen(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  // Kết nối SignalR Real-time (/hubs/notifications) cho các tài khoản khác ADMIN
  useEffect(() => {
    if (!isEnabled) {
      if (connectionRef.current) {
        void connectionRef.current.stop();
        connectionRef.current = null;
      }
      return;
    }

    const hubUrl = env.API_ORIGIN
      ? `${env.API_ORIGIN}/hubs/notifications`
      : "/hubs/notifications";

    const connection = new HubConnectionBuilder()
      .withUrl(hubUrl, {
        accessTokenFactory: () => getAccessToken() || "",
      })
      .withAutomaticReconnect()
      .configureLogging(LogLevel.Warning)
      .build();

    connectionRef.current = connection;

    let ringTimer: ReturnType<typeof setTimeout> | null = null;

    connection.on(
      "RealtimeDataChanged",
      (payload: WmmsRealtimeEventPayload) => {
        if (!payload) return;
        emitWmmsRealtimeEvent(payload);
        const evType = (payload.eventType || "").toUpperCase();
        if (
          evType.startsWith("BOM") ||
          evType.startsWith("PR_") ||
          evType.startsWith("ORDER_") ||
          evType.startsWith("INVENTORY") ||
          evType.startsWith("GOODS_ISSUED") ||
          evType.startsWith("READY_FOR_GOODS_ISSUE") ||
          evType.startsWith("GRN") ||
          evType.startsWith("PRODUCTION") ||
          evType.startsWith("QC_") ||
          evType.startsWith("SCRAP_") ||
          evType.startsWith("HOLD_POINT")
        ) {
          void queryClient.invalidateQueries({ queryKey: ["order-space"] });
          void queryClient.invalidateQueries({ queryKey: ["order-space-batches"] });
          void queryClient.invalidateQueries({ queryKey: ["sales-orders"] });
        }
        if (evType.startsWith("BOM") || evType.startsWith("PR_") || evType.startsWith("ORDER_")) {
          void queryClient.invalidateQueries({ queryKey: ["bom"] });
          void queryClient.invalidateQueries({ queryKey: ["boms"] });
        }
        if (evType.startsWith("PR_") || evType.startsWith("SCRAP_")) {
          void queryClient.invalidateQueries({ queryKey: ["purchase-requests"] });
        }
        if (
          evType.startsWith("GRN") ||
          evType.startsWith("GOODS_ISSUED") ||
          evType.startsWith("READY_FOR_GOODS_ISSUE") ||
          evType.startsWith("BOM_READY_FOR_ISSUE") ||
          evType.startsWith("FINISHED_GOODS") ||
          evType.startsWith("PO_") ||
          evType.startsWith("INVENTORY")
        ) {
          void queryClient.invalidateQueries({ queryKey: ["warehouse"] });
          void queryClient.invalidateQueries({ queryKey: ["inventory"] });
          void queryClient.invalidateQueries({ queryKey: ["purchase-orders"] });
        }
      },
    );

    connection.on("ReceiveNotification", (incoming: SystemNotificationItemDto) => {
      if (incoming) {
        emitWmmsRealtimeEvent({
          eventType: incoming.eventType,
          targetRole: incoming.targetRole,
          spaceKey: incoming.spaceKey,
          referenceCode: incoming.referenceCode,
          actionUrl: incoming.actionUrl,
        });
      }
      if (
        !incoming ||
        (incoming.targetRole || "").toUpperCase() !== normalizedRole
      ) {
        return;
      }

      setIsRinging(true);
      if (ringTimer) clearTimeout(ringTimer);
      ringTimer = setTimeout(() => setIsRinging(false), 1200);

      void queryClient.invalidateQueries({ queryKey: ["wmms-notifications"] });

      toast.info(incoming.title || "Nhiệm vụ mới cần xử lý", {
        description: incoming.message,
        duration: 6000,
        action: incoming.actionUrl
          ? {
              label: "Mở ngay",
              onClick: () => {
                if (incoming.notificationId > 0) {
                  markReadMutation.mutate(incoming.notificationId);
                }
                const targetUrl = resolveNotificationActionUrl(incoming);
                if (targetUrl) {
                  navigate(targetUrl);
                }
              },
            }
          : undefined,
      });
    });

    connection.onreconnected(() => {
      if (connection.state === HubConnectionState.Connected) {
        void connection.invoke("JoinRoleGroup", normalizedRole).catch(() => {});
      }
      void queryClient.invalidateQueries({ queryKey: ["wmms-notifications"] });
    });

    let disposed = false;
    connection
      .start()
      .then(() => {
        if (!disposed && connection.state === HubConnectionState.Connected) {
          return connection.invoke("JoinRoleGroup", normalizedRole);
        }
        return undefined;
      })
      .catch(() => {
        // Fallback tự động đồng bộ qua chu kỳ refetchInterval nếu WebSocket tạm thời chưa kết nối
      });

    return () => {
      disposed = true;
      if (ringTimer) clearTimeout(ringTimer);
      connection.off("RealtimeDataChanged");
      connection.off("ReceiveNotification");
      void connection.stop();
      if (connectionRef.current === connection) {
        connectionRef.current = null;
      }
    };
  }, [isEnabled, normalizedRole, navigate, queryClient, markReadMutation]);

  // Ẩn hoàn toàn chuông thông báo đối với tài khoản ADMIN (hoặc khi chuyển sang vai trò ADMIN)
  if (!isEnabled) {
    return null;
  }

  const unreadCount = feedQuery.data?.unreadCount ?? 0;
  const items = feedQuery.data?.items ?? [];
  const roleDisplay =
    ROLE_CONFIG[normalizedRole as keyof typeof ROLE_CONFIG]?.displayName ||
    normalizedRole;

  const handleItemClick = (item: SystemNotificationItemDto) => {
    if (!item.isRead && item.notificationId > 0) {
      markReadMutation.mutate(item.notificationId);
    }
    setIsOpen(false);
    const targetUrl = resolveNotificationActionUrl(item);
    if (targetUrl) {
      navigate(targetUrl);
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-label="Thông báo nhiệm vụ mới"
        title={`Thông báo nhiệm vụ (${roleDisplay})`}
        className={`relative p-2 rounded-lg border transition cursor-pointer flex items-center justify-center ${
          isOpen
            ? "bg-blue-50 border-blue-200 text-blue-700"
            : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50 hover:text-slate-900"
        }`}
      >
        <svg
          className={`w-5 h-5 transition-transform ${
            isRinging ? "scale-110 text-amber-600" : ""
          }`}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          viewBox="0 0 24 24"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9"
          />
        </svg>

        {unreadCount > 0 && (
          <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-extrabold flex items-center justify-center shadow-xs select-none">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>

      {isOpen && (
        <div className="absolute right-0 mt-2 w-[360px] sm:w-[410px] bg-white rounded-xl border border-slate-200 shadow-xl z-50 overflow-hidden">
          {/* Header Dropdown */}
          <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
            <div>
              <div className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <span>Nhiệm vụ mới</span>
                <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-blue-100 text-blue-800 border border-blue-200">
                  {normalizedRole}
                </span>
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {unreadCount > 0
                  ? `Có ${unreadCount} nhiệm vụ chưa đọc cần xử lý`
                  : "Đã xem hết các nhiệm vụ hiện tại"}
              </div>
            </div>

            {unreadCount > 0 && (
              <button
                type="button"
                disabled={markAllReadMutation.isPending}
                onClick={() => markAllReadMutation.mutate()}
                className="text-xs font-semibold text-blue-600 hover:text-blue-800 disabled:opacity-50 cursor-pointer shrink-0"
              >
                Đọc tất cả
              </button>
            )}
          </div>

          {/* Bộ lọc Chưa đọc / Tất cả */}
          <div className="px-4 py-2 border-b border-slate-100 flex items-center gap-2 bg-white">
            <button
              type="button"
              onClick={() => setFilterMode("ALL")}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold transition cursor-pointer ${
                filterMode === "ALL"
                  ? "bg-slate-900 text-white"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              Tất cả
            </button>
            <button
              type="button"
              onClick={() => setFilterMode("UNREAD")}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold transition cursor-pointer ${
                filterMode === "UNREAD"
                  ? "bg-rose-600 text-white"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              Chưa đọc ({unreadCount})
            </button>
          </div>

          {/* Danh sách thông báo */}
          <div className="max-h-[390px] overflow-y-auto divide-y divide-slate-100">
            {feedQuery.isLoading ? (
              <div className="px-4 py-8 text-center text-xs text-slate-500">
                Đang tải danh sách nhiệm vụ...
              </div>
            ) : items.length === 0 ? (
              <div className="px-4 py-10 text-center">
                <div className="text-sm font-semibold text-slate-700">
                  Chưa có thông báo nhiệm vụ mới
                </div>
                <div className="text-xs text-slate-500 mt-1">
                  Khi đơn hàng có thao tác liên quan tới {roleDisplay}, thông báo sẽ xuất hiện ngay tại đây.
                </div>
              </div>
            ) : (
              items.map((item) => {
                const meta = getEventBadgeMeta(item.eventType);
                const timeText = formatNotificationTimestamp(item.createdAt);

                return (
                  <button
                    key={item.notificationId}
                    type="button"
                    onClick={() => handleItemClick(item)}
                    className={`w-full text-left px-4 py-3 transition flex items-start gap-3 cursor-pointer ${
                      item.isRead
                        ? "bg-white hover:bg-slate-50"
                        : "bg-blue-50/55 hover:bg-blue-50"
                    }`}
                  >
                    <span
                      className={`mt-1.5 w-2.5 h-2.5 rounded-full shrink-0 ${
                        item.isRead ? "bg-slate-300" : meta.dotClass
                      }`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold border ${meta.badgeClass}`}
                        >
                          {meta.label}
                        </span>
                        <span className="text-[11px] text-slate-400 shrink-0">
                          {timeText}
                        </span>
                      </div>

                      <div
                        className={`text-xs leading-snug ${
                          item.isRead
                            ? "font-semibold text-slate-700"
                            : "font-bold text-slate-900"
                        }`}
                      >
                        {item.title}
                      </div>

                      <p className="text-xs text-slate-600 mt-1 leading-relaxed line-clamp-3">
                        {item.message}
                      </p>

                      {(item.referenceCode || item.actionUrl) && (
                        <div className="mt-1.5 flex items-center justify-between text-[11px]">
                          {item.referenceCode ? (
                            <span className="font-mono font-semibold text-slate-500">
                              #{item.referenceCode}
                            </span>
                          ) : (
                            <span />
                          )}
                          {item.actionUrl && (
                            <span className="font-semibold text-blue-600">
                              Xử lý ngay →
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
