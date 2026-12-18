using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using WMMS.Application.DTOs.System;
using WMMS.Application.Interfaces.External;
using WMMS.Application.Interfaces.Services;
using WMMS.Domain.Constants;
using WMMS.Infrastructure.Persistence;

namespace WMMS.Infrastructure.Services.System;
/// <summary>
/// Triển khai hợp nhất <see cref="INotificationHubService"/>:
/// vừa lưu trữ bền vững vào bảng <c>notifications</c> qua <see cref="ISystemNotificationService"/>,
/// vừa phát thời gian thực qua <see cref="IRealtimeNotificationDispatcher"/> tới đúng <c>TargetRole</c>.
/// </summary>
public class NotificationHubService : INotificationHubService
{
    private readonly ISystemNotificationService _notificationService;
    private readonly WmmsDbContext _dbContext;
    private readonly IRealtimeNotificationDispatcher? _realtimeDispatcher;

    /// <summary>Khởi tạo dịch vụ lưu trữ và phát thông báo nhiệm vụ thời gian thực.</summary>
    public NotificationHubService(
        ISystemNotificationService notificationService,
        WmmsDbContext dbContext,
        IRealtimeNotificationDispatcher? realtimeDispatcher = null)
    {
        _notificationService = notificationService;
        _dbContext = dbContext;
        _realtimeDispatcher = realtimeDispatcher;
    }

    /// <inheritdoc />
    public async Task NotifyOrderSpaceCreatedAsync(
        string spaceKey,
        string poNumber,
        string customerName,
        int totalUnits,
        int lineItemsCount,
        CancellationToken cancellationToken = default)
    {
        await SaveAndPushAsync(new CreateSystemNotificationRequest
        {
            TargetRole = RoleConstants.Planner,
            EventType = "ORDER_CONFIRMED",
            Title = $"Đơn hàng mới {poNumber} cần lập BOM",
            Message = $"Kinh doanh vừa hoàn tất bóc tách & xác nhận đơn hàng {poNumber} ({customerName} — {totalUnits} SP, {lineItemsCount} mã hàng). Vui lòng thiết lập định mức BOM và đối chiếu tồn kho.",
            ReferenceCode = poNumber,
            SpaceKey = spaceKey,
            ActionUrl = !string.IsNullOrWhiteSpace(spaceKey)
                ? $"/orders/spaces/{Uri.EscapeDataString(spaceKey)}"
                : "/orders"
        }, cancellationToken);
    }

    /// <inheritdoc />
    public async Task NotifyBomApprovedAsync(
        long bomId,
        string productSku,
        bool hasShortage,
        CancellationToken cancellationToken = default)
    {
        var (orderId, spaceKey, poNumber) = await TryResolveOrderContextByBomIdAsync(bomId, cancellationToken);
        if (!hasShortage)
        {
            var actionUrl = BuildWarehouseIssueUrl(orderId, spaceKey);

            await SaveAndPushAsync(new CreateSystemNotificationRequest
            {
                TargetRole = RoleConstants.Warehouse,
                EventType = "BOM_READY_FOR_ISSUE",
                Title = $"BOM #{bomId} ({productSku}) đủ vật tư khả dụng",
                Message = $"Định mức BOM #{bomId} của mã SP {productSku} đã chốt đủ vật tư khả dụng. Vui lòng kiểm tra cấp phát xuất kho khi đơn hàng đã khóa vật tư.",
                ReferenceCode = !string.IsNullOrWhiteSpace(poNumber) ? poNumber : productSku,
                SpaceKey = spaceKey,
                ActionUrl = actionUrl
            }, cancellationToken);
        }
        else
        {
            // Vẫn phát tín hiệu SignalR đồng bộ trạng thái BOM_WAITING_FOR_MATERIALS cho màn hình Order Space & BOM
            await BroadcastRealtimeSyncAsync(
                "BOM_WAITING_FOR_MATERIALS",
                spaceKey,
                !string.IsNullOrWhiteSpace(poNumber) ? poNumber : productSku,
                !string.IsNullOrWhiteSpace(spaceKey) ? $"/orders/spaces/{Uri.EscapeDataString(spaceKey)}" : null,
                cancellationToken);
        }
    }

    /// <inheritdoc />
    public async Task NotifyPurchaseRequestCreatedAsync(
        string prCode,
        string? poNumber,
        string? spaceKey,
        int shortageMaterialCount,
        long? actorUserId = null,
        CancellationToken cancellationToken = default)
    {
        var orderLabel = !string.IsNullOrWhiteSpace(poNumber) ? $" cho đơn {poNumber}" : string.Empty;
        await SaveAndPushAsync(new CreateSystemNotificationRequest
        {
            TargetRole = RoleConstants.Owner,
            EventType = "PR_CREATED",
            Title = $"Phiếu mua hàng {prCode} chờ phê duyệt",
            Message = $"Phát hiện thiếu {shortageMaterialCount} loại vật tư{orderLabel} sau khi xử lý BOM. Chủ xưởng vui lòng xem xét và phê duyệt phiếu yêu cầu mua hàng {prCode}.",
            ReferenceCode = prCode,
            SpaceKey = spaceKey,
            ActionUrl = "/purchasing/requisitions",
            CreatedBy = actorUserId
        }, cancellationToken);
    }

