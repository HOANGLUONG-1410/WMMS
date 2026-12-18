using WMMS.Domain.Entities.CatalogBom;

namespace WMMS.Application.Interfaces.Repositories;

/// <summary>
/// Kho lưu trữ dữ liệu Quy trình công nghệ sản xuất xưởng gỗ (<see cref="RoutingTemplate"/>).
/// Quản lý chuỗi công đoạn qua các trạm máy (Workstation) và cổng kiểm tra chất lượng (Quality Gate).
/// </summary>
public interface IRoutingRepository
{
    /// <summary>
    /// Lấy quy trình công nghệ đang kích hoạt cho một sản phẩm.
    /// </summary>
    Task<RoutingTemplate?> GetActiveRoutingByProductIdAsync(long productId);

    /// <summary>
    /// Lấy danh sách quy trình công nghệ mẫu theo phân loại sản phẩm gỗ.
    /// </summary>
    Task<List<RoutingTemplate>> GetTemplatesByCategoryAsync(string categoryName);

    /// <summary>
    /// Lưu cấu hình quy trình sản xuất tùy biến (Dynamic Routing) cho một sản phẩm (BR-007, UC-37).
    /// </summary>
    Task<RoutingTemplate> SaveCustomRoutingAsync(long productId, IEnumerable<RoutingStage> stages);

    /// <summary>
    /// Kiểm tra xem sản phẩm đã đi vào sản xuất hay chưa (có dòng đơn hàng ở trạng thái <c>IN_PROD</c>/<c>DONE</c>
    /// hoặc đã phát hành ít nhất một thẻ lô sản xuất <c>ProductionBatch</c>).
    /// Dùng để khóa chỉnh sửa quy trình sản xuất trên màn danh mục chung.
    /// </summary>
    Task<bool> IsProductInProductionAsync(long productId);

    /// <summary>
    /// Kiểm tra xem quy trình sản xuất của một dòng đơn hàng cụ thể (<paramref name="orderItemId"/>) đã bị khóa chưa.
    /// Khóa sau khi BOM của dòng hàng đó đã được phê duyệt (<c>READY_FOR_PRODUCTION</c>, <c>APPROVED</c>, <c>WAITING_FOR_MATERIALS</c>)
    /// hoặc dòng hàng đã đi vào sản xuất (<c>IN_PROD</c>, <c>DONE</c>, đã phát hành lô sản xuất).
    /// Khi dòng hàng chưa tạo BOM hoặc BOM đang ở trạng thái Bản nháp (<c>DRAFT</c>), trả về <c>false</c> để cho phép chỉnh sửa.
    /// </summary>
    Task<bool> IsOrderItemRoutingLockedAsync(long orderItemId);
}
