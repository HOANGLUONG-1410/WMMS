using WMMS.Application.DTOs.BomRouting;

namespace WMMS.Application.Interfaces.External;

/// <summary>
/// Giao diện xử lý đọc và phân tích dữ liệu định mức kỹ thuật (BOM) từ tệp Excel (.xlsx, .xls).
/// Hỗ trợ nạp dữ liệu tạm thời (Staging Grid) với cơ chế ánh xạ cột động (Dynamic Mapping) theo thói quen người dùng (SC-11, BR-011).
/// </summary>
public interface IExcelBomParser
{
    /// <summary>
    /// Đọc luồng dữ liệu Excel và chuyển đổi thành danh sách dòng xem trước BOM (Staging Preview).
    /// Hỗ trợ chọn Sheet, tự khớp Sheet theo mã SKU sản phẩm và tùy biến ánh xạ cột động.
    /// </summary>
    /// <param name="fileStream">Luồng dữ liệu tệp Excel tải lên.</param>
    /// <param name="fileName">Tên tệp Excel gốc.</param>
    /// <param name="columnMapping">Cấu hình ánh xạ cột động do người dùng chỉ định (tùy chọn; null để tự nhận diện).</param>
    /// <param name="targetProductSku">Mã SKU sản phẩm đang lập BOM để tự động khớp đúng Sheet tương ứng trong file nhiều sản phẩm.</param>
    /// <returns>Đối tượng xem trước định mức BOM kèm siêu dữ liệu cấu trúc file và trạng thái hợp lệ từng dòng.</returns>
    Task<BomStagingPreviewDto> ParseBomExcelAsync(
        Stream fileStream,
        string fileName,
        BomExcelColumnMappingDto? columnMapping = null,
        string? targetProductSku = null);
}