    /// <inheritdoc />
    public async Task NotifyPurchaseRequestDecidedAsync(
        string prCode,
        bool approved,
        string? reasonOrNotes,
        CancellationToken cancellationToken = default)
    {
        if (approved)
        {
            await SaveAndPushAsync(new CreateSystemNotificationRequest
            {
                TargetRole = RoleConstants.Purchasing,
                EventType = "PR_APPROVED",
                Title = $"Phiếu {prCode} đã duyệt — cần mua sắm",
                Message = $"Chủ xưởng đã phê duyệt phiếu yêu cầu mua hàng {prCode}. Bộ phận Thu mua vui lòng phân nhóm nhà cung cấp và phát hành đơn đặt hàng (PO).",
                ReferenceCode = prCode,
                ActionUrl = "/purchasing/orders"
            }, cancellationToken);
        }
        else
        {
            var resolvedSpaceKey = await TryResolveSpaceKeyFromPrAsync(prCode, cancellationToken);
            var actionUrl = !string.IsNullOrWhiteSpace(resolvedSpaceKey)
                ? $"/bom?spaceKey={Uri.EscapeDataString(resolvedSpaceKey)}"
                : "/orders";

            await SaveAndPushAsync(new CreateSystemNotificationRequest
            {
                TargetRole = RoleConstants.Planner,
                EventType = "PR_REJECTED",
                Title = $"Phiếu {prCode} bị từ chối — cần làm lại BOM",
                Message = $"Chủ xưởng không phê duyệt phiếu mua hàng {prCode}. Lý do: {reasonOrNotes ?? "Cần rà soát lại định mức vật tư"}. Vui lòng điều chỉnh lại BOM và gửi duyệt lại.",
                ReferenceCode = prCode,
                SpaceKey = resolvedSpaceKey,
                ActionUrl = actionUrl
            }, cancellationToken);
        }
    }

    /// <inheritdoc />
    public async Task NotifyPurchaseOrderChangedAsync(
        string poCode,
        string supplierName,
        DateTime expectedArrivalDate,
        bool isNew,
        CancellationToken cancellationToken = default)
    {
        var actionUrl = !string.IsNullOrWhiteSpace(poCode)
            ? $"/warehouse/receipts?poCode={Uri.EscapeDataString(poCode.Trim())}"
            : "/warehouse/receipts";

        await SaveAndPushAsync(new CreateSystemNotificationRequest
        {
            TargetRole = RoleConstants.Warehouse,
            EventType = isNew ? "PO_ISSUED" : "PO_ETA_UPDATED",
            Title = isNew
                ? $"Đơn mua hàng {poCode} mới chờ nhập kho"
                : $"Cập nhật lịch giao đơn PO {poCode}",
            Message = isNew
                ? $"Bộ phận Thu mua đã phát hành đơn mua hàng {poCode} ({supplierName}), dự kiến giao ngày {expectedArrivalDate:dd/MM/yyyy}. Thủ kho vui lòng chuẩn bị tiếp nhận nhập kho."
                : $"Đơn mua hàng {poCode} ({supplierName}) đã cập nhật ngày giao hàng dự kiến sang {expectedArrivalDate:dd/MM/yyyy}.",
            ReferenceCode = poCode,
            ActionUrl = actionUrl
        }, cancellationToken);
    }

    /// <inheritdoc />
    public async Task NotifyOrderReadyForGoodsIssueAsync(
        string poNumber,
        string? spaceKey,
        int readyItemsCount,
        long? actorUserId = null,
        CancellationToken cancellationToken = default)
    {
        var (orderId, resolvedSpaceKey) = await TryResolveOrderContextByPoOrSpaceAsync(poNumber, spaceKey, cancellationToken);
        var actionUrl = BuildWarehouseIssueUrl(orderId, resolvedSpaceKey);

        await SaveAndPushAsync(new CreateSystemNotificationRequest
        {
            TargetRole = RoleConstants.Warehouse,
            EventType = "READY_FOR_GOODS_ISSUE",
            Title = $"Đơn {poNumber} đủ vật tư — chờ xuất kho",
            Message = $"Đơn hàng {poNumber} đã đối chiếu & khóa đủ 100% vật tư ({readyItemsCount} mã sản phẩm). Thủ kho vui lòng xác nhận xuất kho cấp phát xuống xưởng.",
            ReferenceCode = poNumber,
            SpaceKey = resolvedSpaceKey,
            ActionUrl = actionUrl,
            CreatedBy = actorUserId
        }, cancellationToken);
    }

    /// <inheritdoc />
    public async Task NotifyOverdriveGoodsIssueRequiredAsync(
        long orderId,
        string poNumber,
        string? spaceKey,
        string productSku,
        int releasedQty,
        bool isOverdriver,
        long? actorUserId = null,
        CancellationToken cancellationToken = default)
    {
        var resolvedSpaceKey = !string.IsNullOrWhiteSpace(spaceKey)
            ? spaceKey
            : await TryResolveSpaceKeyByPoNumberAsync(poNumber, cancellationToken);

        var actionUrl = orderId > 0
            ? (!string.IsNullOrWhiteSpace(resolvedSpaceKey)
                ? $"/warehouse/issues/{orderId}?spaceKey={Uri.EscapeDataString(resolvedSpaceKey)}"
                : $"/warehouse/issues/{orderId}")
            : "/warehouse/issues";

        await SaveAndPushAsync(new CreateSystemNotificationRequest
        {
            TargetRole = RoleConstants.Warehouse,
            EventType = isOverdriver ? "OVERDRIVE_GOODS_ISSUE_REQUIRED" : "READY_FOR_GOODS_ISSUE",
            Title = isOverdriver
                ? $"Đơn {poNumber} cần xuất kho trước (Overdrive)"
                : $"Đơn {poNumber} chờ xuất kho sản xuất",
            Message = isOverdriver
                ? $"Tổ trưởng vừa phát hành lệnh chạy trước (Overdrive) {releasedQty} SP cho mã {productSku} (đơn {poNumber}). Thủ kho vui lòng xác nhận xuất kho trước phần vật tư đã giữ chỗ để mở khóa gia công."
                : $"Lệnh sản xuất {releasedQty} SP cho mã {productSku} (đơn {poNumber}) đang chờ Thủ kho xác nhận xuất kho cấp phát xuống xưởng.",
            ReferenceCode = poNumber,
            SpaceKey = resolvedSpaceKey,
            ActionUrl = actionUrl,
            CreatedBy = actorUserId
        }, cancellationToken);
    }

