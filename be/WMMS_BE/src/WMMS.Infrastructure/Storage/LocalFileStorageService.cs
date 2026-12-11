using WMMS.Application.Interfaces.External;

namespace WMMS.Infrastructure.Storage;

/// <summary>
/// Tùy chọn cấu hình đường dẫn thư mục gốc cho dịch vụ lưu trữ tệp cục bộ (tiêm qua DI từ tầng API).
/// </summary>
public sealed class LocalFileStorageOptions
{
    /// <summary>Đường dẫn thư mục tĩnh <c>wwwroot</c>.</summary>
    public string WebRootPath { get; set; } = Path.Combine(Directory.GetCurrentDirectory(), "wwwroot");

    /// <summary>Đường dẫn thư mục gốc ứng dụng (<c>ContentRootPath</c>).</summary>
    public string ContentRootPath { get; set; } = Directory.GetCurrentDirectory();
}

/// <summary>
/// Triển khai lưu trữ tệp cục bộ cho ảnh sản phẩm và bản vẽ kỹ thuật CAD (SC-05, UC-25, UC-33).
/// </summary>
public class LocalFileStorageService : ILocalFileStorageService
{
    private readonly LocalFileStorageOptions _options;

    /// <summary>Khởi tạo dịch vụ lưu trữ tệp cục bộ với cấu hình thư mục gốc.</summary>
    public LocalFileStorageService(LocalFileStorageOptions? options = null)
    {
        _options = options ?? new LocalFileStorageOptions();
    }

    /// <inheritdoc />
    public async Task<string> SaveProductImageAsync(
        string safeSku,
        string extension,
        byte[] content,
        CancellationToken cancellationToken = default)
    {
        var webRoot = string.IsNullOrWhiteSpace(_options.WebRootPath)
            ? Path.Combine(Directory.GetCurrentDirectory(), "wwwroot")
            : _options.WebRootPath;

        var uploadDir = Path.Combine(webRoot, "uploads", "products");
        Directory.CreateDirectory(uploadDir);

        var fileName = $"{safeSku}{extension}";
        var fullPath = Path.Combine(uploadDir, fileName);
        await File.WriteAllBytesAsync(fullPath, content, cancellationToken);

        return $"/uploads/products/{fileName}";
    }

    /// <inheritdoc />
    public async Task<string> SaveCadDrawingAsync(
        long productId,
        string extension,
        Stream content,
        CancellationToken cancellationToken = default)
    {
        var contentRoot = string.IsNullOrWhiteSpace(_options.ContentRootPath)
            ? Directory.GetCurrentDirectory()
            : _options.ContentRootPath;

        var folder = Path.Combine(contentRoot, "uploads", "cad");
        Directory.CreateDirectory(folder);

        var saved = $"{productId}_{Guid.NewGuid():N}{extension}";
        var fullPath = Path.Combine(folder, saved);
        await using (var fs = new FileStream(fullPath, FileMode.Create, FileAccess.Write))
        {
            await content.CopyToAsync(fs, cancellationToken);
        }

        return $"/uploads/cad/{saved}";
    }
}
