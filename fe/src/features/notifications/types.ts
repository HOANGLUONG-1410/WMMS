export interface SystemNotificationItemDto {
  notificationId: number;
  targetRole: string;
  eventType: string;
  title: string;
  message: string;
  referenceCode?: string | null;
  spaceKey?: string | null;
  actionUrl?: string | null;
  isRead: boolean;
  readAt?: string | null;
  createdAt: string;
}

export interface NotificationFeedResponseDto {
  activeRole: string;
  unreadCount: number;
  totalCount: number;
  pageNumber: number;
  pageSize: number;
  items: SystemNotificationItemDto[];
}

export interface UnreadNotificationCountDto {
  activeRole: string;
  unreadCount: number;
}
