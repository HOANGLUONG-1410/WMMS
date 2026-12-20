using WMMS.Application.Common.Helpers;

namespace WMMS.Application.DTOs.InventoryPr;

// =============================================================================
// DTO phân hệ Tính toán Nhu cầu Nguyên vật liệu (MRP) & Phân bổ Tồn kho Tự động (SC-14)
// Tuân thủ BR-BOM-02 (Hao hụt), BR-INV-01 (Loại trừ tồn đã giữ chỗ),
// BR-INV-02 (Khóa phân bổ mềm), BR-PUR-01 (Gom PR tổng hợp theo ngày) & FIFO theo ETD.
// =============================================================================

/// <summary>
/// Chi tiết nhu cầu và trạng thái giữ chỗ của từng dòng sản phẩm đơn hàng (<c>OrderItem</c>) đối với một mã vật tư.
/// </summary>
public class MrpOrderItemBreakdownDto
{
    public long OrderId { get; set; }
    public string PoNumber { get; set; } = string.Empty;
    public long? SpaceId { get; set; }
    public string SpaceKey { get; set; } = string.Empty;
    public long OrderItemId { get; set; }
    public long ProductId { get; set; }
    public string ProductSku { get; set; } = string.Empty;
    public string ProductName { get; set; } = string.Empty;
    public int OrderedQty { get; set; }
    public decimal ScrapRatePercent { get; set; }
    public decimal NetQtyPerUnit { get; set; }
    public decimal GrossDemandQty { get; set; }
    public decimal ReservedQty { get; set; }
    public decimal IssuedQty { get; set; }
    public decimal UnfulfilledDemandQty { get; set; }
    public DateTime EtdDate { get; set; }
    public string OrderItemStatus { get; set; } = string.Empty;
    public string OrderItemStatusLabel => WmmsStatusLabelHelper.ToOrderItemAndBomLabel(OrderItemStatus);
}

/// <summary>
/// Kết quả phân tích MRP cho một mã nguyên vật liệu trên một Đơn hàng / Order Space hoặc toàn xưởng (SC-14).
/// </summary>
public class MrpMaterialRequirementLineDto
{
    public long MaterialId { get; set; }
    public string MaterialCode { get; set; } = string.Empty;
    public string MaterialName { get; set; } = string.Empty;
    public string MaterialGroup { get; set; } = string.Empty;
    public string MaterialGroupLabel => WmmsStatusLabelHelper.ToMaterialGroupLabel(MaterialGroup);
    public string UnitOfMeasure { get; set; } = string.Empty;
    public string? DimensionSpec { get; set; }
    public bool FscCertified { get; set; }
    public decimal SafetyStockQty { get; set; }

    /// <summary>Tổng định mức tinh chưa tính hao hụt = Sum(NetQtyPerUnit * OrderedQty).</summary>
    public decimal TotalNetBomQty { get; set; }

    /// <summary>Tổng nhu cầu gộp có tính hao hụt = Sum(GrossTotalDemand).</summary>
    public decimal TotalGrossDemandQty { get; set; }

    /// <summary>Tổng tồn kho thực tế tại xưởng (Physical / On-Hand).</summary>
    public decimal PhysicalStockQty { get; set; }

    /// <summary>Lượng tồn kho đã bị khóa/giữ chỗ cho các đơn hàng khác (BR-INV-01: Bắt buộc loại trừ).</summary>
    public decimal AllocatedToOtherOrdersQty { get; set; }

    /// <summary>Lượng tồn kho đã được phân bổ mềm (Reserved + Issued) cho chính đơn hàng đang xét.</summary>
    public decimal AlreadyReservedForTargetQty { get; set; }

    /// <summary>Lượng tồn kho khả dụng tự do hiện tại (Available = max(0, Physical - Allocated)).</summary>
    public decimal AvailableStockQty { get; set; }

    /// <summary>Lượng có thể tự động phân bổ thêm ngay lập tức từ AvailableStockQty.</summary>
    public decimal AllocatableNowQty { get; set; }

    /// <summary>Lượng thiếu hụt ròng (Net Shortage) = max(0, TotalGrossDemandQty - AlreadyReservedForTargetQty - AllocatableNowQty).</summary>
    public decimal NetShortageQty { get; set; }