    /// <inheritdoc />
    public async Task NotifyGoodsReceiptCommittedAsync(
        string grnCode,
        string poCode,
        int allocatedOrderCount,
        IReadOnlyList<string> readyOrderPoNumbers,
        CancellationToken cancellationToken = default)
    {
        if (!string.IsNullOrWhiteSpace(poCode))
        {
            await SaveAndPushAsync(new CreateSystemNotificationRequest
            {
                TargetRole = RoleConstants.Purchasing,
                EventType = "GRN_COMMITTED",
                Title = $"Đã nhập kho phiếu {grnCode} ({poCode})",
                Message = allocatedOrderCount > 0
                    ? $"Thủ kho đã xác nhận nhập kho phiếu {grnCode} cho đơn mua hàng {poCode} và tự động phân bổ vật tư cho {allocatedOrderCount} đơn hàng sản xuất."
                    : $"Thủ kho đã xác nhận nhập kho phiếu {grnCode} cho đơn mua hàng {poCode}.",
                ReferenceCode = poCode,
                ActionUrl = "/purchasing/orders"
            }, cancellationToken);
        }
        if (readyOrderPoNumbers != null && readyOrderPoNumbers.Count > 0)
        {
            var distinctPos = readyOrderPoNumbers
                .Where(p => !string.IsNullOrWhiteSpace(p))
                .Select(p => p.Trim())
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .ToList();

            foreach (var readyPo in distinctPos)
            {
                var (resolvedOrderId, resolvedSpaceKey) = await TryResolveOrderContextByPoOrSpaceAsync(readyPo, null, cancellationToken);
                var actionUrl = BuildWarehouseIssueUrl(resolvedOrderId, resolvedSpaceKey);

                await SaveAndPushAsync(new CreateSystemNotificationRequest
                {
                    TargetRole = RoleConstants.Warehouse,
                    EventType = "GRN_READY_FOR_ISSUE",
                    Title = $"Đơn {readyPo} đã nhập đủ đồ — chờ xuất kho",
                    Message = $"Phiếu nhập kho {grnCode} (thuộc PO: {poCode}) đã bổ sung đủ 100% vật tư cho đơn {readyPo}. Thủ kho vui lòng vào Xuất kho cấp phát để bàn giao xuống xưởng.",
                    ReferenceCode = readyPo,
                    SpaceKey = resolvedSpaceKey,
                    ActionUrl = actionUrl
                }, cancellationToken);
            }
        }
        else
        {
            // Luôn phát tín hiệu đồng bộ để màn hình Lịch sử kho & Tồn kho tự cập nhật ngay cả khi nhận một phần (Partial GRN)
            await BroadcastRealtimeSyncAsync(
                "GRN_COMMITTED",
                null,
                grnCode,
                "/warehouse/history",
                cancellationToken);
        }
    }

    /// <inheritdoc />
    public async Task NotifyMaterialsIssuedToShopAsync(
        long orderId,
        string poNumber,
        string? spaceKey,
        int issuedLinesCount,
        int unlockedBatchesCount,
        long? actorUserId = null,
        CancellationToken cancellationToken = default)
    {
        var resolvedSpaceKey = !string.IsNullOrWhiteSpace(spaceKey)
            ? spaceKey
            : await TryResolveSpaceKeyByOrderIdAsync(orderId, cancellationToken);

        var actionUrl = !string.IsNullOrWhiteSpace(resolvedSpaceKey)
            ? $"/orders/spaces/{Uri.EscapeDataString(resolvedSpaceKey)}"
            : "/orders";

        await SaveAndPushAsync(new CreateSystemNotificationRequest
        {
            TargetRole = RoleConstants.Leader,
            EventType = "GOODS_ISSUED_TO_SHOP",
            Title = $"Đơn {poNumber} đã xuất kho đủ đồ — bắt đầu sản xuất",
            Message = unlockedBatchesCount > 0
                ? $"Thủ kho đã xuất kho cấp phát vật tư cho đơn {poNumber} và mở khóa {unlockedBatchesCount} lô sản xuất. Tổ trưởng vui lòng tiếp tục điều hành gia công!"
                : $"Thủ kho đã xác nhận xuất kho cấp phát đủ vật tư ({issuedLinesCount} dòng) cho đơn {poNumber}. Tổ trưởng có thể phát hành lô và bắt đầu sản xuất!",
            ReferenceCode = poNumber,
            SpaceKey = resolvedSpaceKey,
            ActionUrl = actionUrl,
            CreatedBy = actorUserId
        }, cancellationToken);
    }

    /// <inheritdoc />
    public Task NotifyProductionOrderReleasedAsync(
        long orderItemId,
        string poNumber,
        string productSku,
        int totalBatches,
        int totalQty,
        bool isOverdriver,
        CancellationToken cancellationToken = default)
    {
        // Thông báo chi tiết theo từng lô đang hoạt động sẽ được phát trực tiếp tới bộ phận QC qua NotifyQcInspectionRequiredAsync
        return Task.CompletedTask;
    }

