import { apiClient } from "../../../lib/axios";
import type { ApiResponseEnvelope } from "../../../lib/api/apiError";
import type {
  NotificationFeedResponseDto,
  UnreadNotificationCountDto,
} from "../types";

export const notificationApi = {
  getNotifications: async (params: {
    role: string;
    unreadOnly?: boolean;
    pageNumber?: number;
    pageSize?: number;
  }): Promise<NotificationFeedResponseDto> => {
    const res = await apiClient.get<ApiResponseEnvelope<NotificationFeedResponseDto>>(
      "/notifications",
      { params },
    );
    return (
      res.data?.data ?? {
        activeRole: params.role,
        unreadCount: 0,
        totalCount: 0,
        pageNumber: params.pageNumber ?? 1,
        pageSize: params.pageSize ?? 20,
        items: [],
      }
    );
  },

  getUnreadCount: async (role: string): Promise<UnreadNotificationCountDto> => {
    const res = await apiClient.get<ApiResponseEnvelope<UnreadNotificationCountDto>>(
      "/notifications/unread-count",
      { params: { role } },
    );
    return res.data?.data ?? { activeRole: role, unreadCount: 0 };
  },

  markAsRead: async (notificationId: number): Promise<void> => {
    await apiClient.patch(`/notifications/${notificationId}/read`);
  },

  markAllAsRead: async (role: string): Promise<void> => {
    await apiClient.patch("/notifications/read-all", null, { params: { role } });
  },
};
