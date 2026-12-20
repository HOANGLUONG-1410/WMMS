using WMMS.Application.DTOs.ProductionTracking;
using WMMS.Application.Interfaces.External;
using WMMS.Application.Interfaces.Repositories;
using WMMS.Application.Interfaces.Services;
using WMMS.Domain.Constants;
using WMMS.Domain.Entities.ProductionQc;
using WMMS.Domain.Entities.Orders;
using WMMS.Domain.Enums;
using WMMS.Domain.Exceptions;

namespace WMMS.Application.Services.ProductionTracking;

/// <summary>
/// [BE-Iter 3] Dịch vụ Dashboard Điều hành Sản xuất, Báo cáo Phân tích Lỗi Chất lượng (Defect Analytics by Station / Wood Type),
/// Thống kê Tần suất Phá khóa Ngoại lệ Overdriver &amp; Điều phối Xuất Báo cáo Excel (SC-26, QT-06, KBN01, KBN02, BR-002).
/// <para>
/// - Chức năng &amp; Móc nối dữ liệu liên phân hệ:
///   + <see cref="GetDefectAnalyticsReportAsync"/>: Truy vấn đồ thị <c>defect_logs -&gt; qc_inspections -&gt; batch_routing_steps -&gt; production_batches -&gt; order_items -&gt; products / boms</c> qua <c>IQcInspectionRepository</c>;
///     nhóm lỗi theo Trạm gia công (<c>DefectsByStation</c>), Loại gỗ (<c>DefectsByWoodType</c> có cơ chế fallback từ <c>Product.WoodSpecies</c> sang vật tư <c>LUMBER</c> trong BOM) và Danh mục lỗi (<c>DefectsByCode</c>).
///   + <see cref="GetOverdriveAnalyticsReportAsync"/>: Truy vấn bảng <c>overdrive_logs</c> (được ghi từ <c>HoldPointService.ApproveOverrideAsync</c> / <c>ProductionOrderService.ApproveOverdriveAsync</c> ở SC-20) kết hợp tổng số lô từ <c>IProductionBatchRepository</c> để tính tỷ lệ lô phải phá khóa Overdriver, thống kê theo Người duyệt (<c>ByApprover</c>), Người yêu cầu (<c>ByRequester</c>) và Trạm dừng (<c>ByHoldPointStage</c>).
///   + Cụm 4 hàm <c>Export*ExcelAsync</c>: Chuẩn hóa bộ lọc (<c>QualityAnalyticsFilterValidator</c>, chuẩn hóa <c>ToDate</c> tới cuối ngày <c>23:59:59.9999999</c>) rồi truyền dữ liệu đã tổng hợp sang <see cref="IProductionReportExcelExporter"/> (<c>ProductionReportExcelExporter</c>) để sinh tệp <c>.xlsx</c>.
/// </para>
/// </summary>
public class ProductionDashboardService : IProductionDashboardService
{
    private const int DefaultEtdWarningDays = 5;
    private readonly IUnitOfWork _unitOfWork;
    private readonly IProductionReportExcelExporter _excelExporter;

    public ProductionDashboardService(
        IUnitOfWork unitOfWork,
        IProductionReportExcelExporter? excelExporter = null)
    {
        _unitOfWork = unitOfWork;
        _excelExporter = excelExporter!;
    }

    /// <inheritdoc />
    public async Task<ProductionOverviewDashboardDto> GetProductionOverviewDashboardAsync(
        CancellationToken cancellationToken = default)
    {
        var orders = await _unitOfWork.OrderItems.GetAllOrdersWithProgressGraphAsync(cancellationToken);
        var allBatches = await _unitOfWork.ProductionBatches.GetAllActiveBatchesAsync(null, cancellationToken);
        var warningDays = await GetEtdWarningDaysAsync();

        var orderProgressList = orders
            .Select(o => OrderProgressService.BuildOrderProgressDto(o, warningDays))
            .OrderBy(o => o.EtdDate)
            .ThenBy(o => o.OrderId)
            .ToList();

        var totalCompletedOrders = orderProgressList.Count(o => o.OrderStatus == OrderStatusEnum.COMPLETED.ToString());
        var totalInProductionOrders = orderProgressList.Count(o => o.OrderStatus == OrderStatusEnum.IN_PRODUCTION.ToString());
        var totalActiveOrders = orderProgressList.Count(o => o.OrderStatus != OrderStatusEnum.COMPLETED.ToString());
        var overdueOrdersCount = orderProgressList.Count(o => o.EtdRiskLevel == "OVERDUE");
        var warningOrdersCount = orderProgressList.Count(o => o.EtdRiskLevel == "WARNING");

        var totalBatches = allBatches.Count;
        var doneBatchesCount = allBatches.Count(b => b.BatchStatus == BatchStatusEnum.DONE);
        var blockedBatchesCount = allBatches.Count(b => b.BatchStatus == BatchStatusEnum.HOLD_POINT_BLOCKED);
        var activeBatchesCount = allBatches.Count(b => b.BatchStatus != BatchStatusEnum.DONE);
        var reworkAndReplenishCount = allBatches.Count(b =>
            b.BatchType == BatchTypeEnum.REWORK_SUB_CARD ||
            b.BatchType == BatchTypeEnum.REPLENISH_LOT);

        // Tính tỷ lệ thu hồi đạt chuẩn (Yield Rate) và tỷ lệ lỗi (Defect Rate) trên các thẻ chính (MAIN_CARD)
        var mainBatches = allBatches.Where(b => b.BatchType == BatchTypeEnum.MAIN_CARD).ToList();
        var totalInitialMainUnits = mainBatches.Sum(GetInitialBatchQty);
        var totalDefectsRecorded = allBatches
            .SelectMany(b => b.BatchRoutingSteps)
            .Sum(s => s.QcInspections.Count > 0 ? s.QcInspections.Sum(q => q.FailQty) : s.DefectQty);

        decimal overallDefectRate = 0m;
        decimal overallYieldRate = 100m;

        if (totalInitialMainUnits > 0)
        {
            overallDefectRate = Math.Min(100m, Math.Round((decimal)totalDefectsRecorded * 100m / totalInitialMainUnits, 2));
            overallYieldRate = Math.Max(0m, Math.Round(100m - overallDefectRate, 2));
        }
        else if (allBatches.Count == 0)
        {
            overallYieldRate = 0m;
            overallDefectRate = 0m;
        }

        // Thống kê mật độ WIP theo từng trạm công đoạn
        var wipByStage = allBatches
            .Where(b => b.BatchStatus != BatchStatusEnum.DONE)
            .GroupBy(GetCurrentStageLabel)
            .Select(g => new StageWipSummaryDto
            {
                StageCode = g.Key,
                ActiveBatchesCount = g.Count(),
                BlockedBatchesCount = g.Count(b => b.BatchStatus == BatchStatusEnum.HOLD_POINT_BLOCKED),
                TotalUnitsInStage = g.Sum(b => b.BatchQty)
            })
            .OrderByDescending(s => s.BlockedBatchesCount)
            .ThenByDescending(s => s.TotalUnitsInStage)
            .ThenBy(s => s.StageCode)
            .ToList();

        return new ProductionOverviewDashboardDto
        {
            TotalActiveOrders = totalActiveOrders,
            TotalCompletedOrders = totalCompletedOrders,
            TotalInProductionOrders = totalInProductionOrders,
            OverdueOrdersCount = overdueOrdersCount,
            EtdWarningOrdersCount = warningOrdersCount,
            TotalBatches = totalBatches,
            ActiveBatchesCount = activeBatchesCount,
            DoneBatchesCount = doneBatchesCount,
            HoldPointBlockedBatchesCount = blockedBatchesCount,
            ReworkAndReplenishBatchesCount = reworkAndReplenishCount,
            OverallYieldRatePercent = overallYieldRate,
            OverallDefectRatePercent = overallDefectRate,
            WorkInProgressByStage = wipByStage,
            PriorityOrders = orderProgressList
                .Where(o => o.OrderStatus != OrderStatusEnum.COMPLETED.ToString())
                .Take(10)
                .ToList()
        };
    }

