using WMMS.Domain.Constants;
using WMMS.Domain.Exceptions;

namespace WMMS.Application.Common.Security;

/// <summary>
/// Bộ kiểm tra chữ ký nhị phân (Magic Bytes) cho các tệp tải lên hệ thống (UC-25, UC-30, SC-11, BR-SEC-04).
/// Ngăn chặn tấn công giả mạo phần mở rộng tệp (ví dụ: đổi đuôi tệp thực thi hoặc HTML chứa mã độc sang <c>.pdf</c>, <c>.png</c>, <c>.xlsx</c>).
/// </summary>
public static class FileSignatureValidator
{
    private static readonly byte[] ZipSignature = { 0x50, 0x4B, 0x03, 0x04 };
    private static readonly byte[] Ole2Signature = { 0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1 };
    private static readonly byte[] PdfSignature = { 0x25, 0x50, 0x44, 0x46, 0x2D }; // %PDF-
    private static readonly byte[] PngSignature = { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A };
    private static readonly byte[] JpegSignature = { 0xFF, 0xD8, 0xFF };
    private static readonly byte[] DwgPrefix = { 0x41, 0x43, 0x31, 0x30 }; // AC10
    private static readonly byte[] PeExecutableSignature = { 0x4D, 0x5A }; // MZ
    private static readonly byte[] ElfExecutableSignature = { 0x7F, 0x45, 0x4C, 0x46 }; // .ELF

    /// <summary>
    /// Kiểm tra chữ ký Magic Bytes của tệp Excel (<c>.xlsx</c> hoặc <c>.xls</c>) và đưa con trỏ luồng về đầu tệp.
    /// Ném <see cref="AppException"/> mã <c>MSG13</c> nếu nội dung nhị phân không khớp với phần mở rộng.
    /// </summary>
    public static void ValidateExcelStreamOrThrow(Stream stream, string? fileName)
    {
        var ext = Path.GetExtension(fileName ?? string.Empty).ToLowerInvariant();
        if (ext is not (".xlsx" or ".xls"))
        {
            throw new AppException(
                "Định dạng tệp không được hỗ trợ. Vui lòng tải lên tệp Excel (.xlsx hoặc .xls).",
                400,
                MessageCodes.Msg13ValidationError);
        }

        var header = ReadHeaderAndRewind(stream, 8);
        var isValid = ext switch
        {
            ".xlsx" => StartsWith(header, ZipSignature),
            ".xls" => StartsWith(header, Ole2Signature),
            _ => false
        };

        if (!isValid)
        {
            throw new AppException(
                "Nội dung tệp không phải là bảng tính Excel hợp lệ hoặc tệp đã bị hỏng. Vui lòng kiểm tra lại tệp gốc.",
                400,
                MessageCodes.Msg13ValidationError);
        }
    }

    /// <summary>
    /// Kiểm tra chữ ký Magic Bytes cho tệp bản vẽ kỹ thuật / hình ảnh (<c>.pdf</c>, <c>.png</c>, <c>.jpg</c>, <c>.jpeg</c>, <c>.dwg</c>, <c>.dxf</c>)
    /// và chặn tuyệt đối tệp thực thi hoặc mã HTML/Script giả danh (UC-25).
    /// </summary>
    public static void ValidateCadOrImageStreamOrThrow(Stream stream, string? fileName)
    {
        var ext = Path.GetExtension(fileName ?? string.Empty).ToLowerInvariant();
        var header = ReadHeaderAndRewind(stream, 64);

        if (header.Length == 0)
        {
            throw new AppException(
                "Tệp bản vẽ kỹ thuật đang trống, vui lòng chọn tệp hợp lệ.",
                400,
                MessageCodes.Msg13ValidationError);
        }

        if (StartsWith(header, PeExecutableSignature) || StartsWith(header, ElfExecutableSignature))
        {
            throw new AppException(
                "Từ chối tải lên: phát hiện tệp thực thi không an toàn.",
                400,
                MessageCodes.Msg13ValidationError);
        }

        var isValid = ext switch
        {
            ".pdf" => StartsWith(header, PdfSignature),
            ".png" => StartsWith(header, PngSignature),
            ".jpg" or ".jpeg" => StartsWith(header, JpegSignature),
            ".dwg" => StartsWith(header, DwgPrefix),
            ".dxf" => !ContainsDangerousHtmlPayload(header),
            _ => false
        };

        if (!isValid)
        {
            throw new AppException(
                $"Nội dung tệp tải lên không khớp với định dạng '{ext}'. Vui lòng tải lên đúng tệp bản vẽ hoặc hình ảnh gốc.",
                400,
                MessageCodes.Msg13ValidationError);
        }
    }

    private static byte[] ReadHeaderAndRewind(Stream stream, int maxBytes)
    {
        if (!stream.CanSeek)
        {
            return Array.Empty<byte>();
        }

        var originalPosition = stream.Position;
        var buffer = new byte[maxBytes];
        var bytesRead = stream.Read(buffer, 0, maxBytes);
        stream.Position = originalPosition;

        if (bytesRead <= 0)
        {
            return Array.Empty<byte>();
        }

        if (bytesRead == maxBytes)
        {
            return buffer;
        }

        var trimmed = new byte[bytesRead];
        Array.Copy(buffer, trimmed, bytesRead);
        return trimmed;
    }

    private static bool StartsWith(byte[] buffer, byte[] prefix)
    {
        if (buffer.Length < prefix.Length)
        {
            return false;
        }

        for (var i = 0; i < prefix.Length; i++)
        {
            if (buffer[i] != prefix[i])
            {
                return false;
            }
        }

        return true;
    }

    private static bool ContainsDangerousHtmlPayload(byte[] buffer)
    {
        var sample = System.Text.Encoding.UTF8.GetString(buffer).TrimStart().ToLowerInvariant();
        return sample.StartsWith("<html") ||
               sample.StartsWith("<!doctype html") ||
               sample.StartsWith("<script") ||
               sample.Contains("<script");
    }
}
