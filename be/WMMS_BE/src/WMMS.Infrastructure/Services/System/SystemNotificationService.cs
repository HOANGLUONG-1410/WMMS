using Microsoft.EntityFrameworkCore;
using WMMS.Application.Common.Models;
using WMMS.Application.DTOs.System;
using WMMS.Application.Interfaces.Services;
using WMMS.Domain.Constants;
using WMMS.Domain.Entities.System;
using WMMS.Domain.Exceptions;
using WMMS.Infrastructure.Persistence;

namespace WMMS.Infrastructure.Services.System;

/// <summary>
/// Triển khai Dịch vụ Quản lý Thông báo Nhiệm vụ theo Vai trò (<c>notifications</c>, <c>notification_reads</c> — QT-01..QT-06, BR-ADM-01).
/// <para>
/// Đảm bảo mọi tài khoản nghiệp vụ (<c>SALES</c>, <c>PLANNER</c>, <c>OWNER</c>, <c>PURCHASING</c>, <c>WAREHOUSE</c>, <c>LEADER</c>, <c>QC</c>)
/// nhận được thông báo rõ ràng khi đơn hàng có thao tác mới liên quan trực tiếp tới vai trò đó, đồng thời loại trừ hoàn toàn vai trò <c>ADMIN</c>.
/// </para>
/// </summary>
public class SystemNotificationService : ISystemNotificationService
{
    private readonly WmmsDbContext _context;

    /// <summary>Khởi tạo dịch vụ lưu trữ và truy vấn thông báo hệ thống.</summary>
    public SystemNotificationService(WmmsDbContext context)
    {
        _context = context;
    }

    /// <inheritdoc />
    public async Task<SystemNotificationItemDto?> CreateNotificationAsync(
        CreateSystemNotificationRequest request,
        CancellationToken cancellationToken = default)
    {
        if (request == null || string.IsNullOrWhiteSpace(request.TargetRole))
        {
            return null;
        }

        var normalizedRole = request.TargetRole.Trim().ToUpperInvariant();

        // Quy tắc bắt buộc: Không sinh thông báo nhiệm vụ cho tài khoản vai trò ADMIN
        if (string.Equals(normalizedRole, RoleConstants.Admin, StringComparison.OrdinalIgnoreCase))
        {
            return null;
        }

        var now = DateTime.UtcNow;
        var entity = new SystemNotification
        {
            TargetRole = normalizedRole,
            EventType = string.IsNullOrWhiteSpace(request.EventType) ? "TASK_UPDATED" : request.EventType.Trim().ToUpperInvariant(),
            Title = Truncate(request.Title?.Trim() ?? "Nhiệm vụ mới cần xử lý", 200),
            Message = Truncate(request.Message?.Trim() ?? string.Empty, 1000),
            ReferenceCode = TruncateNullable(request.ReferenceCode, 100),
            SpaceKey = TruncateNullable(request.SpaceKey, 100),
            ActionUrl = TruncateNullable(request.ActionUrl, 500),
            CreatedBy = request.CreatedBy > 0 ? request.CreatedBy : null,
            CreatedAt = now
        };

        await _context.SystemNotifications.AddAsync(entity, cancellationToken);
        await _context.SaveChangesAsync(cancellationToken);

        return new SystemNotificationItemDto
        {
            NotificationId = entity.NotificationId,
            TargetRole = entity.TargetRole,
            EventType = entity.EventType,
            Title = entity.Title,
            Message = entity.Message,
            ReferenceCode = entity.ReferenceCode,
            SpaceKey = entity.SpaceKey,
            ActionUrl = entity.ActionUrl,
            IsRead = false,
            ReadAt = null,
            CreatedAt = entity.CreatedAt
        };
    }

