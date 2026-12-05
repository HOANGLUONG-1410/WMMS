using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using WMMS.Domain.Entities.System;

namespace WMMS.Infrastructure.Persistence.Configurations;

/// <summary>
/// Cấu hình ánh xạ EF Core cho bảng <c>notifications</c> (QT-01..QT-06, BR-ADM-01).
/// </summary>
public class SystemNotificationConfiguration : IEntityTypeConfiguration<SystemNotification>
{
    /// <summary>Thiết lập bảng, cột và chỉ mục tối ưu truy vấn thông báo theo vai trò.</summary>
    public void Configure(EntityTypeBuilder<SystemNotification> builder)
    {
        builder.ToTable("notifications");
        builder.HasKey(n => n.NotificationId);

        builder.Property(n => n.NotificationId).HasColumnName("notification_id").ValueGeneratedOnAdd();
        builder.Property(n => n.TargetRole).HasColumnName("target_role").HasMaxLength(30).IsRequired();
        builder.Property(n => n.EventType).HasColumnName("event_type").HasMaxLength(60).IsRequired();
        builder.Property(n => n.Title).HasColumnName("title").HasMaxLength(200).IsRequired();
        builder.Property(n => n.Message).HasColumnName("message").HasMaxLength(1000).IsRequired();
        builder.Property(n => n.ReferenceCode).HasColumnName("reference_code").HasMaxLength(100);
        builder.Property(n => n.SpaceKey).HasColumnName("space_key").HasMaxLength(100);
        builder.Property(n => n.ActionUrl).HasColumnName("action_url").HasMaxLength(500);
        builder.Property(n => n.CreatedBy).HasColumnName("created_by");
        builder.Property(n => n.CreatedAt).HasColumnName("created_at").IsRequired();

        builder.HasIndex(n => new { n.TargetRole, n.CreatedAt })
            .HasDatabaseName("IX_notifications_target_role_created_at");
    }
}

/// <summary>
/// Cấu hình ánh xạ EF Core cho bảng <c>notification_reads</c> lưu trạng thái đọc theo người dùng (BR-ADM-01).
/// </summary>
public class SystemNotificationReadConfiguration : IEntityTypeConfiguration<SystemNotificationRead>
{
    /// <summary>Thiết lập bảng, khóa ngoại và ràng buộc duy nhất <c>(NotificationId, UserId)</c>.</summary>
    public void Configure(EntityTypeBuilder<SystemNotificationRead> builder)
    {
        builder.ToTable("notification_reads");
        builder.HasKey(r => r.NotificationReadId);

        builder.Property(r => r.NotificationReadId).HasColumnName("notification_read_id").ValueGeneratedOnAdd();
        builder.Property(r => r.NotificationId).HasColumnName("notification_id").IsRequired();
        builder.Property(r => r.UserId).HasColumnName("user_id").IsRequired();
        builder.Property(r => r.ReadAt).HasColumnName("read_at").IsRequired();

        builder.HasOne(r => r.Notification)
            .WithMany(n => n.Reads)
            .HasForeignKey(r => r.NotificationId)
            .OnDelete(DeleteBehavior.Cascade);

        builder.HasOne(r => r.User)
            .WithMany()
            .HasForeignKey(r => r.UserId)
            .OnDelete(DeleteBehavior.Cascade);

        builder.HasIndex(r => new { r.NotificationId, r.UserId })
            .IsUnique()
            .HasDatabaseName("UX_notification_reads_notification_user");

        builder.HasIndex(r => r.UserId)
            .HasDatabaseName("IX_notification_reads_user_id");
    }
}
