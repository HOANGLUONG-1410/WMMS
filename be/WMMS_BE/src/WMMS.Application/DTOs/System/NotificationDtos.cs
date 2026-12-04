namespace WMMS.Application.DTOs.System;

/// <summary>
/// DTO một bản ghi thông báo nhiệm vụ hiển thị trên biểu tượng Chuông của thanh Header (QT-01..QT-06, BR-ADM-01).
/// </summary>
public class SystemNotificationItemDto
{
    /// <summary>ID thông báo.</summary>
    public long NotificationId { get; set; }

    /// <summary>Vai trò nghiệp vụ nhận thông báo.</summary>
    public string TargetRole { get; set; } = string.Empty;

    /// <summary>Mã loại sự kiện nghiệp vụ.</summary>
    public string EventType { get; set; } = string.Empty;

    /// <summary>Tiêu đề thông báo (Tiếng Việt).</summary>
    public string Title { get; set; } = string.Empty;

    /// <summary>Nội dung chi tiết nhiệm vụ (Tiếng Việt).</summary>
    public string Message { get; set; } = string.Empty;

    /// <summary>Mã đơn hàng / PR / PO / Lô sản xuất liên quan.</summary>
    public string? ReferenceCode { get; set; }

    /// <summary>Mã Không gian đơn hàng liên quan (nếu có).</summary>
    public string? SpaceKey { get; set; }

    /// <summary>Đường dẫn điều hướng trực tiếp trên Frontend.</summary>
    public string? ActionUrl { get; set; }

    /// <summary>Cờ đánh dấu tài khoản hiện tại đã đọc thông báo này hay chưa.</summary>
    public bool IsRead { get; set; }

    /// <summary>Thời điểm đọc thông báo (UTC, nếu đã đọc).</summary>
    public DateTime? ReadAt { get; set; }

    /// <summary>Thời điểm phát sinh thông báo (UTC).</summary>
    public DateTime CreatedAt { get; set; }
}

/// <summary>
/// DTO kết quả phân trang danh sách thông báo nhiệm vụ kèm tổng số lượng chưa đọc của vai trò đang kích hoạt.
/// </summary>
public class NotificationFeedResponseDto
{
    /// <summary>Vai trò đang kích hoạt được lọc thông báo.</summary>
    public string ActiveRole { get; set; } = string.Empty;

    /// <summary>Tổng số thông báo chưa đọc của vai trò hiện tại đối với người dùng đang đăng nhập.</summary>
    public int UnreadCount { get; set; }

    /// <summary>Tổng số bản ghi khớp điều kiện lọc.</summary>
    public int TotalCount { get; set; }

    /// <summary>Trang hiện tại.</summary>
    public int PageNumber { get; set; }

    /// <summary>Kích thước trang.</summary>
    public int PageSize { get; set; }

    /// <summary>Danh sách thông báo sắp xếp mới nhất lên đầu.</summary>
    public List<SystemNotificationItemDto> Items { get; set; } = new();
}

/// <summary>
/// DTO trả về nhanh số lượng thông báo chưa đọc trên biểu tượng Chuông Header.
/// </summary>
public class UnreadNotificationCountDto
{
    /// <summary>Vai trò đang kích hoạt.</summary>
    public string ActiveRole { get; set; } = string.Empty;

    /// <summary>Số lượng nhiệm vụ mới chưa đọc.</summary>
    public int UnreadCount { get; set; }
}

/// <summary>
/// Yêu cầu nội bộ khởi tạo một thông báo nhiệm vụ mới cho một vai trò nghiệp vụ cụ thể.
/// </summary>
public class CreateSystemNotificationRequest
{
    /// <summary>Vai trò nhận nhiệm vụ (tự động bỏ qua nếu là ADMIN).</summary>
    public string TargetRole { get; set; } = string.Empty;

    /// <summary>Mã loại sự kiện nghiệp vụ.</summary>
    public string EventType { get; set; } = string.Empty;

    /// <summary>Tiêu đề ngắn gọn (Tiếng Việt).</summary>
    public string Title { get; set; } = string.Empty;

    /// <summary>Nội dung chi tiết (Tiếng Việt).</summary>
    public string Message { get; set; } = string.Empty;

    /// <summary>Mã chứng từ / đơn hàng / lô sản xuất tham chiếu.</summary>
    public string? ReferenceCode { get; set; }

    /// <summary>Mã Không gian đơn hàng liên quan.</summary>
    public string? SpaceKey { get; set; }

    /// <summary>Đường dẫn màn hình tác nghiệp trên Frontend.</summary>
    public string? ActionUrl { get; set; }

    /// <summary>ID người dùng kích hoạt sự kiện.</summary>
    public long? CreatedBy { get; set; }
}
