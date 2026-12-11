namespace WMMS.Application.Interfaces.External;

/// <summary>
/// Cổng lưu trữ tệp vật lý cục bộ (ảnh sản phẩm &amp; bản vẽ kỹ thuật CAD), thay thế biến static toàn cục
/// và tách biệt thao tác hệ thống tệp khỏi các dịch vụ nghiệp vụ theo Clean Architecture.
/// </summary>
public interface ILocalFileStorageService
{
    /// <summary>
    /// Lưu tệp ảnh sản phẩm đã giải mã từ Excel PO vào thư mục tĩnh <c>wwwroot/uploads/products</c>
    /// và trả về đường dẫn URL công khai (ví dụ: <c>/uploads/products/SKU.png</c>).
    /// </summary>
    Task<string> SaveProductImageAsync(
        string safeSku,
        string extension,
        byte[] content,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Lưu tệp bản vẽ kỹ thuật CAD/PDF của sản phẩm vào thư mục <c>uploads/cad</c>
    /// và trả về đường dẫn URL tương đối (ví dụ: <c>/uploads/cad/{productId}_{guid}.pdf</c>).
    /// </summary>
    Task<string> SaveCadDrawingAsync(
        long productId,
        string extension,
        Stream content,
        CancellationToken cancellationToken = default);
}