    /// <inheritdoc />
    public async Task NotifyQcInspectionRequiredAsync(
        long batchId,
        string batchCode,
        long orderItemId,
        int stageSequence,
        string stageName,
        int batchQty,
        long? actorUserId = null,
        string? leaderNote = null,
        CancellationToken cancellationToken = default)
    {
        var (spaceKey, poNumber) = await TryResolveOrderContextByItemIdAsync(orderItemId, cancellationToken);
        var actionUrl = !string.IsNullOrWhiteSpace(spaceKey)
            ? $"/production/progress?spaceKey={Uri.EscapeDataString(spaceKey)}&orderItemId={orderItemId}"
            : "/orders";
        var notePart = !string.IsNullOrWhiteSpace(leaderNote)
            ? $" Ghi chú tổ trưởng: {leaderNote.Trim()}."
            : string.Empty;

        await SaveAndPushAsync(new CreateSystemNotificationRequest
        {
            TargetRole = RoleConstants.Qc,
            EventType = "QC_INSPECTION_REQUIRED",
            Title = $"Đơn xác nhận hoàn thiện lô {batchCode} — Chờ QC kiểm tra (CĐ {stageSequence})",
            Message = $"Tổ trưởng vừa xác nhận hoàn thiện {batchQty} SP lô {batchCode}{(string.IsNullOrWhiteSpace(poNumber) ? string.Empty : $" (Đơn {poNumber})")} tại công đoạn {stageSequence} ({stageName}). Bộ phận QC vui lòng vào kiểm tra chất lượng.{notePart}",
            ReferenceCode = batchCode,
            SpaceKey = spaceKey,
            ActionUrl = actionUrl,
            CreatedBy = actorUserId
        }, cancellationToken);
    }

    /// <inheritdoc />
    public async Task NotifyQcInspectionCompletedAsync(
        long batchId,
        string batchCode,
        long orderItemId,
        int stageSequence,
        string stageName,
        int passQty,
        int failQty,
        string? spawnedSubBatchCode,
        bool requiresScrapReplenishment,
        long? actorUserId = null,
        string? defectDescription = null,
        CancellationToken cancellationToken = default)
    {
        var (spaceKey, poNumber) = await TryResolveOrderContextByItemIdAsync(orderItemId, cancellationToken);
        var actionUrl = !string.IsNullOrWhiteSpace(spaceKey)
            ? $"/production/progress?spaceKey={Uri.EscapeDataString(spaceKey)}&orderItemId={orderItemId}"
            : "/orders";
        var defectPart = failQty > 0 && !string.IsNullOrWhiteSpace(defectDescription)
            ? $" Mô tả chi tiết lỗi: {defectDescription.Trim()}."
            : string.Empty;

        if (passQty > 0 || failQty > 0 || !string.IsNullOrWhiteSpace(spawnedSubBatchCode))
        {
            var title = failQty == 0
                ? $"Lô {batchCode} đã ĐẠT kiểm tra SP công đoạn {stageSequence}"
                : $"Kiểm tra SP phát hiện lỗi lô {batchCode} (Đạt {passQty}, Lỗi {failQty})";

            var message = failQty == 0
                ? $"Bộ phận kiểm tra SP đã nghiệm thu ĐẠT {passQty} SP cho lô {batchCode} tại {stageName}. Tổ trưởng vui lòng tiếp tục chuyển sang công đoạn kế tiếp hoặc nhập kho thành phẩm."
                : (!string.IsNullOrWhiteSpace(spawnedSubBatchCode)
                    ? $"Kiểm tra SP nghiệm thu lô {batchCode} tại {stageName}: Đạt {passQty} SP, tách lô phụ sửa chữa {spawnedSubBatchCode} ({failQty} SP lỗi).{defectPart} Tổ trưởng vui lòng tiếp tục lô chính và cho sửa chữa lô phụ."
                    : $"Kiểm tra SP nghiệm thu lô {batchCode} tại {stageName}: Đạt {passQty} SP, ghi nhận {failQty} SP phế phẩm hỏng hẳn.{defectPart}");

            await SaveAndPushAsync(new CreateSystemNotificationRequest
            {
                TargetRole = RoleConstants.Leader,
                EventType = failQty == 0 ? "QC_PASSED" : "QC_BRANCHED_REWORK",
                Title = title,
                Message = message,
                ReferenceCode = batchCode,
                SpaceKey = spaceKey,
                ActionUrl = actionUrl,
                CreatedBy = actorUserId
            }, cancellationToken);
        }

        if (requiresScrapReplenishment && failQty > 0)
        {
            await SaveAndPushAsync(new CreateSystemNotificationRequest
            {
                TargetRole = RoleConstants.Owner,
                EventType = "SCRAP_REPLENISH_REQUIRED",
                Title = $"Cần duyệt bù {failQty} phế phẩm ({batchCode})",
                Message = $"Lô {batchCode}{(string.IsNullOrWhiteSpace(poNumber) ? string.Empty : $" (Đơn {poNumber})")} phát sinh {failQty} phế phẩm không thể sửa chữa tại {stageName}.{defectPart} Chủ xưởng vui lòng xem xét cấp bù vật tư / phát hành lô bù.",
                ReferenceCode = batchCode,
                SpaceKey = spaceKey,
                ActionUrl = actionUrl,
                CreatedBy = actorUserId
            }, cancellationToken);
        }
    }