    /// <inheritdoc />
    public async Task<ScrapVarianceReportDto> GetScrapVarianceReportAsync(
        long? orderId = null,
        CancellationToken cancellationToken = default)
    {
        var orders = await _unitOfWork.OrderItems.GetAllOrdersWithProgressGraphAsync(cancellationToken);
        if (orderId.HasValue)
        {
            var singleOrder = orders.FirstOrDefault(o => o.OrderId == orderId.Value)
                              ?? await _unitOfWork.OrderItems.GetOrderWithFullProgressGraphAsync(orderId.Value, cancellationToken);
            if (singleOrder == null)
            {
                throw AppException.NotFound(
                    "Không tìm thấy đơn hàng được chọn để phân tích hao hụt vật tư.");
            }

            orders = new List<Domain.Entities.Orders.CustomerOrder> { singleOrder };
        }

        var allOrderItemIds = orders
            .SelectMany(o => o.OrderItems)
            .Select(oi => oi.OrderItemId.ToString())
            .Distinct()
            .ToList();

        // Tra cứu lịch sử KCS/Tổ trưởng đã gửi đơn đối chiếu cấp bù phế phẩm (SCRAP_REPLENISHMENT_REQUESTED)
        // và thời điểm Chủ xưởng duyệt gần nhất (SCRAP_REPLENISHMENT_APPROVED_BY_OWNER) để tách riêng từng đợt phế phẩm
        var submittedScrapLogs = allOrderItemIds.Count > 0 && _unitOfWork.Boms != null
            ? (await _unitOfWork.Boms.GetAuditLogsAsync("OrderItem", allOrderItemIds, "SCRAP_REPLENISHMENT_REQUESTED", cancellationToken)
               ?? new List<WMMS.Domain.Entities.Identity.AuditLog>())
            : new List<WMMS.Domain.Entities.Identity.AuditLog>();

        var approvedScrapLogs = allOrderItemIds.Count > 0 && _unitOfWork.Boms != null
            ? (await _unitOfWork.Boms.GetAuditLogsAsync("OrderItem", allOrderItemIds, "SCRAP_REPLENISHMENT_APPROVED_BY_OWNER", cancellationToken)
               ?? new List<WMMS.Domain.Entities.Identity.AuditLog>())
            : new List<WMMS.Domain.Entities.Identity.AuditLog>();

        var submittedLogsByOrderItem = submittedScrapLogs
            .Where(l => long.TryParse(l.EntityId, out _))
            .GroupBy(l => long.Parse(l.EntityId))
            .ToDictionary(g => g.Key, g => g.ToList());

        var latestApprovedAtByOrderItem = approvedScrapLogs
            .Where(l => long.TryParse(l.EntityId, out _))
            .GroupBy(l => long.Parse(l.EntityId))
            .ToDictionary(g => g.Key, g => g.Max(x => x.CreatedAt));

        var itemVariances = new List<OrderItemScrapVarianceDto>();

        foreach (var order in orders)
        {
            foreach (var item in order.OrderItems.OrderBy(oi => oi.OrderItemId))
            {
                // Tính định mức hao hụt tự nhiên đã duyệt trong BOM (BR-002: BomHeader.ScrapRatePercent lưu dạng % ví dụ 3.00m)
                decimal plannedScrapPercent = 0m;
                if (item.BomHeader != null)
                {
                    var rawScrap = item.BomHeader.ScrapRatePercent;
                    plannedScrapPercent = rawScrap > 0m && rawScrap < 1m
                        ? Math.Round(rawScrap * 100m, 2)
                        : Math.Round(rawScrap, 2);
                }

                var batches = item.ProductionBatches.ToList();
                var mainBatches = batches.Where(b => b.BatchType == BatchTypeEnum.MAIN_CARD).ToList();
                var totalInitialQty = mainBatches.Count > 0
                    ? mainBatches.Sum(GetInitialBatchQty)
                    : item.OrderedQty;

                var totalGoodCompletedQty = batches
                    .Where(b => b.BatchStatus == BatchStatusEnum.DONE)
                    .Sum(b => b.BatchQty);

                var totalDefectQty = batches
                    .SelectMany(b => b.BatchRoutingSteps)
                    .Sum(s => s.QcInspections.Count > 0 ? s.QcInspections.Sum(q => q.FailQty) : s.DefectQty);

                var totalReworkQty = batches
                    .Where(b => b.BatchType == BatchTypeEnum.REWORK_SUB_CARD)
                    .Sum(GetInitialBatchQty);

                var totalReplenishScrapQty = batches
                    .Where(b => b.BatchType == BatchTypeEnum.REPLENISH_LOT)
                    .Sum(GetInitialBatchQty);

                var irrecoverableScrapQty = mainBatches.Count > 0
                    ? Math.Max(totalReplenishScrapQty, Math.Max(0, totalDefectQty - totalReworkQty))
                    : Math.Max(0, totalDefectQty - totalReworkQty);

                var currentActiveAndDoneQty = batches
                    .Where(b => b.BatchQty > 0)
                    .Sum(b => b.BatchQty);

                int unreplenishedScrapQty = Math.Max(0, irrecoverableScrapQty - totalReplenishScrapQty);
                int remainingToReplenishQty;
                if (mainBatches.Count == 0)
                {
                    remainingToReplenishQty = 0;
                }
                else if (irrecoverableScrapQty > 0)
                {
                    // Chỉ bù đúng sản lượng phế phẩm hỏng hẳn chưa phát hành lô bù (không tính phần chưa phát hành Overdrive thành phế phẩm)
                    remainingToReplenishQty = Math.Min(
                        Math.Max(0, item.OrderedQty - currentActiveAndDoneQty),
                        unreplenishedScrapQty);
                }
                else if (mainBatches.Any(b => b.IsOverdriver))
                {
                    // Lô chạy trước (Overdrive) phát hành từng phần nhưng chưa phát sinh phế phẩm -> không phải sản phẩm lỗi cần bù
                    remainingToReplenishQty = 0;
                }
                else
                {
                    remainingToReplenishQty = Math.Max(0, item.OrderedQty - currentActiveAndDoneQty);
                }

                bool canIssueReplenishLot = remainingToReplenishQty > 0;

                // Xác định mốc đóng đợt duyệt bù gần nhất (thời điểm tạo lô REPLENISH_LOT hoặc thời điểm Owner duyệt bù gần nhất)
                // Chỉ tính các đơn SCRAP_REPLENISHMENT_REQUESTED do QC/Tổ trưởng gửi SAU mốc đóng đợt trước đó!
                DateTime? latestReplenishBatchAt = batches
                    .Where(b => b.BatchType == BatchTypeEnum.REPLENISH_LOT)
                    .Select(b => (DateTime?)b.CreatedAt)
                    .Max();
                DateTime? latestOwnerApprovedAt = latestApprovedAtByOrderItem.TryGetValue(item.OrderItemId, out var appAt)
                    ? appAt
                    : null;
                DateTime? lastClosedRoundAt = latestReplenishBatchAt.HasValue && latestOwnerApprovedAt.HasValue
                    ? (latestReplenishBatchAt.Value >= latestOwnerApprovedAt.Value ? latestReplenishBatchAt : latestOwnerApprovedAt)
                    : (latestReplenishBatchAt ?? latestOwnerApprovedAt);

                int submittedAfterLastRoundQty = 0;
                if (submittedLogsByOrderItem.TryGetValue(item.OrderItemId, out var itemSubmittedLogs))
                {
                    foreach (var log in itemSubmittedLogs)
                    {
                        // Bỏ qua mọi yêu cầu thuộc các đợt đã được Chủ xưởng duyệt/phát hành lô bù trước đó
                        if (lastClosedRoundAt.HasValue && log.CreatedAt <= lastClosedRoundAt.Value)
                        {
                            continue;
                        }
                        int qty = 0;
                        if (!string.IsNullOrWhiteSpace(log.BeforeState) &&
                            log.BeforeState.StartsWith("ScrappedQty_", StringComparison.OrdinalIgnoreCase))
                        {
                            int.TryParse(log.BeforeState.Substring("ScrappedQty_".Length), out qty);
                        }
                        if (qty <= 0) qty = 1;
                        submittedAfterLastRoundQty += qty;
                    }
                }

                int pendingSubmittedQty = remainingToReplenishQty > 0
                    ? Math.Min(remainingToReplenishQty, submittedAfterLastRoundQty)
                    : 0;
                bool hasSubmittedReplenishRequest = pendingSubmittedQty > 0;

                decimal actualDefectRatePercent = item.OrderedQty > 0
                    ? Math.Round((decimal)totalDefectQty * 100m / item.OrderedQty, 2)
                    : 0m;

                decimal actualIrrecoverableScrapRatePercent = item.OrderedQty > 0
                    ? Math.Round((decimal)irrecoverableScrapQty * 100m / item.OrderedQty, 2)
                    : 0m;

                decimal releasedDefectRatePercent = totalInitialQty > 0
                    ? Math.Round((decimal)totalDefectQty * 100m / totalInitialQty, 2)
                    : 0m;

                var scrapVariancePercent = Math.Round(actualIrrecoverableScrapRatePercent - plannedScrapPercent, 2);
                var isExceeding = actualIrrecoverableScrapRatePercent > plannedScrapPercent;
                bool isFullMainReleased = totalInitialQty >= item.OrderedQty && mainBatches.Count > 0;
                decimal scrapAllowanceUnits = Math.Round(item.OrderedQty * plannedScrapPercent / 100m, 2);

                string evaluation;
                if (mainBatches.Count == 0)
                {
                    evaluation = "Chưa phát hành lô sản xuất (chưa phát sinh dữ liệu lỗi thực tế).";
                }
                else if (irrecoverableScrapQty == 0 && totalReworkQty == 0)
                {
                    evaluation = $"Đạt chuẩn 100% ({currentActiveAndDoneQty}/{item.OrderedQty} SP), không phát sinh sản phẩm lỗi và không trừ hao hụt.";
                }
                else if (irrecoverableScrapQty == 0 && totalReworkQty > 0)
                {
                    decimal reworkRateOnOrder = item.OrderedQty > 0
                        ? Math.Round((decimal)totalReworkQty * 100m / item.OrderedQty, 2)
                        : 0m;
                    evaluation = $"Lỗi sửa lại: {totalReworkQty}/{item.OrderedQty} SP (tỷ lệ {reworkRateOnOrder:0.##}% tổng đơn; định mức hao hụt BOM {plannedScrapPercent:0.##}%). Sửa trực tiếp trên phôi hiện có nên KHÔNG trừ quỹ hao hụt BOM và không xuất thêm nguyên liệu.";
                }
                else
                {
                    // Có phế phẩm hỏng hẳn (Scrap > 0): nêu rõ số lượng lỗi / tổng SP, tỷ lệ % và có trừ quỹ hao hụt BOM không
                    string qtyRatePart = isFullMainReleased
                        ? $"Hỏng hẳn {irrecoverableScrapQty}/{item.OrderedQty} SP (tỷ lệ {actualIrrecoverableScrapRatePercent:0.##}% tổng đơn)"
                        : $"Hỏng hẳn {irrecoverableScrapQty}/{item.OrderedQty} SP đặt hàng ({actualIrrecoverableScrapRatePercent:0.##}% tổng đơn, tương ứng {releasedDefectRatePercent:0.##}% trên {totalInitialQty} SP đã phát hành)";

                    if (totalReworkQty > 0)
                    {
                        decimal reworkRateOnOrder = item.OrderedQty > 0
                            ? Math.Round((decimal)totalReworkQty * 100m / item.OrderedQty, 2)
                            : 0m;
                        qtyRatePart += $", kèm {totalReworkQty} SP sửa lại ({reworkRateOnOrder:0.##}%)";
                    }

                    string scrapDeductionPart;
                    if (!isFullMainReleased)
                    {
                        scrapDeductionPart = $"KHÔNG trừ quỹ hao hụt BOM ban đầu ({plannedScrapPercent:0.##}%) do đơn chạy trước chưa phát hành đủ {item.OrderedQty} SP gốc (cấp bù tính 100% nguyên liệu tịnh cho {irrecoverableScrapQty} SP hỏng).";
                    }
                    else if (plannedScrapPercent <= 0m)
                    {
                        scrapDeductionPart = $"KHÔNG trừ hao hụt (BOM không cấu hình % hao hụt); cấp bù tính 100% nguyên liệu theo định mức ban đầu cho {irrecoverableScrapQty} SP hỏng.";
                    }
                    else if (irrecoverableScrapQty <= scrapAllowanceUnits)
                    {
                        scrapDeductionPart = $"CÓ trừ vào quỹ hao hụt BOM ban đầu ({plannedScrapPercent:0.##}% ≈ {scrapAllowanceUnits:0.##} SP) — nằm trong định mức, đủ bù từ quỹ hao hụt nên không cần mua thêm vật tư.";
                    }
                    else
                    {
                        decimal excessUnits = Math.Round(irrecoverableScrapQty - scrapAllowanceUnits, 2);
                        scrapDeductionPart = $"CÓ trừ quỹ hao hụt BOM ban đầu ({plannedScrapPercent:0.##}% ≈ {scrapAllowanceUnits:0.##} SP); vượt định mức +{scrapVariancePercent:0.##}% ({excessUnits:0.##} SP) phải lấy thêm từ kho / mua bù theo định mức ban đầu (không cộng chồng % hao hụt).";
                    }

                    string replenishSuffix = totalReplenishScrapQty > 0
                        ? (remainingToReplenishQty == 0
                            ? $" Đã phát hành đủ lô bù ({totalReplenishScrapQty} SP)."
                            : $" Đã phát hành lô bù {totalReplenishScrapQty} SP, còn chờ bù {remainingToReplenishQty} SP.")
                        : string.Empty;

                    evaluation = $"{qtyRatePart}. {scrapDeductionPart}{replenishSuffix}";
                }

                itemVariances.Add(new OrderItemScrapVarianceDto
                {
                    OrderItemId = item.OrderItemId,
                    OrderId = order.OrderId,
                    PoNumber = order.PoNumber,
                    ProductCode = item.Product?.ProductSku ?? string.Empty,
                    ProductName = item.Product?.ProductName ?? string.Empty,
                    OrderedQty = item.OrderedQty,
                    TotalInitialBatchQty = totalInitialQty,
                    TotalGoodCompletedQty = totalGoodCompletedQty,
                    TotalDefectQty = totalDefectQty,
                    TotalReworkQty = totalReworkQty,
                    TotalScrappedQty = irrecoverableScrapQty,
                    TotalReplenishedQty = totalReplenishScrapQty,
                    RemainingToReplenishQty = remainingToReplenishQty,
                    CanIssueReplenishLot = canIssueReplenishLot,
                    HasSubmittedReplenishRequest = hasSubmittedReplenishRequest,
                    PendingSubmittedReplenishQty = pendingSubmittedQty,
                    PlannedBomScrapRatePercent = plannedScrapPercent,
                    ActualDefectRatePercent = actualDefectRatePercent,
                    ActualIrrecoverableScrapRatePercent = actualIrrecoverableScrapRatePercent,
                    ScrapVariancePercent = scrapVariancePercent,
                    IsExceedingPlannedScrap = isExceeding,
                    VarianceEvaluation = evaluation
                });
            }
        }

        // Ưu tiên hiển thị ở đầu danh sách: (1) Đang chờ duyệt bù -> (2) Đã duyệt phát hành lô bù -> (3) Có phế phẩm/vượt định mức -> (4) Còn lại
        var orderedItemVariances = itemVariances
            .OrderByDescending(x => x.CanIssueReplenishLot)
            .ThenByDescending(x => x.TotalReplenishedQty > 0)
            .ThenByDescending(x => x.TotalScrappedQty > 0 || x.IsExceedingPlannedScrap)
            .ThenBy(x => x.OrderItemId)
            .ToList();

        var avgPlanned = orderedItemVariances.Count > 0
            ? Math.Round(orderedItemVariances.Average(x => x.PlannedBomScrapRatePercent), 2)
            : 0m;
        var avgActual = orderedItemVariances.Count > 0
            ? Math.Round(orderedItemVariances.Average(x => x.ActualDefectRatePercent), 2)
            : 0m;

        return new ScrapVarianceReportDto
        {
            GeneratedAt = DateTime.UtcNow,
            TotalAnalyzedOrderItems = orderedItemVariances.Count,
            AveragePlannedBomScrapRatePercent = avgPlanned,
            AverageActualDefectScrapRatePercent = avgActual,
            OverallScrapVariancePercent = Math.Round(avgActual - avgPlanned, 2),
            ExceededThresholdItemsCount = orderedItemVariances.Count(x => x.IsExceedingPlannedScrap),
            Items = orderedItemVariances
        };
    }