    /// <summary>Lượng thiếu hụt ròng CHƯA được đưa vào bất kỳ Phiếu PR đang mở (PENDING_APPROVAL/APPROVED/PO_ISSUED) nào.</summary>
    public decimal UncoveredShortageQty { get; set; }

    /// <summary>Số lượng đề xuất đặt mua trên PR tổng hợp (NetShortageQty + bù mức tồn kho an toàn SafetyStockQty nếu thiếu).</summary>
    public decimal SuggestedPrOrderQty { get; set; }

    public bool IsShortage => NetShortageQty > 0m;

    /// <summary>
    /// Mã trạng thái đáp ứng vật tư (phân cấp màu &amp; sắp xếp ở FE):
    /// RESERVED (Đã giữ chỗ - xanh lá) | SUFFICIENT (Đủ tồn kho - xanh dương) | PARTIAL_SHORTAGE (Thiếu ít - cam) | CRITICAL_SHORTAGE (Thiếu hết - đỏ).
    /// </summary>
    public string SupplyStatus { get; set; } = "SUFFICIENT";

    /// <summary>Nhãn tiếng Việt chuẩn hóa để FE hiển thị trực tiếp: Đã giữ chỗ | Đủ tồn kho | Chưa đủ nguyên liệu.</summary>
    public string SupplyStatusLabel { get; set; } = "Đủ tồn kho";

    public List<MrpOrderItemBreakdownDto> ItemBreakdowns { get; set; } = new();
}

/// <summary>
/// Báo cáo tổng hợp kết quả chạy thuật toán MRP (Material Requirements Planning) cho Đơn hàng / Order Space / Toàn nhà máy (SC-14).
/// </summary>
public class MrpAnalysisResultDto
{
    public string Scope { get; set; } = "ORDER"; // ORDER | ORDER_SPACE | ORDER_ITEM | FACTORY_ALL
    public long? OrderId { get; set; }
    public string? PoNumber { get; set; }
    public long? SpaceId { get; set; }
    public string? SpaceKey { get; set; }
    public string? CustomerName { get; set; }
    public DateTime? EtdDate { get; set; }
    public bool IsEtdAtRisk { get; set; }
    public DateTime AnalyzedAt { get; set; } = DateTime.UtcNow;

    public int TotalOrderItemsCount { get; set; }
    public int ReadyOrderItemsCount { get; set; }
    public int WaitingMaterialItemsCount { get; set; }

    public int TotalDistinctMaterialsCount { get; set; }
    public int SufficientMaterialsCount { get; set; }
    public int ShortageMaterialsCount { get; set; }

    /// <summary>READY_TO_PRODUCE (Đủ 100% vật tư) hoặc WAITING_FOR_MATERIAL (Thiếu vật tư cần gom PR).</summary>
    public string OverallReadinessStatus { get; set; } = "WAITING_FOR_MATERIAL";
    public string OverallReadinessStatusLabel => WmmsStatusLabelHelper.ToOverallReadinessLabel(OverallReadinessStatus);

    /// <summary>Đang có Phiếu PR chờ duyệt / đã duyệt / đã phát hành PO bao phủ phần thiếu hụt của đơn hàng này.</summary>
    public bool HasPendingOrApprovedPr { get; set; }

    /// <summary>Cho phép bấm nút "Thực thi Khóa giữ chỗ &amp; Gom PR" (true khi còn vật tư có thể khóa ngay hoặc còn thiếu hụt chưa gửi PR).</summary>
    public bool CanExecuteAllocation { get; set; } = true;

    public List<MrpMaterialRequirementLineDto> MaterialRequirements { get; set; } = new();
}

/// <summary>
/// Tùy chọn thực thi Phân bổ tồn kho tự động (Auto-Allocation Engine - SC-14).
/// </summary>
public class AutoAllocationRequestDto
{
    /// <summary>Tự động gom các vật tư thiếu hụt (NetShortageQty &gt; 0) vào Phiếu Yêu cầu Mua hàng Tổng hợp (Consolidated Daily PR) trong ngày (BR-PUR-01).</summary>
    public bool AutoQueueShortageToDailyPr { get; set; } = true;

    /// <summary>Ghi chú lý do chạy phân bổ tồn kho tự động.</summary>
    public string? Notes { get; set; }
}

