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
}
