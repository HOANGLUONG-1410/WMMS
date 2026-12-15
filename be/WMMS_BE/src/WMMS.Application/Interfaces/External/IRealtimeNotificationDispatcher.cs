using WMMS.Application.DTOs.System;

namespace WMMS.Application.Interfaces.External;

/// <summary>
/// Cổng phát tín hiệu thông báo thời gian thực (Real-time Push Adapter) tách biệt tầng Presentation (SignalR Hub)
/// khỏi tầng Infrastructure (EF Core / DbContext) theo quy tắc Dependency Rule của Clean Architecture.
/// </summary>
public interface IRealtimeNotificationDispatcher
{
    /// <summary>
    /// Đẩy bản ghi thông báo đã lưu xuống đúng nhóm vai trò (<c>TargetRole</c>) và phát tín hiệu đồng bộ dữ liệu tới các client.
    /// </summary>
    Task DispatchNotificationAsync(
        SystemNotificationItemDto notification,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Phát tín hiệu đồng bộ dữ liệu thời gian thực (<c>RealtimeDataChanged</c>) tới toàn bộ client đang kết nối
    /// mà không cần tạo thông báo chuông mới (dùng cho đồng bộ trạng thái BOM, kho hàng, lịch sử nhập/xuất).
    /// </summary>
    Task BroadcastRealtimeDataChangedAsync(
        string eventType,
        string? spaceKey = null,
        string? referenceCode = null,
        string? actionUrl = null,
        CancellationToken cancellationToken = default);
}
