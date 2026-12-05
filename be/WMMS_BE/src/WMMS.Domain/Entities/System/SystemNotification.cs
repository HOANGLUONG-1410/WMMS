using WMMS.Domain.Entities.Identity;

namespace WMMS.Domain.Entities.System;

/// <summary>
/// Thực thể Thông báo Nhiệm vụ Hệ thống theo Vai trò (<c>notifications</c>) phục vụ luồng bàn giao công việc liên bộ phận
/// (QT-01..QT-06, BR-ADM-01, GBR-05).
/// <para>
/// Ghi nhận các thông báo tác vụ mới phát sinh trên đơn hàng/lô sản xuất cho các vai trò nghiệp vụ
/// (<c>SALES</c>, <c>PLANNER</c>, <c>OWNER</c>, <c>PURCHASING</c>, <c>WAREHOUSE</c>, <c>LEADER</c>, <c>QC</c>; ngoại trừ <c>ADMIN</c>).
/// </para>
/// </summary>
public class SystemNotification
{
    /// <summary>Khóa chính tự tăng của thông báo.</summary>
    public long NotificationId { get; set; }

    /// <summary>Mã vai trò nhận nhiệm vụ (ví dụ: PLANNER, OWNER, PURCHASING, WAREHOUSE, LEADER, QC).</summary>
    public string TargetRole { get; set; } = string.Empty;

    /// <summary>Mã phân loại sự kiện nghiệp vụ (ví dụ: ORDER_CONFIRMED, PR_CREATED, PR_APPROVED, PR_REJECTED, PO_ISSUED, READY_FOR_ISSUE, GOODS_ISSUED, QC_REQUIRED, QC_PASSED).</summary>
    public string EventType { get; set; } = string.Empty;

    /// <summary>Tiêu đề ngắn gọn của thông báo hiển thị trên chuông nhiệm vụ (Tiếng Việt).</summary>
    public string Title { get; set; } = string.Empty;

    /// <summary>Nội dung chi tiết mô tả thao tác vừa hoàn tất và hành động cần thực hiện tiếp theo (Tiếng Việt).</summary>
    public string Message { get; set; } = string.Empty;

    /// <summary>Mã tham chiếu nghiệp vụ liên quan (Số PO bán hàng, Mã PR, Mã PO mua hàng hoặc Mã Lô sản xuất).</summary>
    public string? ReferenceCode { get; set; }

    /// <summary>Mã Không gian đơn hàng (<c>OrderSpace.SpaceKey</c>) liên quan nếu có.</summary>
    public string? SpaceKey { get; set; }

    /// <summary>Đường dẫn màn hình Frontend để điều hướng trực tiếp khi người dùng bấm vào thông báo.</summary>
    public string? ActionUrl { get; set; }

    /// <summary>ID người dùng vừa thực hiện thao tác kích hoạt thông báo (nếu xác định được).</summary>
    public long? CreatedBy { get; set; }

    /// <summary>Thời điểm khởi tạo thông báo (UTC).</summary>
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;

    /// <summary>Danh sách trạng thái đã đọc theo từng tài khoản người dùng.</summary>
    public ICollection<SystemNotificationRead> Reads { get; set; } = new List<SystemNotificationRead>();
}

/// <summary>
/// Thực thể đánh dấu trạng thái Đã đọc Thông báo theo từng Người dùng (<c>notification_reads</c> — BR-ADM-01).
/// Đảm bảo các nhân sự cùng vai trò hoặc tài khoản đa vai trò có trạng thái đọc độc lập.
/// </summary>
public class SystemNotificationRead
{
    /// <summary>Khóa chính tự tăng.</summary>
    public long NotificationReadId { get; set; }

    /// <summary>Khóa ngoại tham chiếu tới bảng <c>notifications</c>.</summary>
    public long NotificationId { get; set; }

    /// <summary>Khóa ngoại tham chiếu tới người dùng đã đọc thông báo (<c>users</c>).</summary>
    public long UserId { get; set; }

    /// <summary>Thời điểm người dùng đọc thông báo (UTC).</summary>
    public DateTime ReadAt { get; set; } = DateTime.UtcNow;

    /// <summary>Thông báo gốc.</summary>
    public SystemNotification Notification { get; set; } = null!;

    /// <summary>Tài khoản người dùng đã đọc.</summary>
    public User User { get; set; } = null!;
}