    /// <inheritdoc />
    public async Task<DefectAnalyticsReportDto> GetDefectAnalyticsReportAsync(
        QualityAnalyticsFilterDto? filter = null,
        CancellationToken cancellationToken = default)
    {
        var activeFilter = await ValidateAndNormalizeFilterAsync(filter, cancellationToken);

        var defectLogs = await _unitOfWork.QcInspections.GetAllDefectLogsWithAnalyticsGraphAsync(
            activeFilter.FromDate,
            activeFilter.ToDate,
            activeFilter.OrderId,
            cancellationToken);

        if (activeFilter.StageSequence.HasValue)
        {
            defectLogs = defectLogs
                .Where(dl => dl.QcInspection?.BatchRoutingStep?.StageSequence == activeFilter.StageSequence.Value)
                .ToList();
        }

        if (!string.IsNullOrWhiteSpace(activeFilter.WoodType))
        {
            var woodKeyword = activeFilter.WoodType.Trim();
            defectLogs = defectLogs
                .Where(dl => ResolveWoodType(dl).Contains(woodKeyword, StringComparison.OrdinalIgnoreCase))
                .ToList();
        }

        var totalEvents = defectLogs.Count;
        var totalDefectUnits = defectLogs.Sum(dl => dl.DefectQty);
        var totalReworkUnits = defectLogs
            .Where(dl => dl.Disposition == DefectDispositionEnum.REWORK_SUB_CARD)
            .Sum(dl => dl.DefectQty);
        var totalScrapUnits = defectLogs
            .Where(dl => dl.Disposition == DefectDispositionEnum.SCRAP_REPLENISH)
            .Sum(dl => dl.DefectQty);

        decimal reworkShare = totalDefectUnits > 0
            ? Math.Round((decimal)totalReworkUnits * 100m / totalDefectUnits, 2)
            : 0m;
        decimal scrapShare = totalDefectUnits > 0
            ? Math.Round((decimal)totalScrapUnits * 100m / totalDefectUnits, 2)
            : 0m;

        // 1. Thống kê lỗi theo Trạm máy / Công đoạn (Defects by Station)
        var byStation = defectLogs
            .GroupBy(dl =>
            {
                var step = dl.QcInspection?.BatchRoutingStep;
                var seq = step?.StageSequence ?? 0;
                var name = !string.IsNullOrWhiteSpace(step?.StageName)
                    ? step!.StageName.Trim()
                    : (!string.IsNullOrWhiteSpace(dl.DefectCatalog?.StandardStage)
                        ? dl.DefectCatalog!.StandardStage!.Trim()
                        : $"Trạm công đoạn #{seq}");
                return new
                {
                    StageSequence = seq,
                    GroupKey = seq > 0 ? seq.ToString() : name.ToUpperInvariant(),
                    StationName = name
                };
            })
            .GroupBy(x => new { x.Key.StageSequence, x.Key.GroupKey })
            .Select(g =>
            {
                var logsInStation = g.SelectMany(x => x).ToList();
                var stationName = g.Select(x => x.Key.StationName).FirstOrDefault(n => !string.IsNullOrWhiteSpace(n))
                                  ?? $"Trạm công đoạn #{g.Key.StageSequence}";
                var stationDefectQty = logsInStation.Sum(x => x.DefectQty);
                var stationReworkQty = logsInStation.Where(x => x.Disposition == DefectDispositionEnum.REWORK_SUB_CARD).Sum(x => x.DefectQty);
                var stationScrapQty = logsInStation.Where(x => x.Disposition == DefectDispositionEnum.SCRAP_REPLENISH).Sum(x => x.DefectQty);

                var breakdown = logsInStation
                    .GroupBy(x => x.DefectCode)
                    .Select(cg =>
                    {
                        var codeQty = cg.Sum(x => x.DefectQty);
                        var first = cg.First();
                        var defectName = !string.IsNullOrWhiteSpace(first.DefectName)
                            ? first.DefectName
                            : (first.DefectCatalog?.DefectName ?? cg.Key);
                        return new StationDefectCodeBreakdownDto
                        {
                            DefectCode = cg.Key,
                            DefectName = defectName,
                            OccurrencesCount = cg.Count(),
                            DefectQty = codeQty,
                            ShareInStationPercent = stationDefectQty > 0
                                ? Math.Round((decimal)codeQty * 100m / stationDefectQty, 2)
                                : 0m
                        };
                    })
                    .OrderByDescending(b => b.DefectQty)
                    .ThenByDescending(b => b.OccurrencesCount)
                    .ThenBy(b => b.DefectCode)
                    .ToList();

                var topCode = breakdown.FirstOrDefault();
                var topCatalog = logsInStation.FirstOrDefault(x => x.DefectCode == topCode?.DefectCode)?.DefectCatalog;

                return new StationDefectAnalyticsDto
                {
                    StageSequence = g.Key.StageSequence,
                    StationName = stationName,
                    TotalDefectEventsCount = logsInStation.Count,
                    TotalDefectQty = stationDefectQty,
                    ReworkQty = stationReworkQty,
                    ScrapReplenishQty = stationScrapQty,
                    ShareOfTotalDefectsPercent = totalDefectUnits > 0
                        ? Math.Round((decimal)stationDefectQty * 100m / totalDefectUnits, 2)
                        : 0m,
                    TopDefectCode = topCode?.DefectCode ?? string.Empty,
                    TopDefectName = topCode?.DefectName ?? string.Empty,
                    RootCauseSummary = topCatalog?.RootCause ?? "Cần kiểm tra cữ máy, độ ẩm phôi gỗ và thao tác vận hành tại trạm.",
                    RecommendedAction = topCatalog?.RecommendedAction ?? "Hiệu chuẩn lại thiết bị gia công và kiểm tra KCS toàn bộ phôi đầu chuyền.",
                    DefectBreakdown = breakdown
                };
            })
            .OrderByDescending(s => s.TotalDefectQty)
            .ThenByDescending(s => s.TotalDefectEventsCount)
            .ThenBy(s => s.StageSequence)
            .ToList();

        // 2. Thống kê lỗi theo Loại gỗ (Defects by Wood Type)
        var byWoodType = defectLogs
            .GroupBy(ResolveWoodType)
            .Select(g =>
            {
                var woodDefectQty = g.Sum(x => x.DefectQty);
                var woodReworkQty = g.Where(x => x.Disposition == DefectDispositionEnum.REWORK_SUB_CARD).Sum(x => x.DefectQty);
                var woodScrapQty = g.Where(x => x.Disposition == DefectDispositionEnum.SCRAP_REPLENISH).Sum(x => x.DefectQty);

                var topDefect = g
                    .GroupBy(x => x.DefectCode)
                    .OrderByDescending(cg => cg.Sum(x => x.DefectQty))
                    .ThenByDescending(cg => cg.Count())
                    .FirstOrDefault();

                var topDefectItem = topDefect?.FirstOrDefault();
                var topDefectName = topDefectItem != null && !string.IsNullOrWhiteSpace(topDefectItem.DefectName)
                    ? topDefectItem.DefectName
                    : (topDefectItem?.DefectCatalog?.DefectName ?? topDefect?.Key ?? string.Empty);

                var topStation = g
                    .GroupBy(x => x.QcInspection?.BatchRoutingStep?.StageName ?? x.DefectCatalog?.StandardStage ?? "Trạm gia công")
                    .OrderByDescending(sg => sg.Sum(x => x.DefectQty))
                    .FirstOrDefault();

                var distinctProducts = g
                    .Select(x => x.QcInspection?.BatchRoutingStep?.ProductionBatch?.OrderItem?.ProductId ?? 0)
                    .Where(pid => pid > 0)
                    .Distinct()
                    .Count();

                return new WoodTypeDefectAnalyticsDto
                {
                    WoodType = g.Key,
                    TotalDefectEventsCount = g.Count(),
                    TotalDefectQty = woodDefectQty,
                    ReworkQty = woodReworkQty,
                    ScrapReplenishQty = woodScrapQty,
                    ShareOfTotalDefectsPercent = totalDefectUnits > 0
                        ? Math.Round((decimal)woodDefectQty * 100m / totalDefectUnits, 2)
                        : 0m,
                    AffectedProductsCount = distinctProducts,
                    MostCommonDefectCode = topDefect?.Key ?? string.Empty,
                    MostCommonDefectName = topDefectName,
                    MostProblematicStationName = topStation?.Key ?? string.Empty
                };
            })
            .OrderByDescending(w => w.TotalDefectQty)
            .ThenByDescending(w => w.TotalDefectEventsCount)
            .ThenBy(w => w.WoodType)
            .ToList();

        // 3. Thống kê Pareto theo mã lỗi chuẩn (Defects by Catalog Code)
        var byCatalogCode = defectLogs
            .GroupBy(dl => dl.DefectCode)
            .Select(g =>
            {
                var qty = g.Sum(x => x.DefectQty);
                var first = g.First();
                var catalog = first.DefectCatalog;
                return new DefectCatalogSummaryDto
                {
                    DefectCode = g.Key,
                    DefectName = !string.IsNullOrWhiteSpace(first.DefectName)
                        ? first.DefectName
                        : (catalog?.DefectName ?? g.Key),
                    StandardStage = catalog?.StandardStage ?? (first.QcInspection?.BatchRoutingStep?.StageName ?? string.Empty),
                    RootCause = catalog?.RootCause ?? string.Empty,
                    RecommendedAction = catalog?.RecommendedAction ?? string.Empty,
                    OccurrencesCount = g.Count(),
                    TotalDefectQty = qty,
                    ShareOfTotalDefectsPercent = totalDefectUnits > 0
                        ? Math.Round((decimal)qty * 100m / totalDefectUnits, 2)
                        : 0m
                };
            })
            .OrderByDescending(c => c.TotalDefectQty)
            .ThenByDescending(c => c.OccurrencesCount)
            .ThenBy(c => c.DefectCode)
            .ToList();

        var topStationItem = byStation.FirstOrDefault();
        var topWoodItem = byWoodType.FirstOrDefault();

        string assessment = totalDefectUnits == 0
            ? "Không phát sinh lỗi chất lượng KCS nào trong phạm vi truy vấn. Toàn bộ các trạm gia công đều đạt chuẩn."
            : $"Phát hiện tổng cộng {totalDefectUnits} SP lỗi qua {totalEvents} lượt ghi nhận KCS (Sửa chữa Rework: {totalReworkUnits} SP [{reworkShare}%], Hủy bù phôi: {totalScrapUnits} SP [{scrapShare}%]). " +
              $"Trạm máy phát sinh lỗi cao nhất: '{topStationItem?.StationName}' ({topStationItem?.TotalDefectQty} SP - chiếm {topStationItem?.ShareOfTotalDefectsPercent}%, lỗi chính: {topStationItem?.TopDefectName}). " +
              $"Loại gỗ phát sinh lỗi nhiều nhất: '{topWoodItem?.WoodType}' ({topWoodItem?.TotalDefectQty} SP).";

        return new DefectAnalyticsReportDto
        {
            GeneratedAt = DateTime.UtcNow,
            TotalDefectEventsCount = totalEvents,
            TotalDefectUnits = totalDefectUnits,
            TotalReworkUnits = totalReworkUnits,
            TotalScrapReplenishUnits = totalScrapUnits,
            ReworkSharePercent = reworkShare,
            ScrapSharePercent = scrapShare,
            TopDefectStationName = topStationItem?.StationName ?? string.Empty,
            TopDefectStationQty = topStationItem?.TotalDefectQty ?? 0,
            TopDefectStationSharePercent = topStationItem?.ShareOfTotalDefectsPercent ?? 0m,
            TopDefectWoodType = topWoodItem?.WoodType ?? string.Empty,
            TopDefectWoodQty = topWoodItem?.TotalDefectQty ?? 0,
            SummaryAssessment = assessment,
            DefectsByStation = byStation,
            DefectsByWoodType = byWoodType,
            DefectsByCatalogCode = byCatalogCode
        };
    }