    /// <inheritdoc />
    public async Task<NotificationFeedResponseDto> GetUserNotificationsAsync(
        long userId,
        IReadOnlyCollection<string> userRoles,
        string? requestedRole,
        bool unreadOnly = false,
        int pageNumber = 1,
        int pageSize = 20,
        CancellationToken cancellationToken = default)
    {
        var page = Math.Max(1, pageNumber);
        var size = Math.Clamp(pageSize, 1, 100);
        var activeRole = ResolveAuthorizedActiveRole(userRoles, requestedRole);

        if (string.IsNullOrWhiteSpace(activeRole) ||
            string.Equals(activeRole, RoleConstants.Admin, StringComparison.OrdinalIgnoreCase))
        {
            return new NotificationFeedResponseDto
            {
                ActiveRole = activeRole,
                UnreadCount = 0,
                TotalCount = 0,
                PageNumber = page,
                PageSize = size,
                Items = new List<SystemNotificationItemDto>()
            };
        }

        var roleQuery = _context.SystemNotifications
            .AsNoTracking()
            .Where(n => n.TargetRole == activeRole);

        var unreadCount = await roleQuery
            .CountAsync(n => !n.Reads.Any(r => r.UserId == userId), cancellationToken);

        var filteredQuery = unreadOnly
            ? roleQuery.Where(n => !n.Reads.Any(r => r.UserId == userId))
            : roleQuery;

        var totalCount = await filteredQuery.CountAsync(cancellationToken);

        var rawItems = await filteredQuery
            .OrderByDescending(n => n.CreatedAt)
            .ThenByDescending(n => n.NotificationId)
            .Skip((page - 1) * size)
            .Take(size)
            .Select(n => new
            {
                n.NotificationId,
                n.TargetRole,
                n.EventType,
                n.Title,
                n.Message,
                n.ReferenceCode,
                n.SpaceKey,
                n.ActionUrl,
                n.CreatedAt,
                UserRead = n.Reads
                    .Where(r => r.UserId == userId)
                    .Select(r => (DateTime?)r.ReadAt)
                    .FirstOrDefault()
            })
            .ToListAsync(cancellationToken);

        var items = rawItems.Select(x => new SystemNotificationItemDto
        {
            NotificationId = x.NotificationId,
            TargetRole = x.TargetRole,
            EventType = x.EventType,
            Title = x.Title,
            Message = x.Message,
            ReferenceCode = x.ReferenceCode,
            SpaceKey = x.SpaceKey,
            ActionUrl = x.ActionUrl,
            IsRead = x.UserRead.HasValue,
            ReadAt = x.UserRead,
            CreatedAt = x.CreatedAt
        }).ToList();

        return new NotificationFeedResponseDto
        {
            ActiveRole = activeRole,
            UnreadCount = unreadCount,
            TotalCount = totalCount,
            PageNumber = page,
            PageSize = size,
            Items = items
        };
    }

    /// <inheritdoc />
    public async Task<UnreadNotificationCountDto> GetUnreadCountAsync(
        long userId,
        IReadOnlyCollection<string> userRoles,
        string? requestedRole,
        CancellationToken cancellationToken = default)
    {
        var activeRole = ResolveAuthorizedActiveRole(userRoles, requestedRole);

        if (string.IsNullOrWhiteSpace(activeRole) ||
            string.Equals(activeRole, RoleConstants.Admin, StringComparison.OrdinalIgnoreCase))
        {
            return new UnreadNotificationCountDto
            {
                ActiveRole = activeRole,
                UnreadCount = 0
            };
        }

        var count = await _context.SystemNotifications
            .AsNoTracking()
            .Where(n => n.TargetRole == activeRole && !n.Reads.Any(r => r.UserId == userId))
            .CountAsync(cancellationToken);

        return new UnreadNotificationCountDto
        {
            ActiveRole = activeRole,
            UnreadCount = count
        };
    }

