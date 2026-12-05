using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using WMMS.Application.Common.Models;
using WMMS.Application.DTOs.System;
using WMMS.Application.Interfaces.Services;
using WMMS.Domain.Constants;

namespace WMMS.API.Controllers;

/// <summary>
/// Controller Quản lý Chuông Thông báo Nhiệm vụ theo Vai trò (<c>/api/v1/notifications</c> — QT-01..QT-06, BR-ADM-01).
/// <para>
/// Cung cấp danh sách nhiệm vụ mới liên quan trực tiếp tới vai trò đang kích hoạt của từng tài khoản nghiệp vụ
/// (<c>SALES</c>, <c>PLANNER</c>, <c>OWNER</c>, <c>PURCHASING</c>, <c>WAREHOUSE</c>, <c>LEADER</c>, <c>QC</c>) và tự động loại trừ <c>ADMIN</c>.
/// </para>
/// </summary>
[Route("api/v1/notifications")]
[Authorize]
public class NotificationsController : MasterDataControllerBase
{
    private readonly ISystemNotificationService _notificationService;

    /// <summary>Khởi tạo Controller thông báo nhiệm vụ hệ thống.</summary>
    public NotificationsController(ISystemNotificationService notificationService)
    {
        _notificationService = notificationService;
    }

    /// <summary>
    /// Lấy danh sách thông báo nhiệm vụ của vai trò đang kích hoạt kèm tổng số lượng chưa đọc (<c>UnreadCount</c>).
    /// Đối với vai trò <c>ADMIN</c>, hệ thống luôn trả về danh sách rỗng theo quy tắc tách biệt quản trị hệ thống (BR-ADM-01).
    /// </summary>
    [HttpGet]
    [ProducesResponseType(typeof(ApiResponse<NotificationFeedResponseDto>), StatusCodes.Status200OK)]
    public async Task<IActionResult> GetNotificationsAsync(
        [FromQuery] string? role = null,
        [FromQuery] bool unreadOnly = false,
        [FromQuery] int pageNumber = 1,
        [FromQuery] int pageSize = 20,
        CancellationToken cancellationToken = default)
    {
        var userId = GetCurrentUserId();
        var userRoles = GetCurrentUserRoles();

        var result = await _notificationService.GetUserNotificationsAsync(
            userId,
            userRoles,
            role,
            unreadOnly,
            pageNumber,
            pageSize,
            cancellationToken);

        return Ok(ApiResponse<NotificationFeedResponseDto>.Ok(
            result,
            "Đã tải danh sách thông báo nhiệm vụ."));
    }

    /// <summary>
    /// Lấy nhanh tổng số lượng thông báo chưa đọc trên quả chuông của vai trò đang kích hoạt.
    /// </summary>
    [HttpGet("unread-count")]
    [ProducesResponseType(typeof(ApiResponse<UnreadNotificationCountDto>), StatusCodes.Status200OK)]
    public async Task<IActionResult> GetUnreadCountAsync(
        [FromQuery] string? role = null,
        CancellationToken cancellationToken = default)
    {
        var userId = GetCurrentUserId();
        var userRoles = GetCurrentUserRoles();

        var result = await _notificationService.GetUnreadCountAsync(
            userId,
            userRoles,
            role,
            cancellationToken);

        return Ok(ApiResponse<UnreadNotificationCountDto>.Ok(
            result,
            "Đã tải số lượng thông báo chưa đọc."));
    }

    /// <summary>
    /// Đánh dấu một thông báo nhiệm vụ cụ thể là đã đọc đối với tài khoản hiện tại.
    /// </summary>
    [HttpPatch("{notificationId:long}/read")]
    [ProducesResponseType(typeof(ApiResponse<object>), StatusCodes.Status200OK)]
    public async Task<IActionResult> MarkAsReadAsync(
        [FromRoute] long notificationId,
        CancellationToken cancellationToken = default)
    {
        var userId = GetCurrentUserId();
        var userRoles = GetCurrentUserRoles();

        var marked = await _notificationService.MarkAsReadAsync(
            notificationId,
            userId,
            userRoles,
            cancellationToken);

        return Ok(ApiResponse<object>.Ok(
            new { notificationId, marked },
            "Đã đánh dấu đọc thông báo."));
    }

    /// <summary>
    /// Đánh dấu tất cả thông báo chưa đọc của vai trò đang kích hoạt là đã đọc.
    /// </summary>
    [HttpPatch("read-all")]
    [ProducesResponseType(typeof(ApiResponse<object>), StatusCodes.Status200OK)]
    public async Task<IActionResult> MarkAllAsReadAsync(
        [FromQuery] string? role = null,
        CancellationToken cancellationToken = default)
    {
        var userId = GetCurrentUserId();
        var userRoles = GetCurrentUserRoles();

        var markedCount = await _notificationService.MarkAllAsReadAsync(
            userId,
            userRoles,
            role,
            cancellationToken);

        return Ok(ApiResponse<object>.Ok(
            new { markedCount },
            markedCount > 0
                ? $"Đã đánh dấu đọc {markedCount} thông báo nhiệm vụ."
                : "Không có thông báo mới chưa đọc."));
    }

    private List<string> GetCurrentUserRoles()
    {
        return User.FindAll(ClaimTypes.Role)
            .Concat(User.FindAll("role"))
            .Select(c => c.Value)
            .Where(v => !string.IsNullOrWhiteSpace(v))
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();
    }
}