    /// <inheritdoc />
    public async Task<OverdriveAnalyticsReportDto> GetOverdriveAnalyticsReportAsync(
        QualityAnalyticsFilterDto? filter = null,
        CancellationToken cancellationToken = default)
    {
        var activeFilter = await ValidateAndNormalizeFilterAsync(filter, cancellationToken);
        return await BuildOverdriveAnalyticsAsync(activeFilter, applyTopNLimit: true, cancellationToken);
    }

    private async Task<OverdriveAnalyticsReportDto> BuildOverdriveAnalyticsAsync(
        QualityAnalyticsFilterDto activeFilter,
        bool applyTopNLimit,
        CancellationToken cancellationToken)
    {
        var overdriveLogs = await _unitOfWork.QcInspections.GetAllOverdriveLogsWithAnalyticsGraphAsync(
            activeFilter.FromDate,
            activeFilter.ToDate,
            activeFilter.OrderId,
            cancellationToken);

        if (activeFilter.StageSequence.HasValue)
        {
            overdriveLogs = overdriveLogs
                .Where(ol => ol.HoldPointStageSeq == activeFilter.StageSequence.Value)
                .ToList();
        }

        if (!string.IsNullOrWhiteSpace(activeFilter.WoodType))
        {
            var woodKeyword = activeFilter.WoodType.Trim();
            overdriveLogs = overdriveLogs
                .Where(ol => ResolveOrderItemWoodType(ol.ProductionBatch?.OrderItem)
                    .Contains(woodKeyword, StringComparison.OrdinalIgnoreCase))
                .ToList();
        }

        // Đếm trực tiếp bằng truy vấn nhẹ AsNoTracking để tránh kéo đồ thị 16 bảng gây nghẽn RESOURCE_SEMAPHORE trên SQL Server
        var totalSystemBatchesCount = await _unitOfWork.ProductionBatches.CountBatchesForAnalyticsAsync(
            activeFilter.OrderId,
            activeFilter.WoodType,
            cancellationToken);
        // Chỉ đếm các lô thực sự có bản ghi phê duyệt phá khóa trong overdrive_logs (không đếm nhầm lô bị từ chối / chưa duyệt)
        var totalOverdrivenBatchesCount = overdriveLogs
            .Select(ol => ol.BatchId)
            .Distinct()
            .Count();

        var totalApprovals = overdriveLogs.Count;
        decimal overdrivenBatchRate = totalSystemBatchesCount > 0
            ? Math.Min(100m, Math.Round((decimal)totalOverdrivenBatchesCount * 100m / totalSystemBatchesCount, 2))
            : 0m;

        var affectedOrdersCount = overdriveLogs
            .Select(ol => ol.ProductionBatch?.OrderItem?.OrderId ?? 0)
            .Where(oid => oid > 0)
            .Distinct()
            .Count();

        // 1. Thống kê theo Quản lý / Chủ xưởng phê duyệt (By Approver)
        var byApprover = overdriveLogs
            .GroupBy(ol => ol.ApprovedBy)
            .Select(g =>
            {
                var approver = g.First().Approver;
                var count = g.Count();
                return new OverdriveByApproverDto
                {
                    ApproverUserId = g.Key,
                    ApproverUsername = approver?.Username ?? $"nguoi_dung_{g.Key}",
                    ApproverFullName = !string.IsNullOrWhiteSpace(approver?.FullName)
                        ? approver!.FullName
                        : (approver?.Username ?? $"Người dùng #{g.Key}"),
                    TotalApprovalsCount = count,
                    DistinctBatchesCount = g.Select(x => x.BatchId).Distinct().Count(),
                    SharePercent = totalApprovals > 0
                        ? Math.Round((decimal)count * 100m / totalApprovals, 2)
                        : 0m,
                    LastApprovedAt = g.Max(x => x.ApprovedAt)
                };
            })
            .OrderByDescending(a => a.TotalApprovalsCount)
            .ThenBy(a => a.ApproverUserId)
            .ToList();

        // 2. Thống kê theo Tổ trưởng / Kế hoạch gửi yêu cầu (By Requester)
        var byRequester = overdriveLogs
            .GroupBy(ol => ol.RequestedBy)
            .Select(g =>
            {
                var requester = g.First().Requester;
                var count = g.Count();
                return new OverdriveByRequesterDto
                {
                    RequesterUserId = g.Key,
                    RequesterUsername = requester?.Username ?? $"nguoi_dung_{g.Key}",
                    RequesterFullName = !string.IsNullOrWhiteSpace(requester?.FullName)
                        ? requester!.FullName
                        : (requester?.Username ?? $"Người dùng #{g.Key}"),
                    TotalRequestsApprovedCount = count,
                    DistinctBatchesCount = g.Select(x => x.BatchId).Distinct().Count(),
                    SharePercent = totalApprovals > 0
                        ? Math.Round((decimal)count * 100m / totalApprovals, 2)
                        : 0m
                };
            })
            .OrderByDescending(r => r.TotalRequestsApprovedCount)
            .ThenBy(r => r.RequesterUserId)
            .ToList();

        // 3. Thống kê theo Trạm dừng kỹ thuật Hold Point (By Hold Point Stage)
        var byHoldPointStage = overdriveLogs
            .GroupBy(ol => ol.HoldPointStageSeq)
            .Select(g =>
            {
                var count = g.Count();
                var stageName = g
                    .Select(ol => ResolveHoldPointStageName(ol.ProductionBatch, g.Key))
                    .FirstOrDefault(n => !string.IsNullOrWhiteSpace(n))
                    ?? $"Trạm Hold Point #{g.Key}";

                return new OverdriveByHoldPointStageDto
                {
                    HoldPointStageSeq = g.Key,
                    StageName = stageName,
                    OverdriveCount = count,
                    DistinctBatchesCount = g.Select(x => x.BatchId).Distinct().Count(),
                    SharePercent = totalApprovals > 0
                        ? Math.Round((decimal)count * 100m / totalApprovals, 2)
                        : 0m,
                    SampleJustifications = g
                        .Select(x => x.Justification)
                        .Where(j => !string.IsNullOrWhiteSpace(j))
                        .Distinct()
                        .Take(5)
                        .ToList()
                };
            })
            .OrderByDescending(s => s.OverdriveCount)
            .ThenByDescending(s => s.DistinctBatchesCount)
            .ThenBy(s => s.HoldPointStageSeq)
            .ToList();

        var topStage = byHoldPointStage.FirstOrDefault();
        var topApprover = byApprover.FirstOrDefault();

        // 4. Danh sách chi tiết các lần phá khóa (API JSON giới hạn theo TopN, xuất Excel xuất đầy đủ toàn bộ lịch sử)
        var logsSource = applyTopNLimit ? overdriveLogs.Take(activeFilter.TopN) : overdriveLogs;
        var recentLogs = logsSource
            .Select(ol => new OverdriveEventItemDto
            {
                OverdriveId = ol.OverdriveId,
                BatchId = ol.BatchId,
                BatchCode = ol.ProductionBatch?.BatchCode ?? string.Empty,
                OrderId = ol.ProductionBatch?.OrderItem?.OrderId ?? 0,
                PoNumber = ol.ProductionBatch?.OrderItem?.CustomerOrder?.PoNumber ?? string.Empty,
                ProductCode = ol.ProductionBatch?.OrderItem?.Product?.ProductSku ?? string.Empty,
                ProductName = ol.ProductionBatch?.OrderItem?.Product?.ProductName ?? string.Empty,
                HoldPointStageSeq = ol.HoldPointStageSeq,
                StageName = ResolveHoldPointStageName(ol.ProductionBatch, ol.HoldPointStageSeq),
                RequestedBy = ol.RequestedBy,
                RequesterName = ol.Requester?.FullName ?? ol.Requester?.Username ?? $"Người dùng #{ol.RequestedBy}",
                ApprovedBy = ol.ApprovedBy,
                ApproverName = ol.Approver?.FullName ?? ol.Approver?.Username ?? $"Người dùng #{ol.ApprovedBy}",
                Justification = ol.Justification,
                ApprovedAt = ol.ApprovedAt
            })
            .ToList();

        string governanceEvaluation = totalApprovals == 0
            ? "Không phát sinh trường hợp phá khóa ngoại lệ (Overdriver) nào tại các trạm Hold Point. Vật tư và phụ kiện được cung ứng đúng tiến độ chuẩn."
            : $"Ghi nhận {totalApprovals} lần Quản lý/Chủ xưởng phê duyệt phá khóa ngoại lệ Hold Point trên {totalOverdrivenBatchesCount} lô sản xuất (chiếm {overdrivenBatchRate}% tổng số lô). " +
              $"Trạm dừng bị phá khóa nhiều nhất: '{topStage?.StageName}' ({topStage?.OverdriveCount} lần). " +
              $"Người phê duyệt nhiều nhất: '{topApprover?.ApproverFullName}' ({topApprover?.TotalApprovalsCount} lần).";

        return new OverdriveAnalyticsReportDto
        {
            GeneratedAt = DateTime.UtcNow,
            TotalOverdriveApprovalsCount = totalApprovals,
            TotalOverdrivenBatchesCount = totalOverdrivenBatchesCount,
            TotalSystemBatchesCount = totalSystemBatchesCount,
            OverdrivenBatchRatePercent = overdrivenBatchRate,
            AffectedOrdersCount = affectedOrdersCount,
            MostOverdrivenHoldPointSeq = topStage?.HoldPointStageSeq,
            MostOverdrivenHoldPointName = topStage?.StageName ?? string.Empty,
            MostOverdrivenStageCount = topStage?.OverdriveCount ?? 0,
            GovernanceEvaluation = governanceEvaluation,
            ByApprover = byApprover,
            ByRequester = byRequester,
            ByHoldPointStage = byHoldPointStage,
            RecentOverdriveLogs = recentLogs
        };
    }

