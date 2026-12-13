using System.Security.Claims;
using Microsoft.AspNetCore.SignalR;
using WMMS.Application.DTOs.System;
using WMMS.Application.Interfaces.External;
using WMMS.Domain.Constants;

namespace WMMS.API.Hubs;

/// <summary>
/// SignalR Hub phát thông báo nhiệm vụ thời gian thực cho các vai trò nghiệp vụ trong xưởng
/// (<c>SALES</c>, <c>PLANNER</c>, <c>OWNER</c>, <c>PURCHASING</c>, <c>WAREHOUSE</c>, <c>LEADER</c>, <c>QC</c>; loại trừ <c>ADMIN</c>).
/// Endpoint kết nối: <c>/hubs/notifications</c>.
/// </summary>
public class WmmsNotificationHub : Hub
{
    private static readonly string[] OperationalRoles =
    {
        RoleConstants.Owner,
        RoleConstants.Sales,
        RoleConstants.Planner,
        RoleConstants.Purchasing,
        RoleConstants.Warehouse,
        RoleConstants.Leader,
        RoleConstants.Qc
    };

    /// <summary>
    /// Đăng ký nhận thông báo thời gian thực cho đúng vai trò đang kích hoạt trên giao diện Header.
    /// Nếu chuyển sang <c>ADMIN</c>, kết nối sẽ rời khỏi mọi nhóm thông báo nghiệp vụ.
    /// </summary>
    public async Task JoinRoleGroup(string roleCode)
    {
        foreach (var existingRole in OperationalRoles)
        {
            await Groups.RemoveFromGroupAsync(Context.ConnectionId, existingRole);
        }

        if (string.IsNullOrWhiteSpace(roleCode))
        {
            return;
        }

        var normalizedRole = roleCode.Trim().ToUpperInvariant();
        if (string.Equals(normalizedRole, RoleConstants.Admin, StringComparison.OrdinalIgnoreCase))
        {
            return;
        }

        // Nếu kết nối đã xác thực JWT, chỉ cho phép tham gia nhóm thuộc quyền sở hữu của tài khoản đó
        if (Context.User?.Identity?.IsAuthenticated == true)
        {
            var claimedRoles = Context.User.FindAll(ClaimTypes.Role)
                .Concat(Context.User.FindAll("role"))
                .Select(c => c.Value.Trim().ToUpperInvariant())
                .ToHashSet(StringComparer.OrdinalIgnoreCase);

            if (claimedRoles.Count > 0 && !claimedRoles.Contains(normalizedRole))
            {
                return;
            }
        }

        await Groups.AddToGroupAsync(Context.ConnectionId, normalizedRole);
    }

    /// <summary>Rời khỏi nhóm vai trò thông báo khi đăng xuất hoặc đổi vai trò.</summary>
    public async Task LeaveRoleGroup(string roleCode)
    {
        if (!string.IsNullOrWhiteSpace(roleCode))
        {
            await Groups.RemoveFromGroupAsync(Context.ConnectionId, roleCode.Trim().ToUpperInvariant());
        }
    }
}

/// <summary>
/// Adapter phát tín hiệu thời gian thực thuần túy ở tầng Presentation (không phụ thuộc EF Core / DbContext).
/// </summary>
public class SignalRRealtimeNotificationDispatcher : IRealtimeNotificationDispatcher
{
    private readonly IHubContext<WmmsNotificationHub> _hubContext;

    /// <summary>Khởi tạo bộ đẩy thông báo SignalR theo nhóm vai trò.</summary>
    public SignalRRealtimeNotificationDispatcher(IHubContext<WmmsNotificationHub> hubContext)
    {
        _hubContext = hubContext;
    }

    /// <inheritdoc />
    public async Task DispatchNotificationAsync(
        SystemNotificationItemDto notification,
        CancellationToken cancellationToken = default)
    {
        await _hubContext.Clients
            .Group(notification.TargetRole)
            .SendAsync("ReceiveNotification", notification, cancellationToken);

        // Phát sự kiện đồng bộ dữ liệu thời gian thực (Real-time Auto-Refresh) tới toàn bộ client đang mở màn hình
        await _hubContext.Clients.All.SendAsync("RealtimeDataChanged", new
        {
            eventType = notification.EventType,
            targetRole = notification.TargetRole,
            spaceKey = notification.SpaceKey,
            referenceCode = notification.ReferenceCode,
            actionUrl = notification.ActionUrl,
            timestamp = DateTime.UtcNow
        }, cancellationToken);
    }

    /// <inheritdoc />
    public async Task BroadcastRealtimeDataChangedAsync(
        string eventType,
        string? spaceKey = null,
        string? referenceCode = null,
        string? actionUrl = null,
        CancellationToken cancellationToken = default)
    {
        await _hubContext.Clients.All.SendAsync("RealtimeDataChanged", new
        {
            eventType,
            targetRole = (string?)null,
            spaceKey,
            referenceCode,
            actionUrl,
            timestamp = DateTime.UtcNow
        }, cancellationToken);
    }
}