/// <summary>
/// Kết quả sau khi thực thi thuật toán Phân bổ tồn kho tự động (SC-14) cho Đơn hàng / Order Space / OrderItem.
/// </summary>
public class AutoAllocationResultDto
{
    public long? OrderId { get; set; }
    public string? PoNumber { get; set; }
    public long? SpaceId { get; set; }
    public string? SpaceKey { get; set; }
    public DateTime ExecutedAt { get; set; } = DateTime.UtcNow;

    /// <summary>READY_TO_PRODUCE (100% đủ vật tư) hoặc WAITING_FOR_MATERIAL (Còn thiếu vật tư).</summary>
    public string OverallReadinessStatus { get; set; } = string.Empty;
    public string OverallReadinessStatusLabel => WmmsStatusLabelHelper.ToOverallReadinessLabel(OverallReadinessStatus);

    public int TotalOrderItemsProcessed { get; set; }
    public int FullyAllocatedItemsCount { get; set; }
    public int WaitingMaterialItemsCount { get; set; }
    public int TotalMaterialAllocationsUpdated { get; set; }

    /// <summary>ID Phiếu PR tổng hợp trong ngày được khởi tạo hoặc cập nhật tự động nếu có thiếu hụt (BR-PUR-01).</summary>
    public long? ConsolidatedPrId { get; set; }
    public string? ConsolidatedPrCode { get; set; }
    public int QueuedShortageMaterialsCount { get; set; }

    public List<MaterialOrderAllocationDto> Allocations { get; set; } = new();
    public List<MrpMaterialRequirementLineDto> RemainingShortages { get; set; } = new();
}

/// <summary>
/// Yêu cầu chạy thuật toán Phân bổ lại tồn kho khả dụng theo độ ưu tiên hạn giao hàng ETD sớm nhất (FIFO by ETD - SC-14 &amp; SC-17).
/// </summary>
public class ReallocateByEtdRequestDto
{
    /// <summary>Danh sách ID vật tư vừa nhập kho cần phân bổ (để trống = quét toàn bộ vật tư có AvailableQty &gt; 0).</summary>
    public List<long>? MaterialIds { get; set; }

    /// <summary>Mã chứng từ tham chiếu (VD: GRN-2026-1104-001).</summary>
    public string? ReferenceCode { get; set; }
}

/// <summary>
/// Kết quả chạy thuật toán Phân bổ lại tồn kho theo thứ tự ưu tiên ETD sớm nhất (FIFO by ETD).
/// </summary>
public class ReallocateByEtdResultDto
{
    public DateTime ExecutedAt { get; set; } = DateTime.UtcNow;
    public string? ReferenceCode { get; set; }
    public int MaterialsReallocatedCount { get; set; }
    public int AllocationsIncreasedCount { get; set; }
    public int OrderItemsUnlockedToReadyCount { get; set; }
    public List<long> UnlockedOrderItemIds { get; set; } = new();
    public List<MaterialOrderAllocationDto> UpdatedAllocations { get; set; } = new();
}

/// <summary>
/// Yêu cầu giải phóng (Release) lượng vật tư đang giữ chỗ của một đơn hàng về lại tồn kho khả dụng (Available Stock).
/// </summary>
public class ReleaseOrderAllocationsRequestDto
{
    public string Reason { get; set; } = "Giải phóng vật tư giữ chỗ theo yêu cầu điều độ kế hoạch.";
}

/// <summary>
/// Yêu cầu xác nhận xuất kho cấp phát vật tư cho một đơn hàng (Goods Issue to Shopfloor).
/// Chuyển trạng thái phân bổ từ RESERVED sang ISSUED_TO_SHOP, trừ tồn kho vật lý và ghi sổ kho OUT_ISSUE.
/// </summary>
public class IssueOrderAllocationsRequestDto
{
    /// <summary>Ghi chú hoặc lý do xuất kho bàn giao xuống xưởng.</summary>
    public string? Reason { get; set; }
}

/// <summary>
/// Kết quả sau khi xác nhận xuất kho cấp phát vật tư cho một đơn hàng.
/// </summary>
public class IssueOrderAllocationsResultDto
{
    public long OrderId { get; set; }
    public string PoNumber { get; set; } = string.Empty;
    public DateTime IssuedAt { get; set; } = DateTime.UtcNow;
    public int IssuedAllocationsCount { get; set; }
    public decimal TotalQuantityIssued { get; set; }
    public string Message { get; set; } = string.Empty;
    public List<MaterialOrderAllocationDto> Allocations { get; set; } = new();
}