    /// <inheritdoc />
    public async Task<QualityAndOverdriveAnalyticsDto> GetQualityAndOverdriveSummaryAsync(
        QualityAnalyticsFilterDto? filter = null,
        CancellationToken cancellationToken = default)
    {
        var defectReport = await GetDefectAnalyticsReportAsync(filter, cancellationToken);
        var overdriveReport = await GetOverdriveAnalyticsReportAsync(filter, cancellationToken);

        return new QualityAndOverdriveAnalyticsDto
        {
            GeneratedAt = DateTime.UtcNow,
            DefectAnalytics = defectReport,
            OverdriveAnalytics = overdriveReport
        };
    }

    /// <inheritdoc />
    public async Task<ExcelExportFileDto> ExportProductionStatisticsExcelAsync(
        QualityAnalyticsFilterDto? filter = null,
        CancellationToken cancellationToken = default)
    {
        var activeFilter = await ValidateAndNormalizeFilterAsync(filter, cancellationToken);
        var overview = await GetProductionOverviewDashboardAsync(cancellationToken);
        var scrapReport = await GetScrapVarianceReportAsync(activeFilter.OrderId, cancellationToken);
        var orderProgressList = await BuildOrderProgressListForExportAsync(activeFilter, cancellationToken);

        return _excelExporter.ExportProductionStatisticsExcel(overview, orderProgressList, scrapReport);
    }

