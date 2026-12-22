using WMMS.Application.DTOs.BomRouting;
using WMMS.Application.DTOs.ProductionQc;

namespace WMMS.Application.Interfaces.Services;

/// <summary>
/// Giao diện Dịch vụ Bóc tách Định mức Nguyên vật liệu (BOM) &amp; Quy trình Sản xuất Động (Dynamic Routing) (Phân hệ 5 - QT-02, SC-10, SC-11, UC-36..UC-41, SC-18).
/// </summary>
public interface IBomRoutingService
{
    Task<BomDto?> GetBomByIdAsync(long bomId);
    Task<BomDto?> GetBomByOrderItemIdAsync(long orderItemId);
    Task<InheritedBomDto> CheckExistingProductBomAsync(long productId);
    Task<List<VisualCatalogProductDto>> GetVisualCatalogAsync(string? category = null, bool onlyWithBom = false);
    Task<List<RoutingStageDto>> GetDefaultRoutingAsync(long productId);
    Task<RoutingDto?> GetProductRoutingAsync(long productId, long? orderItemId = null);
    Task<RoutingDto> SaveDynamicRoutingAsync(long productId, RoutingConfigDto request, long currentUserId, long? orderItemId = null);
    List<StandardWorkstationDto> GetStandardWorkstations();
    List<StandardQualityGateDto> GetStandardQualityGates();
    Task<CalculateDemandResponseDto> CalculateGrossDemandAsync(CalculateDemandRequestDto request);
    Task<BomDto> CreateBomAsync(CreateBomRequestDto request, long currentUserId);
    Task<BomDto> UpdateBomAsync(long bomId, UpdateBomRequestDto request, long currentUserId);
    Task<BomDto> ApproveBomAsync(long bomId, long currentUserId);
    /// <summary>
    /// Phân tích file Excel BOM lên vùng đệm Staging Grid, hỗ trợ ánh xạ cột động và tự khớp Sheet theo SKU sản phẩm (SC-11, BR-011).
    /// </summary>
    Task<BomStagingPreviewDto> PreviewBomExcelStagingAsync(
        Stream fileStream,
        string fileName,
        long orderItemId,
        long productId,
        BomExcelColumnMappingDto? columnMapping = null,
        string? targetProductSku = null);
    Task<BomDto> ConfirmBomStagingAsync(ConfirmBomStagingRequestDto request, long currentUserId);
    /// <summary>
    /// Ghi nhận sự kiện thay đổi BOM trực tiếp vào bảng <c>audit_logs</c> (GBR-05) phục vụ hiển thị tại màn Lịch sử thay đổi đơn hàng.
    /// </summary>
    Task RecordBomChangeEventAsync(RecordBomChangeEventRequestDto request, long currentUserId);
}
