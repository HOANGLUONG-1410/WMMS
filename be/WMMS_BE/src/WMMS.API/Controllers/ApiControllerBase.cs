using System.Security.Claims;
using Microsoft.AspNetCore.Mvc;
using WMMS.Domain.Exceptions;

namespace WMMS.API.Controllers;

/// <summary>
/// Lớp cơ sở dùng chung cho các API Controller trong tầng Presentation:
/// tập trung trích xuất <c>UserId</c> từ JWT Claims và địa chỉ IP của Client (phục vụ Audit Log <c>GBR-05</c>),
/// tránh lặp mã nguồn ở từng Controller.
/// </summary>
[ApiController]
[Produces("application/json")]
public abstract class ApiControllerBase : ControllerBase
{
    /// <summary>Lấy UserId bắt buộc từ JWT claim (<c>NameIdentifier</c> hoặc <c>sub</c>); ném lỗi 401 nếu không hợp lệ.</summary>
    protected long GetCurrentUserId()
    {
        var userId = TryGetCurrentUserId();
        if (!userId.HasValue)
        {
            throw AppException.Unauthorized("Phiên đăng nhập không hợp lệ. Vui lòng đăng nhập lại.");
        }
        return userId.Value;
    }

    /// <summary>Lấy UserId tùy chọn từ JWT claim (trả về <c>null</c> nếu phiên chưa xác thực).</summary>
    protected long? TryGetCurrentUserId()
    {
        var sub = User.FindFirstValue(ClaimTypes.NameIdentifier) ?? User.FindFirstValue("sub");
        return long.TryParse(sub, out var userId) ? userId : null;
    }

    /// <summary>Lấy địa chỉ IP của Client (ưu tiên header <c>X-Forwarded-For</c>) để ghi nhận nhật ký kiểm toán.</summary>
    protected string? GetClientIpAddress()
    {
        if (Request.Headers.TryGetValue("X-Forwarded-For", out var forwardedFor))
        {
            return forwardedFor.FirstOrDefault()?.Split(',').FirstOrDefault()?.Trim();
        }
        return HttpContext.Connection.RemoteIpAddress?.ToString();
    }
}