/// <summary>
/// DTO Yêu cầu Cấp bù Nguyên vật liệu do Phế phẩm KCS (SC-14b, BR-002, BR-PUR-01).
/// Nhận vào OrderItemId và ScrappedQty (số lượng sản phẩm hỏng hủy không thể sửa chữa).
/// </summary>
public class ScrapReplenishmentRequestDto
{
    /// <summary>Mã định danh dòng sản phẩm đơn hàng cần bù phế phẩm.</summary>
    public long OrderItemId { get; set; }

    /// <summary>Số lượng sản phẩm bị hỏng hủy cần sản xuất bù (VD: 50 SP).</summary>
    public int ScrappedQty { get; set; }

    /// <summary>Lý do yêu cầu cấp bù phế phẩm.</summary>
    public string? Reason { get; set; }

    /// <summary>Tự động tạo hoặc gom phần thiếu hụt kho vào Phiếu PR tổng hợp trong ngày (mặc định: true).</summary>
    public bool AutoCreatePrIfShortage { get; set; } = true;
}

/// <summary>
/// DTO Kết quả thực hiện Cấp bù Nguyên vật liệu do Phế phẩm KCS.
/// </summary>
public class ScrapReplenishmentResultDto
{
    public long OrderItemId { get; set; }
    public string PoNumber { get; set; } = string.Empty;
    public string ProductSku { get; set; } = string.Empty;
    public string ProductName { get; set; } = string.Empty;
    public int ScrappedQty { get; set; }
    /// <summary>Tỷ lệ hao hụt định mức BOM ban đầu (%).</summary>
    public decimal ScrapRatePercent { get; set; }
    public bool IsFullyCoveredByStock { get; set; }
    /// <summary>True nếu toàn bộ lượng sản phẩm hỏng được bù đủ từ định mức hao hụt ban đầu của BOM (không cần lấy thêm tồn kho / mua thêm).</summary>
    public bool IsCoveredByInitialScrapAllowance { get; set; }
    /// <summary>Tổng lượng nguyên liệu được bù từ định mức hao hụt đã tính ban đầu của BOM.</summary>
    public decimal TotalCoveredByInitialScrap { get; set; }
    public long? CreatedPurchaseRequestId { get; set; }
    public string? PurchaseRequestCode { get; set; }
    public decimal TotalAllocatedFromStock { get; set; }
    public decimal TotalShortageQty { get; set; }
    public string Message { get; set; } = string.Empty;
    public List<ScrapMaterialAllocationDetailDto> Allocations { get; set; } = new();
}

/// <summary>
/// DTO Chi tiết phân bổ / thiếu hụt từng loại vật tư trong đợt cấp bù phế phẩm.
/// </summary>
public class ScrapMaterialAllocationDetailDto
{
    public long MaterialId { get; set; }
    public string MaterialCode { get; set; } = string.Empty;
    public string MaterialName { get; set; } = string.Empty;
    public string MaterialGroup { get; set; } = string.Empty;
    public string MaterialGroupLabel => WmmsStatusLabelHelper.ToMaterialGroupLabel(MaterialGroup);
    public string UnitOfMeasure { get; set; } = string.Empty;
    /// <summary>Định mức tịnh cho 1 sản phẩm (NetQtyPerUnit).</summary>
    public decimal NetQtyPerUnit { get; set; }
    /// <summary>Định mức tịnh ban đầu cho cả đơn (OrderedQty × NetQtyPerUnit).</summary>
    public decimal InitialBaseNetQty { get; set; }
    /// <summary>Định mức gộp ban đầu đã tính kèm % hao hụt BOM.</summary>
    public decimal InitialBaseGrossQty { get; set; }
    /// <summary>Tổng phần nguyên liệu hao hụt dự phòng ban đầu (InitialBaseGross - InitialBaseNet).</summary>
    public decimal InitialTotalScrapAllowanceQty { get; set; }
    /// <summary>Nhu cầu nguyên liệu tịnh cho số SP lỗi trước khi cộng/trừ hao hụt (ScrappedQty × NetQtyPerUnit).</summary>
    public decimal RemakeNetQty { get; set; }
    public decimal GrossRequiredQty { get; set; }
    /// <summary>Định mức hao hụt ban đầu còn dư của BOM (BaseGross - BaseNet - phần đã dùng ở các lô bù trước).</summary>
    public decimal InitialScrapAllowanceQty { get; set; }
    /// <summary>Lượng nguyên liệu được bù trực tiếp từ định mức hao hụt ban đầu của BOM.</summary>
    public decimal CoveredByInitialScrapQty { get; set; }
    /// <summary>Lượng nguyên liệu cần thêm sau khi trừ hao hụt ban đầu (trước khi làm tròn lên theo ĐVT rời rạc).</summary>
    public decimal NetAdditionalBeforeRoundingQty { get; set; }
    /// <summary>Lượng nguyên liệu cần cấp thêm từ kho / nhập mua sau khi trừ định mức hao hụt ban đầu (đã làm tròn theo ĐVT).</summary>
    public decimal NetAdditionalRequiredQty { get; set; }
    /// <summary>Tồn kho khả dụng hiện tại của vật tư.</summary>
    public decimal AvailableStockQty { get; set; }
    public decimal AllocatedFromStockQty { get; set; }
    public decimal ShortageQty { get; set; }
    /// <summary>Diễn giải công thức đối chiếu chi tiết từng bước giữa định mức ban đầu, % hao hụt và nhu cầu cấp bù.</summary>
    public string FormulaBreakdown { get; set; } = string.Empty;
    public string AllocationStatus { get; set; } = string.Empty;
    public string AllocationStatusLabel => WmmsStatusLabelHelper.ToAllocationStatusLabel(AllocationStatus);
}

