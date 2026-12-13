using WMMS.Application.DTOs.BomRouting;
using WMMS.Domain.Entities.CatalogBom;
using WMMS.Domain.Enums;

namespace WMMS.Application.Mappers;

/// <summary>
/// Bộ ánh xạ tĩnh kiểu mạnh (Compile-time Type-Safe Mapper) cho phân hệ Định mức BOM &amp; Quy trình Sản xuất Động (SC-10, SC-11, QT-02, QT-03).
/// Thay thế hoàn toàn thư viện phản chiếu AutoMapper để loại bỏ triệt để lỗ hổng CVE mức High và kiểm tra kiểu ngay lúc biên dịch.
/// </summary>
public static class BomMappingProfile
{
    /// <summary>Ánh xạ thực thể <see cref="BomHeader"/> sang <see cref="BomDto"/> kèm chi tiết định mức và tồn kho (QT-03).</summary>
    public static BomDto ToBomDto(BomHeader src) => new()
    {
        BomId = src.BomId,
        OrderItemId = src.OrderItemId,
        ProductId = src.ProductId,
        ProductSku = src.Product?.ProductSku ?? string.Empty,
        ProductName = src.Product?.ProductName ?? string.Empty,
        CategoryName = src.Product?.CategoryName ?? string.Empty,
        DimensionsCm = src.Product?.DimensionsCm ?? string.Empty,
        OrderedQty = src.OrderItem?.OrderedQty ?? 0,
        ScrapRatePercent = src.ScrapRatePercent,
        BomStatus = src.BomStatus,
        CreatedBy = src.CreatedBy,
        CreatorName = src.Creator?.FullName,
        CreatedAt = src.CreatedAt,
        UpdatedAt = src.UpdatedAt,
        BomDetails = ToBomDetailDtos(src.BomDetails)
    };

    /// <summary>Ánh xạ dòng vật tư <see cref="BomDetail"/> sang <see cref="BomDetailDto"/>.</summary>
    public static BomDetailDto ToBomDetailDto(BomDetail src) => new()
    {
        BomDetailId = src.BomDetailId,
        BomId = src.BomId,
        MaterialId = src.MaterialId,
        MaterialCode = src.Material?.MaterialCode ?? string.Empty,
        MaterialName = src.Material?.MaterialName ?? string.Empty,
        MaterialGroup = src.Material != null ? src.Material.MaterialGroup.ToString() : string.Empty,
        UnitOfMeasure = src.Material?.UnitOfMeasure ?? string.Empty,
        DimensionSpec = src.Material?.DimensionSpec,
        FscCertified = src.Material?.FscCertified ?? false,
        NetQtyPerUnit = src.NetQtyPerUnit,
        GrossTotalDemand = src.GrossTotalDemand,
        PhysicalStock = src.Material?.MaterialStock?.PhysicalQty ?? 0m,
        AllocatedStock = src.Material?.MaterialStock?.AllocatedQty ?? 0m,
        AvailableStock = src.Material?.MaterialStock?.AvailableQty ?? 0m,
        Notes = src.Notes
    };

    /// <summary>Ánh xạ danh sách <see cref="BomDetail"/> sang danh sách <see cref="BomDetailDto"/>.</summary>
    public static List<BomDetailDto> ToBomDetailDtos(IEnumerable<BomDetail>? items) =>
        items?.Select(ToBomDetailDto).ToList() ?? new List<BomDetailDto>();

    /// <summary>Ánh xạ công đoạn <see cref="RoutingStage"/> sang <see cref="RoutingStageDto"/>.</summary>
    public static RoutingStageDto ToRoutingStageDto(RoutingStage src) => new()
    {
        StageId = src.StageId,
        StageSequence = src.StageSequence,
        StageName = src.StageName,
        IsHoldPoint = src.IsHoldPoint
    };

    /// <summary>Ánh xạ danh sách công đoạn <see cref="RoutingStage"/> sang danh sách <see cref="RoutingStageDto"/>.</summary>
    public static List<RoutingStageDto> ToRoutingStageDtos(IEnumerable<RoutingStage>? stages) =>
        stages?.Select(ToRoutingStageDto).ToList() ?? new List<RoutingStageDto>();

    /// <summary>Ánh xạ mẫu quy trình <see cref="RoutingTemplate"/> sang <see cref="RoutingDto"/>.</summary>
    public static RoutingDto ToRoutingDto(RoutingTemplate src) => new()
    {
        RoutingId = src.RoutingId,
        ProductId = src.ProductId,
        ProductSku = src.Product?.ProductSku ?? string.Empty,
        ProductName = src.Product?.ProductName ?? string.Empty,
        VersionCode = src.VersionCode,
        IsActive = src.IsActive,
        Stages = ToRoutingStageDtos(src.RoutingStages)
    };

    /// <summary>Ánh xạ sản phẩm <see cref="Product"/> sang mục danh mục kế thừa BOM trực quan <see cref="VisualCatalogProductDto"/> (QT-02).</summary>
    public static VisualCatalogProductDto ToVisualCatalogProductDto(Product src)
    {
        var activeRouting = src.RoutingTemplates?.FirstOrDefault(r => r.IsActive);
        return new VisualCatalogProductDto
        {
            ProductId = src.ProductId,
            ProductSku = src.ProductSku,
            ProductName = src.ProductName,
            CategoryName = src.CategoryName,
            DimensionsCm = src.DimensionsCm,
            WoodSpecies = src.WoodSpecies,
            FinishColor = src.FinishColor,
            ImageUrl = src.ImageUrl,
            CadDrawingUrl = src.CadDrawingUrl,
            HasActiveBom = src.BomHeaders != null && src.BomHeaders.Any(b =>
                b.BomStatus == BomStatusEnum.READY_FOR_PRODUCTION ||
                b.BomStatus == BomStatusEnum.DRAFT),
            DefaultRoutingStages = activeRouting != null
                ? ToRoutingStageDtos(activeRouting.RoutingStages)
                : new List<RoutingStageDto>()
        };
    }

    /// <summary>Ánh xạ danh sách <see cref="Product"/> sang danh sách <see cref="VisualCatalogProductDto"/>.</summary>
    public static List<VisualCatalogProductDto> ToVisualCatalogProductDtos(IEnumerable<Product>? products) =>
        products?.Select(ToVisualCatalogProductDto).ToList() ?? new List<VisualCatalogProductDto>();
}