    /// <inheritdoc />
    public async Task NotifyHoldPointOverrideRequestedAsync(
        string batchCode,
        int holdPointStageSeq,
        string requesterName,
        string justification,
        CancellationToken cancellationToken = default)
    {
        var (spaceKey, orderItemId) = await TryResolveBatchContextByCodeAsync(batchCode, cancellationToken);
        var actionUrl = !string.IsNullOrWhiteSpace(spaceKey) && orderItemId > 0
            ? $"/production/progress?spaceKey={Uri.EscapeDataString(spaceKey)}&orderItemId={orderItemId}"
            : "/orders";

        await SaveAndPushAsync(new CreateSystemNotificationRequest
        {
            TargetRole = RoleConstants.Owner,
            EventType = "HOLD_POINT_OVERDRIVE_REQUESTED",
            Title = $"Yêu cầu duyệt chạy trước (Overdrive) lô {batchCode}",
            Message = $"Tổ trưởng {requesterName} gửi yêu cầu chạy trước (Overdrive) theo vật tư hiện có cho lô {batchCode}. Lý do: {justification}",
            ReferenceCode = batchCode,
            SpaceKey = spaceKey,
            ActionUrl = actionUrl
        }, cancellationToken);
    }

    /// <inheritdoc />
    public async Task NotifyHoldPointOverrideDecidedAsync(
        string batchCode,
        int holdPointStageSeq,
        bool isApproved,
        string approverName,
        string justification,
        CancellationToken cancellationToken = default)
    {
        var (spaceKey, orderItemId) = await TryResolveBatchContextByCodeAsync(batchCode, cancellationToken);
        var actionUrl = !string.IsNullOrWhiteSpace(spaceKey) && orderItemId > 0
            ? $"/production/progress?spaceKey={Uri.EscapeDataString(spaceKey)}&orderItemId={orderItemId}"
            : "/orders";

        var decisionVi = isApproved ? "PHÊ DUYỆT" : "TỪ CHỐI";
        await SaveAndPushAsync(new CreateSystemNotificationRequest
        {
            TargetRole = RoleConstants.Leader,
            EventType = isApproved ? "HOLD_POINT_OVERDRIVE_APPROVED" : "HOLD_POINT_OVERDRIVE_REJECTED",
            Title = $"Chủ xưởng đã {decisionVi} chạy trước lô {batchCode}",
            Message = $"Yêu cầu chạy trước (Overdrive) cho lô {batchCode} đã được Chủ xưởng {approverName} {decisionVi}. Ghi chú: {justification}",
            ReferenceCode = batchCode,
            SpaceKey = spaceKey,
            ActionUrl = actionUrl
        }, cancellationToken);
    }

    /// <inheritdoc />
    public async Task NotifyScrapReplenishmentRequestedAsync(
        long orderItemId,
        string poNumber,
        string productSku,
        int scrappedQty,
        bool isFullyCovered,
        string? prCode,
        long? actorUserId = null,
        CancellationToken cancellationToken = default)
    {
        var (spaceKey, _) = await TryResolveOrderContextByItemIdAsync(orderItemId, cancellationToken);
        var msg = isFullyCovered
            ? $"Đã lập đơn đối chiếu cấp bù {scrappedQty} SP phế phẩm ({productSku} - {poNumber}). Đủ nguyên liệu từ định mức hao hụt / kho, chờ Chủ xưởng phê duyệt phát hành lô bù chạy tiếp."
            : $"Đã lập đơn đối chiếu cấp bù {scrappedQty} SP phế phẩm ({productSku} - {poNumber}). Thiếu vật tư{(string.IsNullOrWhiteSpace(prCode) ? string.Empty : $" (đã tạo {prCode})")}, chờ Chủ xưởng duyệt mua bổ sung.";

        await SaveAndPushAsync(new CreateSystemNotificationRequest
        {
            TargetRole = RoleConstants.Owner,
            EventType = "SCRAP_REPLENISH_REQUESTED",
            Title = $"Đơn đối chiếu cấp bù {scrappedQty} SP ({productSku})",
            Message = msg,
            ReferenceCode = prCode ?? productSku,
            SpaceKey = spaceKey,
            ActionUrl = "/production/replacement-approvals",
            CreatedBy = actorUserId
        }, cancellationToken);
    }

    /// <inheritdoc />
    public async Task NotifyScrapReplenishmentApprovedAsync(
        long orderItemId,
        string poNumber,
        string productSku,
        int scrappedQty,
        bool isFullyCovered,
        string? prCode,
        long? actorUserId = null,
        CancellationToken cancellationToken = default)
    {
        var (spaceKey, resolvedPo) = await TryResolveOrderContextByItemIdAsync(orderItemId, cancellationToken);
        var effectivePo = !string.IsNullOrWhiteSpace(poNumber) ? poNumber : (resolvedPo ?? productSku);
        var actionUrl = !string.IsNullOrWhiteSpace(spaceKey)
            ? $"/production/progress?spaceKey={Uri.EscapeDataString(spaceKey)}&orderItemId={orderItemId}"
            : "/orders";

        await SaveAndPushAsync(new CreateSystemNotificationRequest
        {
            TargetRole = RoleConstants.Leader,
            EventType = "SCRAP_REPLENISH_APPROVED",
            Title = $"Chủ xưởng đã duyệt cấp bù {scrappedQty} SP ({productSku})",
            Message = isFullyCovered
                ? $"Chủ xưởng đã phê duyệt cấp bù {scrappedQty} SP ({productSku} - {effectivePo}). Đang chờ Thủ kho xác nhận xuất kho vật tư bù để mở khóa sản xuất."
                : $"Chủ xưởng đã phê duyệt cấp bù {scrappedQty} SP ({productSku} - {effectivePo}) kèm đơn mua bổ sung{(string.IsNullOrWhiteSpace(prCode) ? string.Empty : $" {prCode}")}.",
            ReferenceCode = prCode ?? productSku,
            SpaceKey = spaceKey,
            ActionUrl = actionUrl,
            CreatedBy = actorUserId
        }, cancellationToken);

        if (isFullyCovered)
        {
            var (orderId, whSpaceKey) = await TryResolveOrderContextByPoOrSpaceAsync(effectivePo, spaceKey, cancellationToken);
            var whActionUrl = BuildWarehouseIssueUrl(orderId, whSpaceKey ?? spaceKey);

            await SaveAndPushAsync(new CreateSystemNotificationRequest
            {
                TargetRole = RoleConstants.Warehouse,
                EventType = "SCRAP_REPLENISH_GOODS_ISSUE",
                Title = $"Cần xuất kho vật tư bù {scrappedQty} SP ({effectivePo})",
                Message = $"Chủ xưởng đã phê duyệt cấp bù {scrappedQty} SP mã {productSku} (đơn {effectivePo}) từ tồn kho sẵn có. Thủ kho vui lòng xác nhận xuất kho cấp phát để mở khóa lô sản xuất bù.",
                ReferenceCode = effectivePo,
                SpaceKey = whSpaceKey ?? spaceKey,
                ActionUrl = whActionUrl,
                CreatedBy = actorUserId
            }, cancellationToken);
        }
        else if (!string.IsNullOrWhiteSpace(prCode))
        {
            await SaveAndPushAsync(new CreateSystemNotificationRequest
            {
                TargetRole = RoleConstants.Purchasing,
                EventType = "PR_APPROVED",
                Title = $"Phiếu mua bù {prCode} đã duyệt — cần mua sắm",
                Message = $"Chủ xưởng đã phê duyệt cấp bù {scrappedQty} SP mã {productSku} (đơn {effectivePo}) kèm phiếu yêu cầu mua hàng {prCode}. Bộ phận Thu mua vui lòng liên hệ nhà cung cấp và phát hành PO.",
                ReferenceCode = prCode,
                SpaceKey = spaceKey,
                ActionUrl = "/purchasing/orders",
                CreatedBy = actorUserId
            }, cancellationToken);
        }
    }