    /// <inheritdoc />
    public async Task<bool> MarkAsReadAsync(
        long notificationId,
        long userId,
        IReadOnlyCollection<string> userRoles,
        CancellationToken cancellationToken = default)
    {
        var normalizedRoles = NormalizeRoles(userRoles);
        var notification = await _context.SystemNotifications
            .AsNoTracking()
            .FirstOrDefaultAsync(n => n.NotificationId == notificationId, cancellationToken)
            ?? throw AppException.NotFound("Không tìm thấy thông báo được yêu cầu.");

        if (!normalizedRoles.Contains(notification.TargetRole))
        {
            throw AppException.Forbidden(
                "Bạn không có quyền thao tác trên thông báo thuộc vai trò khác.",
                MessageCodes.Msg11ForbiddenRule);
        }

        var alreadyRead = await _context.SystemNotificationReads
            .AnyAsync(r => r.NotificationId == notificationId && r.UserId == userId, cancellationToken);

        if (alreadyRead)
        {
            return false;
        }

        try
        {
            await _context.SystemNotificationReads.AddAsync(new SystemNotificationRead
            {
                NotificationId = notificationId,
                UserId = userId,
                ReadAt = DateTime.UtcNow
            }, cancellationToken);
            await _context.SaveChangesAsync(cancellationToken);
            return true;
        }
        catch (DbUpdateException)
        {
            _context.ChangeTracker.Clear();
            return false;
        }
    }

    /// <inheritdoc />
    public async Task<int> MarkAllAsReadAsync(
        long userId,
        IReadOnlyCollection<string> userRoles,
        string? requestedRole,
        CancellationToken cancellationToken = default)
    {
        var activeRole = ResolveAuthorizedActiveRole(userRoles, requestedRole);
        if (string.IsNullOrWhiteSpace(activeRole) ||
            string.Equals(activeRole, RoleConstants.Admin, StringComparison.OrdinalIgnoreCase))
        {
            return 0;
        }

        var unreadIds = await _context.SystemNotifications
            .AsNoTracking()
            .Where(n => n.TargetRole == activeRole && !n.Reads.Any(r => r.UserId == userId))
            .Select(n => n.NotificationId)
            .ToListAsync(cancellationToken);

        if (unreadIds.Count == 0)
        {
            return 0;
        }

        var now = DateTime.UtcNow;
        var newReads = unreadIds.Select(id => new SystemNotificationRead
        {
            NotificationId = id,
            UserId = userId,
            ReadAt = now
        }).ToList();

        try
        {
            await _context.SystemNotificationReads.AddRangeAsync(newReads, cancellationToken);
            await _context.SaveChangesAsync(cancellationToken);
            return newReads.Count;
        }
        catch (DbUpdateException)
        {
            _context.ChangeTracker.Clear();
            return 0;
        }
    }

    private static HashSet<string> NormalizeRoles(IReadOnlyCollection<string>? userRoles)
    {
        if (userRoles == null || userRoles.Count == 0)
        {
            return new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        }

        return userRoles
            .Where(r => !string.IsNullOrWhiteSpace(r))
            .Select(r => r.Trim().ToUpperInvariant())
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
    }

    private static string ResolveAuthorizedActiveRole(IReadOnlyCollection<string> userRoles, string? requestedRole)
    {
        var normalizedRoles = NormalizeRoles(userRoles);
        if (!string.IsNullOrWhiteSpace(requestedRole))
        {
            var req = requestedRole.Trim().ToUpperInvariant();
            if (!normalizedRoles.Contains(req))
            {
                throw AppException.Forbidden(
                    "Tài khoản hiện tại không sở hữu vai trò được yêu cầu để truy xuất thông báo.",
                    MessageCodes.Msg11ForbiddenRule);
            }
            return req;
        }

        // Mặc định lấy vai trò nghiệp vụ đầu tiên khác ADMIN
        var firstOperational = normalizedRoles.FirstOrDefault(r => !string.Equals(r, RoleConstants.Admin, StringComparison.OrdinalIgnoreCase));
        return firstOperational ?? (normalizedRoles.FirstOrDefault() ?? string.Empty);
    }

    private static string Truncate(string value, int maxLength)
        => value.Length <= maxLength ? value : value[..maxLength];

    private static string? TruncateNullable(string? value, int maxLength)
    {
        if (string.IsNullOrWhiteSpace(value)) return null;
        var trimmed = value.Trim();
        return trimmed.Length <= maxLength ? trimmed : trimmed[..maxLength];
    }
}