/// <summary>
/// DTO Xem trước &amp; Tính toán Nhu cầu Nguyên vật liệu cấp bù phế phẩm (Scrap Replenishment Preview).
/// Dành cho Tổ trưởng / Quản đốc (Leader) và Kế hoạch (Planner) đối soát tồn kho trước khi gửi yêu cầu cấp bù.
/// </summary>
public class ScrapReplenishmentPreviewDto
{
    public long OrderItemId { get; set; }
    public string PoNumber { get; set; } = string.Empty;
    public string ProductSku { get; set; } = string.Empty;
    public string ProductName { get; set; } = string.Empty;
    public int OrderedQty { get; set; }
    /// <summary>Tỷ lệ hao hụt định mức BOM ban đầu (%).</summary>
    public decimal ScrapRatePercent { get; set; }
    /// <summary>Tổng sản lượng đã phát hành lô sản xuất bù ở các đợt trước.</summary>
    public int PreviousReplenishedQty { get; set; }
    public int ActiveBatchQty { get; set; }
    public int ScrappedQty { get; set; }
    public bool HasReplenishLotIssued { get; set; }
    public List<string> ReplenishLotBatchCodes { get; set; } = new();
    public bool IsFullyCoveredByStock { get; set; }
    /// <summary>True nếu toàn bộ lượng sản phẩm hỏng được bù đủ từ định mức hao hụt ban đầu của BOM.</summary>
    public bool IsCoveredByInitialScrapAllowance { get; set; }
    /// <summary>Tổng lượng nguyên liệu được bù từ định mức hao hụt đã tính ban đầu của BOM.</summary>
    public decimal TotalCoveredByInitialScrap { get; set; }
    public decimal TotalAllocatedFromStock { get; set; }
    public decimal TotalShortageQty { get; set; }
    public string Recommendation { get; set; } = string.Empty;
    public List<ScrapMaterialAllocationDetailDto> MaterialRequirements { get; set; } = new();
}

/// <summary>
/// DTO Tổng hợp thông tin Yêu cầu Cấp bù Phế phẩm trên toàn nhà máy (UC-75, SC-14b).
/// Phục vụ Bảng điều khiển Giám đốc/Chủ xưởng (Executive Dashboard) để theo dõi và phê duyệt.
/// </summary>
public class ScrapReplenishmentSummaryDto
{
    public long OrderItemId { get; set; }
    public long OrderId { get; set; }
    public string PoNumber { get; set; } = string.Empty;
    public string CustomerName { get; set; } = string.Empty;
    public string ProductSku { get; set; } = string.Empty;
    public string ProductName { get; set; } = string.Empty;
    public int OrderedQty { get; set; }
    /// <summary>Tỷ lệ hao hụt định mức BOM ban đầu (%).</summary>
    public decimal ScrapRatePercent { get; set; }
    /// <summary>Tổng sản lượng đã phát hành lô sản xuất bù ở các đợt trước.</summary>
    public int PreviousReplenishedQty { get; set; }
    public int ActiveBatchQty { get; set; }
    public int TotalScrappedQty { get; set; }
    public int IssuedReplenishLotQty { get; set; }
    public int MissingQty { get; set; }
    public string Status { get; set; } = string.Empty;
    public string StatusLabel { get; set; } = string.Empty;
    public bool IsStockSufficient { get; set; }
    public long? PurchaseRequestId { get; set; }
    public string? PurchaseRequestCode { get; set; }
    public string? PurchaseRequestStatus { get; set; }
    public DateTime? EtdDate { get; set; }
}