    /// <inheritdoc />
    public async Task NotifyBatchReadyForFinishedGoodsAsync(
        long batchId,
        string batchCode,
        long orderItemId,
        int readyQty,
        long? actorUserId = null,
        CancellationToken cancellationToken = default)
    {
        var (spaceKey, poNumber) = await TryResolveOrderContextByItemIdAsync(orderItemId, cancellationToken);
        var actionUrl = !string.IsNullOrWhiteSpace(spaceKey)
            ? $"/production/progress?spaceKey={Uri.EscapeDataString(spaceKey)}&orderItemId={orderItemId}"
            : "/warehouse/finished-goods";

        await SaveAndPushAsync(new CreateSystemNotificationRequest
        {
            TargetRole = RoleConstants.Warehouse,
            EventType = "FINISHED_GOODS_READY",
            Title = $"Lô {batchCode} ({readyQty} SP) chờ nhập Kho thành phẩm",
            Message = $"Lô {batchCode}{(string.IsNullOrWhiteSpace(poNumber) ? string.Empty : $" (Đơn {poNumber})")} đã vượt qua cổng KCS công đoạn cuối cùng ({readyQty} SP đạt chuẩn), sẵn sàng bàn giao nhập Kho thành phẩm.",
            ReferenceCode = batchCode,
            SpaceKey = spaceKey,
            ActionUrl = actionUrl,
            CreatedBy = actorUserId
        }, cancellationToken);
    }

    /// <inheritdoc />
    public async Task NotifyFinishedGoodsReceivedAsync(
        long batchId,
        string batchCode,
        long orderItemId,
        string poNumber,
        string? spaceKey,
        string productSku,
        string productName,
        int receivedQty,
        string? warehouseLocation,
        bool isOrderItemDone,
        bool isSalesOrderDone,
        long? actorUserId = null,
        CancellationToken cancellationToken = default)
    {
        var (itemSpaceKey, resolvedPo) = await TryResolveOrderContextByItemIdAsync(orderItemId, cancellationToken);
        var effectiveSpaceKey = !string.IsNullOrWhiteSpace(spaceKey) ? spaceKey : itemSpaceKey;
        var effectivePo = !string.IsNullOrWhiteSpace(poNumber) ? poNumber : (resolvedPo ?? batchCode);
        var locPart = !string.IsNullOrWhiteSpace(warehouseLocation)
            ? $" tại vị trí {warehouseLocation.Trim()}"
            : string.Empty;
        var skuLabel = !string.IsNullOrWhiteSpace(productSku) ? productSku : productName;
        var orderSpaceUrl = !string.IsNullOrWhiteSpace(effectiveSpaceKey)
            ? $"/orders/spaces/{Uri.EscapeDataString(effectiveSpaceKey)}"
            : "/orders";

        await SaveAndPushAsync(new CreateSystemNotificationRequest
        {
            TargetRole = RoleConstants.Warehouse,
            EventType = "FINISHED_GOODS_RECEIVED",
            Title = $"Đã nhập Kho thành phẩm lô {batchCode} ({receivedQty} SP)",
            Message = $"Lô {batchCode} ({receivedQty} SP mã {skuLabel} — đơn {effectivePo}){locPart} đã được xác nhận hoàn tất và ghi nhận vào Kho thành phẩm.",
            ReferenceCode = !string.IsNullOrWhiteSpace(effectivePo) ? effectivePo : batchCode,
            SpaceKey = effectiveSpaceKey,
            ActionUrl = "/warehouse/finished-goods",
            CreatedBy = actorUserId
        }, cancellationToken);

        if (isSalesOrderDone)
        {
            await SaveAndPushAsync(new CreateSystemNotificationRequest
            {
                TargetRole = RoleConstants.Owner,
                EventType = "SALES_ORDER_COMPLETED",
                Title = $"Đơn hàng {effectivePo} đã hoàn thành 100%",
                Message = $"Toàn bộ sản phẩm thuộc đơn hàng {effectivePo} đã hoàn tất sản xuất & nhập Kho thành phẩm (lô cuối: {batchCode} — {receivedQty} SP).",
                ReferenceCode = effectivePo,
                SpaceKey = effectiveSpaceKey,
                ActionUrl = orderSpaceUrl,
                CreatedBy = actorUserId
            }, cancellationToken);

            await SaveAndPushAsync(new CreateSystemNotificationRequest
            {
                TargetRole = RoleConstants.Sales,
                EventType = "SALES_ORDER_COMPLETED",
                Title = $"Đơn hàng {effectivePo} đã hoàn tất nhập kho thành phẩm",
                Message = $"Đơn hàng {effectivePo} đã sản xuất đủ 100% sản lượng đặt hàng và nhập Kho thành phẩm, sẵn sàng bàn giao cho khách hàng.",
                ReferenceCode = effectivePo,
                SpaceKey = effectiveSpaceKey,
                ActionUrl = orderSpaceUrl,
                CreatedBy = actorUserId
            }, cancellationToken);
        }
    }