    /// <inheritdoc />
    public async Task<ExcelExportFileDto> ExportQualityInspectionExcelAsync(
        QualityAnalyticsFilterDto? filter = null,
        CancellationToken cancellationToken = default)
    {
        var activeFilter = await ValidateAndNormalizeFilterAsync(filter, cancellationToken);
        var defectAnalytics = await GetDefectAnalyticsReportAsync(activeFilter, cancellationToken);
        var inspectionRows = await BuildQcInspectionExportRowsAsync(activeFilter, cancellationToken);
        var defectRows = await BuildDefectLogExportRowsAsync(activeFilter, cancellationToken);

        return _excelExporter.ExportQualityInspectionSheetExcel(inspectionRows, defectRows, defectAnalytics);
    }

    /// <inheritdoc />
    public async Task<ExcelExportFileDto> ExportWorkshopDispatchHistoryExcelAsync(
        QualityAnalyticsFilterDto? filter = null,
        CancellationToken cancellationToken = default)
    {
        var activeFilter = await ValidateAndNormalizeFilterAsync(filter, cancellationToken);
        var overdriveAnalytics = await BuildOverdriveAnalyticsAsync(activeFilter, applyTopNLimit: false, cancellationToken);
        var dispatchRows = await BuildWorkshopDispatchExportRowsAsync(activeFilter, cancellationToken);

        return _excelExporter.ExportWorkshopDispatchHistoryExcel(dispatchRows, overdriveAnalytics);
    }

