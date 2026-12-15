using System.Net;
using System.Net.Mail;
using System.Text;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using WMMS.Application.Interfaces.Services;
using WMMS.Domain.Constants;
using WMMS.Domain.Exceptions;

namespace WMMS.Infrastructure.Mail;

/// <summary>
/// Dịch vụ gửi Email thực tế qua giao thức SMTP (UC-04: Request Password Reset &amp; SC-16: Send Purchase Order).
/// Bảo mật nghiêm ngặt theo thiết kế:
/// - Tuyệt đối KHÔNG in mã OTP hay liên kết đặt lại mật khẩu ra Console / tệp Log.
/// - Bắt buộc kiểm tra đầy đủ cấu hình SMTP (<c>Host</c>, <c>Username</c>, <c>Password</c>) và ném lỗi HTTP 503 nếu chưa cấu hình hoặc gửi thất bại.
/// </summary>
public class SmtpEmailService : IEmailService
{
    private readonly IConfiguration _configuration;
    private readonly ILogger<SmtpEmailService> _logger;

    /// <summary>Khởi tạo dịch vụ gửi email SMTP.</summary>
    public SmtpEmailService(IConfiguration configuration, ILogger<SmtpEmailService> logger)
    {
        _configuration = configuration;
        _logger = logger;
    }