    /// <inheritdoc />
    public async Task NotifyUnusedScrapReturnedToWarehouseAsync(
        long orderItemId,
        string poNumber,
        string? spaceKey,
        string productSku,
        string productName,
        string materialsSummary,
        int materialsCount,
        long? actorUserId = null,
        CancellationToken cancellationToken = default)
    {
        var (itemSpaceKey, resolvedPo) = await TryResolveOrderContextByItemIdAsync(orderItemId, cancellationToken);
        var effectiveSpaceKey = !string.IsNullOrWhiteSpace(spaceKey) ? spaceKey : itemSpaceKey;
        var effectivePo = !string.IsNullOrWhiteSpace(poNumber) ? poNumber : (resolvedPo ?? $"ITEM-{orderItemId}");
        var skuLabel = !string.IsNullOrWhiteSpace(productSku) ? productSku : productName;

        var title = $"Trả nguyên liệu hao hụt dư về kho ({skuLabel})";
        var message = $"Sản phẩm {skuLabel} (đơn {effectivePo}) đã hoàn thành 100% sản lượng. Hệ thống đã tự động cộng trả {materialsCount} loại nguyên liệu hao hụt dư về kho (lưu lịch sử Trả nguyên liệu): {materialsSummary}.";

        await SaveAndPushAsync(new CreateSystemNotificationRequest
        {
            TargetRole = RoleConstants.Warehouse,
            EventType = "UNUSED_SCRAP_RETURNED",
            Title = title,
            Message = message,
            ReferenceCode = effectivePo,
            SpaceKey = effectiveSpaceKey,
            ActionUrl = "/warehouse/history?tab=daily&txType=IN_RETURN",
            CreatedBy = actorUserId
        }, cancellationToken);

        await SaveAndPushAsync(new CreateSystemNotificationRequest
        {
            TargetRole = RoleConstants.Owner,
            EventType = "UNUSED_SCRAP_RETURNED",
            Title = title,
            Message = message,
            ReferenceCode = effectivePo,
            SpaceKey = effectiveSpaceKey,
            ActionUrl = "/warehouse/history?tab=daily&txType=IN_RETURN",
            CreatedBy = actorUserId
        }, cancellationToken);
    }

    /// <inheritdoc />
    public async Task BroadcastRealtimeSyncAsync(
        string eventType,
        string? spaceKey = null,
        string? referenceCode = null,
        string? actionUrl = null,
        CancellationToken cancellationToken = default)
    {
        if (_realtimeDispatcher == null)
        {
            return;
        }

        await _realtimeDispatcher.BroadcastRealtimeDataChangedAsync(
            eventType,
            spaceKey,
            referenceCode,
            actionUrl,
            cancellationToken);
    }

    private async Task SaveAndPushAsync(CreateSystemNotificationRequest request, CancellationToken ct)
    {
        // Bảo vệ chống tràn cột notifications.title (255) và notifications.message (1000) khi tóm tắt nhiều dòng lỗi
        if (!string.IsNullOrEmpty(request.Title) && request.Title.Length > 250)
        {
            request.Title = request.Title.Substring(0, 247) + "...";
        }
        if (!string.IsNullOrEmpty(request.Message) && request.Message.Length > 980)
        {
            request.Message = request.Message.Substring(0, 977) + "...";
        }

        var saved = await _notificationService.CreateNotificationAsync(request, ct);
        if (saved == null || _realtimeDispatcher == null)
        {
            return;
        }

        await _realtimeDispatcher.DispatchNotificationAsync(saved, ct);
    }

    /// <summary>Tạo đường dẫn trực tiếp tới màn hình Chi tiết xuất kho cấp phát của đơn hàng (<c>/warehouse/issues/{orderId}</c>).</summary>
    private static string BuildWarehouseIssueUrl(long orderId, string? spaceKey)
    {
        if (orderId <= 0)
        {
            return "/warehouse/issues";
        }

        return !string.IsNullOrWhiteSpace(spaceKey)
            ? $"/warehouse/issues/{orderId}?spaceKey={Uri.EscapeDataString(spaceKey)}"
            : $"/warehouse/issues/{orderId}";
    }