    /// <inheritdoc />
    public async Task<ExcelExportFileDto> ExportComprehensiveWorkshopWorkbookExcelAsync(
        QualityAnalyticsFilterDto? filter = null,
        CancellationToken cancellationToken = default)
    {
        var activeFilter = await ValidateAndNormalizeFilterAsync(filter, cancellationToken);
        var overview = await GetProductionOverviewDashboardAsync(cancellationToken);
        var orderProgressList = await BuildOrderProgressListForExportAsync(activeFilter, cancellationToken);
        var scrapReport = await GetScrapVarianceReportAsync(activeFilter.OrderId, cancellationToken);
        var defectAnalytics = await GetDefectAnalyticsReportAsync(activeFilter, cancellationToken);
        var inspectionRows = await BuildQcInspectionExportRowsAsync(activeFilter, cancellationToken);
        var defectRows = await BuildDefectLogExportRowsAsync(activeFilter, cancellationToken);
        var dispatchRows = await BuildWorkshopDispatchExportRowsAsync(activeFilter, cancellationToken);
        var overdriveAnalytics = await BuildOverdriveAnalyticsAsync(activeFilter, applyTopNLimit: false, cancellationToken);

        return _excelExporter.ExportComprehensiveWorkshopWorkbookExcel(
            overview,
            orderProgressList,
            scrapReport,
            inspectionRows,
            defectRows,
            defectAnalytics,
            dispatchRows,
            overdriveAnalytics);
    }

    private async Task<List<OrderProductionProgressDto>> BuildOrderProgressListForExportAsync(
        QualityAnalyticsFilterDto activeFilter,
        CancellationToken cancellationToken)
    {
        var orders = await _unitOfWork.OrderItems.GetAllOrdersWithProgressGraphAsync(cancellationToken);
        if (activeFilter.OrderId.HasValue)
        {
            orders = orders.Where(o => o.OrderId == activeFilter.OrderId.Value).ToList();
        }

        if (activeFilter.FromDate.HasValue)
        {
            orders = orders.Where(o => o.OrderDate >= activeFilter.FromDate.Value.Date).ToList();
        }

        if (activeFilter.ToDate.HasValue)
        {
            orders = orders.Where(o => o.OrderDate <= activeFilter.ToDate.Value).ToList();
        }

        if (!string.IsNullOrWhiteSpace(activeFilter.WoodType))
        {
            var woodKeyword = activeFilter.WoodType.Trim();
            orders = orders
                .Where(o => o.OrderItems.Any(oi => ResolveOrderItemWoodType(oi)
                    .Contains(woodKeyword, StringComparison.OrdinalIgnoreCase)))
                .ToList();
        }

        var warningDays = await GetEtdWarningDaysAsync();
        return orders
            .Select(o => OrderProgressService.BuildOrderProgressDto(o, warningDays))
            .OrderBy(o => o.EtdDate)
            .ThenBy(o => o.OrderId)
            .ToList();
    }

    private async Task<List<QcInspectionStageExportRowDto>> BuildQcInspectionExportRowsAsync(
        QualityAnalyticsFilterDto activeFilter,
        CancellationToken cancellationToken)
    {
        var inspections = await _unitOfWork.QcInspections.GetAllInspectionsWithFullGraphAsync(
            activeFilter.FromDate,
            activeFilter.ToDate,
            activeFilter.OrderId,
            cancellationToken);

        if (activeFilter.StageSequence.HasValue)
        {
            inspections = inspections
                .Where(qi => qi.BatchRoutingStep?.StageSequence == activeFilter.StageSequence.Value)
                .ToList();
        }

        if (!string.IsNullOrWhiteSpace(activeFilter.WoodType))
        {
            var woodKeyword = activeFilter.WoodType.Trim();
            inspections = inspections
                .Where(qi => ResolveOrderItemWoodType(qi.BatchRoutingStep?.ProductionBatch?.OrderItem)
                    .Contains(woodKeyword, StringComparison.OrdinalIgnoreCase))
                .ToList();
        }

        return inspections.Select(qi =>
        {
            var step = qi.BatchRoutingStep;
            var batch = step?.ProductionBatch;
            var orderItem = batch?.OrderItem;
            var product = orderItem?.Product;
            var defectSummary = qi.DefectLogs.Count > 0
                ? string.Join("; ", qi.DefectLogs.Select(dl =>
                {
                    var dispVi = dl.Disposition == DefectDispositionEnum.REWORK_SUB_CARD
                        ? "Sửa chữa (Rework)"
                        : "Hủy & Bù phôi";
                    return $"{dl.DefectCode}: {dl.DefectName} ({dl.DefectQty} SP - {dispVi})";
                }))
                : "Đạt chuẩn";

            return new QcInspectionStageExportRowDto
            {
                QcId = qi.QcId,
                BatchCode = batch?.BatchCode ?? string.Empty,
                BatchType = batch?.BatchType.ToString() ?? string.Empty,
                PoNumber = orderItem?.CustomerOrder?.PoNumber ?? string.Empty,
                ProductCode = product?.ProductSku ?? string.Empty,
                ProductName = product?.ProductName ?? string.Empty,
                WoodType = ResolveOrderItemWoodType(orderItem),
                StageSequence = step?.StageSequence ?? 0,
                StageName = step?.StageName ?? string.Empty,
                IsHoldPoint = step?.IsHoldPoint ?? false,
                InspectedQty = qi.InspectedQty,
                PassQty = qi.PassQty,
                FailQty = qi.FailQty,
                ResultStatus = qi.ResultStatus.ToString(),
                InspectorName = qi.Inspector?.FullName ?? qi.Inspector?.Username ?? $"KCS #{qi.InspectorId}",
                InspectedAt = qi.InspectedAt,
                DefectSummary = defectSummary
            };
        }).ToList();
    }

    private async Task<List<DefectLogExportRowDto>> BuildDefectLogExportRowsAsync(
        QualityAnalyticsFilterDto activeFilter,
        CancellationToken cancellationToken)
    {
        var defectLogs = await _unitOfWork.QcInspections.GetAllDefectLogsWithAnalyticsGraphAsync(
            activeFilter.FromDate,
            activeFilter.ToDate,
            activeFilter.OrderId,
            cancellationToken);

        if (activeFilter.StageSequence.HasValue)
        {
            defectLogs = defectLogs
                .Where(dl => dl.QcInspection?.BatchRoutingStep?.StageSequence == activeFilter.StageSequence.Value)
                .ToList();
        }

        if (!string.IsNullOrWhiteSpace(activeFilter.WoodType))
        {
            var woodKeyword = activeFilter.WoodType.Trim();
            defectLogs = defectLogs
                .Where(dl => ResolveWoodType(dl).Contains(woodKeyword, StringComparison.OrdinalIgnoreCase))
                .ToList();
        }

        return defectLogs.Select(dl =>
        {
            var qi = dl.QcInspection;
            var step = qi?.BatchRoutingStep;
            var batch = step?.ProductionBatch;
            var orderItem = batch?.OrderItem;
            return new DefectLogExportRowDto
            {
                DefectLogId = dl.DefectLogId,
                QcId = dl.QcId,
                BatchCode = batch?.BatchCode ?? string.Empty,
                PoNumber = orderItem?.CustomerOrder?.PoNumber ?? string.Empty,
                ProductCode = orderItem?.Product?.ProductSku ?? string.Empty,
                ProductName = orderItem?.Product?.ProductName ?? string.Empty,
                WoodType = ResolveWoodType(dl),
                StageSequence = step?.StageSequence ?? 0,
                StageName = step?.StageName ?? (dl.DefectCatalog?.StandardStage ?? string.Empty),
                DefectCode = dl.DefectCode,
                DefectName = !string.IsNullOrWhiteSpace(dl.DefectName) ? dl.DefectName : (dl.DefectCatalog?.DefectName ?? dl.DefectCode),
                DefectQty = dl.DefectQty,
                Disposition = dl.Disposition.ToString(),
                SpawnedSubBatchCode = dl.SpawnedSubBatch?.BatchCode ?? string.Empty,
                InspectorName = qi?.Inspector?.FullName ?? qi?.Inspector?.Username ?? string.Empty,
                InspectedAt = qi?.InspectedAt ?? DateTime.MinValue
            };
        }).ToList();
    }

