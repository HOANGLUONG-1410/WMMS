using WMMS.Application.DTOs.System;

namespace WMMS.Application.Interfaces.Services;

/// <summary>
/// Giao diện Dịch vụ Quản lý Thông báo Nhiệm vụ theo Vai trò (<c>notifications</c>, <c>notification_reads</c> — QT-01..QT-06, BR-ADM-01).
/// Phục vụ hiển thị quả chuông thông báo cho mọi tài khoản nghiệp vụ (ngoại trừ <c>ADMIN</c>).
/// </summary>
public interface ISystemNotificationService
{
    /// <summary>
    /// Lưu mới một thông báo nhiệm vụ vào CSDL cho vai trò chỉ định (bỏ qua nếu <c>TargetRole == ADMIN</c>).
    /// </summary>
    Task<SystemNotificationItemDto?> CreateNotificationAsync(
        CreateSystemNotificationRequest request,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Lấy danh sách thông báo phân trang kèm tổng số chưa đọc của người dùng theo vai trò đang kích hoạt.
    /// </summary>
    Task<NotificationFeedResponseDto> GetUserNotificationsAsync(
        long userId,
        IReadOnlyCollection<string> userRoles,
        string? requestedRole,
        bool unreadOnly = false,
        int pageNumber = 1,
        int pageSize = 20,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Lấy nhanh tổng số lượng thông báo chưa đọc của người dùng theo vai trò đang kích hoạt.
    /// </summary>
    Task<UnreadNotificationCountDto> GetUnreadCountAsync(
        long userId,
        IReadOnlyCollection<string> userRoles,
        string? requestedRole,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Đánh dấu một thông báo cụ thể là đã đọc đối với người dùng hiện tại.
    /// </summary>
    Task<bool> MarkAsReadAsync(
        long notificationId,
        long userId,
        IReadOnlyCollection<string> userRoles,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Đánh dấu toàn bộ thông báo chưa đọc của vai trò đang kích hoạt là đã đọc đối với người dùng hiện tại.
    /// </summary>
    Task<int> MarkAllAsReadAsync(
        long userId,
        IReadOnlyCollection<string> userRoles,
        string? requestedRole,
        CancellationToken cancellationToken = default);
}