    /// <inheritdoc />
    public async Task SendPasswordResetEmailAsync(
        string toEmail,
        string fullName,
        string resetToken,
        string otpCode,
        DateTime expiresAtUtc,
        CancellationToken cancellationToken = default)
    {
        var smtpSection = _configuration.GetSection("SmtpSettings");
        var host = smtpSection["Host"]?.Trim();
        var username = smtpSection["Username"]?.Trim();
        var rawPassword = smtpSection["Password"]?.Replace(" ", "").Trim();

        if (string.IsNullOrWhiteSpace(host) ||
            string.IsNullOrWhiteSpace(username) ||
            string.IsNullOrWhiteSpace(rawPassword) ||
            IsPlaceholderValue(username) ||
            IsPlaceholderValue(rawPassword))
        {
            _logger.LogError(
                "[WMMS MAIL - UC-04] Thiếu hoặc đang dùng cấu hình mẫu SmtpSettings (Host/Username/Password) khi gửi OTP tới {MaskedEmail}.",
                MaskEmail(toEmail));

            throw new AppException(
                "Dịch vụ gửi email xác thực (SMTP) chưa được cấu hình tài khoản thật trên máy chủ (đang để trống hoặc dùng giá trị mẫu). Vui lòng cập nhật SMTP_USERNAME và SMTP_PASSWORD.",
                503,
                MessageCodes.Msg13ValidationError);
        }

        var frontendBaseUrl = smtpSection["FrontendBaseUrl"];
        if (string.IsNullOrWhiteSpace(frontendBaseUrl))
        {
            frontendBaseUrl = _configuration["Cors:AllowedOrigins:0"] ?? "http://localhost:5173";
        }

        var resetLink = $"{frontendBaseUrl.TrimEnd('/')}/reset-password?email={Uri.EscapeDataString(toEmail)}&token={Uri.EscapeDataString(resetToken)}";
        var expiryMinutes = Math.Max(1, (int)Math.Round((expiresAtUtc - DateTime.UtcNow).TotalMinutes));

        try
        {
            var port = int.TryParse(smtpSection["Port"], out var p) ? p : 587;
            var fromEmail = !string.IsNullOrWhiteSpace(smtpSection["FromEmail"])
                ? smtpSection["FromEmail"]!.Trim()
                : username;
            var enableSsl = !bool.TryParse(smtpSection["EnableSsl"], out var ssl) || ssl;

            using var client = new SmtpClient(host, port)
            {
                EnableSsl = enableSsl,
                DeliveryMethod = SmtpDeliveryMethod.Network,
                UseDefaultCredentials = false,
                Credentials = new NetworkCredential(username, rawPassword),
                Timeout = 20000
            };

            using var mailMessage = new MailMessage
            {
                From = new MailAddress(fromEmail, "Hệ thống Quản lý Sản xuất WMMS"),
                Subject = "[WMMS] Mã xác thực OTP đặt lại mật khẩu tài khoản",
                IsBodyHtml = true,
                BodyEncoding = Encoding.UTF8,
                SubjectEncoding = Encoding.UTF8,
                Body = $"""
                    <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px; color: #1e293b; line-height: 1.6;">
                        <h2 style="margin-top: 0; color: #0f172a; font-size: 20px;">Yêu cầu đặt lại mật khẩu tài khoản WMMS</h2>
                        <p>Xin chào <strong>{WebUtility.HtmlEncode(fullName)}</strong>,</p>
                        <p>Hệ thống Quản lý Sản xuất Xưởng gỗ (WMMS) vừa nhận được yêu cầu khôi phục mật khẩu cho tài khoản gắn với địa chỉ email này.</p>
                        <p style="margin-bottom: 8px;">Mã xác thực OTP gồm <strong>6 chữ số</strong> của bạn là:</p>
                        <div style="background-color: #eff6ff; border: 1px solid #bfdbfe; border-radius: 10px; padding: 16px; text-align: center; margin: 12px 0 20px 0;">
                            <span style="font-family: Consolas, monospace; font-size: 32px; font-weight: 800; letter-spacing: 8px; color: #1d4ed8;">{WebUtility.HtmlEncode(otpCode)}</span>
                        </div>
                        <p>Bạn có thể nhập trực tiếp mã OTP 6 chữ số ở trên tại màn hình đặt lại mật khẩu, hoặc nhấn vào nút bên dưới:</p>
                        <p style="margin: 20px 0;">
                            <a href="{resetLink}" style="display: inline-block; background-color: #2563eb; color: #ffffff; text-decoration: none; font-weight: 600; padding: 10px 20px; border-radius: 8px;">Đặt lại mật khẩu ngay</a>
                        </p>
                        <p style="font-size: 13px; color: #475569;">Mã xác thực và liên kết này có hiệu lực trong vòng <strong>{expiryMinutes} phút</strong> (hết hạn lúc {expiresAtUtc.AddHours(7):HH:mm dd/MM/yyyy} giờ Việt Nam) và chỉ sử dụng được một lần duy nhất.</p>
                        <hr style="border: none; border-top: 1px solid #e2e8f0; margin: 20px 0;" />
                        <p style="font-size: 12px; color: #64748b; margin-bottom: 0;">Nếu bạn không thực hiện yêu cầu này, vui lòng bỏ qua email này. Tài khoản của bạn vẫn được bảo vệ an toàn.</p>
                    </div>
                    """
            };
            mailMessage.To.Add(toEmail.Trim());

            await client.SendMailAsync(mailMessage, cancellationToken);

            _logger.LogInformation(
                "[WMMS MAIL - UC-04] Đã gửi email mã xác thực OTP thành công tới {MaskedEmail} (hết hạn UTC: {ExpiresAt:O}).",
                MaskEmail(toEmail),
                expiresAtUtc);
        }
        catch (AppException)
        {
            throw;
        }
        catch (SmtpException smtpEx)
        {
            _logger.LogError(smtpEx, "[WMMS MAIL - UC-04] Lỗi giao thức SMTP ({StatusCode}) khi gửi OTP tới {MaskedEmail}.", smtpEx.StatusCode, MaskEmail(toEmail));
            var errText = smtpEx.Message ?? string.Empty;
            var isQuotaExceeded = errText.Contains("5.4.5", StringComparison.OrdinalIgnoreCase) ||
                                  errText.Contains("Daily user sending limit exceeded", StringComparison.OrdinalIgnoreCase);
            var isAuthFailure = errText.Contains("5.7.8", StringComparison.OrdinalIgnoreCase) ||
                                errText.Contains("5.7.0", StringComparison.OrdinalIgnoreCase) ||
                                errText.Contains("Authentication", StringComparison.OrdinalIgnoreCase) ||
                                errText.Contains("Username and Password not accepted", StringComparison.OrdinalIgnoreCase);

            string userMsg;
            if (isQuotaExceeded)
            {
                userMsg = "Hộp thư gửi đi của hệ thống (Gmail SMTP) đã chạm giới hạn gửi email trong ngày của Google (mã 5.4.5). Vui lòng cập nhật sang tài khoản Gmail SMTP khác hoặc thử lại sau.";
            }
            else if (isAuthFailure)
            {
                userMsg = "Xác thực tài khoản hộp thư hệ thống (SMTP) thất bại. Vui lòng kiểm tra lại SMTP_USERNAME và Mật khẩu ứng dụng Gmail (App Password 16 ký tự).";
            }
            else
            {
                userMsg = "Máy chủ không thể kết nối hoặc gửi thư qua cổng SMTP (587). Vui lòng kiểm tra lại cấu hình mạng/cổng 587 trên máy chủ.";
            }

            throw new AppException(userMsg, 503, MessageCodes.Msg13ValidationError);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "[WMMS MAIL - UC-04] Gửi email OTP qua SMTP thất bại tới {MaskedEmail}.", MaskEmail(toEmail));
            throw new AppException(
                "Không thể kết nối tới máy chủ gửi email (cổng SMTP 587). Vui lòng kiểm tra kết nối mạng trên máy chủ hoặc thử lại sau.",
                503,
                MessageCodes.Msg13ValidationError);
        }
    }

    /// <summary>
    /// SC-16 / UC-52: Gửi email Đơn đặt hàng nguyên vật liệu (kèm tệp đính kèm <c>Don_Dat_Hang_{PoCode}.doc</c>) cho Nhà cung cấp.
    /// </summary>
    public async Task<bool> SendPurchaseOrderEmailAsync(
        string toEmail,
        string supplierName,
        string poCode,
        string htmlDocument,
        CancellationToken cancellationToken = default,
        string? senderDisplayName = null,
        string? replyToEmail = null)
    {
        var smtpSection = _configuration.GetSection("SmtpSettings");
        var host = smtpSection["Host"]?.Trim();
        var username = smtpSection["Username"]?.Trim();
        var rawPassword = smtpSection["Password"]?.Replace(" ", "").Trim();

        _logger.LogInformation(
            "[WMMS MAIL - SC-16 Đơn đặt hàng] Gửi tới: {Email} ({SupplierName}) | Mã đơn: {PoCode} | Người gửi: {SenderDisplay}",
            toEmail, supplierName, poCode, senderDisplayName ?? "Mặc định");

        var fullWordHtml = $"""
            <!DOCTYPE html>
            <html>
            <head><meta charset="utf-8"><title>Đơn đặt hàng {WebUtility.HtmlEncode(poCode)}</title></head>
            <body>{htmlDocument}</body>
            </html>
            """;

        if (string.IsNullOrWhiteSpace(host) ||
            string.IsNullOrWhiteSpace(username) ||
            string.IsNullOrWhiteSpace(rawPassword))
        {
            return false;
        }

        try
        {
            var port = int.TryParse(smtpSection["Port"], out var p) ? p : 587;
            var fromEmail = !string.IsNullOrWhiteSpace(smtpSection["FromEmail"])
                ? smtpSection["FromEmail"]!.Trim()
                : username;
            var enableSsl = !bool.TryParse(smtpSection["EnableSsl"], out var ssl) || ssl;

            using var client = new SmtpClient(host, port)
            {
                EnableSsl = enableSsl,
                DeliveryMethod = SmtpDeliveryMethod.Network,
                UseDefaultCredentials = false,
                Credentials = new NetworkCredential(username, rawPassword),
                Timeout = 20000
            };

            var displayName = !string.IsNullOrWhiteSpace(senderDisplayName)
                ? senderDisplayName.Trim()
                : "Công ty TNHH Nguyên Khoa Hà Nam - Phòng Mua hàng";

            using var mailMessage = new MailMessage
            {
                From = new MailAddress(fromEmail, displayName),
                Subject = $"[ĐƠN ĐẶT HÀNG] Số {poCode} - Kính gửi {supplierName}",
                IsBodyHtml = true,
                BodyEncoding = Encoding.UTF8,
                SubjectEncoding = Encoding.UTF8,
                Body = htmlDocument
            };
            mailMessage.To.Add(toEmail.Trim());

            if (!string.IsNullOrWhiteSpace(replyToEmail) &&
                MailAddress.TryCreate(replyToEmail.Trim(), out var replyAddress))
            {
                mailMessage.ReplyToList.Add(replyAddress);
                if (!string.Equals(replyAddress.Address, toEmail.Trim(), StringComparison.OrdinalIgnoreCase))
                {
                    mailMessage.Bcc.Add(replyAddress);
                }
            }

            var docBytes = Encoding.UTF8.GetBytes(fullWordHtml);
            using var ms = new MemoryStream(docBytes);
            var attachment = new Attachment(ms, $"Don_Dat_Hang_{poCode}.doc", "application/msword");
            mailMessage.Attachments.Add(attachment);

            await client.SendMailAsync(mailMessage, cancellationToken);
            return true;
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Không thể gửi SMTP tới {Email} cho đơn {PoCode}. Hệ thống giữ bản xem trước HTML.", toEmail, poCode);
            return false;
        }
    }

    private static bool IsPlaceholderValue(string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return true;
        var lower = value.Trim().ToLowerInvariant();
        return lower.Contains("your-email@") ||
               lower.Contains("your-16-char") ||
               lower.Contains("app-password") ||
               lower.EndsWith("@example.com");
    }

    private static string MaskEmail(string? email)
    {
        if (string.IsNullOrWhiteSpace(email)) return "***";
        var trimmed = email.Trim();
        var atIndex = trimmed.IndexOf('@');
        if (atIndex <= 1) return "***" + (atIndex >= 0 ? trimmed[atIndex..] : string.Empty);
        var visiblePrefix = trimmed[..Math.Min(2, atIndex)];
        return $"{visiblePrefix}***{trimmed[atIndex..]}";
    }
}