/// <summary>
/// DTO Yêu cầu Phê duyệt Cấp bù Phế phẩm từ Chủ xưởng (UC-75).
/// </summary>
public class ApproveScrapReplenishmentRequestDto
{
    /// <summary>Số lượng sản phẩm phế phẩm được Chủ xưởng phê duyệt cấp bù trong đợt này (tùy chọn; mặc định theo sản lượng thiếu thực tế).</summary>
    public int? ScrappedQty { get; set; }

    /// <summary>Ghi chú hoặc phê duyệt từ Chủ xưởng.</summary>
    public string? ApprovalNote { get; set; }

    /// <summary>Tự động tạo hoặc gom phần thiếu hụt kho vào Phiếu PR tổng hợp trong ngày (mặc định: true).</summary>
    public bool AutoCreatePrIfShortage { get; set; } = true;
}

/// <summary>
/// DTO Lịch sử một đợt phê duyệt cấp bù phế phẩm đã được Chủ xưởng xác nhận (UC-75, GBR-05).
/// Lưu cứng bảng đối chiếu vật tư tại thời điểm duyệt (snapshot) để Chủ xưởng xem lại chính xác bất kỳ lúc nào.
/// </summary>
public class ScrapReplenishmentHistoryItemDto
{
    /// <summary>Số thứ tự đợt sản xuất bù (1, 2, 3...).</summary>
    public int RoundNumber { get; set; }

    /// <summary>Mã lô sản xuất bù gắn với đợt duyệt (nếu đã phát hành).</summary>
    public string BatchCode { get; set; } = string.Empty;

    /// <summary>Số lượng sản phẩm cấp bù của đợt này.</summary>
    public int ScrappedQty { get; set; }

    /// <summary>Tỷ lệ hao hụt định mức BOM ban đầu (%).</summary>
    public decimal ScrapRatePercent { get; set; }

    /// <summary>Thời điểm Chủ xưởng phê duyệt (UTC).</summary>
    public DateTime ApprovedAt { get; set; }

    /// <summary>Ghi chú phê duyệt của Chủ xưởng.</summary>
    public string? ApprovalNote { get; set; }

    /// <summary>True nếu đợt duyệt này đủ vật tư từ kho/hao hụt (không phải lập PR).</summary>
    public bool IsFullyCoveredByStock { get; set; }

    /// <summary>True nếu toàn bộ đợt này được bù từ định mức hao hụt BOM ban đầu.</summary>
    public bool IsCoveredByInitialScrapAllowance { get; set; }

    /// <summary>Tổng lượng nguyên liệu được bù từ quỹ hao hụt ban đầu.</summary>
    public decimal TotalCoveredByInitialScrap { get; set; }

    /// <summary>Tổng lượng nguyên liệu đã khóa giữ chỗ lấy từ kho.</summary>
    public decimal TotalAllocatedFromStock { get; set; }

    /// <summary>Tổng lượng nguyên liệu thiếu cần lập PR mua thêm.</summary>
    public decimal TotalShortageQty { get; set; }

    /// <summary>ID Phiếu yêu cầu mua hàng (PR) được tạo/gom cho đợt này (nếu có).</summary>
    public long? CreatedPurchaseRequestId { get; set; }

    /// <summary>Mã Phiếu yêu cầu mua hàng (PR) được tạo/gom cho đợt này (nếu có).</summary>
    public string? PurchaseRequestCode { get; set; }

    /// <summary>True nếu đợt duyệt có lưu sẵn bảng đối chiếu snapshot cố định tại thời điểm duyệt.</summary>
    public bool HasSavedSnapshot { get; set; }

    /// <summary>Chi tiết bảng đối chiếu vật tư đã lưu tại thời điểm Chủ xưởng phê duyệt.</summary>
    public List<ScrapMaterialAllocationDetailDto> Allocations { get; set; } = new();
}

