namespace WMMS.Application.Interfaces.External;

/// <summary>
/// Dịch vụ lưu trữ thông báo nhiệm vụ vào CSDL (<c>notifications</c>) và phát thông báo thời gian thực (SignalR Real-time Notification)
/// tới đúng vai trò phụ trách kế tiếp trong dây chuyền sản xuất nhà máy (QT-01..QT-06, SC-14..SC-20b, BR-ADM-01).
/// </summary>
public interface INotificationHubService
{
    /// <summary>
    /// Bước 1 (Sales -> Planner): Phát thông báo tới bộ phận Kế hoạch Vật tư (<c>PLANNER</c>)
    /// ngay sau khi Sales xác nhận bóc tách đơn hàng từ Staging Grid và khởi tạo Order Space (QT-01, UC-33, BR-ORD-03).
    /// </summary>
    Task NotifyOrderSpaceCreatedAsync(
        string spaceKey,
        string poNumber,
        string customerName,
        int totalUnits,
        int lineItemsCount,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Phát thông báo khi Kỹ sư BOM chốt định mức sang trạng thái READY_FOR_PRODUCTION hoặc cảnh báo thiếu vật tư (QT-02, QT-03).
    /// </summary>
    Task NotifyBomApprovedAsync(
        long bomId,
        string productSku,
        bool hasShortage,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Bước 2A (Planner -> Owner): Phát thông báo cho Chủ xưởng (<c>OWNER</c>) khi đối chiếu BOM/MRP phát hiện thiếu hụt vật tư
    /// và khởi tạo/cập nhật Phiếu yêu cầu mua hàng (<c>PR</c>) chờ phê duyệt (SC-14, SC-15, UC-45).
    /// </summary>
    Task NotifyPurchaseRequestCreatedAsync(
        string prCode,
        string? poNumber,
        string? spaceKey,
        int shortageMaterialCount,
        long? actorUserId = null,
        CancellationToken cancellationToken = default)
        => Task.CompletedTask;

    /// <summary>
    /// Bước 3A &amp; 3B (Owner -> Purchasing / Planner): Phát thông báo khi Chủ xưởng phê duyệt hoặc từ chối PR (SC-15, UC-47, UC-48):
    /// phê duyệt nổ chuông cho Thu mua (<c>PURCHASING</c>); từ chối nổ chuông lại cho Kế hoạch vật tư (<c>PLANNER</c>) làm lại BOM.
    /// </summary>
    Task NotifyPurchaseRequestDecidedAsync(
        string prCode,
        bool approved,
        string? reasonOrNotes,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Bước 4 (Purchasing -> Warehouse): Phát thông báo cho Thủ kho (<c>WAREHOUSE</c>) khi Thu mua phát hành đơn PO mới hoặc đổi ETA (SC-16, UC-52).
    /// </summary>
    Task NotifyPurchaseOrderChangedAsync(
        string poCode,
        string supplierName,
        DateTime expectedArrivalDate,
        bool isNew,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Bước 5A (Planner -> Warehouse): Phát thông báo cho Thủ kho (<c>WAREHOUSE</c>) khi đối chiếu tồn kho khóa đủ 100% vật tư
    /// để Thủ kho vào màn hình Xuất kho cấp phát bấm xác nhận xuất xuống xưởng (SC-14, UC-59).
    /// </summary>
    Task NotifyOrderReadyForGoodsIssueAsync(
        string poNumber,
        string? spaceKey,
        int readyItemsCount,
        long? actorUserId = null,
        CancellationToken cancellationToken = default)
        => Task.CompletedTask;

    /// <summary>
    /// Bước 5C (Leader/Owner -> Warehouse): Phát thông báo cho Thủ kho (<c>WAREHOUSE</c>) khi Tổ trưởng/Chủ xưởng phát hành lệnh sản xuất
    /// (đặc biệt chế độ chạy trước Overdrive) nhưng vật tư đã giữ chỗ chưa được xuất kho bàn giao xuống xưởng (SC-19, UC-59, BR-008).
    /// </summary>
    Task NotifyOverdriveGoodsIssueRequiredAsync(
        long orderId,
        string poNumber,
        string? spaceKey,
        string productSku,
        int releasedQty,
        bool isOverdriver,
        long? actorUserId = null,
        CancellationToken cancellationToken = default)
        => Task.CompletedTask;

    /// <summary>
    /// Bước 5B (GRN -> Warehouse): Phát thông báo khi Thủ kho bấm Commit phiếu nhập kho GRN &amp; kích hoạt Auto-Allocation (SC-17, UC-57);
    /// nếu có đơn hàng vừa đủ 100% vật tư, nhắc Thủ kho (<c>WAREHOUSE</c>) bấm xác nhận xuất kho cấp phát.
    /// </summary>
    Task NotifyGoodsReceiptCommittedAsync(
        string grnCode,
        string poCode,
        int allocatedOrderCount,
        IReadOnlyList<string> readyOrderPoNumbers,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Bước 6 (Warehouse -> Leader): Phát thông báo xuống Tổ trưởng sản xuất (<c>LEADER</c>) ngay sau khi Thủ kho bấm xác nhận xuất kho cấp phát vật tư
    /// (<c>ISSUED_TO_SHOP</c>) để bắt đầu sản xuất hoặc mở khóa tiếp tục gia công (UC-59, BR-PRD-01).
    /// </summary>
    Task NotifyMaterialsIssuedToShopAsync(
        long orderId,
        string poNumber,
        string? spaceKey,
        int issuedLinesCount,
        int unlockedBatchesCount,
        long? actorUserId = null,
        CancellationToken cancellationToken = default)
        => Task.CompletedTask;

    /// <summary>
    /// Bước 7A (Leader -> QC): Phát thông báo khi Tổ trưởng phát hành Lệnh sản xuất &amp; Tách lô sản xuất (SC-19, UC-62).
    /// </summary>
    Task NotifyProductionOrderReleasedAsync(
        long orderItemId,
        string poNumber,
        string productSku,
        int totalBatches,
        int totalQty,
        bool isOverdriver,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Bước 7B (Leader -> QC): Phát thông báo cho bộ phận Kiểm định KCS (<c>QC</c>) khi Tổ trưởng lập đơn xác nhận hoàn thiện sản phẩm tại công đoạn
    /// và yêu cầu QC kiểm tra chất lượng (SC-19, SC-20, BR-008, QT-05).
    /// </summary>
    Task NotifyQcInspectionRequiredAsync(
        long batchId,
        string batchCode,
        long orderItemId,
        int stageSequence,
        string stageName,
        int batchQty,
        long? actorUserId = null,
        string? leaderNote = null,
        CancellationToken cancellationToken = default)
        => Task.CompletedTask;

    /// <summary>
    /// Bước 8 (QC -> Leader / Owner): Phát thông báo cho Tổ trưởng (<c>LEADER</c>) khi KCS hoàn tất nghiệm thu công đoạn
    /// (kèm mô tả chi tiết lỗi nếu có) để tiếp tục sản xuất / xử lý lô phụ, hoặc thông báo Chủ xưởng (<c>OWNER</c>) khi phát sinh phế phẩm cần duyệt bù (SC-20b, KBN01).
    /// </summary>
    Task NotifyQcInspectionCompletedAsync(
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
        => Task.CompletedTask;

    /// <summary>
    /// Phát thông báo real-time khi Tổ trưởng SX gửi yêu cầu ghi đè điểm dừng Hold Point / Overdrive tới Chủ xưởng (<c>OWNER</c>) (SC-20, KBN02).
    /// </summary>
    Task NotifyHoldPointOverrideRequestedAsync(
        string batchCode,
        int holdPointStageSeq,
        string requesterName,
        string justification,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Phát thông báo real-time khi Chủ xưởng phê duyệt hoặc từ chối ghi đè điểm dừng Hold Point / Overdrive cho Tổ trưởng (<c>LEADER</c>) (SC-20, KBN02).
    /// </summary>
    Task NotifyHoldPointOverrideDecidedAsync(
        string batchCode,
        int holdPointStageSeq,
        bool isApproved,
        string approverName,
        string justification,
        CancellationToken cancellationToken = default);

    /// <summary>
    /// Phát thông báo real-time tới Chủ xưởng (<c>OWNER</c>) khi QC/Quản đốc gửi đơn đối chiếu hao hụt &amp; yêu cầu cấp bù phế phẩm.
    /// </summary>
    Task NotifyScrapReplenishmentRequestedAsync(
        long orderItemId,
        string poNumber,
        string productSku,
        int scrappedQty,
        bool isFullyCovered,
        string? prCode,
        long? actorUserId = null,
        CancellationToken cancellationToken = default)
        => Task.CompletedTask;

    /// <summary>
    /// Phát thông báo real-time tới Tổ trưởng (<c>LEADER</c>), Thủ kho (<c>WAREHOUSE</c> khi đủ tồn kho để xuất bù)
    /// hoặc Thu mua (<c>PURCHASING</c> khi có PR mua bổ sung) ngay sau khi Chủ xưởng phê duyệt yêu cầu cấp bù phế phẩm.
    /// </summary>
    Task NotifyScrapReplenishmentApprovedAsync(
        long orderItemId,
        string poNumber,
        string productSku,
        int scrappedQty,
        bool isFullyCovered,
        string? prCode,
        long? actorUserId = null,
        CancellationToken cancellationToken = default)
        => Task.CompletedTask;

    /// <summary>
    /// Bước 9A (QC -> Warehouse): Phát thông báo tới Thủ kho (<c>WAREHOUSE</c>) khi lô sản xuất đã vượt qua cổng KCS công đoạn cuối cùng
    /// và sẵn sàng bàn giao nhập Kho thành phẩm (UC-63, UC-64).
    /// </summary>
    Task NotifyBatchReadyForFinishedGoodsAsync(
        long batchId,
        string batchCode,
        long orderItemId,
        int readyQty,
        long? actorUserId = null,
        CancellationToken cancellationToken = default)
        => Task.CompletedTask;

    /// <summary>
    /// Bước 9B (Finished Goods -> Warehouse / Owner / Sales): Phát thông báo khi lô sản xuất hoàn tất nhập Kho thành phẩm (<c>DONE</c>),
    /// đồng thời thông báo Chủ xưởng (<c>OWNER</c>) và Kinh doanh (<c>SALES</c>) khi toàn bộ đơn hàng hoàn thành 100% (UC-63, UC-64).
    /// </summary>
    Task NotifyFinishedGoodsReceivedAsync(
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
        => Task.CompletedTask;

    /// <summary>
    /// Bước 9C (Finished Goods -> Warehouse / Owner): Phát thông báo khi hạng mục sản phẩm hoàn tất 100% và tự động hoàn trả
    /// phần nguyên vật liệu hao hụt dư chưa sử dụng về kho (kèm ghi nhận lịch sử loại Trả nguyên liệu - <c>IN_RETURN</c>).
    /// </summary>
    Task NotifyUnusedScrapReturnedToWarehouseAsync(
        long orderItemId,
        string poNumber,
        string? spaceKey,
        string productSku,
        string productName,
        string materialsSummary,
        int materialsCount,
        long? actorUserId = null,
        CancellationToken cancellationToken = default)
        => Task.CompletedTask;

    /// <summary>
    /// Phát sự kiện đồng bộ thời gian thực (<c>RealtimeDataChanged</c>) qua SignalR tới toàn bộ các màn hình đang mở
    /// (ví dụ sau khi khóa BOM, nhập/xuất kho, cập nhật lịch sử kho) để giao diện tự làm mới không cần F5.
    /// </summary>
    Task BroadcastRealtimeSyncAsync(
        string eventType,
        string? spaceKey = null,
        string? referenceCode = null,
        string? actionUrl = null,
        CancellationToken cancellationToken = default)
        => Task.CompletedTask;
}