    private async Task<List<WorkshopDispatchExportRowDto>> BuildWorkshopDispatchExportRowsAsync(
        QualityAnalyticsFilterDto activeFilter,
        CancellationToken cancellationToken)
    {
        var batches = await _unitOfWork.ProductionBatches.GetBatchesForDispatchExportAsync(
            activeFilter.OrderId,
            includeBomDetails: !string.IsNullOrWhiteSpace(activeFilter.WoodType),
            cancellationToken);

        if (activeFilter.FromDate.HasValue)
        {
            batches = batches.Where(b => b.CreatedAt >= activeFilter.FromDate.Value).ToList();
        }

        if (activeFilter.ToDate.HasValue)
        {
            batches = batches.Where(b => b.CreatedAt <= activeFilter.ToDate.Value).ToList();
        }

        if (activeFilter.StageSequence.HasValue)
        {
            batches = batches.Where(b => b.CurrentStageSeq == activeFilter.StageSequence.Value).ToList();
        }

        if (!string.IsNullOrWhiteSpace(activeFilter.WoodType))
        {
            var woodKeyword = activeFilter.WoodType.Trim();
            batches = batches
                .Where(b => ResolveOrderItemWoodType(b.OrderItem)
                    .Contains(woodKeyword, StringComparison.OrdinalIgnoreCase))
                .ToList();
        }

        return batches
            .OrderBy(b => b.OrderItem?.CustomerOrder?.EtdDate ?? DateTime.MaxValue)
            .ThenBy(b => b.BatchId)
            .Select(b =>
            {
                var steps = b.BatchRoutingSteps.OrderBy(s => s.StageSequence).ToList();
                var timeline = steps.Count > 0
                    ? string.Join(" -> ", steps.Select(s => $"[{s.StageSequence}.{s.StageName}: {FormatStepStatusVi(s.StepStatus)} ({s.PassedQty}/{s.TargetQty})]"))
                    : "Chưa khởi tạo bước công đoạn";

                return new WorkshopDispatchExportRowDto
                {
                    BatchId = b.BatchId,
                    BatchCode = b.BatchCode,
                    BatchType = b.BatchType.ToString(),
                    ParentBatchCode = b.ParentBatch?.BatchCode ?? string.Empty,
                    PoNumber = b.OrderItem?.CustomerOrder?.PoNumber ?? string.Empty,
                    CustomerName = b.OrderItem?.CustomerOrder?.Customer?.CompanyName ?? string.Empty,
                    EtdDate = b.OrderItem?.CustomerOrder?.EtdDate ?? DateTime.UtcNow.Date,
                    ProductCode = b.OrderItem?.Product?.ProductSku ?? string.Empty,
                    ProductName = b.OrderItem?.Product?.ProductName ?? string.Empty,
                    InitialQty = GetInitialBatchQty(b),
                    CurrentQty = b.BatchQty,
                    CurrentStageSeq = b.CurrentStageSeq,
                    CurrentStageName = GetCurrentStageLabel(b),
                    BatchStatus = b.BatchStatus.ToString(),
                    IsOverdriver = b.IsOverdriver,
                    HoldPointStageSeq = b.HoldPointStageSeq,
                    GoodsIssuedUnlocked = b.GoodsIssuedUnlocked,
                    PassedStagesCount = steps.Count(s => s.StepStatus == StepStatusEnum.PASSED),
                    TotalStagesCount = steps.Count,
                    RoutingTimelineSummary = timeline,
                    CreatedAt = b.CreatedAt
                };
            })
            .ToList();
    }

    private async Task<QualityAnalyticsFilterDto> ValidateAndNormalizeFilterAsync(
        QualityAnalyticsFilterDto? filter,
        CancellationToken cancellationToken)
    {
        var activeFilter = filter ?? new QualityAnalyticsFilterDto();

        var validator = new Validators.ProductionTracking.QualityAnalyticsFilterValidator();
        var validationResult = await validator.ValidateAsync(activeFilter, cancellationToken);
        if (!validationResult.IsValid)
        {
            throw new FluentValidation.ValidationException(validationResult.Errors);
        }

        if (activeFilter.OrderId.HasValue)
        {
            var existingOrder = await _unitOfWork.OrderItems.GetOrderByIdAsync(activeFilter.OrderId.Value, cancellationToken);
            if (existingOrder == null)
            {
                throw AppException.NotFound(
                    "Không tìm thấy đơn hàng được chọn để thống kê chất lượng sản xuất.");
            }
        }

        var normalizedToDate = activeFilter.ToDate.HasValue && activeFilter.ToDate.Value.TimeOfDay == TimeSpan.Zero
            ? activeFilter.ToDate.Value.Date.AddDays(1).AddTicks(-1)
            : activeFilter.ToDate;

        return new QualityAnalyticsFilterDto
        {
            OrderId = activeFilter.OrderId,
            FromDate = activeFilter.FromDate,
            ToDate = normalizedToDate,
            WoodType = activeFilter.WoodType,
            StageSequence = activeFilter.StageSequence,
            TopN = activeFilter.TopN
        };
    }

    private static string ResolveWoodType(DefectLog dl)
        => ResolveOrderItemWoodType(dl.QcInspection?.BatchRoutingStep?.ProductionBatch?.OrderItem);

    private static string ResolveOrderItemWoodType(OrderItem? orderItem)
    {
        var woodSpecies = orderItem?.Product?.WoodSpecies;
        if (!string.IsNullOrWhiteSpace(woodSpecies))
        {
            return woodSpecies.Trim();
        }

        var lumberMaterial = orderItem?.BomHeader?.BomDetails?
            .Select(bd => bd.Material)
            .FirstOrDefault(m => m != null && m.MaterialGroup == MaterialGroupEnum.LUMBER);

        if (!string.IsNullOrWhiteSpace(lumberMaterial?.MaterialName))
        {
            return lumberMaterial!.MaterialName.Trim();
        }

        return "Gỗ tự nhiên tiêu chuẩn";
    }

    private static string FormatStepStatusVi(StepStatusEnum status) => status switch
    {
        StepStatusEnum.PASSED => "Đạt",
        StepStatusEnum.IN_PROGRESS => "Đang làm",
        StepStatusEnum.BLOCKED => "Bị chặn",
        StepStatusEnum.WAITING => "Chờ",
        _ => status.ToString()
    };

    private static string ResolveHoldPointStageName(ProductionBatch? batch, int holdPointSeq)
    {
        var stepName = batch?.BatchRoutingSteps?
            .FirstOrDefault(s => s.StageSequence == holdPointSeq)?.StageName;

        if (!string.IsNullOrWhiteSpace(stepName))
        {
            return stepName.Trim();
        }

        return $"Trạm dừng kiểm soát (Công đoạn {holdPointSeq})";
    }

    private static int GetInitialBatchQty(ProductionBatch batch)
    {
        var firstStepTarget = batch.BatchRoutingSteps
            .OrderBy(s => s.StageSequence)
            .FirstOrDefault()?.TargetQty ?? 0;

        return firstStepTarget > 0 ? firstStepTarget : batch.BatchQty;
    }

    private static string GetCurrentStageLabel(ProductionBatch batch)
    {
        var currentStep = batch.BatchRoutingSteps
            .OrderBy(s => s.StageSequence)
            .FirstOrDefault(s => s.StageSequence == batch.CurrentStageSeq);

        if (!string.IsNullOrWhiteSpace(currentStep?.StageName))
        {
            return currentStep.StageName;
        }

        return $"Công đoạn {batch.CurrentStageSeq}";
    }

    private async Task<int> GetEtdWarningDaysAsync()
    {
        var parsedDays = await _unitOfWork.SystemConfigs.GetIntConfigAsync(SystemConfigKeys.EtdWarningDays, DefaultEtdWarningDays);
        return parsedDays > 0 ? parsedDays : DefaultEtdWarningDays;
    }
}