    /// <summary>Truy vấn OrderId và SpaceKey từ mã PO hoặc SpaceKey phục vụ điều hướng thẳng vào đơn hàng cần xuất kho.</summary>
    private async Task<(long OrderId, string? SpaceKey)> TryResolveOrderContextByPoOrSpaceAsync(
        string? poNumber,
        string? spaceKey,
        CancellationToken ct)
    {
        if (!string.IsNullOrWhiteSpace(poNumber))
        {
            var trimmedPo = poNumber.Trim();
            var byPo = await _dbContext.CustomerOrders
                .AsNoTracking()
                .Where(o => o.PoNumber == trimmedPo)
                .Select(o => new
                {
                    o.OrderId,
                    SpaceKey = o.OrderSpace != null ? o.OrderSpace.SpaceKey : null
                })
                .FirstOrDefaultAsync(ct);

            if (byPo != null)
            {
                return (byPo.OrderId, !string.IsNullOrWhiteSpace(spaceKey) ? spaceKey : byPo.SpaceKey);
            }
        }

        if (!string.IsNullOrWhiteSpace(spaceKey))
        {
            var trimmedSpace = spaceKey.Trim();
            var bySpace = await _dbContext.OrderSpaces
                .AsNoTracking()
                .Where(s => s.SpaceKey == trimmedSpace)
                .Select(s => new { s.OrderId, s.SpaceKey })
                .FirstOrDefaultAsync(ct);

            if (bySpace != null)
            {
                return (bySpace.OrderId, bySpace.SpaceKey);
            }
        }

        return (0, spaceKey);
    }

    /// <summary>Truy vấn OrderId, SpaceKey và PoNumber từ mã BOM (<c>BomId</c>) để điều hướng thông báo kho trực tiếp vào đơn hàng.</summary>
    private async Task<(long OrderId, string? SpaceKey, string? PoNumber)> TryResolveOrderContextByBomIdAsync(long bomId, CancellationToken ct)
    {
        if (bomId <= 0) return (0, null, null);
        var info = await _dbContext.BomHeaders
            .AsNoTracking()
            .Where(b => b.BomId == bomId)
            .Select(b => new
            {
                b.OrderItem.OrderId,
                PoNumber = b.OrderItem.CustomerOrder.PoNumber,
                SpaceKey = b.OrderItem.CustomerOrder.OrderSpace != null
                    ? b.OrderItem.CustomerOrder.OrderSpace.SpaceKey
                    : null
            })
            .FirstOrDefaultAsync(ct);

        return info != null ? (info.OrderId, info.SpaceKey, info.PoNumber) : (0, null, null);
    }

    private async Task<string?> TryResolveSpaceKeyByOrderIdAsync(long orderId, CancellationToken ct)
    {
        if (orderId <= 0) return null;
        return await _dbContext.OrderSpaces
            .AsNoTracking()
            .Where(s => s.OrderId == orderId)
            .Select(s => s.SpaceKey)
            .FirstOrDefaultAsync(ct);
    }

    private async Task<string?> TryResolveSpaceKeyByPoNumberAsync(string? poNumber, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(poNumber)) return null;
        var trimmed = poNumber.Trim();
        return await _dbContext.CustomerOrders
            .AsNoTracking()
            .Where(o => o.PoNumber == trimmed)
            .Select(o => o.OrderSpace != null ? o.OrderSpace.SpaceKey : null)
            .FirstOrDefaultAsync(ct);
    }

    private async Task<(string? SpaceKey, string? PoNumber)> TryResolveOrderContextByItemIdAsync(long orderItemId, CancellationToken ct)
    {
        if (orderItemId <= 0) return (null, null);
        var info = await _dbContext.OrderItems
            .AsNoTracking()
            .Where(oi => oi.OrderItemId == orderItemId)
            .Select(oi => new
            {
                PoNumber = oi.CustomerOrder.PoNumber,
                SpaceKey = oi.CustomerOrder.OrderSpace != null ? oi.CustomerOrder.OrderSpace.SpaceKey : null
            })
            .FirstOrDefaultAsync(ct);

        return (info?.SpaceKey, info?.PoNumber);
    }

    private async Task<(string? SpaceKey, long OrderItemId)> TryResolveBatchContextByCodeAsync(string batchCode, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(batchCode)) return (null, 0);
        var info = await _dbContext.ProductionBatches
            .AsNoTracking()
            .Where(b => b.BatchCode == batchCode)
            .Select(b => new
            {
                b.OrderItemId,
                SpaceKey = b.OrderItem.CustomerOrder.OrderSpace != null
                    ? b.OrderItem.CustomerOrder.OrderSpace.SpaceKey
                    : null
            })
            .FirstOrDefaultAsync(ct);

        return (info?.SpaceKey, info?.OrderItemId ?? 0);
    }

    private async Task<string?> TryResolveSpaceKeyFromPrAsync(string prCode, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(prCode)) return null;
        var jsons = await _dbContext.PurchaseRequestItems
            .AsNoTracking()
            .Where(i => i.PurchaseRequest.PrCode == prCode && i.SourceOrderIdsJson != null)
            .Select(i => i.SourceOrderIdsJson!)
            .ToListAsync(ct);

        foreach (var raw in jsons)
        {
            try
            {
                using var doc = JsonDocument.Parse(raw);
                if (doc.RootElement.ValueKind != JsonValueKind.Array) continue;
                foreach (var el in doc.RootElement.EnumerateArray())
                {
                    if (el.TryGetProperty("SpaceKey", out var sk) && sk.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(sk.GetString()))
                    {
                        return sk.GetString();
                    }
                    if (el.TryGetProperty("spaceKey", out var sk2) && sk2.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(sk2.GetString()))
                    {
                        return sk2.GetString();
                    }
                    if (el.TryGetProperty("OrderId", out var oid) && oid.TryGetInt64(out var parsedOrderId) && parsedOrderId > 0)
                    {
                        var byOrder = await TryResolveSpaceKeyByOrderIdAsync(parsedOrderId, ct);
                        if (!string.IsNullOrWhiteSpace(byOrder)) return byOrder;
                    }
                }
            }
            catch
            {
                // Bỏ qua nếu chuỗi JSON nguồn không đúng định dạng mảng chuẩn
            }
        }

        return null;
    }
}
