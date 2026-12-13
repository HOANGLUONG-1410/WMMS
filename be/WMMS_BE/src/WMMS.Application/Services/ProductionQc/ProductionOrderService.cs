using System.Text.Json;
using System.Text.RegularExpressions;
using WMMS.Application.DTOs.ProductionQc;
using WMMS.Application.Interfaces.External;
using WMMS.Application.Interfaces.Repositories;
using WMMS.Application.Interfaces.Services;
using WMMS.Domain.Constants;
using WMMS.Domain.Entities.CatalogBom;
using WMMS.Domain.Entities.Identity;
using WMMS.Domain.Entities.InventoryPr;
using WMMS.Domain.Entities.ProductionQc;
using WMMS.Domain.Entities.Orders;
using WMMS.Domain.Enums;
using WMMS.Domain.Exceptions;

namespace WMMS.Application.Services.ProductionQc;

/// <summary>
/// Triển khai Dịch vụ Điều độ &amp; Phát hành Lệnh sản xuất, Tách lô thông minh &amp; Cưỡng chế công đoạn tuần tự (Phân hệ 8 - SC-18, SC-19, SC-20, UC-62..UC-64).
/// <para>
/// <b>CÁC TRỤ CỘT NGHIỆP VỤ CỐT LÕI (CORE BUSINESS RULES):</b>
/// <list type="bullet">
///   <item>
///     <term>1. Quy trình điều độ lô sản xuất tuần tự (Sequential Stage-Gate):</term>
///     <description>
///       - Cột (Columns): Đại diện cho các công đoạn sản xuất tuần tự (Routing Stages: 1. Pha phôi -&gt; 2. Cắt định hình -&gt; 3. Bào/Chà nhám -&gt; 4. CNC Tenoning -&gt; 5. Lắp ráp ép vam -&gt; 6. Sơn PU -&gt; 7. Đóng thùng KCS).<br/>
///       - Thẻ (Cards): Đại diện cho các Lô sản xuất (Lô sản xuất: <c>LOT-POxxx-01-01</c>).<br/>
///       - Phân quyền Multi-role: Thủ kho (xuất NVL), Tổ trưởng (điều độ/Overdrive), KCS (kiểm định 100%), Chủ xưởng (phê duyệt Overdrive).
///     </description>
///   </item>
///   <item>
///     <term>2. Chốt chặn đầu vào vật tư (Input Material Barrier - BR-008):</term>
///     <description>
///       Chỉ cho phép kéo thẻ vào sản xuất (Trạm 1: IN_PROGRESS) khi toàn bộ NVL đã được cấp phát và xuất kho (<c>ISSUED_TO_SHOP</c>).
///       Nếu chưa đủ 100% NVL và không có ngoại lệ Overdrive, thẻ sinh ra ở trạng thái <c>LOCKED</c> (Khóa cứng).
///     </description>
///   </item>
///   <item>
///     <term>3. Cưỡng chế 100% QC Pass &amp; Chuyển bước tuần tự (Sequential State Machine - QT-05):</term>
///     <description>
///       - Quy tắc 100% Pass: Bắt buộc 100% sản phẩm tại công đoạn hiện tại phải đạt chuẩn (<c>PassedQty &gt;= BatchQty</c> hoặc <c>StepStatus == PASSED</c>) mới mở khóa chuyển bước.<br/>
///       - Chặn nhảy cóc (No Skipping): Thẻ chỉ được di chuyển tuần tự sang trạm kế tiếp (<c>TargetStage = CurrentStage + 1</c>). Cấm nhảy cóc (<c>Target &gt; Current + 1</c>) và cấm lùi bước (<c>Target &lt;= Current</c>).
///     </description>
///   </item>
///   <item>
///     <term>4. Thuật toán tách nhánh 97%-3% khi phát hiện lỗi KCS (KBN01 &amp; QT-06):</term>
///     <description>
///       Khi kiểm định 100% phát hiện phôi lỗi (<c>FailQty &gt; 0</c>):<br/>
///       - Thẻ chính cập nhật số lượng đạt chuẩn (<c>BatchQty = PassQty</c>) và đồng bộ <c>TargetQty</c> cho TẤT CẢ các công đoạn sau.<br/>
///       - Sinh thẻ nhánh phụ viền cam (<c>REWORK_SUB_CARD</c>: <c>SUB-{BatchCode}-R{Stage}</c>) với số lượng bằng <c>FailQty</c> để sửa chữa độc lập.<br/>
///       - Thẻ phụ sau khi nghiệm thu lại đạt chuẩn có thể Gộp lô (Merge Lot) vào thẻ chính hoặc Chuyển tiếp độc lập (Continue Independently).
///     </description>
///   </item>
///   <item>
///     <term>5. Ngoại lệ Overdrive &amp; Chốt chặn kỹ thuật Hold Point (SC-20 &amp; KBN02):</term>
///     <description>
///       Khi thiếu phụ kiện (ốc vít/sơn) nhưng cận hạn giao hàng (ETD), Tổ trưởng gửi giải trình kích hoạt Overdrive.
///       Chủ xưởng duyệt cho phép phôi sơ chế qua Trạm 1..4 nhưng bị KHÓA CỨNG tự động tại Trạm 5 (<c>HOLD_POINT_BLOCKED</c>).
///       Khi Thủ kho bấm xuất kho bổ sung (Goods Issue), thẻ được mở khóa tự động sang <c>IN_PROGRESS</c>.
///     </description>
///   </item>
///   <item>
///     <term>6. Nhật ký kiểm toán bất biến &amp; Real-time SignalR (GBR-05):</term>
///     <description>
///       Mọi hành động phát hành, chuyển bước, kiểm định KCS, Overdrive, mở khóa và gộp lô đều lưu AuditLog và đẩy thông báo thời gian thực lên Dashboard phân xưởng.
///     </description>
///   </item>
/// </list>
/// </para>
/// </summary>
public class ProductionOrderService : IProductionOrderService
{
    private readonly IUnitOfWork _unitOfWork;
    private readonly IProductionBatchRepository _batchRepository;
    private readonly IOrderItemRepository _orderItemRepository;
    private readonly IRoutingRepository _routingRepository;
    private readonly IBomRepository _bomRepository;
    private readonly INotificationHubService? _notificationHubService;

    public ProductionOrderService(
        IUnitOfWork unitOfWork,
        IProductionBatchRepository batchRepository,
        IOrderItemRepository orderItemRepository,
        IRoutingRepository routingRepository,
        IBomRepository bomRepository,
        INotificationHubService? notificationHubService = null)
    {
        _unitOfWork = unitOfWork;
        _batchRepository = batchRepository;
        _orderItemRepository = orderItemRepository;
        _routingRepository = routingRepository;
        _bomRepository = bomRepository;
        _notificationHubService = notificationHubService;
    }

    // =========================================================================
    // [SC-19 CORE]: PHÂN ĐOẠN 1 - THUẬT TOÁN TÁCH LÔ & PHÁT HÀNH LỆNH SẢN XUẤT (UC-62, BR-005)
    // Tách đơn hàng thành các thẻ Lô sản xuất theo công suất trạm máy hoặc số lượng tùy chỉnh.
    // Kiểm tra chốt chặn 100% vật tư đầu vào (BR-008) hoặc kích hoạt cơ chế chạy trước Overdrive (QT-06, KBN02).
    // =========================================================================
    /// <summary>
    /// Phát hành Lệnh sản xuất &amp; Tách lô thông minh thành các thẻ Lô sản xuất (SC-19, UC-62).
    /// <para>
    /// <b>CÁC BƯỚC THỰC THI CHÍNH:</b>
    /// <list type="number">
    ///   <item><b>Bước 0:</b> Tải đồ thị dữ liệu dòng đơn hàng kèm thông tin MRP, BOM và vật tư (GetByIdWithFullMrpGraphAsync).</item>
    ///   <item><b>Bước 1:</b> Kiểm tra điều kiện tiên quyết về BOM (PRE-1, BR-001): BOM phải ở trạng thái READY_FOR_PRODUCTION hoặc APPROVED.</item>
    ///   <item><b>Bước 2:</b> Tính toán số lượng tồn chưa phát hành: <c>RemainingQty = OrderedQty - Sum(AlreadyReleasedQty)</c>.</item>
    ///   <item><b>Bước 3:</b> Thuật toán tách lô thông minh theo công suất trạm máy: <c>N = ceil(Q / StationCapacity)</c> hoặc mảng tùy chỉnh.</item>
    ///   <item><b>Bước 4:</b> Trích xuất quy trình công nghệ (Routing) &amp; Xác định điểm dừng kỹ thuật Hold Point (mặc định Trạm 5 - Lắp ráp).</item>
    ///   <item><b>Bước 5:</b> Đánh giá chốt chặn 100% NVL đầu vào (BR-008) hoặc cơ chế chạy trước Overdrive (QT-06, KBN02).</item>
    ///   <item><b>Bước 6:</b> Mở giao dịch ACID: Sinh các thẻ Lô sản xuất (<c>LOT-POxxx-01-01</c>) kèm các công đoạn Routing Steps.</item>
    ///   <item><b>Bước 7:</b> Chuyển trạng thái OrderItem và CustomerOrder sang IN_PRODUCTION / IN_PROD.</item>
    ///   <item><b>Bước 8:</b> Lưu vết kiểm toán bất biến GBR-05 vào bảng audit_logs.</item>
    ///   <item><b>Bước 9:</b> Phát sự kiện Real-time qua SignalR Hub tới toàn bộ màn hình phân xưởng.</item>
    /// </list>
    /// </para>
    /// </summary>
    /// <param name="request">DTO chứa OrderItemId, MaxBatchSize (công suất trạm), CustomBatchSplits, AllowOverdrive, Justification.</param>
    /// <param name="currentUserId">ID người dùng đang thực hiện (Quản đốc / Quản trị viên).</param>
    /// <param name="cancellationToken">Token hủy tác vụ bất đồng bộ.</param>
    /// <returns>DTO tổng hợp lệnh sản xuất kèm danh sách chi tiết các Lô sản xuất.</returns>
    public async Task<ProductionOrderSummaryDto> GenerateProductionOrderAndSplitLotsAsync(
        GenerateBatchesRequestDto request,
        long currentUserId,
        CancellationToken cancellationToken = default)
    {
        // [SC-19 CORE]: Bước 0 - Tải đồ thị dữ liệu dòng đơn hàng kèm thông tin MRP, BOM và vật tư
        // Đồ thị bao gồm: OrderItem -> Product, CustomerOrder (kèm OrderSpace), BomHeader, MaterialAllocations
        var orderItem = await _orderItemRepository.GetByIdWithFullMrpGraphAsync(request.OrderItemId, cancellationToken);
        if (orderItem == null)
        {
            throw new NotFoundException("Không tìm thấy hạng mục sản phẩm trong đơn hàng.");
        }

        var product = orderItem.Product;
        if (product == null)
        {
            throw new DomainException("Không tìm thấy thông tin sản phẩm cho hạng mục đơn hàng này.", "PRODUCT_NOT_FOUND");
        }

        var customerOrder = orderItem.CustomerOrder;
        var poNumber = customerOrder?.PoNumber ?? $"PO-{orderItem.OrderId}";
        var spaceKey = customerOrder?.OrderSpace?.SpaceKey ?? $"SPACE-PO-{orderItem.OrderId}";

        // [SC-19 CORE]: Bước 1 - Kiểm tra điều kiện tiên quyết về BOM (PRE-1, BR-001)
        // [1. LẤY DỮ LIỆU TỪ BOM]: Lấy BomHeader từ orderItem đã được nạp qua Eager Loading
        var bomHeader = orderItem.BomHeader;
        if (bomHeader == null)
        {
            // Chặn cứng nếu sản phẩm chưa có định mức BOM (hiển thị nhãn đỏ "X Chưa có BOM" trên giao diện)
            throw new DomainException(
                $"Sản phẩm '{product.ProductName}' (SKU: {product.ProductSku}) chưa có cấu hình định mức BOM. Vui lòng bóc tách BOM trước khi phát hành lệnh sản xuất.",
                "BOM_NOT_CONFIGURED");
        }

        // Kiểm tra trạng thái BOM: Chỉ cho phép phát hành khi BOM đã được phê duyệt (READY_FOR_PRODUCTION / APPROVED / WAITING_FOR_MATERIALS để khởi tạo lô LOCKED chờ xuất kho hoặc xin Overdrive)
        bool isBomReady = bomHeader.BomStatus == BomStatusEnum.READY_FOR_PRODUCTION ||
                          bomHeader.BomStatus == BomStatusEnum.APPROVED ||
                          bomHeader.BomStatus == BomStatusEnum.WAITING_FOR_MATERIALS;

        if (!isBomReady)
        {
            throw new DomainException(
                $"Định mức vật tư của sản phẩm '{product.ProductName}' chưa được phê duyệt sản xuất. Vui lòng hoàn tất phê duyệt định mức trước khi phát hành lệnh sản xuất.",
                "BOM_NOT_APPROVED");
        }

        // [SC-19 CORE]: Bước 2 - Tính toán số lượng tồn chưa phát hành (Remaining Unreleased Quantity)
        // Đảm bảo không phát hành vượt quá tổng số lượng đã đặt của đơn hàng (RemainingQty = OrderedQty - Sum(AlreadyReleasedQty))
        var existingBatches = await _batchRepository.GetByOrderItemIdAsync(request.OrderItemId, cancellationToken);
        int alreadyReleasedQty = existingBatches
            .Where(b => b.BatchType == BatchTypeEnum.MAIN_CARD)
            .Sum(b => b.BatchQty)
            + existingBatches
            .Where(b => b.BatchType == BatchTypeEnum.REWORK_SUB_CARD || b.BatchType == BatchTypeEnum.REPLENISH_LOT)
            .Sum(b => b.BatchQty);

        int remainingQty = orderItem.OrderedQty - alreadyReleasedQty;
        if (remainingQty <= 0)
        {
            throw new DomainException(
                $"Sản phẩm '{product.ProductName}' ({product.ProductSku}) đã được phát hành hết toàn bộ số lượng ({orderItem.OrderedQty} SP). Không còn số lượng chưa cấp phát.",
                "ALL_QTY_ALREADY_RELEASED");
        }

        // [SC-19 CORE & OVERDRIVE]: Bước 3 - Đối chiếu tồn kho vật tư cho dòng sản phẩm (Đủ vật tư bao nhiêu làm bấy nhiêu)
        // • Chế độ 1 (AllowOverdrive = false): Đợi đủ 100% vật tư cho toàn bộ số lượng còn lại mới được phát hành lệnh sản xuất.
        // • Chế độ 2 (AllowOverdrive = true): Đối chiếu vật tư đã giữ chỗ / xuất kho; chỉ phát hành tối đa đúng số sản phẩm đủ vật tư
        //   (ví dụ tổng 100 SP nhưng kho chỉ đủ cho 20 SP -> chỉ phát hành 20 SP, khóa 80 SP còn lại chờ đủ vật tư).
        var activeAllocations = orderItem.MaterialAllocations
            .Where(a => a.AllocationStatus != AllocationStatusEnum.RELEASED)
            .ToList();

        var (_, producibleNowQty, issuedNowQty) = CalculateProducibleQuantities(orderItem, activeAllocations, alreadyReleasedQty, remainingQty);

        int maxReleasableNowQty;
        if (request.AllowOverdrive)
        {
            if (producibleNowQty <= 0)
            {
                throw new DomainException(
                    $"Kho hiện chưa có đủ nguyên vật liệu để sản xuất thêm sản phẩm nào (0/{remainingQty} SP còn lại). Không được phép kích hoạt sản xuất khi chưa đủ nguyên liệu; vui lòng bổ sung vật tư rồi phát hành lại.",
                    "OVERDRIVE_ZERO_PRODUCIBLE");
            }
            maxReleasableNowQty = producibleNowQty;
        }
        else
        {
            if (orderItem.BomHeader != null && orderItem.BomHeader.BomDetails.Count > 0 && producibleNowQty < remainingQty)
            {
                string detailMsg = producibleNowQty > 0
                    ? $"Kho chưa đủ vật tư cho toàn bộ {remainingQty} SP còn lại (hiện chỉ đủ nguyên liệu cho tối đa {producibleNowQty}/{remainingQty} SP). Vui lòng đợi đủ 100% vật tư hoặc chọn chế độ Chạy trước (Overdrive) để phát hành trước {producibleNowQty} SP."
                    : $"Kho chưa có đủ nguyên vật liệu cho sản phẩm '{product.ProductName}' (0/{remainingQty} SP). Vui lòng đợi nhập và giữ chỗ đủ 100% vật tư trước khi phát hành lệnh sản xuất.";
                throw new DomainException(detailMsg, "INSUFFICIENT_MATERIAL_WAIT_FULL");
            }
            maxReleasableNowQty = remainingQty;
        }

        // [SC-19 CORE]: Bước 4 - Thuật toán tách lô thông minh theo công suất trạm máy (BR-005, UC-62)
        // - Trường hợp 1: Phân bổ tùy chỉnh (CustomBatchSplits): kiểm tra tổng số lượng các lô con không vượt quá maxReleasableNowQty.
        // - Trường hợp 2: Tự động chia theo công suất trạm (StationCapacity, mặc định 100 SP/lô) trên maxReleasableNowQty.
        List<int> splits;
        int stationCapacity = request.MaxBatchSize.GetValueOrDefault(100);
        if (stationCapacity <= 0) stationCapacity = 100;

        if (request.CustomBatchSplits != null && request.CustomBatchSplits.Count > 0)
        {
            int sumSplits = request.CustomBatchSplits.Sum();
            if (request.AllowOverdrive && sumSplits > maxReleasableNowQty)
            {
                throw new DomainException(
                    $"Tổng số lượng phát hành tùy chỉnh ({sumSplits} SP) vượt quá số lượng tối đa có thể sản xuất từ vật tư hiện có trong kho ({maxReleasableNowQty}/{remainingQty} SP). Phần còn thiếu ({remainingQty - maxReleasableNowQty} SP) không được phép kích hoạt.",
                    "OVERDRIVE_EXCEEDS_AVAILABLE_MATERIAL");
            }
            if (sumSplits > remainingQty)
            {
                throw new DomainException(
                    $"Tổng số lượng trong các lô tùy chỉnh ({sumSplits} SP) vượt quá số lượng còn lại cần phát hành ({remainingQty} SP).",
                    "INVALID_SPLIT_QTY");
            }
            splits = request.CustomBatchSplits;
        }
        else
        {
            // [2. PHƯƠNG THỨC PHÂN BỔ KÍCH THƯỚC LÔ (BATCH SIZE STRATEGY)]:
            // • Phương thức 1 ("Gộp 1 lô duy nhất"): MaxBatchSize >= maxReleasableNowQty -> tạo 1 lô duy nhất.
            // • Phương thức 2 ("BatchSize chung"): MaxBatchSize = công suất trạm -> tự động chia đều các lô N = ceil(Q / C).
            splits = new List<int>();
            int temp = maxReleasableNowQty;
            while (temp > 0)
            {
                int batchSize = Math.Min(temp, stationCapacity);
                splits.Add(batchSize);
                temp -= batchSize;
            }
        }

        // [SC-19 CORE]: Bước 5 - Lấy quy trình công nghệ động (không còn điểm dừng kỹ thuật Hold Point)
        var routing = await _routingRepository.GetActiveRoutingByProductIdAsync(product.ProductId);
        var routingStages = (routing?.RoutingStages != null && routing.RoutingStages.Any())
            ? routing.RoutingStages.OrderBy(s => s.StageSequence).ToList()
            : GetStandardWoodworkingStages();

        int? holdPointSeq = null;

        // [SC-19 CORE & BR-008]: Bước 6 - Xác định trạng thái kích hoạt của các lô vừa phát hành
        // Lưu ý: Thủ kho xuất kho theo định mức Net (IssuedQty) và giữ lại phần quỹ hao hụt BOM (ReservedQty),
        // nên điều kiện đã xuất đủ là AllocationStatus == ISSUED_TO_SHOP, IssuedNowQty >= tổng phát hành và (IssuedQty + ReservedQty >= RequiredQty).
        bool isIssuedToShop = activeAllocations.Any() &&
                              issuedNowQty >= splits.Sum() &&
                              activeAllocations.All(a =>
                                  a.AllocationStatus == AllocationStatusEnum.ISSUED_TO_SHOP &&
                                  a.IssuedQty + a.ReservedQty + 0.0001m >= a.RequiredQty);

        bool isOverdriver;
        bool goodsIssuedUnlocked;
        BatchStatusEnum initialBatchStatus;

        if (request.AllowOverdrive)
        {
            // Chạy trước theo vật tư hiện có: kiểm tra Thủ kho đã xác nhận xuất kho đưa lên xưởng đủ cho splits.Sum() SP chưa
            bool isOverdriveMaterialsIssued = issuedNowQty >= splits.Sum();
            isOverdriver = true;
            goodsIssuedUnlocked = isOverdriveMaterialsIssued;
            initialBatchStatus = isOverdriveMaterialsIssued
                ? BatchStatusEnum.IN_PROGRESS
                : BatchStatusEnum.LOCKED;
        }
        else if (isIssuedToShop)
        {
            isOverdriver = false;
            goodsIssuedUnlocked = true;
            initialBatchStatus = BatchStatusEnum.IN_PROGRESS;
        }
        else
        {
            // Đã đủ 100% vật tư giữ chỗ nhưng Thủ kho chưa bấm Xuất kho ra xưởng -> tạm khóa chờ xuất kho (BR-008)
            isOverdriver = false;
            goodsIssuedUnlocked = false;
            initialBatchStatus = BatchStatusEnum.LOCKED;
        }

        // [SC-19 CORE]: Bước 6 - Giao dịch nguyên tử (ACID Transaction) sinh các thẻ Lô sản xuất & Danh sách công đoạn Routing Steps
        await _unitOfWork.BeginTransactionAsync();
        try
        {
            string poClean = Regex.Replace(poNumber, @"[^A-Za-z0-9]", "");
            var createdBatches = new List<ProductionBatch>();
            int baseBatchIndex = existingBatches.Count;

            for (int i = 0; i < splits.Count; i++)
            {
                int batchIndex = baseBatchIndex + i + 1;
                string batchCode = $"LOT-{poClean}-{orderItem.OrderItemId:D2}-{batchIndex:D2}";

                var batch = new ProductionBatch
                {
                    BatchCode = batchCode,
                    OrderItemId = orderItem.OrderItemId,
                    BatchType = BatchTypeEnum.MAIN_CARD,
                    BatchQty = splits[i],
                    CurrentStageSeq = 1,
                    IsOverdriver = isOverdriver,
                    HoldPointStageSeq = holdPointSeq,
                    GoodsIssuedUnlocked = goodsIssuedUnlocked,
                    BatchStatus = initialBatchStatus,
                    CreatedAt = DateTime.UtcNow
                };

                await _batchRepository.AddAsync(batch, cancellationToken);

                var steps = routingStages.Select(stg => new BatchRoutingStep
                {
                    ProductionBatch = batch,
                    StageSequence = stg.StageSequence,
                    StageName = stg.StageName,
                    IsHoldPoint = false,
                    TargetQty = splits[i],
                    PassedQty = 0,
                    DefectQty = 0,
                    StepStatus = (stg.StageSequence == 1 && initialBatchStatus == BatchStatusEnum.IN_PROGRESS)
                        ? StepStatusEnum.IN_PROGRESS
                        : StepStatusEnum.WAITING
                }).ToList();

                await _batchRepository.AddStepsRangeAsync(steps, cancellationToken);

                createdBatches.Add(batch);
            }

            // 7. Cập nhật trạng thái dòng đơn hàng và không gian đơn hàng sang IN_PRODUCTION
            orderItem.Status = OrderItemStatusEnum.IN_PROD;
            await _orderItemRepository.UpdateAsync(orderItem);

            if (customerOrder != null && customerOrder.Status != OrderStatusEnum.IN_PRODUCTION)
            {
                customerOrder.Status = OrderStatusEnum.IN_PRODUCTION;
                await _orderItemRepository.UpdateOrderAsync(customerOrder);
            }

            if (customerOrder?.OrderSpace != null && customerOrder.OrderSpace.Status != SpaceStatusEnum.ACTIVE)
            {
                customerOrder.OrderSpace.Status = SpaceStatusEnum.ACTIVE;
                await _orderItemRepository.UpdateOrderSpaceAsync(customerOrder.OrderSpace);
            }

            await _unitOfWork.SaveChangesAsync(cancellationToken);

            // 8. Ghi nhật ký kiểm toán bất biến GBR-05
            var auditPayload = JsonSerializer.Serialize(new
            {
                OrderItemId = orderItem.OrderItemId,
                ProductSku = product.ProductSku,
                TotalReleasedQty = splits.Sum(),
                BatchesCount = createdBatches.Count,
                Batches = createdBatches.Select(b => new { b.BatchId, b.BatchCode, b.BatchQty, b.BatchStatus }),
                IsOverdriver = isOverdriver,
                HoldPointStageSeq = holdPointSeq,
                Justification = request.Justification
            });

            await _bomRepository.AddAuditLogAsync(new AuditLog
            {
                UserId = currentUserId,
                ActionType = AuditActionConstants.ProductionOrderReleased,
                EntityName = "ProductionBatch",
                EntityId = orderItem.OrderItemId.ToString(),
                BeforeState = null,
                AfterState = auditPayload,
                Reason = $"Phát hành lệnh sản xuất và tách thành {splits.Count} lô ({splits.Sum()} sản phẩm) cho mã hàng {product.ProductSku} (Chế độ chạy trước: {(isOverdriver ? "Có" : "Không")}).",
                CreatedAt = DateTime.UtcNow
            });

            await _unitOfWork.SaveChangesAsync(cancellationToken);
            await _unitOfWork.CommitTransactionAsync();

            // 9. Phát thông báo SignalR thời gian thực tới toàn xưởng & gửi nhiệm vụ KCS công đoạn đầu nếu lô đang mở IN_PROGRESS
            if (_notificationHubService != null)
            {
                try
                {
                    await _notificationHubService.NotifyProductionOrderReleasedAsync(
                        orderItem.OrderItemId,
                        poNumber,
                        product.ProductSku,
                        createdBatches.Count,
                        splits.Sum(),
                        isOverdriver,
                        cancellationToken);

                    // Nếu lô vừa phát hành bị khóa chờ xuất kho (đặc biệt chế độ chạy trước Overdrive) -> thông báo ngay cho Thủ kho xuất vật tư đã giữ chỗ
                    if (createdBatches.Any(b => b.BatchStatus == BatchStatusEnum.LOCKED && !b.GoodsIssuedUnlocked))
                    {
                        await _notificationHubService.NotifyOverdriveGoodsIssueRequiredAsync(
                            orderItem.OrderId,
                            poNumber,
                            spaceKey,
                            product.ProductSku,
                            splits.Sum(),
                            isOverdriver,
                            currentUserId,
                            cancellationToken);
                    }
                }
                catch
                {
                    // Bỏ qua nếu kênh thông báo gặp sự cố sau khi đã lưu CSDL
                }
            }

            var batchDtos = createdBatches.Select(b => MapBatchToDto(b, routingStages)).ToList();

            return new ProductionOrderSummaryDto
            {
                OrderId = orderItem.OrderId,
                PoNumber = poNumber,
                SpaceKey = spaceKey,
                OrderItemId = orderItem.OrderItemId,
                ProductSku = product.ProductSku,
                ProductName = product.ProductName,
                TotalOrderedQty = orderItem.OrderedQty,
                ReleasedQty = splits.Sum(),
                TotalBatchesCount = createdBatches.Count,
                StationCapacity = stationCapacity,
                IsOverdriver = isOverdriver,
                HoldPointStageSeq = holdPointSeq,
                GoodsIssuedUnlocked = goodsIssuedUnlocked,
                Message = isOverdriver
                    ? (!goodsIssuedUnlocked
                        ? $"Đã tạo {createdBatches.Count} lô chạy trước (Overdrive) với {splits.Sum()} SP theo vật tư đã giữ chỗ (còn {remainingQty - splits.Sum()} SP chưa kích hoạt do thiếu nguyên liệu). Do Thủ kho chưa xác nhận xuất kho đưa lên xưởng, lô đang tạm khóa (LOCKED) chờ xuất kho."
                        : (remainingQty - splits.Sum() > 0
                            ? $"Đã phát hành lệnh sản xuất đơn {poNumber} ({createdBatches.Count} lô, {splits.Sum()} SP) theo chế độ Chạy trước (Overdrive) tương ứng lượng vật tư đã xuất kho. Còn lại {remainingQty - splits.Sum()} SP chưa được kích hoạt do chưa đủ nguyên liệu."
                            : $"Đã phát hành lệnh sản xuất đơn {poNumber} thành công ({createdBatches.Count} lô, {splits.Sum()} SP) theo chế độ Chạy trước (Overdrive). Các lô đã sẵn sàng gia công."))
                    : (goodsIssuedUnlocked
                        ? $"Đã phát hành lệnh sản xuất đơn {poNumber} thành công ({createdBatches.Count} lô, {splits.Sum()} sản phẩm). Các lô đã mở khóa sẵn sàng gia công."
                        : $"Đã tạo {createdBatches.Count} lô sản xuất ({splits.Sum()} sản phẩm) ở trạng thái tạm khóa chờ xuất kho. Lô sẽ tự động mở khóa khi Thủ kho xác nhận xuất kho cấp phát vật tư."),
                Batches = batchDtos
            };
        }
        catch
        {
            await _unitOfWork.RollbackTransactionAsync();
            throw;
        }
    }

    public async Task<List<ProductionBatchDto>> GetBatchesByOrderItemIdAsync(long orderItemId, CancellationToken cancellationToken = default)
    {
        var batches = await _batchRepository.GetByOrderItemIdAsync(orderItemId, cancellationToken);
        return MapBatchesWithOriginDefects(batches);
    }

    public async Task<List<ProductionBatchDto>> GetBatchesByOrderIdAsync(long orderId, CancellationToken cancellationToken = default)
    {
        var batches = await _batchRepository.GetByOrderIdAsync(orderId, cancellationToken);
        return MapBatchesWithOriginDefects(batches);
    }

    public async Task<List<ProductionBatchDto>> GetBatchesBySpaceKeyAsync(string spaceKey, CancellationToken cancellationToken = default)
    {
        var batches = await _batchRepository.GetBySpaceKeyAsync(spaceKey, cancellationToken);
        return MapBatchesWithOriginDefects(batches);
    }

    public async Task<ProductionBatchDto?> GetBatchByIdAsync(long batchId, CancellationToken cancellationToken = default)
    {
        var batch = await _batchRepository.GetByIdAsync(batchId, cancellationToken);
        if (batch == null) return null;

        var dto = MapBatchToDto(batch);
        if (batch.ParentBatchId.HasValue && batch.BatchType == BatchTypeEnum.REWORK_SUB_CARD)
        {
            var parentInspections = await _unitOfWork.QcInspections.GetByBatchIdAsync(batch.ParentBatchId.Value, cancellationToken);
            var originDefects = parentInspections
                .OrderByDescending(i => i.InspectedAt)
                .SelectMany(i => i.DefectLogs
                    .Where(dl => dl.SpawnedSubBatchId == batch.BatchId)
                    .Select(dl => MapDefectLogToDto(dl, i.InspectedAt)))
                .ToList();
            if (originDefects.Count > 0)
            {
                dto.OriginDefectDetails = originDefects;
                dto.OriginDefectDescription = BuildDefectSummaryText(originDefects);
            }
        }
        else if (batch.BatchType == BatchTypeEnum.REPLENISH_LOT)
        {
            var siblingBatches = await _batchRepository.GetByOrderItemIdAsync(batch.OrderItemId, cancellationToken);
            var scrapDefects = siblingBatches
                .SelectMany(sb => sb.BatchRoutingSteps)
                .SelectMany(st => st.QcInspections.OrderByDescending(q => q.InspectedAt)
                    .SelectMany(q => (q.DefectLogs ?? new List<DefectLog>())
                        .Where(dl => dl.Disposition == DefectDispositionEnum.SCRAP_REPLENISH)
                        .Select(dl => MapDefectLogToDto(dl, q.InspectedAt))))
                .OrderByDescending(d => d.InspectedAt)
                .ToList();
            if (scrapDefects.Count > 0)
            {
                dto.OriginDefectDetails = scrapDefects;
                dto.OriginDefectDescription = BuildDefectSummaryText(scrapDefects);
            }
        }
        return dto;
    }

    public List<StandardWorkstationDto> GetStandardWorkstations()
    {
        return new List<StandardWorkstationDto>
        {
            new()
            {
                WorkstationCode = "WC-01-SAW",
                WorkstationName = "Trạm Pha phôi & Xẻ gỗ thô (Rough Mill)",
                DefaultStageSequence = 1,
                StandardCapacityPerHour = 120,
                Description = "Máy cưa bàn trượt, máy cưa nhiều lưỡi định hình phôi gỗ xẻ thanh và ván công nghiệp MDF/Plywood."
            },
            new()
            {
                WorkstationCode = "WC-02-SAND",
                WorkstationName = "Trạm Bào 4 mặt & Chà nhám phẳng mịn (Planing & Sanding)",
                DefaultStageSequence = 3,
                StandardCapacityPerHour = 100,
                Description = "Máy bào 4 mặt cao tốc, máy chà nhám thùng tạo độ phẳng mịn bề mặt đạt độ nhám Ra <= 3.2µm."
            },
            new()
            {
                WorkstationCode = "WC-03-CNC",
                WorkstationName = "Trạm Khoan chốt & Phay mộng âm dương CNC (CNC Tenoning & Boring)",
                DefaultStageSequence = 4,
                StandardCapacityPerHour = 80,
                Description = "Gia công liên kết chốt gỗ, khoan lỗ cam chốt, phay mộng âm dương chính xác theo bản vẽ CAD."
            },
            new()
            {
                WorkstationCode = "WC-04-ASSY",
                WorkstationName = "Trạm Lắp ráp kết cấu & Vào mộng dán keo ép vam (Assembly & Clamping)",
                DefaultStageSequence = 5,
                StandardCapacityPerHour = 60,
                Description = "Lắp ráp khung bàn ghế, bơm keo dán mộng chuyên dụng và ép vam giữ lực cố định. Điểm dừng kỹ thuật (Hold Point) bắt buộc."
            },
            new()
            {
                WorkstationCode = "WC-05-PAINT",
                WorkstationName = "Trạm Phun sơn lót PU & Sơn phủ hoàn thiện (Finishing & Painting)",
                DefaultStageSequence = 6,
                StandardCapacityPerHour = 75,
                Description = "Phun sơn lót PU 2 thành phần, sấy khô và phủ bóng/mờ bảo vệ bề mặt chống trầy xước ẩm mốc."
            },
            new()
            {
                WorkstationCode = "WC-06-PACK",
                WorkstationName = "Trạm Kiểm tra SP xuất xưởng & Đóng thùng Carton (QC & Packing)",
                DefaultStageSequence = 7,
                StandardCapacityPerHour = 150,
                Description = "Kiểm tra chất lượng xuất xưởng toàn bộ sản phẩm, dán nhãn tem Kiểm tra SP, bọc xốp màng PE và đóng thùng carton 5 lớp."
            }
        };
    }

    public List<StandardQualityGateDto> GetStandardQualityGates()
    {
        return new List<StandardQualityGateDto>
        {
            new()
            {
                QualityGateCode = "QC-GATE-01",
                QualityGateName = "Cổng kiểm soát độ ẩm & Kích thước phôi (Rough Mill Gate)",
                StageSequence = 1,
                IsHoldPoint = false,
                InspectionType = "Tự kiểm tra trên chuyền",
                InspectionCriteria = "Độ ẩm gỗ tự nhiên < 12%, kích thước phôi sai lệch chiều dài/dày không quá ±1.0mm."
            },
            new()
            {
                QualityGateCode = "QC-GATE-02",
                QualityGateName = "Cổng kiểm soát độ nhẵn & Độ phẳng bề mặt (Sanding Gate)",
                StageSequence = 3,
                IsHoldPoint = false,
                InspectionType = "Tự kiểm tra trên chuyền",
                InspectionCriteria = "Bề mặt gỗ phẳng đều, không vết lẹm dao bào, độ nhám Ra <= 3.2µm."
            },
            new()
            {
                QualityGateCode = "QC-GATE-03",
                QualityGateName = "Cổng kiểm soát độ khít mộng & Tim lỗ khoan (CNC Joinery Gate)",
                StageSequence = 4,
                IsHoldPoint = false,
                InspectionType = "Tự kiểm tra trên chuyền",
                InspectionCriteria = "Mộng âm dương khít chặt (khe hở <= 0.2mm), tim lỗ cam chốt chuẩn xác theo bản vẽ CAD."
            },
            new()
            {
                QualityGateCode = "QC-GATE-04",
                QualityGateName = "Cổng KCS Kết cấu khung & Mộng dán keo (Assembly Gate)",
                StageSequence = 5,
                IsHoldPoint = false,
                InspectionType = "Cổng kiểm định chất lượng",
                InspectionCriteria = "Độ vuông góc chéo sai lệch <= 1.0mm, keo ghép mộng ngấu đều, kết cấu chịu lực đạt chuẩn trước khi chuyển sang sơn."
            },
            new()
            {
                QualityGateCode = "QC-GATE-05",
                QualityGateName = "Cổng kiểm soát màng sơn & Màu sắc hoàn thiện (Finish Coating Gate)",
                StageSequence = 6,
                IsHoldPoint = false,
                InspectionType = "Tự kiểm tra trên chuyền",
                InspectionCriteria = "Màng sơn phủ bóng đều màu, không da cam, không bọt khí rộp, độ bám dính đạt cấp 1."
            },
            new()
            {
                QualityGateCode = "QC-GATE-06",
                QualityGateName = "Cổng KCS xuất xưởng & Đóng gói hoàn thiện (Final QC Gate)",
                StageSequence = 7,
                IsHoldPoint = false,
                InspectionType = "Cổng kiểm định bắt buộc",
                InspectionCriteria = "Kiểm tra ngoại quan toàn bộ sản phẩm không trầy xước, đầy đủ tem mác barcode, phụ kiện ốc vít kèm theo và đóng thùng đạt chuẩn."
            }
        };
    }

    // =========================================================================
    // [SC-19 CORE & QT-05]: PHÂN ĐOẠN 2 - CƯỠNG CHẾ TUẦN TỰ (S -> S+1) & 100% QC PASS theo lộ trình công đoạn
    // Cưỡng chế quy tắc:
    // 1. Công đoạn hiện tại phải đạt 100% sản phẩm Pass (PassedQty >= BatchQty hoặc StepStatus == PASSED).
    // 2. Chuyển tuần tự State Machine: Target = Current + 1; cấm nhảy cóc và cấm lùi bước.
    // 3. Chốt chặn Hold Point Barrier: Lô Overdrive tiến tới Hold Point mà phụ kiện chưa xuất kho sẽ bị KHÓA CỨNG (HOLD_POINT_BLOCKED).
    // =========================================================================
    /// <summary>
    /// Cưỡng chế tuần tự di chuyển thẻ công đoạn theo lộ trình công đoạn (Sequential State Machine - S -&gt; S+1) (SC-19, QT-05).
    /// <para>
    /// <b>CÁC ĐIỀU KIỆN RÀNG BUỘC NGHIỆP VỤ (BUSINESS RULES):</b>
    /// <list type="bullet">
    ///   <item><b>Kiểm tra Chốt chặn BR-008:</b> Thẻ đang ở trạng thái <c>LOCKED</c> (chưa xuất kho vật tư) thì không được phép chuyển bước.</item>
    ///   <item><b>Kiểm tra Chốt chặn Hold Point:</b> Thẻ đang ở trạng thái <c>HOLD_POINT_BLOCKED</c> (bị khóa tại Trạm 5 do thiếu phụ kiện) thì bị chặn lại.</item>
    ///   <item><b>Quy tắc 100% QC Pass (QT-05, BR-008):</b> Bắt buộc công đoạn hiện tại phải đạt 100% Pass (<c>PassedQty &gt;= BatchQty</c> hoặc <c>StepStatus == PASSED</c>).</item>
    ///   <item><b>Cưỡng chế tuần tự:</b> Chỉ được chuyển sang <c>Target = Current + 1</c>. Cấm nhảy cóc (<c>Target &gt; Current + 1</c>) và cấm lùi bước (<c>Target &lt;= Current</c>).</item>
    ///   <item><b>Chốt chặn Hold Point Barrier đối với Overdrive (QT-06, KBN02):</b> Nếu lô Overdrive tiến tới Hold Point (Trạm 5) mà Thủ kho chưa xuất kho phụ kiện, tự động khóa cứng thẻ sang <c>HOLD_POINT_BLOCKED</c>.</item>
    ///   <item><b>Hoàn tất lô (DONE):</b> Khi vượt qua công đoạn cuối cùng (Đóng gói KCS), chuyển thẻ sang <c>DONE</c>. Nếu tất cả các lô đã hoàn tất, tự động cập nhật trạng thái Đơn hàng sang <c>COMPLETED</c>.</item>
    /// </list>
    /// </para>
    /// </summary>
    /// <param name="batchId">ID thẻ lô sản xuất (<c>BatchId</c>).</param>
    /// <param name="request">DTO chứa <c>TargetStageSeq</c> (mã công đoạn đích) và <c>Notes</c> (ghi chú phân xưởng).</param>
    /// <param name="currentUserId">ID người dùng đang thao tác (Tổ trưởng / Quản đốc).</param>
    /// <param name="cancellationToken">Token hủy tác vụ bất đồng bộ.</param>
    /// <returns>DTO thông tin thẻ lô sau khi đã cập nhật công đoạn mới.</returns>
    public async Task<ProductionBatchDto> AdvanceStepAsync(
        long batchId,
        AdvanceStepRequestDto request,
        long currentUserId,
        CancellationToken cancellationToken = default)
    {
        // 1. Kiểm tra sự tồn tại của thẻ lô
        var batch = await _batchRepository.GetByIdAsync(batchId, cancellationToken);
        if (batch == null)
        {
            throw new NotFoundException("Không tìm thấy lô sản xuất được yêu cầu.");
        }

        // Chốt chặn 1: Thẻ bị khóa do chưa xuất kho vật tư đầu vào (BR-008)
        if (batch.BatchStatus == BatchStatusEnum.LOCKED)
        {
            throw new DomainException(
                "Lô sản xuất đang ở trạng thái tạm khóa chờ vật tư. Thủ kho cần xác nhận xuất kho cấp phát nguyên vật liệu để bắt đầu gia công.",
                "BATCH_LOCKED_MATERIAL_REQUIRED");
        }

        // Chốt chặn 2: Thẻ bị khóa cứng tại chốt chặn Hold Point Trạm 5 (KBN02)
        if (batch.BatchStatus == BatchStatusEnum.HOLD_POINT_BLOCKED)
        {
            throw new DomainException(
                $"Lô sản xuất đang bị khóa tại trạm dừng kỹ thuật (Hold Point) công đoạn {batch.HoldPointStageSeq} do chưa xuất kho đủ phụ kiện/sơn. Cần bổ sung vật tư để mở khóa.",
                "HOLD_POINT_BLOCKED");
        }

        // Chốt chặn 3: Thẻ đã hoàn tất toàn bộ chu trình sản xuất
        if (batch.BatchStatus == BatchStatusEnum.DONE)
        {
            throw new DomainException("Lô sản xuất đã hoàn tất toàn bộ các công đoạn.", "BATCH_ALREADY_DONE");
        }

        var steps = batch.BatchRoutingSteps.OrderBy(s => s.StageSequence).ToList();
        int currentSeq = batch.CurrentStageSeq;
        var currentStep = steps.FirstOrDefault(s => s.StageSequence == currentSeq);
        if (currentStep == null)
        {
            throw new DomainException($"Không tìm thấy thông tin công đoạn hiện tại {currentSeq} của lô sản xuất.", "STEP_NOT_FOUND");
        }

        // Chốt chặn 4: Kiểm tra điều kiện 100% QC Pass (BR-008, QT-05)
        // Bắt buộc toàn bộ số lượng sản phẩm của lô phải được KCS nghiệm thu đạt chuẩn (hoặc trạng thái bước đã là PASSED)
        bool is100Passed = currentStep.StepStatus == StepStatusEnum.PASSED || currentStep.PassedQty >= batch.BatchQty;
        if (!is100Passed)
        {
            throw new DomainException(
                $"Công đoạn {currentSeq} ({currentStep.StageName}) chưa hoàn tất nghiệm thu chất lượng cho toàn bộ sản phẩm ({currentStep.PassedQty}/{batch.BatchQty} sản phẩm). Bắt buộc bộ phận KCS kiểm tra đạt chuẩn đủ số lượng mới được chuyển sang công đoạn tiếp theo.",
                "QC_GATE_INCOMPLETE");
        }

        // Chốt chặn 5: Cưỡng chế tuần tự State Machine (S -> S+1). Chỉ cho phép chuyển bước kế tiếp, cấm nhảy cóc và cấm lùi
        int targetSeq = request.TargetStageSeq.GetValueOrDefault(currentSeq + 1);
        if (targetSeq <= currentSeq)
        {
            throw new DomainException(
                $"Công đoạn đích ({targetSeq}) phải lớn hơn công đoạn hiện tại ({currentSeq}). Không được chuyển lùi công đoạn.",
                "INVALID_TARGET_STAGE");
        }

        if (targetSeq > currentSeq + 1)
        {
            throw new DomainException(
                $"Không được phép nhảy cóc từ công đoạn {currentSeq} sang {targetSeq}. Lô sản xuất phải di chuyển tuần tự qua từng trạm công đoạn.",
                "STAGE_JUMP_FORBIDDEN");
        }

        // Chốt chặn 6: Kiểm tra công đoạn cuối trước khi chuyển bước (không còn cơ chế khóa Hold Point)
        int maxSeq = steps.Max(s => s.StageSequence);
        if (targetSeq > maxSeq)
        {
            throw new DomainException(
                "Lô sản xuất đã đạt chuẩn KCS ở công đoạn cuối. Vui lòng thực hiện bước Xác nhận Hoàn tất & Nhập kho Thành phẩm.",
                "USE_FINISHED_GOODS_RECEIPT");
        }

        // Chốt chặn 7: Chuyển bước hợp lệ sang S + 1
        await _unitOfWork.BeginTransactionAsync();
        try
        {
            // Đóng công đoạn hiện tại (PASSED)
            currentStep.StepStatus = StepStatusEnum.PASSED;
            currentStep.CompletedAt = DateTime.UtcNow;
            await _batchRepository.UpdateStepAsync(currentStep);

            // Mở công đoạn kế tiếp (IN_PROGRESS)
            batch.CurrentStageSeq = targetSeq;
            var nextStep = steps.FirstOrDefault(s => s.StageSequence == targetSeq);
            if (nextStep != null)
            {
                nextStep.StepStatus = StepStatusEnum.IN_PROGRESS;
                await _batchRepository.UpdateStepAsync(nextStep);
            }

            batch.UpdatedAt = DateTime.UtcNow;
            await _batchRepository.UpdateAsync(batch);

            // Ghi nhật ký kiểm toán bất biến GBR-05
            await _bomRepository.AddAuditLogAsync(new AuditLog
            {
                UserId = currentUserId,
                ActionType = AuditActionConstants.BatchStepUpdated,
                EntityName = "ProductionBatch",
                EntityId = batch.BatchCode,
                BeforeState = $"Stage_{currentSeq}",
                AfterState = targetSeq <= maxSeq ? $"Stage_{targetSeq}" : "DONE",
                Reason = request.Notes ?? $"Chuyển bước lô sản xuất {batch.BatchCode} từ công đoạn {currentSeq} sang {(targetSeq <= maxSeq ? $"công đoạn {targetSeq}" : "Hoàn tất sản xuất")} sau khi hoàn tất Kiểm tra SP.",
                CreatedAt = DateTime.UtcNow
            });

            await _unitOfWork.SaveChangesAsync(cancellationToken);
            await _unitOfWork.CommitTransactionAsync();

            return MapBatchToDto(batch);
        }
        catch
        {
            await _unitOfWork.RollbackTransactionAsync();
            throw;
        }
    }

    // =========================================================================
    // [KBN01 & QT-06]: PHÂN ĐOẠN 3 - KIỂM ĐỊNH QC 100% & THUẬT TOÁN TÁCH NHÁNH 97%-3%
    // 1. Cưỡng chế quy tắc 100% kiểm định (InspectedQty == BatchQty).
    // 2. Nếu đạt chuẩn 100% (FailQty == 0): Bước hoàn tất (PASSED).
    // 3. Nếu phát sinh lỗi (FailQty > 0):
    //    - Thẻ chính cập nhật BatchQty = PassQty và hoàn tất bước hiện tại.
    //    - Đồng bộ TargetQty = PassQty cho tất cả các công đoạn sau của thẻ chính.
    //    - Sinh thẻ nhánh phụ viền cam (REWORK_SUB_CARD) với BatchQty = FailQty để sửa chữa độc lập.
    // =========================================================================
    /// <summary>
    /// Ghi nhận kiểm định chất lượng KCS tại cổng QC Gate (100% Mandatory Rule) và thực thi thuật toán tách nhánh 97%-3% (SC-19, QT-06, KBN01).
    /// <para>
    /// <b>CÁC NGUYÊN TẮC NGHIỆP VỤ BẮT BUỘC:</b>
    /// <list type="bullet">
    ///   <item><b>Quy tắc 100% Kiểm định (BR-008):</b> Số lượng kiểm định <c>InspectedQty</c> bắt buộc phải bằng 100% số lượng hiện thời của thẻ lô (<c>batch.BatchQty</c>). Không chấp nhận kiểm tra xác suất / lấy mẫu ngẫu nhiên.</item>
    ///   <item><b>Bảo toàn số lượng:</b> Tổng số đạt chuẩn cộng số lỗi phải khớp: <c>PassQty + FailQty == InspectedQty</c>.</item>
    ///   <item><b>Trường hợp 100% Đạt (FailQty == 0):</b> Đánh dấu công đoạn hiện tại sang <c>PASSED</c>, mở khóa thẻ chính đủ điều kiện chuyển bước.</item>
    ///   <item><b>Trường hợp có lỗi (FailQty &gt; 0 - Tách nhánh 97%-3%):</b>
    ///     <list type="number">
    ///       <item>Cập nhật thẻ chính giữ nguyên số lượng đạt chuẩn <c>PassQty</c> và chuyển bước hiện tại sang <c>PASSED</c>.</item>
    ///       <item>Đồng bộ <c>TargetQty = PassQty</c> cho TẤT CẢ các công đoạn sau của thẻ chính để tránh sai lệch số lượng.</item>
    ///       <item>Sinh thẻ nhánh phụ viền cam (<c>REWORK_SUB_CARD</c>: <c>SUB-{BatchCode}-R{Stage}</c>) với số lượng <c>FailQty</c>.</item>
    ///       <item>Khởi tạo các công đoạn thực thi cho thẻ phụ từ công đoạn phát sinh lỗi trở đi, công đoạn lỗi ở trạng thái <c>IN_PROGRESS</c> để sửa chữa ngay.</item>
    ///       <item>Ghi nhận chi tiết nhật ký lỗi (<c>DefectLog</c>) và nhật ký kiểm toán bất biến GBR-05.</item>
    ///     </list>
    ///   </item>
    /// </list>
    /// </para>
    /// </summary>
    /// <param name="batchId">ID thẻ lô sản xuất (<c>BatchId</c>).</param>
    /// <param name="request">DTO chứa BatchStepId, InspectedQty, PassQty, FailQty, DefectCode, DefectName, Disposition.</param>
    /// <param name="currentUserId">ID nhân viên kiểm định KCS (QcInspector).</param>
    /// <param name="cancellationToken">Token hủy tác vụ bất đồng bộ.</param>
    /// <returns>DTO kết quả kiểm định KCS, cờ <c>IsBranched</c> và thông tin thẻ phụ nếu có.</returns>
    /// <summary>
    /// Tổ trưởng (LEADER) lập đơn xác nhận hoàn thiện sản phẩm tại công đoạn hiện tại,
    /// chuyển công đoạn sang trạng thái <c>QC_PENDING</c> và đẩy chuông thông báo cho bộ phận QC kiểm tra chất lượng.
    /// </summary>
    public async Task<RequestStageQcInspectionResultDto> RequestStageQcInspectionAsync(
        long batchId,
        RequestStageQcInspectionDto request,
        long currentUserId,
        CancellationToken cancellationToken = default)
    {
        var batch = await _batchRepository.GetByIdAsync(batchId, cancellationToken);
        if (batch == null)
        {
            throw new NotFoundException("Không tìm thấy lô sản xuất được yêu cầu.");
        }

        if (batch.BatchStatus == BatchStatusEnum.DONE)
        {
            throw new DomainException("Lô sản xuất đã hoàn tất toàn bộ công đoạn.", "BATCH_DONE");
        }

        if (batch.BatchStatus == BatchStatusEnum.LOCKED)
        {
            throw new DomainException(
                "Lô sản xuất đang tạm khóa chờ Thủ kho xác nhận xuất kho nguyên vật liệu, chưa thể xác nhận hoàn thiện công đoạn.",
                "BATCH_LOCKED_MATERIAL_REQUIRED");
        }

        if (batch.BatchStatus == BatchStatusEnum.HOLD_POINT_BLOCKED)
        {
            throw new DomainException(
                "Lô sản xuất đang bị khóa chờ xuất kho bổ sung vật tư, chưa thể gửi yêu cầu kiểm định QC.",
                "HOLD_POINT_BLOCKED");
        }

        var step = batch.BatchRoutingSteps.FirstOrDefault(s => s.BatchStepId == request.BatchStepId);
        if (step == null)
        {
            throw new NotFoundException("Không tìm thấy công đoạn thực thi được yêu cầu.");
        }

        if (step.StageSequence != batch.CurrentStageSeq)
        {
            throw new DomainException(
                $"Chỉ được phép xác nhận hoàn thiện cho công đoạn hiện tại (Công đoạn {batch.CurrentStageSeq}).",
                "INVALID_STAGE_FOR_QC_REQUEST");
        }

        if (step.StepStatus == StepStatusEnum.PASSED)
        {
            throw new DomainException(
                $"Công đoạn {step.StageSequence} ({step.StageName}) đã được QC nghiệm thu đạt chuẩn trước đó.",
                "STEP_ALREADY_PASSED");
        }

        if (step.StepStatus == StepStatusEnum.QC_PENDING)
        {
            throw new DomainException(
                $"Công đoạn {step.StageSequence} ({step.StageName}) đã được gửi đơn xác nhận hoàn thiện và đang chờ bộ phận QC kiểm tra.",
                "QC_ALREADY_REQUESTED");
        }

        var now = DateTime.UtcNow;
        var cleanNote = string.IsNullOrWhiteSpace(request.Notes) ? null : request.Notes.Trim();

        await _unitOfWork.BeginTransactionAsync();
        try
        {
            step.StepStatus = StepStatusEnum.QC_PENDING;
            step.CompletedAt = now;
            batch.BatchStatus = BatchStatusEnum.QC_PENDING;
            batch.UpdatedAt = now;

            await _batchRepository.UpdateStepAsync(step);
            await _batchRepository.UpdateAsync(batch);

            await _bomRepository.AddAuditLogAsync(new AuditLog
            {
                UserId = currentUserId,
                ActionType = "STAGE_COMPLETION_CONFIRMED_FOR_QC",
                EntityName = "ProductionBatch",
                EntityId = batch.BatchCode,
                BeforeState = $"Stage_{step.StageSequence}_IN_PROGRESS",
                AfterState = $"Stage_{step.StageSequence}_QC_PENDING",
                Reason = $"Tổ trưởng xác nhận hoàn thiện {batch.BatchQty} SP lô {batch.BatchCode} tại công đoạn {step.StageSequence} ({step.StageName}) và gửi yêu cầu QC kiểm tra.{(cleanNote != null ? $" Ghi chú: {cleanNote}" : string.Empty)}",
                CreatedAt = now
            });

            await _unitOfWork.SaveChangesAsync(cancellationToken);
            await _unitOfWork.CommitTransactionAsync();

            if (_notificationHubService != null)
            {
                try
                {
                    await _notificationHubService.NotifyQcInspectionRequiredAsync(
                        batch.BatchId,
                        batch.BatchCode,
                        batch.OrderItemId,
                        step.StageSequence,
                        step.StageName,
                        batch.BatchQty,
                        currentUserId,
                        cleanNote,
                        cancellationToken);
                }
                catch
                {
                    // Không làm gián đoạn kết quả lưu CSDL nếu kênh thông báo gặp sự cố
                }
            }

            return new RequestStageQcInspectionResultDto
            {
                BatchId = batch.BatchId,
                BatchCode = batch.BatchCode,
                BatchStepId = step.BatchStepId,
                StageSequence = step.StageSequence,
                StageName = step.StageName,
                CompletedQty = batch.BatchQty,
                StepStatus = step.StepStatus.ToString(),
                BatchStatus = batch.BatchStatus.ToString(),
                RequestedAt = now,
                Message = $"Đã gửi đơn xác nhận hoàn thiện {batch.BatchQty} SP tại công đoạn {step.StageSequence} ({step.StageName}) và đẩy thông báo lên chuông cho bộ phận QC kiểm tra!"
            };
        }
        catch
        {
            await _unitOfWork.RollbackTransactionAsync();
            throw;
        }
    }

    public async Task<QcInspectionResultDto> RecordQcInspectionAsync(
        long batchId,
        RecordQcInspectionDto request,
        long currentUserId,
        CancellationToken cancellationToken = default)
    {
        // 1. Kiểm tra sự tồn tại của thẻ lô
        var batch = await _batchRepository.GetByIdAsync(batchId, cancellationToken);
        if (batch == null)
        {
            throw new NotFoundException("Không tìm thấy lô sản xuất được yêu cầu.");
        }

        // Chốt chặn 1: Thẻ đã hoàn tất sản xuất (DONE) -> Không thể ghi nhận KCS bổ sung
        if (batch.BatchStatus == BatchStatusEnum.DONE)
        {
            throw new DomainException("Lô sản xuất đã hoàn thành, không thể ghi nhận Kiểm tra SP bổ sung.", "BATCH_DONE");
        }

        // Chốt chặn 2: Thẻ đang bị khóa chờ vật tư (LOCKED - BR-008) -> Phải xuất kho trước khi KCS
        if (batch.BatchStatus == BatchStatusEnum.LOCKED)
        {
            throw new DomainException(
                "Lô sản xuất đang ở trạng thái tạm khóa chờ xuất kho. Thủ kho cần xác nhận xuất kho cấp phát vật tư trước khi thực hiện Kiểm tra SP.",
                "BATCH_LOCKED_MATERIAL_REQUIRED");
        }

        // Chốt chặn 3: Thẻ đang bị khóa cứng tại Hold Point Trạm 5 -> Phải mở khóa phụ kiện trước
        if (batch.BatchStatus == BatchStatusEnum.HOLD_POINT_BLOCKED)
        {
            throw new DomainException(
                $"Lô sản xuất đang bị khóa tại trạm dừng kỹ thuật (Hold Point) công đoạn {batch.HoldPointStageSeq} do chưa xuất kho đủ phụ kiện. Cần mở khóa trước khi kiểm định.",
                "HOLD_POINT_BLOCKED");
        }

        var steps = batch.BatchRoutingSteps.OrderBy(s => s.StageSequence).ToList();
        var step = steps.FirstOrDefault(s => s.BatchStepId == request.BatchStepId);
        if (step == null)
        {
            throw new NotFoundException("Không tìm thấy công đoạn thực thi được yêu cầu.");
        }

        // Chốt chặn 3b: Cưỡng chế nghiệm thu đúng công đoạn hiện tại và chưa từng đạt chuẩn (PASSED)
        if (step.StageSequence != batch.CurrentStageSeq)
        {
            throw new DomainException(
                $"Không thể Kiểm tra SP cho công đoạn {step.StageSequence} ({step.StageName}) vì lô sản xuất hiện đang ở công đoạn {batch.CurrentStageSeq}.",
                "INVALID_QC_STAGE");
        }

        if (step.StepStatus == StepStatusEnum.PASSED)
        {
            throw new DomainException(
                $"Công đoạn {step.StageSequence} ({step.StageName}) đã được nghiệm thu đạt chuẩn, không thể nghiệm thu lại.",
                "QC_STEP_ALREADY_PASSED");
        }

        if (step.StepStatus != StepStatusEnum.QC_PENDING)
        {
            throw new DomainException(
                $"Công đoạn {step.StageSequence} ({step.StageName}) chưa được Tổ trưởng lập đơn xác nhận hoàn thiện sản phẩm. Vui lòng đợi Tổ trưởng xác nhận hoàn thiện trước khi QC kiểm tra.",
                "LEADER_COMPLETION_REQUIRED_BEFORE_QC");
        }

        // Chốt chặn 4: Quy tắc kiểm định 100% (BR-008) - Phải kiểm tra đúng bằng số lượng hiện có của thẻ lô
        if (request.InspectedQty != batch.BatchQty)
        {
            throw new DomainException(
                $"Số lượng đưa vào kiểm định ({request.InspectedQty} sản phẩm) phải bằng đúng toàn bộ sản lượng hiện có của lô ({batch.BatchQty} sản phẩm). Không chấp nhận kiểm định xác suất.",
                "QC_100_RULE_VIOLATION");
        }

        // Chốt chặn 5: Kiểm tra tính bảo toàn số lượng (PassQty + FailQty == InspectedQty)
        if (request.PassQty + request.FailQty != request.InspectedQty)
        {
            throw new DomainException(
                $"Tổng số lượng sản phẩm đạt chuẩn ({request.PassQty}) và sản phẩm lỗi ({request.FailQty}) phải khớp đúng tổng số lượng đưa vào kiểm định ({request.InspectedQty}).",
                "QC_SUM_MISMATCH");
        }

        var inspectedAtUtc = DateTime.UtcNow;

        await _unitOfWork.BeginTransactionAsync();
        try
        {
            var inspection = new QcInspection
            {
                BatchStepId = request.BatchStepId,
                InspectorId = currentUserId,
                InspectedQty = request.InspectedQty,
                PassQty = request.PassQty,
                FailQty = request.FailQty,
                ResultStatus = request.FailQty == 0
                    ? QcResultStatusEnum.FULL_PASS_100
                    : (request.PassQty > 0 ? QcResultStatusEnum.BRANCHED_PARTIAL : QcResultStatusEnum.FULL_REJECT),
                InspectedAt = inspectedAtUtc
            };

            await _unitOfWork.QcInspections.AddInspectionAsync(inspection, cancellationToken);

            if (request.FailQty == 0)
            {
                // Trường hợp 100% đạt chuẩn -> giữ nguyên Ngày hoàn thành công đoạn của Tổ trưởng (nếu có), ghi nhận riêng Ngày kiểm tra QC
                step.PassedQty = request.PassQty;
                step.DefectQty = 0;
                step.StepStatus = StepStatusEnum.PASSED;
                step.CompletedAt ??= inspectedAtUtc;
                batch.BatchStatus = BatchStatusEnum.IN_PROGRESS;
                batch.UpdatedAt = inspectedAtUtc;
                await _batchRepository.UpdateStepAsync(step);
                await _batchRepository.UpdateAsync(batch);

                await _bomRepository.AddAuditLogAsync(new AuditLog
                {
                    UserId = currentUserId,
                    ActionType = AuditActionConstants.QcInspectionRecorded,
                    EntityName = "QcInspection",
                    EntityId = batch.BatchCode,
                    BeforeState = $"Stage_{step.StageSequence}_QC_PENDING",
                    AfterState = $"Stage_{step.StageSequence}_100_PASS",
                    Reason = $"Kiểm định KCS đạt chuẩn toàn bộ ({request.PassQty}/{request.InspectedQty} sản phẩm) tại công đoạn {step.StageName} cho lô {batch.BatchCode}.",
                    CreatedAt = inspectedAtUtc
                });

                await _unitOfWork.SaveChangesAsync(cancellationToken);
                await _unitOfWork.CommitTransactionAsync();

                if (_notificationHubService != null)
                {
                    try
                    {
                        await _notificationHubService.NotifyQcInspectionCompletedAsync(
                            batch.BatchId,
                            batch.BatchCode,
                            batch.OrderItemId,
                            step.StageSequence,
                            step.StageName,
                            request.PassQty,
                            0,
                            null,
                            false,
                            currentUserId,
                            null,
                            cancellationToken);
                    }
                    catch
                    {
                        // Bỏ qua lỗi phụ khi phát thông báo sau khi đã commit giao dịch
                    }
                }

                return new QcInspectionResultDto
                {
                    QcId = inspection.QcId,
                    BatchStepId = step.BatchStepId,
                    BatchId = batch.BatchId,
                    InspectedQty = request.InspectedQty,
                    PassQty = request.PassQty,
                    FailQty = 0,
                    IsBranched = false,
                    Message = $"Ghi nhận kiểm định đạt chuẩn ({request.PassQty} SP) và đã cập nhật ngày kiểm tra. Lô sản xuất {batch.BatchCode} đủ điều kiện chuyển sang công đoạn tiếp theo."
                };
            }
            else
            {
                // Trường hợp phát sinh sản phẩm lỗi -> Thuật toán tách nhánh 97%-3% (KBN01, QT-06)
                var disposition = (request.Disposition?.Trim().ToUpperInvariant() == "SCRAP_REPLENISH")
                    ? DefectDispositionEnum.SCRAP_REPLENISH
                    : DefectDispositionEnum.REWORK_SUB_CARD;

                // 1. Cập nhật Thẻ chính với số lượng đạt chuẩn (PassQty), giữ nguyên Ngày hoàn thành công đoạn của Tổ trưởng (nếu đã có)
                batch.BatchQty = request.PassQty;
                step.PassedQty = request.PassQty;
                step.DefectQty = request.FailQty;
                step.CompletedAt ??= inspectedAtUtc;
                batch.UpdatedAt = inspectedAtUtc;

                if (request.PassQty == 0)
                {
                    // FULL_REJECT: Lô chính không còn sản phẩm đạt chuẩn -> đóng lô (DONE), bước không được PASSED
                    batch.BatchStatus = BatchStatusEnum.DONE;
                    step.StepStatus = StepStatusEnum.BLOCKED;
                }
                else
                {
                    batch.BatchStatus = BatchStatusEnum.IN_PROGRESS;
                    step.StepStatus = StepStatusEnum.PASSED;
                }

                await _batchRepository.UpdateAsync(batch);
                await _batchRepository.UpdateStepAsync(step);

                // Khắc phục lỗ hổng Report 4: Cập nhật TargetQty = PassQty cho TẤT CẢ các công đoạn sau của thẻ chính
                foreach (var downstreamStep in steps.Where(s => s.StageSequence > step.StageSequence))
                {
                    downstreamStep.TargetQty = request.PassQty;
                    await _batchRepository.UpdateStepAsync(downstreamStep);
                }

                // 2. Validate danh sách dòng lỗi chi tiết trước khi khởi tạo thẻ nhánh phụ
                var hasStructuredEntries = request.DefectEntries != null && request.DefectEntries.Count > 0;
                if (hasStructuredEntries)
                {
                    for (int i = 0; i < request.DefectEntries!.Count; i++)
                    {
                        var entry = request.DefectEntries[i];
                        var entryIndex = i + 1;
                        var trimmedName = (entry.DefectName ?? string.Empty).Trim();
                        var trimmedMethod = (entry.HandlingMethod ?? string.Empty).Trim();
                        var trimmedLocation = (entry.DefectLocation ?? string.Empty).Trim();

                        if (string.IsNullOrWhiteSpace(trimmedName))
                        {
                            throw new DomainException($"Vui lòng nhập tên lỗi cho Lỗi {entryIndex:D2}.", "DEFECT_NAME_REQUIRED");
                        }
                        if (CountNonWhitespaceChars(trimmedName) > 400 || trimmedName.Length > 650)
                        {
                            throw new DomainException($"Tên lỗi của Lỗi {entryIndex:D2} không được vượt quá 400 ký tự (không tính khoảng trắng).", "DEFECT_NAME_TOO_LONG");
                        }
                        if (entry.DefectQty <= 0)
                        {
                            throw new DomainException($"Số lượng sản phẩm lỗi của Lỗi {entryIndex:D2} phải lớn hơn 0.", "DEFECT_QTY_INVALID");
                        }
                        if (string.IsNullOrWhiteSpace(trimmedMethod))
                        {
                            throw new DomainException($"Vui lòng nhập phương án xử lý cho Lỗi {entryIndex:D2}.", "DEFECT_HANDLING_REQUIRED");
                        }
                        if (CountNonWhitespaceChars(trimmedMethod) > 400 || trimmedMethod.Length > 650)
                        {
                            throw new DomainException($"Phương án xử lý của Lỗi {entryIndex:D2} không được vượt quá 400 ký tự (không tính khoảng trắng).", "DEFECT_HANDLING_TOO_LONG");
                        }
                        if (string.IsNullOrWhiteSpace(trimmedLocation))
                        {
                            throw new DomainException($"Vui lòng nhập vị trí lỗi cho Lỗi {entryIndex:D2}.", "DEFECT_LOCATION_REQUIRED");
                        }
                        if (CountNonWhitespaceChars(trimmedLocation) > 400 || trimmedLocation.Length > 650)
                        {
                            throw new DomainException($"Vị trí lỗi của Lỗi {entryIndex:D2} không được vượt quá 400 ký tự (không tính khoảng trắng).", "DEFECT_LOCATION_TOO_LONG");
                        }
                    }

                    int sumEntryQty = request.DefectEntries.Sum(e => e.DefectQty);
                    if (sumEntryQty != request.FailQty)
                    {
                        throw new DomainException(
                            $"Tổng số lượng các dòng lỗi chi tiết ({sumEntryQty} SP) không khớp với tổng số lượng sản phẩm lỗi ({request.FailQty} SP). Vui lòng kiểm tra lại.",
                            "DEFECT_ENTRIES_QTY_MISMATCH");
                    }
                }

                // 3. Đảm bảo DefectCatalog tồn tại trong CSDL để tránh vi phạm khóa ngoại (Foreign Key)
                string rawDefectCode = string.IsNullOrWhiteSpace(request.DefectCode)
                    ? (step.StageSequence == 1 || step.StageSequence == 2 ? DefectCodeConstants.CutErr01
                       : step.StageSequence == 3 ? DefectCodeConstants.SurfErr02
                       : step.StageSequence == 4 || step.StageSequence == 5 ? DefectCodeConstants.AssyErr03
                       : step.StageSequence == 6 ? DefectCodeConstants.PaintErr04
                       : DefectCodeConstants.WoodErr01)
                    : request.DefectCode.Trim();

                if (rawDefectCode.Length > 50) rawDefectCode = rawDefectCode.Substring(0, 50);

                var catalog = await _unitOfWork.QcInspections.GetDefectCatalogByCodeAsync(rawDefectCode, cancellationToken);
                DefectCatalog? newlyCreatedCatalog = null;
                if (catalog == null)
                {
                    string defName = hasStructuredEntries
                        ? request.DefectEntries![0].DefectName.Trim()
                        : (string.IsNullOrWhiteSpace(request.DefectName)
                            ? $"Lỗi kỹ thuật tại công đoạn {step.StageName}"
                            : request.DefectName.Trim());
                    if (defName.Length > 255) defName = defName.Substring(0, 255);

                    newlyCreatedCatalog = new DefectCatalog
                    {
                        DefectCode = rawDefectCode,
                        DefectName = defName,
                        StandardStage = step.StageName,
                        RootCause = "Phát hiện trong quá trình Kiểm tra SP tại phân xưởng",
                        RecommendedAction = "Phân loại tách lô sửa chữa (Rework) hoặc cấp bù phôi mới"
                    };
                    catalog = newlyCreatedCatalog;
                }

                // 4. Xử lý phân nhánh lỗi: Nếu là REWORK_SUB_CARD -> tách RIÊNG từng lô phụ theo đúng số lượng của từng đơn lỗi (VD: lỗi 8 SP và lỗi 2 SP -> tách thành 2 lô phụ 8 SP và 2 SP)
                var spawnedSubBatches = new List<(ProductionBatch SubBatch, string DefectDisplayName)>();
                var usedSubBatchCodes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

                async Task<ProductionBatch> CreateReworkSubBatchAsync(int qty)
                {
                    string baseSubBatchCode = $"SUB-{batch.BatchCode}-R{step.StageSequence}";
                    string candidateCode = baseSubBatchCode;
                    int counter = 1;
                    while (usedSubBatchCodes.Contains(candidateCode)
                           || await _batchRepository.GetByCodeAsync(candidateCode, cancellationToken) != null)
                    {
                        counter++;
                        candidateCode = $"{baseSubBatchCode}-{counter}";
                    }
                    usedSubBatchCodes.Add(candidateCode);

                    var createdSub = new ProductionBatch
                    {
                        BatchCode = candidateCode,
                        OrderItemId = batch.OrderItemId,
                        ParentBatchId = batch.BatchId,
                        BatchType = BatchTypeEnum.REWORK_SUB_CARD,
                        BatchQty = qty,
                        CurrentStageSeq = step.StageSequence,
                        IsOverdriver = batch.IsOverdriver,
                        HoldPointStageSeq = batch.HoldPointStageSeq,
                        GoodsIssuedUnlocked = batch.GoodsIssuedUnlocked,
                        BatchStatus = BatchStatusEnum.IN_PROGRESS,
                        CreatedAt = inspectedAtUtc
                    };

                    await _batchRepository.AddAsync(createdSub, cancellationToken);

                    var subSteps = steps.Where(s => s.StageSequence >= step.StageSequence).Select(s => new BatchRoutingStep
                    {
                        ProductionBatch = createdSub,
                        StageSequence = s.StageSequence,
                        StageName = s.StageName,
                        IsHoldPoint = s.IsHoldPoint,
                        TargetQty = qty,
                        PassedQty = 0,
                        DefectQty = 0,
                        StepStatus = s.StageSequence == step.StageSequence ? StepStatusEnum.IN_PROGRESS : StepStatusEnum.WAITING
                    }).ToList();

                    await _batchRepository.AddStepsRangeAsync(subSteps, cancellationToken);
                    return createdSub;
                }

                var defectLogsToAdd = new List<DefectLog>();
                int totalReworkQty = 0;
                int totalScrappedQty = 0;

                if (hasStructuredEntries)
                {
                    foreach (var entry in request.DefectEntries!)
                    {
                        var entryDisposition = string.IsNullOrWhiteSpace(entry.Disposition)
                            ? disposition
                            : (entry.Disposition.Trim().ToUpperInvariant() == "SCRAP_REPLENISH"
                                ? DefectDispositionEnum.SCRAP_REPLENISH
                                : DefectDispositionEnum.REWORK_SUB_CARD);

                        ProductionBatch? entrySubBatch = null;
                        if (entryDisposition == DefectDispositionEnum.REWORK_SUB_CARD)
                        {
                            entrySubBatch = await CreateReworkSubBatchAsync(entry.DefectQty);
                            spawnedSubBatches.Add((entrySubBatch, entry.DefectName.Trim()));
                            totalReworkQty += entry.DefectQty;
                        }
                        else
                        {
                            totalScrappedQty += entry.DefectQty;
                        }

                        var formattedName = FormatStructuredDefectName(
                            entry.DefectName,
                            entry.HandlingMethod,
                            entry.DefectLocation);

                        var dl = new DefectLog
                        {
                            QcInspection = inspection,
                            DefectCode = catalog.DefectCode,
                            DefectName = formattedName,
                            DefectQty = entry.DefectQty,
                            Disposition = entryDisposition,
                            SpawnedSubBatch = entrySubBatch
                        };
                        if (newlyCreatedCatalog != null)
                        {
                            dl.DefectCatalog = newlyCreatedCatalog;
                        }
                        defectLogsToAdd.Add(dl);
                    }
                }
                else
                {
                    ProductionBatch? fallbackSubBatch = null;
                    var fallbackName = string.IsNullOrWhiteSpace(request.DefectName)
                        ? catalog.DefectName
                        : (request.DefectName.Length > 255 ? request.DefectName.Substring(0, 255) : request.DefectName.Trim());

                    if (disposition == DefectDispositionEnum.REWORK_SUB_CARD)
                    {
                        fallbackSubBatch = await CreateReworkSubBatchAsync(request.FailQty);
                        spawnedSubBatches.Add((fallbackSubBatch, fallbackName));
                        totalReworkQty = request.FailQty;
                    }
                    else
                    {
                        totalScrappedQty = request.FailQty;
                    }

                    var defectLog = new DefectLog
                    {
                        QcInspection = inspection,
                        DefectCode = catalog.DefectCode,
                        DefectName = fallbackName,
                        DefectQty = request.FailQty,
                        Disposition = disposition,
                        SpawnedSubBatch = fallbackSubBatch
                    };

                    if (newlyCreatedCatalog != null)
                    {
                        defectLog.DefectCatalog = newlyCreatedCatalog;
                    }
                    defectLogsToAdd.Add(defectLog);
                }

                await _unitOfWork.QcInspections.AddDefectLogsRangeAsync(defectLogsToAdd, cancellationToken);

                var defectSummaryForNotification = BuildDefectSummaryText(
                    defectLogsToAdd.Select(dl => MapDefectLogToDto(dl, inspection.InspectedAt)).ToList());

                var primarySubBatch = spawnedSubBatches.FirstOrDefault().SubBatch;
                var spawnedCodesJoined = string.Join(", ", spawnedSubBatches.Select(x => $"{x.SubBatch.BatchCode} ({x.SubBatch.BatchQty} SP)"));

                if (spawnedSubBatches.Count > 0)
                {
                    foreach (var (sb, defectTitle) in spawnedSubBatches)
                    {
                        await _bomRepository.AddAuditLogAsync(new AuditLog
                        {
                            UserId = currentUserId,
                            ActionType = AuditActionConstants.ReworkSubBatchSpawned,
                            EntityName = "ProductionBatch",
                            EntityId = sb.BatchCode,
                            BeforeState = $"MainCard_{batch.BatchCode}_Qty_{request.InspectedQty}",
                            AfterState = $"MainCard_{request.PassQty}_SubCard_{sb.BatchCode}_{sb.BatchQty}",
                            Reason = $"Tách lô phụ sửa chữa {sb.BatchCode} ({sb.BatchQty} SP) cho lỗi \"{defectTitle}\" từ lô chính {batch.BatchCode} tại công đoạn {step.StageName}.",
                            CreatedAt = inspectedAtUtc
                        });
                    }
                }

                if (totalScrappedQty > 0)
                {
                    await _bomRepository.AddAuditLogAsync(new AuditLog
                    {
                        UserId = currentUserId,
                        ActionType = "QC_SCRAP_REPLENISH_LOGGED",
                        EntityName = "ProductionBatch",
                        EntityId = batch.BatchCode,
                        BeforeState = $"MainCard_{batch.BatchCode}_Qty_{request.InspectedQty}",
                        AfterState = $"MainCard_{batch.BatchCode}_PassQty_{request.PassQty}_ScrappedQty_{totalScrappedQty}",
                        Reason = $"Ghi nhận {totalScrappedQty} sản phẩm phế phẩm không thể sửa chữa. Lô chính {batch.BatchCode} tiếp tục với {request.PassQty} sản phẩm đạt chuẩn. Cần yêu cầu cấp bù vật tư và phát hành lô sản xuất bù.",
                        CreatedAt = inspectedAtUtc
                    });
                }

                await _unitOfWork.SaveChangesAsync(cancellationToken);
                await _unitOfWork.CommitTransactionAsync();

                if (_notificationHubService != null)
                {
                    try
                    {
                        await _notificationHubService.NotifyQcInspectionCompletedAsync(
                            batch.BatchId,
                            batch.BatchCode,
                            batch.OrderItemId,
                            step.StageSequence,
                            step.StageName,
                            request.PassQty,
                            request.FailQty,
                            spawnedSubBatches.Count > 1 ? spawnedCodesJoined : primarySubBatch?.BatchCode,
                            totalScrappedQty > 0,
                            currentUserId,
                            defectSummaryForNotification,
                            cancellationToken);
                    }
                    catch
                    {
                        // Bỏ qua lỗi phụ khi phát thông báo sau khi đã commit giao dịch
                    }
                }

                string resultMessage;
                if (spawnedSubBatches.Count > 0 && totalScrappedQty > 0)
                {
                    resultMessage = $"Đã ghi nhận kiểm tra SP thành công! Lô chính {batch.BatchCode} còn {request.PassQty} SP đạt chuẩn; tách {spawnedSubBatches.Count} lô phụ sửa chữa ({spawnedCodesJoined}) và ghi nhận {totalScrappedQty} SP phế phẩm hỏng hẳn cần cấp bù.";
                }
                else if (totalScrappedQty > 0)
                {
                    resultMessage = $"Ghi nhận hủy {totalScrappedQty} sản phẩm phế phẩm thành công! Lô chính {batch.BatchCode} tiếp tục với {request.PassQty} SP đạt chuẩn. Cần yêu cầu cấp bù vật tư và phát hành lô sản xuất bù để bù đủ sản lượng đơn hàng.";
                }
                else
                {
                    resultMessage = spawnedSubBatches.Count > 1
                        ? $"Đã tách {spawnedSubBatches.Count} lô phụ sửa chữa riêng theo từng đơn lỗi: {spawnedCodesJoined}. Lô chính {batch.BatchCode} cập nhật còn {request.PassQty} SP đạt chuẩn tại {step.StageName}."
                        : $"Đã tách lô xử lý lỗi thành công! Lô chính {batch.BatchCode} cập nhật còn {request.PassQty} SP đạt chuẩn để tiếp tục; đã tạo lô phụ sửa chữa {primarySubBatch?.BatchCode} ({totalReworkQty} SP) tại {step.StageName}.";
                }

                return new QcInspectionResultDto
                {
                    QcId = inspection.QcId,
                    BatchStepId = step.BatchStepId,
                    BatchId = batch.BatchId,
                    InspectedQty = request.InspectedQty,
                    PassQty = request.PassQty,
                    FailQty = request.FailQty,
                    ReworkQty = totalReworkQty,
                    ScrappedQty = totalScrappedQty,
                    IsBranched = spawnedSubBatches.Count > 0,
                    RequiresScrapReplenishment = totalScrappedQty > 0,
                    SpawnedSubBatchId = primarySubBatch?.BatchId,
                    SpawnedSubBatchCode = primarySubBatch?.BatchCode,
                    SpawnedSubBatches = spawnedSubBatches.Select(x => new SpawnedSubBatchInfoDto
                    {
                        SubBatchId = x.SubBatch.BatchId,
                        SubBatchCode = x.SubBatch.BatchCode,
                        DefectQty = x.SubBatch.BatchQty,
                        DefectName = x.DefectDisplayName
                    }).ToList(),
                    Message = resultMessage
                };
            }
        }
        catch
        {
            await _unitOfWork.RollbackTransactionAsync();
            throw;
        }
    }

    // =========================================================================
    // [SC-20 & UC-63]: PHÂN ĐOẠN 4 - LUỒNG NGOẠI LỆ OVERDRIVE: YÊU CẦU, PHÊ DUYỆT & MỞ KHÓA
    // =========================================================================
    /// <summary>
    /// Tổ trưởng sản xuất (Line Leader) gửi yêu cầu kích hoạt chế độ chạy trước Overdrive (SC-20, UC-63).
    /// <para>
    /// Áp dụng khi đơn hàng cận hạn xuất xưởng (ETD) nhưng kho tạm thời thiếu phụ kiện lắp ráp/sơn.
    /// Cho phép sơ chế trước phôi gỗ thô (Trạm 1..4) và thiết lập chốt chặn dừng kỹ thuật (Hold Point - Trạm 5).
    /// </para>
    /// </summary>
    /// <param name="batchId">ID thẻ lô sản xuất (<c>BatchId</c>).</param>
    /// <param name="request">DTO chứa lý do giải trình (<c>Justification</c>) và công đoạn dừng Hold Point (<c>HoldPointStageSeq</c>).</param>
    /// <param name="currentUserId">ID người gửi yêu cầu (Tổ trưởng sản xuất).</param>
    /// <param name="cancellationToken">Token hủy tác vụ bất đồng bộ.</param>
    /// <returns>DTO kết quả ghi nhận yêu cầu Overdrive.</returns>
    public async Task<OverdriveOperationResultDto> RequestOverdriveAsync(
        long batchId,
        RequestOverdriveDto request,
        long currentUserId,
        CancellationToken cancellationToken = default)
    {
        var batch = await _batchRepository.GetByIdAsync(batchId, cancellationToken);
        if (batch == null)
        {
            throw new NotFoundException("Không tìm thấy lô sản xuất được yêu cầu.");
        }

        if (batch.BatchStatus == BatchStatusEnum.DONE || batch.GoodsIssuedUnlocked)
        {
            throw new DomainException("Không thể gửi yêu cầu chạy trước (Overdrive) cho lô đã hoàn thành hoặc đã xuất đủ vật tư.", "INVALID_BATCH_STATUS");
        }

        // Bắt buộc phải có lý do giải trình kỹ thuật và rủi ro ETD (UC-63)
        if (string.IsNullOrWhiteSpace(request.Justification))
        {
            throw new DomainException("Vui lòng cung cấp lý do giải trình kỹ thuật và rủi ro tiến độ giao hàng khi gửi yêu cầu chạy trước (Overdrive).", "OVERDRIVE_JUSTIFICATION_REQUIRED");
        }

        int? holdPointSeq = null;

        await _unitOfWork.BeginTransactionAsync();
        try
        {
            // 1. Cập nhật trạng thái Thẻ lô: Đánh dấu yêu cầu Overdrive nhưng giữ nguyên trạng thái LOCKED chờ Chủ xưởng duyệt
            batch.IsOverdriver = true;
            batch.HoldPointStageSeq = null;
            batch.UpdatedAt = DateTime.UtcNow;
            await _batchRepository.UpdateAsync(batch);

            // 2. Ghi nhật ký kiểm toán bất biến GBR-05 (KHÔNG ghi OverdriveLog khi chưa được Chủ xưởng phê duyệt)
            await _bomRepository.AddAuditLogAsync(new AuditLog
            {
                UserId = currentUserId,
                ActionType = "OVERDRIVE_REQUESTED",
                EntityName = "ProductionBatch",
                EntityId = batch.BatchCode,
                BeforeState = $"Status_{batch.BatchStatus}",
                AfterState = "Overdrive_Requested",
                Reason = $"Quản đốc gửi yêu cầu kích hoạt chạy trước (Overdrive) cho lô {batch.BatchCode}: '{request.Justification.Trim()}'.",
                CreatedAt = DateTime.UtcNow
            });

            await _unitOfWork.SaveChangesAsync(cancellationToken);
            await _unitOfWork.CommitTransactionAsync();

            if (_notificationHubService != null)
            {
                try
                {
                    await _notificationHubService.NotifyHoldPointOverrideRequestedAsync(
                        batch.BatchCode,
                        0,
                        "Tổ trưởng sản xuất",
                        request.Justification.Trim(),
                        cancellationToken);
                }
                catch
                {
                    // Bỏ qua lỗi phụ khi phát thông báo
                }
            }

            return new OverdriveOperationResultDto
            {
                BatchId = batch.BatchId,
                BatchCode = batch.BatchCode,
                IsOverdriver = batch.IsOverdriver,
                HoldPointStageSeq = holdPointSeq,
                BatchStatus = batch.BatchStatus.ToString(),
                Message = $"Đã gửi yêu cầu chạy trước (Overdrive) cho lô {batch.BatchCode} tới Chủ xưởng phê duyệt."
            };
        }
        catch
        {
            await _unitOfWork.RollbackTransactionAsync();
            throw;
        }
    }

    /// <summary>
    /// Chủ xưởng (Factory Owner) phê duyệt hoặc từ chối yêu cầu Overdrive (SC-20, KBN02).
    /// <para>
    /// - Nếu Phê duyệt (<c>Approved = true</c>): Mở khóa thẻ lô sang <c>IN_PROGRESS</c>, kích hoạt công đoạn 1, cho phép chạy đến trước trạm dừng Hold Point.<br/>
    /// - Nếu Từ chối (<c>Approved = false</c>): Thẻ lô giữ nguyên trạng thái bị khóa, bắt buộc nhập lý do từ chối (tối thiểu 10 ký tự - GBR-05).
    /// </para>
    /// </summary>
    /// <param name="batchId">ID thẻ lô sản xuất (<c>BatchId</c>).</param>
    /// <param name="request">DTO chứa quyết định <c>Approved</c>, <c>HoldPointStageSeq</c> và <c>Notes</c>.</param>
    /// <param name="currentUserId">ID Chủ xưởng (Factory Owner).</param>
    /// <param name="cancellationToken">Token hủy tác vụ bất đồng bộ.</param>
    /// <returns>DTO kết quả phê duyệt Overdrive.</returns>
    public async Task<OverdriveOperationResultDto> ApproveOverdriveAsync(
        long batchId,
        ApproveOverdriveDto request,
        long currentUserId,
        CancellationToken cancellationToken = default)
    {
        var batch = await _batchRepository.GetByIdAsync(batchId, cancellationToken);
        if (batch == null)
        {
            throw new NotFoundException("Không tìm thấy lô sản xuất được yêu cầu.");
        }

        if (batch.BatchStatus == BatchStatusEnum.DONE)
        {
            throw new DomainException("Lô sản xuất đã hoàn thành, không thể phê duyệt hoặc từ chối Overdrive.", "BATCH_ALREADY_DONE");
        }

        // Trường hợp 1: Chủ xưởng TỪ CHỐI yêu cầu Overdrive
        if (!request.Approved)
        {
            await _unitOfWork.BeginTransactionAsync();
            try
            {
                batch.IsOverdriver = false;
                batch.UpdatedAt = DateTime.UtcNow;
                await _batchRepository.UpdateAsync(batch);

                await _bomRepository.AddAuditLogAsync(new AuditLog
                {
                    UserId = currentUserId,
                    ActionType = "OVERDRIVE_REJECTED",
                    EntityName = "ProductionBatch",
                    EntityId = batch.BatchCode,
                    BeforeState = $"Status_{batch.BatchStatus}",
                    AfterState = "OVERDRIVE_REJECTED",
                    Reason = request.Notes ?? $"Chủ xưởng từ chối yêu cầu chạy trước (Overdrive) của lô {batch.BatchCode}.",
                    CreatedAt = DateTime.UtcNow
                });

                await _unitOfWork.SaveChangesAsync(cancellationToken);
                await _unitOfWork.CommitTransactionAsync();

                if (_notificationHubService != null)
                {
                    try
                    {
                        await _notificationHubService.NotifyHoldPointOverrideDecidedAsync(
                            batch.BatchCode,
                            batch.HoldPointStageSeq ?? 5,
                            false,
                            "Chủ xưởng",
                            request.Notes ?? "Từ chối yêu cầu chạy trước (Overdrive).",
                            cancellationToken);
                    }
                    catch
                    {
                        // Bỏ qua lỗi phụ khi phát thông báo
                    }
                }

                return new OverdriveOperationResultDto
                {
                    BatchId = batch.BatchId,
                    BatchCode = batch.BatchCode,
                    IsOverdriver = false,
                    HoldPointStageSeq = batch.HoldPointStageSeq,
                    BatchStatus = batch.BatchStatus.ToString(),
                    Message = $"Chủ xưởng đã từ chối yêu cầu chạy trước (Overdrive) của lô {batch.BatchCode}. Lô sản xuất giữ nguyên trạng thái tạm khóa."
                };
            }
            catch
            {
                await _unitOfWork.RollbackTransactionAsync();
                throw;
            }
        }

        // Trường hợp 2: Chủ xưởng PHÊ DUYỆT yêu cầu Overdrive — Đối chiếu nguyên liệu kho (Đủ bao nhiêu tách lô chạy bấy nhiêu)
        var orderItem = await _orderItemRepository.GetByIdWithFullMrpGraphAsync(batch.OrderItemId, cancellationToken);
        var allItemBatches = await _batchRepository.GetByOrderItemIdAsync(batch.OrderItemId, cancellationToken);
        var activeAllocations = orderItem?.MaterialAllocations
            .Where(a => a.AllocationStatus != AllocationStatusEnum.RELEASED)
            .ToList() ?? new List<MaterialAllocation>();

        int producibleForBatch = (orderItem != null && orderItem.BomHeader != null && orderItem.BomHeader.BomDetails.Count > 0)
            ? CalculateProducibleForLockedBatch(orderItem, activeAllocations, allItemBatches, batch)
            : batch.BatchQty;

        if (producibleForBatch <= 0)
        {
            throw new DomainException(
                $"Kho hiện không đủ nguyên liệu để sản xuất thêm sản phẩm nào cho lô {batch.BatchCode} (0/{batch.BatchQty} SP). Không thể phê duyệt chạy trước (Overdrive) khi chưa có nguyên liệu.",
                "OVERDRIVE_ZERO_PRODUCIBLE");
        }

        bool isPartialSplit = producibleForBatch < batch.BatchQty;

        await _unitOfWork.BeginTransactionAsync();
        try
        {
            var previousStatus = batch.BatchStatus;

            // Truy vết người gửi yêu cầu Overdrive gần nhất từ nhật ký kiểm toán bất biến (SC-20, UC-63, GBR-05)
            var requestAuditLogs = await _bomRepository.GetAuditLogsAsync(
                "ProductionBatch",
                new[] { batch.BatchCode, batch.BatchId.ToString() },
                null,
                cancellationToken);
            var latestRequestAudit = (requestAuditLogs ?? new List<AuditLog>())
                .Where(a => a.ActionType == "OVERDRIVE_REQUESTED" || a.ActionType == AuditActionConstants.HoldPointOverdriveRequested)
                .OrderByDescending(a => a.CreatedAt)
                .ThenByDescending(a => a.LogId)
                .FirstOrDefault();

            var resolvedRequestedBy = latestRequestAudit?.UserId ?? currentUserId;
            var resolvedJustification = !string.IsNullOrWhiteSpace(request.Notes)
                ? request.Notes.Trim()
                : (!string.IsNullOrWhiteSpace(latestRequestAudit?.Reason)
                    ? latestRequestAudit.Reason
                    : "Phê duyệt chạy trước (Overdrive) theo vật tư hiện có trong kho.");

            // Kiểm tra Thủ kho đã thực sự xuất kho đủ nguyên liệu (IssuedQty) cho producibleForBatch SP hay chưa.
            // Chủ xưởng KHÔNG được tự ý bỏ qua bước xuất kho của Thủ kho.
            bool hasIssuedMaterialsForUnlocked = true;
            if (orderItem != null && orderItem.BomHeader != null && orderItem.BomHeader.BomDetails.Count > 0)
            {
                int otherActiveOrDoneGoodUnits = allItemBatches
                    .Where(b => b.BatchId != batch.BatchId && b.BatchStatus != BatchStatusEnum.LOCKED)
                    .Sum(b => b.BatchQty);

                int maxIssuedUnitsForBatch = producibleForBatch;
                foreach (var grp in orderItem.BomHeader.BomDetails.GroupBy(d => d.MaterialId))
                {
                    decimal perUnitNet = grp.Sum(d => d.NetQtyPerUnit);
                    if (perUnitNet <= 0m) continue;
                    decimal totalIssuedMat = activeAllocations
                        .Where(a => a.MaterialId == grp.Key)
                        .Sum(a => a.IssuedQty);
                    decimal remainingIssuedMat = Math.Max(0m, totalIssuedMat - (otherActiveOrDoneGoodUnits * perUnitNet));
                    int issuedUnitsByMat = (int)Math.Floor((remainingIssuedMat + 0.0001m) / perUnitNet);
                    if (issuedUnitsByMat < maxIssuedUnitsForBatch)
                    {
                        maxIssuedUnitsForBatch = issuedUnitsByMat;
                    }
                }
                hasIssuedMaterialsForUnlocked = maxIssuedUnitsForBatch >= producibleForBatch;
            }

            ProductionBatch unlockedTargetBatch;
            int remainingLockedQty = 0;

            if (isPartialSplit)
            {
                // Tách lô nhỏ đúng bằng số lượng đủ nguyên liệu (ví dụ lô khóa 50 SP nhưng kho đủ 2 SP -> tách lô 2 SP, giữ 48 SP khóa)
                remainingLockedQty = batch.BatchQty - producibleForBatch;

                batch.BatchQty = remainingLockedQty;
                batch.IsOverdriver = false;
                batch.HoldPointStageSeq = null;
                batch.BatchStatus = BatchStatusEnum.LOCKED;
                batch.UpdatedAt = DateTime.UtcNow;

                foreach (var st in batch.BatchRoutingSteps)
                {
                    st.TargetQty = remainingLockedQty;
                    await _batchRepository.UpdateStepAsync(st);
                }
                await _batchRepository.UpdateAsync(batch);

                string baseCode = Regex.Replace(batch.BatchCode, @"-\d+$", "");
                int suffix = 1;
                string spawnedCode;
                do
                {
                    spawnedCode = $"{baseCode}-OVR-{suffix:D2}";
                    suffix++;
                } while (await _batchRepository.GetByCodeAsync(spawnedCode, cancellationToken) != null);

                var orderedSteps = batch.BatchRoutingSteps.OrderBy(s => s.StageSequence).ToList();
                var spawnedBatch = new ProductionBatch
                {
                    BatchCode = spawnedCode,
                    OrderItemId = batch.OrderItemId,
                    ParentBatchId = batch.BatchId,
                    BatchType = batch.BatchType,
                    BatchQty = producibleForBatch,
                    CurrentStageSeq = 1,
                    IsOverdriver = true,
                    HoldPointStageSeq = null,
                    GoodsIssuedUnlocked = hasIssuedMaterialsForUnlocked,
                    BatchStatus = hasIssuedMaterialsForUnlocked ? BatchStatusEnum.IN_PROGRESS : BatchStatusEnum.LOCKED,
                    CreatedAt = DateTime.UtcNow
                };

                await _batchRepository.AddAsync(spawnedBatch, cancellationToken);

                var spawnedSteps = orderedSteps.Select(stg => new BatchRoutingStep
                {
                    ProductionBatch = spawnedBatch,
                    StageSequence = stg.StageSequence,
                    StageName = stg.StageName,
                    IsHoldPoint = false,
                    TargetQty = producibleForBatch,
                    PassedQty = 0,
                    DefectQty = 0,
                    StepStatus = (stg.StageSequence == 1 && hasIssuedMaterialsForUnlocked) ? StepStatusEnum.IN_PROGRESS : StepStatusEnum.WAITING
                }).ToList();

                await _batchRepository.AddStepsRangeAsync(spawnedSteps, cancellationToken);
                await _unitOfWork.SaveChangesAsync(cancellationToken);

                unlockedTargetBatch = spawnedBatch;
            }
            else
            {
                // Chỉ mở khóa sang IN_PROGRESS khi Thủ kho đã thực sự xuất kho đủ nguyên liệu; ngược lại giữ LOCKED chờ Thủ kho xuất kho
                batch.IsOverdriver = true;
                batch.HoldPointStageSeq = null;
                batch.GoodsIssuedUnlocked = hasIssuedMaterialsForUnlocked;
                batch.BatchStatus = hasIssuedMaterialsForUnlocked ? BatchStatusEnum.IN_PROGRESS : BatchStatusEnum.LOCKED;
                batch.UpdatedAt = DateTime.UtcNow;

                if (hasIssuedMaterialsForUnlocked)
                {
                    if (previousStatus == BatchStatusEnum.HOLD_POINT_BLOCKED)
                    {
                        var blockedSteps = batch.BatchRoutingSteps
                            .Where(s => s.StepStatus == StepStatusEnum.BLOCKED)
                            .OrderBy(s => s.StageSequence)
                            .ToList();
                        var firstBlocked = blockedSteps.FirstOrDefault();
                        if (firstBlocked != null)
                        {
                            batch.CurrentStageSeq = firstBlocked.StageSequence;
                        }
                        foreach (var bs in blockedSteps)
                        {
                            bs.StepStatus = bs.StageSequence == batch.CurrentStageSeq
                                ? StepStatusEnum.IN_PROGRESS
                                : StepStatusEnum.WAITING;
                            await _batchRepository.UpdateStepAsync(bs);
                        }
                    }
                    else
                    {
                        var step1 = batch.BatchRoutingSteps.FirstOrDefault(s => s.StageSequence == 1);
                        if (step1 != null && step1.StepStatus == StepStatusEnum.WAITING)
                        {
                            step1.StepStatus = StepStatusEnum.IN_PROGRESS;
                            await _batchRepository.UpdateStepAsync(step1);
                        }
                    }
                }

                await _batchRepository.UpdateAsync(batch);
                unlockedTargetBatch = batch;
            }

            // Ghi nhật ký OverdriveLog phục vụ báo cáo phân tích Overdrive (UC-63, BR-KBN-02)
            var overdriveLog = new OverdriveLog
            {
                BatchId = unlockedTargetBatch.BatchId,
                RequestedBy = resolvedRequestedBy,
                ApprovedBy = currentUserId,
                Justification = resolvedJustification,
                HoldPointStageSeq = 0,
                ApprovedAt = DateTime.UtcNow
            };

            await _unitOfWork.QcInspections.AddOverdriveLogAsync(overdriveLog, cancellationToken);

            // Ghi nhật ký kiểm toán bất biến GBR-05
            await _bomRepository.AddAuditLogAsync(new AuditLog
            {
                UserId = currentUserId,
                ActionType = AuditActionConstants.HoldPointOverdriveApproved,
                EntityName = "ProductionBatch",
                EntityId = unlockedTargetBatch.BatchCode,
                BeforeState = $"LOCKED ({(isPartialSplit ? producibleForBatch + remainingLockedQty : batch.BatchQty)} SP)",
                AfterState = isPartialSplit
                    ? $"OVERDRIVE_SPLIT_{producibleForBatch}SP_REMAINING_{remainingLockedQty}SP"
                    : "OVERDRIVE_APPROVED",
                Reason = isPartialSplit
                    ? $"Chủ xưởng phê duyệt chạy trước (Overdrive): tách lô {unlockedTargetBatch.BatchCode} ({producibleForBatch} SP) đủ vật tư chạy ngay; giữ lại {remainingLockedQty} SP trên lô {batch.BatchCode} ở trạng thái tạm khóa."
                    : (request.Notes ?? $"Chủ xưởng phê duyệt kích hoạt chạy trước (Overdrive) cho lô {batch.BatchCode} ({producibleForBatch} SP)."),
                CreatedAt = DateTime.UtcNow
            });

            await _unitOfWork.SaveChangesAsync(cancellationToken);
            await _unitOfWork.CommitTransactionAsync();

            if (_notificationHubService != null)
            {
                try
                {
                    await _notificationHubService.NotifyHoldPointOverrideDecidedAsync(
                        unlockedTargetBatch.BatchCode,
                        0,
                        true,
                        "Chủ xưởng",
                        resolvedJustification,
                        cancellationToken);

                    if (!hasIssuedMaterialsForUnlocked && orderItem != null)
                    {
                        await _notificationHubService.NotifyOverdriveGoodsIssueRequiredAsync(
                            orderItem.OrderId,
                            orderItem.CustomerOrder?.PoNumber ?? $"PO-{orderItem.OrderId}",
                            orderItem.CustomerOrder?.OrderSpace?.SpaceKey,
                            orderItem.Product?.ProductSku ?? string.Empty,
                            producibleForBatch,
                            true,
                            currentUserId,
                            cancellationToken);
                    }
                }
                catch
                {
                    // Bỏ qua lỗi phụ khi phát thông báo
                }
            }

            return new OverdriveOperationResultDto
            {
                BatchId = batch.BatchId,
                BatchCode = batch.BatchCode,
                IsOverdriver = true,
                HoldPointStageSeq = null,
                BatchStatus = unlockedTargetBatch.BatchStatus.ToString(),
                SpawnedBatchId = isPartialSplit ? unlockedTargetBatch.BatchId : null,
                SpawnedBatchCode = isPartialSplit ? unlockedTargetBatch.BatchCode : null,
                UnlockedQty = producibleForBatch,
                RemainingLockedQty = remainingLockedQty,
                Message = isPartialSplit
                    ? $"Đã đối chiếu kho: vật tư hiện đủ cho {producibleForBatch}/{producibleForBatch + remainingLockedQty} SP. Đã tách lô nhỏ {unlockedTargetBatch.BatchCode} ({producibleForBatch} SP) sang Đang sản xuất; giữ lại {remainingLockedQty} SP trên lô {batch.BatchCode} chờ bổ sung vật tư."
                    : $"Chủ xưởng đã phê duyệt mở khóa chạy trước (Overdrive) cho lô {batch.BatchCode} ({producibleForBatch} SP). Lô sản xuất đã sẵn sàng gia công."
            };
        }
        catch
        {
            await _unitOfWork.RollbackTransactionAsync();
            throw;
        }
    }

    /// <summary>
    /// Mở khóa chốt chặn Hold Point khi Thủ kho bấm xuất kho phụ kiện bổ sung (Goods Issue) (SC-20).
    /// <para>
    /// Khi vật tư phụ trợ (ốc vít/sơn) đã về kho và được Thủ kho bấm xuất kho cấp phát:
    /// Chuyển cờ <c>GoodsIssuedUnlocked = true</c>. Nếu thẻ đang bị <c>HOLD_POINT_BLOCKED</c> tại Trạm 5,
    /// tự động mở khóa sang <c>IN_PROGRESS</c> để tiếp tục quy trình lắp ráp và hoàn thiện.
    /// </para>
    /// </summary>
    /// <param name="batchId">ID thẻ lô sản xuất (<c>BatchId</c>).</param>
    /// <param name="currentUserId">ID Thủ kho / Quản trị viên.</param>
    /// <param name="cancellationToken">Token hủy tác vụ bất đồng bộ.</param>
    /// <returns>DTO kết quả mở khóa chốt chặn Hold Point.</returns>
    public async Task<OverdriveOperationResultDto> UnlockHoldPointAsync(
        long batchId,
        long currentUserId,
        CancellationToken cancellationToken = default)
    {
        var batch = await _batchRepository.GetByIdAsync(batchId, cancellationToken);
        if (batch == null)
        {
            throw new NotFoundException("Không tìm thấy lô sản xuất được yêu cầu.");
        }

        if (batch.BatchStatus == BatchStatusEnum.DONE)
        {
            throw new DomainException("Lô sản xuất đã hoàn thành, không thể mở khóa.", "BATCH_ALREADY_DONE");
        }

        // Kiểm tra điều kiện đủ nguyên vật liệu trước khi xác nhận xuất kho & mở khóa cho Lô phụ / Lô sản xuất bù (BR-008, UC-59)
        if (batch.BatchType is BatchTypeEnum.REPLENISH_LOT or BatchTypeEnum.REWORK_SUB_CARD)
        {
            var orderItem = await _orderItemRepository.GetByIdWithFullMrpGraphAsync(batch.OrderItemId, cancellationToken);
            var bom = orderItem?.BomHeader;
            if (orderItem != null && bom != null && bom.BomDetails.Count > 0)
            {
                var allItemBatches = await _batchRepository.GetByOrderItemIdAsync(orderItem.OrderItemId, cancellationToken);
                var totalReplenishLotsQty = allItemBatches
                    .Where(b => b.BatchType == BatchTypeEnum.REPLENISH_LOT)
                    .Sum(b => b.BatchRoutingSteps.OrderBy(s => s.StageSequence).FirstOrDefault()?.TargetQty ?? b.BatchQty);

                var activeAllocations = orderItem.MaterialAllocations
                    .Where(a => a.AllocationStatus != AllocationStatusEnum.RELEASED)
                    .ToList();

                var missingMaterials = new List<string>();
                foreach (var g in bom.BomDetails.GroupBy(d => d.MaterialId))
                {
                    var baseNet = g.Sum(d => d.NetQtyPerUnit * orderItem.OrderedQty);
                    var baseDemand = g.Sum(d => d.GrossTotalDemand > 0m
                        ? d.GrossTotalDemand
                        : (d.NetQtyPerUnit * orderItem.OrderedQty) * (1m + bom.ScrapRatePercent / 100m));
                    var initialScrapAllowance = Math.Max(0m, baseDemand - baseNet);
                    // Lô sản xuất bù chỉ lấy đúng định mức Tịnh (Net), không cộng thêm % hao hụt
                    var extraDemand = batch.BatchType == BatchTypeEnum.REPLENISH_LOT && totalReplenishLotsQty > 0
                        ? g.Sum(d => d.NetQtyPerUnit * totalReplenishLotsQty)
                        : 0m;
                    var netExtraAfterScrapAllowance = Math.Max(0m, extraDemand - initialScrapAllowance);
                    var requiredTotal = Math.Round(baseDemand + netExtraAfterScrapAllowance, 4);

                    var alloc = activeAllocations.FirstOrDefault(a => a.MaterialId == g.Key);
                    var effectiveRequired = alloc != null ? Math.Max(requiredTotal, alloc.RequiredQty) : requiredTotal;
                    var coveredQty = alloc != null ? alloc.IssuedQty + alloc.ReservedQty : 0m;

                    if (coveredQty + 0.0001m < effectiveRequired)
                    {
                        var mat = g.First().Material;
                        var matName = mat?.MaterialName ?? $"Vật tư #{g.Key}";
                        var uom = mat?.UnitOfMeasure ?? string.Empty;
                        var shortage = Math.Round(effectiveRequired - coveredQty, 4);
                        missingMaterials.Add($"{matName} (thiếu {shortage:0.####} {uom})".Trim());
                    }
                }

                if (missingMaterials.Count > 0)
                {
                    throw new DomainException(
                        $"Không thể xác nhận xuất kho mở khóa lô phụ '{batch.BatchCode}' vì chưa đủ nguyên vật liệu: {string.Join(", ", missingMaterials)}. Vui lòng nhập kho mua bù và giữ chỗ đủ vật tư trước khi mở khóa.",
                        "INSUFFICIENT_MATERIAL_FOR_SUB_BATCH_UNLOCK");
                }
            }
        }

        await _unitOfWork.BeginTransactionAsync();
        try
        {
            var previousStatus = batch.BatchStatus;
            batch.GoodsIssuedUnlocked = true;

            if (batch.BatchStatus == BatchStatusEnum.LOCKED)
            {
                // UC-59 / BR-PRD-01: Mở khóa thẻ lô từ LOCKED sang IN_PROGRESS và kích hoạt công đoạn hiện tại
                batch.UnlockForProduction();
                var currentStep = batch.BatchRoutingSteps.FirstOrDefault(s => s.StageSequence == batch.CurrentStageSeq);
                if (currentStep != null && (currentStep.StepStatus == StepStatusEnum.WAITING || currentStep.StepStatus == StepStatusEnum.BLOCKED))
                {
                    currentStep.StepStatus = StepStatusEnum.IN_PROGRESS;
                    await _batchRepository.UpdateStepAsync(currentStep);
                }
            }
            else if (batch.BatchStatus == BatchStatusEnum.HOLD_POINT_BLOCKED)
            {
                // UC-16 / BR-006: Mở khóa chốt chặn Hold Point và giải phóng toàn bộ công đoạn đang bị BLOCKED
                batch.BatchStatus = BatchStatusEnum.IN_PROGRESS;
                var blockedSteps = batch.BatchRoutingSteps
                    .Where(s => s.StepStatus == StepStatusEnum.BLOCKED)
                    .OrderBy(s => s.StageSequence)
                    .ToList();

                var firstBlockedStep = blockedSteps.FirstOrDefault();
                if (firstBlockedStep != null)
                {
                    batch.CurrentStageSeq = firstBlockedStep.StageSequence;
                }

                foreach (var blockedStep in blockedSteps)
                {
                    blockedStep.StepStatus = blockedStep.StageSequence == batch.CurrentStageSeq
                        ? StepStatusEnum.IN_PROGRESS
                        : StepStatusEnum.WAITING;
                    await _batchRepository.UpdateStepAsync(blockedStep);
                }
            }

            batch.UpdatedAt = DateTime.UtcNow;
            await _batchRepository.UpdateAsync(batch);

            // Ghi nhật ký kiểm toán bất biến GBR-05
            await _bomRepository.AddAuditLogAsync(new AuditLog
            {
                UserId = currentUserId,
                ActionType = AuditActionConstants.BatchGoodsIssuedUnlocked,
                EntityName = "ProductionBatch",
                EntityId = batch.BatchCode,
                BeforeState = previousStatus.ToString(),
                AfterState = batch.BatchStatus.ToString(),
                Reason = previousStatus == BatchStatusEnum.LOCKED
                    ? $"Mở khóa lô sản xuất {batch.BatchCode} (LOCKED -> IN_PROGRESS) sau khi Thủ kho xác nhận xuất kho cấp phát vật tư."
                    : $"Mở khóa trạm dừng kỹ thuật (Hold Point) cho lô {batch.BatchCode} sau khi Thủ kho xác nhận xuất kho phụ kiện bổ sung.",
                CreatedAt = DateTime.UtcNow
            });

            await _unitOfWork.SaveChangesAsync(cancellationToken);
            await _unitOfWork.CommitTransactionAsync();

            if (_notificationHubService != null && batch.BatchStatus == BatchStatusEnum.IN_PROGRESS)
            {
                try
                {
                    var orderId = batch.OrderItem?.OrderId ?? 0;
                    var poNumber = batch.OrderItem?.CustomerOrder?.PoNumber ?? batch.BatchCode;
                    await _notificationHubService.NotifyMaterialsIssuedToShopAsync(
                        orderId,
                        poNumber,
                        batch.OrderItem?.CustomerOrder?.OrderSpace?.SpaceKey,
                        1,
                        1,
                        currentUserId,
                        cancellationToken);
                }
                catch
                {
                    // Bỏ qua lỗi phụ khi phát thông báo
                }
            }

            return new OverdriveOperationResultDto
            {
                BatchId = batch.BatchId,
                BatchCode = batch.BatchCode,
                IsOverdriver = batch.IsOverdriver,
                HoldPointStageSeq = batch.HoldPointStageSeq,
                BatchStatus = batch.BatchStatus.ToString(),
                Message = previousStatus == BatchStatusEnum.LOCKED
                    ? $"Đã mở khóa lô sản xuất {batch.BatchCode} thành công. Dây chuyền sẵn sàng bắt đầu gia công."
                    : $"Đã mở khóa chốt chặn Hold Point cho lô sản xuất {batch.BatchCode} thành công. Dây chuyền tiếp tục lắp ráp và hoàn thiện."
            };
        }
        catch
        {
            await _unitOfWork.RollbackTransactionAsync();
            throw;
        }
    }

    /// <summary>
    /// Phát hành Lô sản xuất bù (REPLENISH_LOT) cho số lượng sản phẩm phế phẩm đã hủy (P0-04, UC-62).
    /// Lô sản xuất bù chạy độc lập đầy đủ từ Trạm 1 (Pha phôi thô) đến Trạm 7 (Đóng gói) để bù đủ số lượng đơn hàng.
    /// </summary>
    /// <param name="request">DTO chứa OrderItemId, ReplenishQty, Reason (lô bù không tự bật Overdrive; muốn chạy trước phải qua luồng Yêu cầu/Phê duyệt Overdrive của Chủ xưởng - KBN02).</param>
    /// <param name="currentUserId">ID người dùng đang thao tác (Chủ xưởng / Quản đốc).</param>
    /// <param name="cancellationToken">Token hủy tác vụ bất đồng bộ.</param>
    /// <returns>DTO thông tin Lô sản xuất bù kèm tiến trình 7 công đoạn.</returns>
    public async Task<ProductionBatchDto> IssueReplenishLotAsync(
        IssueReplenishLotRequestDto request,
        long currentUserId,
        CancellationToken cancellationToken = default)
    {
        if (request.ReplenishQty <= 0)
        {
            throw new DomainException("Số lượng sản xuất bù phải lớn hơn 0.", "INVALID_REPLENISH_QTY");
        }

        var orderItem = await _orderItemRepository.GetByIdWithFullMrpGraphAsync(request.OrderItemId, cancellationToken);
        if (orderItem == null)
        {
            throw new NotFoundException("Không tìm thấy sản phẩm tương ứng trong đơn hàng.");
        }

        var product = orderItem.Product;
        if (product == null)
        {
            throw new DomainException("Không tìm thấy thông tin sản phẩm trong danh mục.", "PRODUCT_NOT_FOUND");
        }

        var customerOrder = orderItem.CustomerOrder;
        string poNumber = customerOrder?.PoNumber ?? "PO-DEFAULT";

        // Lấy quy trình công nghệ động (Routing) hoặc mặc định 7 công đoạn tiêu chuẩn
        var routing = await _routingRepository.GetActiveRoutingByProductIdAsync(product.ProductId);
        var routingStages = (routing?.RoutingStages != null && routing.RoutingStages.Any())
            ? routing.RoutingStages.OrderBy(s => s.StageSequence).ToList()
            : GetStandardWoodworkingStages();

        int? holdPointSeq = null;

        // Kiểm tra giới hạn số lượng bù và chốt chặn xuất kho vật tư bù (BR-008)
        var existingOrderBatches = await _batchRepository.GetByOrderItemIdAsync(orderItem.OrderItemId, cancellationToken);
        bool hasMainBatch = existingOrderBatches.Any(b => b.BatchType == BatchTypeEnum.MAIN_CARD);
        if (!hasMainBatch)
        {
            throw new DomainException(
                $"Hạng mục sản phẩm '{product.ProductName}' chưa được phát hành lệnh sản xuất chính (MAIN_CARD), không thể phát hành lô sản xuất bù phế phẩm.",
                "MAIN_BATCH_NOT_ISSUED");
        }

        var currentActiveAndDoneQty = existingOrderBatches
            .Where(b => b.BatchQty > 0)
            .Sum(b => b.BatchQty);

        var missingQtyForOrderItem = Math.Max(0, orderItem.OrderedQty - currentActiveAndDoneQty);
        if (missingQtyForOrderItem <= 0)
        {
            throw new DomainException(
                $"Hạng mục sản phẩm '{product.ProductName}' đã có đủ sản lượng ({currentActiveAndDoneQty}/{orderItem.OrderedQty} SP), không cần phát hành thêm lô sản xuất bù.",
                "REPLENISH_NOT_REQUIRED");
        }
        if (request.ReplenishQty > missingQtyForOrderItem)
        {
            throw new DomainException(
                $"Số lượng lô sản xuất bù ({request.ReplenishQty} SP) không được vượt quá sản lượng còn thiếu của hạng mục ({missingQtyForOrderItem} SP).",
                "REPLENISH_QTY_EXCEEDED");
        }

        // Kiểm tra điều kiện xuất kho vật tư bù: tổng lượng đã xuất phải đủ cho (OrderedQty + tổng các lô REPLENISH_LOT đã phát hành + request.ReplenishQty)
        var activeRepAllocations = orderItem.MaterialAllocations
            .Where(a => a.AllocationStatus != AllocationStatusEnum.RELEASED)
            .ToList();
        var bom = orderItem.BomHeader;
        bool hasIssuedExtraForReplenish = true;
        if (bom != null && bom.BomDetails.Count > 0)
        {
            var existingReplenishLotsQty = existingOrderBatches
                .Where(b => b.BatchType == BatchTypeEnum.REPLENISH_LOT)
                .Sum(b => b.BatchRoutingSteps.OrderBy(s => s.StageSequence).FirstOrDefault()?.TargetQty ?? b.BatchQty);
            var totalCumulativeReplenishQty = existingReplenishLotsQty + request.ReplenishQty;

            var cumulativeRequiredByMaterial = bom.BomDetails
                .GroupBy(d => d.MaterialId)
                .ToDictionary(
                    g => g.Key,
                    g =>
                    {
                        var baseNet = g.Sum(d => d.NetQtyPerUnit * orderItem.OrderedQty);
                        var baseDemand = g.Sum(d => d.GrossTotalDemand > 0m
                            ? d.GrossTotalDemand
                            : (d.NetQtyPerUnit * orderItem.OrderedQty) * (1m + bom.ScrapRatePercent / 100m));
                        var initialScrapAllowance = Math.Max(0m, baseDemand - baseNet);
                        // Lô sản xuất bù chỉ lấy đúng định mức Tịnh (Net), không cộng thêm % hao hụt
                        var extraDemand = g.Sum(d => d.NetQtyPerUnit * totalCumulativeReplenishQty);
                        var netExtraAfterScrapAllowance = Math.Max(0m, extraDemand - initialScrapAllowance);
                        return Math.Round(baseDemand + netExtraAfterScrapAllowance, 4);
                    });

            hasIssuedExtraForReplenish = cumulativeRequiredByMaterial.All(kvp =>
            {
                var alloc = activeRepAllocations.FirstOrDefault(a => a.MaterialId == kvp.Key);
                if (alloc == null) return false;
                return alloc.RequiredQty + 0.0001m >= kvp.Value &&
                       alloc.AllocationStatus == AllocationStatusEnum.ISSUED_TO_SHOP &&
                       alloc.IssuedQty + alloc.ReservedQty + 0.0001m >= alloc.RequiredQty;
            });
        }

        bool isIssuedToShop = activeRepAllocations.Any() &&
                              hasIssuedExtraForReplenish &&
                              activeRepAllocations.All(a =>
                                  a.AllocationStatus == AllocationStatusEnum.ISSUED_TO_SHOP &&
                                  a.IssuedQty + a.ReservedQty + 0.0001m >= a.RequiredQty);

        bool isOverdriver = false;
        bool goodsIssuedUnlocked = false;
        BatchStatusEnum initialBatchStatus;

        if (isIssuedToShop)
        {
            isOverdriver = false;
            goodsIssuedUnlocked = true;
            initialBatchStatus = BatchStatusEnum.IN_PROGRESS;
        }
        else
        {
            // Cấm tự bật Overdrive khi tạo lô bù (phải đi qua quy trình Chủ xưởng phê duyệt Overdrive)
            isOverdriver = false;
            goodsIssuedUnlocked = false;
            initialBatchStatus = BatchStatusEnum.LOCKED;
        }

        await _unitOfWork.BeginTransactionAsync();
        try
        {
            string poClean = Regex.Replace(poNumber, @"[^A-Za-z0-9]", "").ToUpperInvariant();
            string baseRepCode = $"REP-LOT-{poClean}-{orderItem.OrderItemId:D2}";
            string batchCode = $"{baseRepCode}-01";
            int counter = 1;
            while (await _batchRepository.GetByCodeAsync(batchCode, cancellationToken) != null)
            {
                counter++;
                batchCode = $"{baseRepCode}-{counter:D2}";
            }

            var replenishBatch = new ProductionBatch
            {
                BatchCode = batchCode,
                OrderItemId = orderItem.OrderItemId,
                BatchType = BatchTypeEnum.REPLENISH_LOT,
                BatchQty = request.ReplenishQty,
                CurrentStageSeq = 1,
                IsOverdriver = isOverdriver,
                HoldPointStageSeq = holdPointSeq,
                GoodsIssuedUnlocked = goodsIssuedUnlocked,
                BatchStatus = initialBatchStatus,
                CreatedAt = DateTime.UtcNow
            };

            await _batchRepository.AddAsync(replenishBatch, cancellationToken);

            var steps = routingStages.Select(stg => new BatchRoutingStep
            {
                ProductionBatch = replenishBatch,
                StageSequence = stg.StageSequence,
                StageName = stg.StageName,
                IsHoldPoint = false,
                TargetQty = request.ReplenishQty,
                PassedQty = 0,
                DefectQty = 0,
                StepStatus = (stg.StageSequence == 1 && initialBatchStatus == BatchStatusEnum.IN_PROGRESS)
                    ? StepStatusEnum.IN_PROGRESS
                    : StepStatusEnum.WAITING
            }).ToList();

            await _batchRepository.AddStepsRangeAsync(steps, cancellationToken);

            // Ghi nhật ký kiểm toán bất biến GBR-05
            var auditPayload = JsonSerializer.Serialize(new
            {
                replenishBatch.BatchId,
                replenishBatch.BatchCode,
                replenishBatch.BatchQty,
                replenishBatch.BatchType,
                replenishBatch.BatchStatus,
                OrderItemId = orderItem.OrderItemId,
                ProductSku = product.ProductSku,
                IsOverdriver = isOverdriver,
                Reason = request.Reason
            });

            await _bomRepository.AddAuditLogAsync(new AuditLog
            {
                UserId = currentUserId,
                ActionType = "REPLENISH_LOT_ISSUED",
                EntityName = "ProductionBatch",
                EntityId = replenishBatch.BatchCode,
                BeforeState = null,
                AfterState = auditPayload,
                Reason = $"Phát hành lô sản xuất bù {replenishBatch.BatchCode} ({request.ReplenishQty} sản phẩm) cho mã hàng {product.ProductSku} ({product.ProductName}). Lý do: {request.Reason ?? "Bù sản lượng phế phẩm"}.",
                CreatedAt = DateTime.UtcNow
            });

            await _unitOfWork.SaveChangesAsync(cancellationToken);
            await _unitOfWork.CommitTransactionAsync();

            if (_notificationHubService != null)
            {
                try
                {
                    await _notificationHubService.NotifyProductionOrderReleasedAsync(
                        orderItem.OrderItemId,
                        poNumber,
                        product.ProductSku,
                        1,
                        request.ReplenishQty,
                        isOverdriver,
                        cancellationToken);
                }
                catch
                {
                    // Bỏ qua lỗi phụ khi phát thông báo
                }
            }

            return MapBatchToDto(replenishBatch, routingStages);
        }
        catch
        {
            await _unitOfWork.RollbackTransactionAsync();
            throw;
        }
    }

    /// <summary>Đếm số ký tự thực tế không bao gồm khoảng trắng.</summary>
    private static int CountNonWhitespaceChars(string? text)
    {
        if (string.IsNullOrEmpty(text)) return 0;
        int count = 0;
        foreach (var ch in text)
        {
            if (!char.IsWhiteSpace(ch)) count++;
        }
        return count;
    }

    /// <summary>
    /// Chuẩn hóa chuỗi lưu vào cột <c>defect_logs.defect_name</c> (tối đa 2000 ký tự) theo định dạng có cấu trúc
    /// gồm Tên lỗi, Phương án xử lý và Vị trí lỗi để không bị tràn cột CSDL.
    /// </summary>
    private static string FormatStructuredDefectName(string defectName, string? handlingMethod, string? defectLocation)
    {
        var name = Regex.Replace((defectName ?? string.Empty).Trim(), @"\s+", " ");
        var method = Regex.Replace((handlingMethod ?? string.Empty).Trim(), @"\s+", " ");
        var location = Regex.Replace((defectLocation ?? string.Empty).Trim(), @"\s+", " ");

        var parts = new List<string> { name };
        if (!string.IsNullOrWhiteSpace(method))
        {
            parts.Add($"Phương án: {method}");
        }
        if (!string.IsNullOrWhiteSpace(location))
        {
            parts.Add($"Vị trí: {location}");
        }

        var combined = string.Join(" | ", parts);
        return combined.Length > 2000 ? combined.Substring(0, 2000) : combined;
    }

    /// <summary>
    /// Phân tách ngược chuỗi <c>defect_logs.defect_name</c> về 3 trường riêng biệt: Tên lỗi, Phương án xử lý và Vị trí lỗi.
    /// Tương thích hoàn toàn với các bản ghi cũ chỉ lưu chuỗi mô tả tự do.
    /// </summary>
    private static (string DefectName, string? HandlingMethod, string? DefectLocation) ParseStructuredDefectName(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            return (string.Empty, null, null);
        }

        var segments = raw.Split('|', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
        if (segments.Length <= 1)
        {
            return (raw.Trim(), null, null);
        }

        string defectName = segments[0];
        string? handlingMethod = null;
        string? defectLocation = null;

        for (int i = 1; i < segments.Length; i++)
        {
            var seg = segments[i];
            if (seg.StartsWith("Phương án:", StringComparison.OrdinalIgnoreCase))
            {
                handlingMethod = seg.Substring("Phương án:".Length).Trim();
            }
            else if (seg.StartsWith("Vị trí:", StringComparison.OrdinalIgnoreCase))
            {
                defectLocation = seg.Substring("Vị trí:".Length).Trim();
            }
            else
            {
                defectName = $"{defectName} | {seg}";
            }
        }

        return (defectName, handlingMethod, defectLocation);
    }

    /// <summary>
    /// Chuyển đổi thực thể <see cref="DefectLog"/> sang <see cref="BatchStepDefectDetailDto"/> kèm các trường đã phân tách.
    /// </summary>
    private static BatchStepDefectDetailDto MapDefectLogToDto(DefectLog dl, DateTime inspectedAt)
    {
        var (defectName, handlingMethod, defectLocation) = ParseStructuredDefectName(dl.DefectName);
        return new BatchStepDefectDetailDto
        {
            DefectLogId = dl.DefectLogId,
            DefectCode = dl.DefectCode,
            DefectName = defectName,
            DefectQty = dl.DefectQty,
            HandlingMethod = handlingMethod,
            DefectLocation = defectLocation,
            Disposition = dl.Disposition.ToString(),
            SpawnedSubBatchCode = dl.SpawnedSubBatch?.BatchCode,
            InspectedAt = inspectedAt
        };
    }

    /// <summary>
    /// Tổng hợp danh sách chi tiết lỗi thành chuỗi mô tả ngắn gọn để gửi chuông thông báo cho Tổ trưởng.
    /// </summary>
    private static string BuildDefectSummaryText(List<BatchStepDefectDetailDto> defects)
    {
        if (defects == null || defects.Count == 0)
        {
            return string.Empty;
        }

        return string.Join("; ", defects.Select((d, idx) =>
        {
            var details = new List<string> { $"SL: {d.DefectQty}" };
            if (!string.IsNullOrWhiteSpace(d.HandlingMethod)) details.Add($"Phương án: {d.HandlingMethod}");
            if (!string.IsNullOrWhiteSpace(d.DefectLocation)) details.Add($"Vị trí: {d.DefectLocation}");
            return $"Lỗi {idx + 1:D2} – {d.DefectName} ({string.Join(", ", details)})";
        }));
    }

    private static List<ProductionBatchDto> MapBatchesWithOriginDefects(List<ProductionBatch> batches)
    {
        var originDefectsBySubBatchId = new Dictionary<long, List<BatchStepDefectDetailDto>>();
        var scrapDefectsByOrderItemId = new Dictionary<long, List<BatchStepDefectDetailDto>>();

        foreach (var b in batches)
        {
            foreach (var st in b.BatchRoutingSteps)
            {
                foreach (var qi in st.QcInspections.OrderByDescending(q => q.InspectedAt))
                {
                    foreach (var dl in qi.DefectLogs)
                    {
                        if (dl.SpawnedSubBatchId.HasValue && !string.IsNullOrWhiteSpace(dl.DefectName))
                        {
                            if (!originDefectsBySubBatchId.TryGetValue(dl.SpawnedSubBatchId.Value, out var list))
                            {
                                list = new List<BatchStepDefectDetailDto>();
                                originDefectsBySubBatchId[dl.SpawnedSubBatchId.Value] = list;
                            }
                            list.Add(MapDefectLogToDto(dl, qi.InspectedAt));
                        }

                        if (dl.Disposition == DefectDispositionEnum.SCRAP_REPLENISH && !string.IsNullOrWhiteSpace(dl.DefectName))
                        {
                            if (!scrapDefectsByOrderItemId.TryGetValue(b.OrderItemId, out var scrapList))
                            {
                                scrapList = new List<BatchStepDefectDetailDto>();
                                scrapDefectsByOrderItemId[b.OrderItemId] = scrapList;
                            }
                            scrapList.Add(MapDefectLogToDto(dl, qi.InspectedAt));
                        }
                    }
                }
            }
        }

        return batches.Select(b =>
        {
            var dto = MapBatchToDto(b);
            if (originDefectsBySubBatchId.TryGetValue(b.BatchId, out var originDefects) && originDefects.Count > 0)
            {
                dto.OriginDefectDetails = originDefects;
                dto.OriginDefectDescription = BuildDefectSummaryText(originDefects);
            }
            else if (b.BatchType == BatchTypeEnum.REPLENISH_LOT
                     && scrapDefectsByOrderItemId.TryGetValue(b.OrderItemId, out var scrapDefects)
                     && scrapDefects.Count > 0)
            {
                var orderedScraps = scrapDefects.OrderByDescending(x => x.InspectedAt).ToList();
                dto.OriginDefectDetails = orderedScraps;
                dto.OriginDefectDescription = BuildDefectSummaryText(orderedScraps);
            }
            return dto;
        }).ToList();
    }

    private static ProductionBatchDto MapBatchToDto(
        ProductionBatch batch,
        IEnumerable<RoutingStage>? routingStages = null)
    {
        var steps = batch.BatchRoutingSteps.OrderBy(s => s.StageSequence).ToList();
        var currentStep = steps.FirstOrDefault(s => s.StageSequence == batch.CurrentStageSeq);

        return new ProductionBatchDto
        {
            BatchId = batch.BatchId,
            BatchCode = batch.BatchCode,
            OrderItemId = batch.OrderItemId,
            ParentBatchId = batch.ParentBatchId,
            BatchType = batch.BatchType.ToString(),
            BatchQty = batch.BatchQty,
            CurrentStageSeq = batch.CurrentStageSeq,
            CurrentStageName = currentStep?.StageName ?? $"Công đoạn {batch.CurrentStageSeq}",
            CurrentWorkstationCode = InferWorkstationCode(batch.CurrentStageSeq, currentStep?.StageName ?? string.Empty),
            IsOverdriver = batch.IsOverdriver,
            HoldPointStageSeq = batch.HoldPointStageSeq,
            GoodsIssuedUnlocked = batch.GoodsIssuedUnlocked,
            BatchStatus = batch.BatchStatus.ToString(),
            CreatedAt = batch.CreatedAt,
            Steps = steps.Select(MapStepToDto).ToList()
        };
    }

    private static BatchRoutingStepDto MapStepToDto(BatchRoutingStep step)
    {
        var wsCode = InferWorkstationCode(step.StageSequence, step.StageName);
        var wsName = InferWorkstationName(step.StageSequence, step.StageName);
        var inspections = step.QcInspections?
            .OrderByDescending(q => q.InspectedAt)
            .ToList() ?? new List<QcInspection>();
        var latestInspectedAt = inspections.FirstOrDefault()?.InspectedAt;

        var defectDetails = inspections
            .SelectMany(q => (q.DefectLogs ?? new List<DefectLog>()).Select(dl => MapDefectLogToDto(dl, q.InspectedAt)))
            .ToList();

        return new BatchRoutingStepDto
        {
            BatchStepId = step.BatchStepId,
            BatchId = step.BatchId,
            StageSequence = step.StageSequence,
            StageName = step.StageName,
            WorkstationCode = wsCode,
            WorkstationName = wsName,
            IsHoldPoint = step.IsHoldPoint,
            TargetQty = step.TargetQty,
            PassedQty = step.PassedQty,
            DefectQty = step.DefectQty,
            StepStatus = step.StepStatus.ToString(),
            CompletedAt = step.CompletedAt,
            InspectedAt = latestInspectedAt,
            DefectDetails = defectDetails
        };
    }

    private static string InferWorkstationCode(int seq, string stageName)
    {
        var lower = (stageName ?? string.Empty).ToLowerInvariant();
        if (lower.Contains("pha phôi") || lower.Contains("xẻ") || lower.Contains("cắt")) return "WC-01-SAW";
        if (lower.Contains("bào") || lower.Contains("nhám")) return "WC-02-SAND";
        if (lower.Contains("khoan") || lower.Contains("mộng") || lower.Contains("cnc")) return "WC-03-CNC";
        if (lower.Contains("lắp ráp") || lower.Contains("dựng")) return "WC-04-ASSY";
        if (lower.Contains("sơn") || lower.Contains("pu") || lower.Contains("màu")) return "WC-05-PAINT";
        if (lower.Contains("đóng gói") || lower.Contains("tem") || lower.Contains("carton")) return "WC-06-PACK";
        return $"WC-0{Math.Clamp(seq, 1, 9)}";
    }

    private static string InferWorkstationName(int seq, string stageName)
    {
        var code = InferWorkstationCode(seq, stageName);
        return code switch
        {
            "WC-01-SAW" => "Trạm Pha phôi & Xẻ gỗ thô",
            "WC-02-SAND" => "Trạm Bào 4 mặt & Chà nhám phẳng",
            "WC-03-CNC" => "Trạm Khoan chốt & Phay mộng âm dương CNC",
            "WC-04-ASSY" => "Trạm Lắp ráp kết cấu & Vào mộng dán keo",
            "WC-05-PAINT" => "Trạm Phun sơn lót PU & Sơn hoàn thiện",
            "WC-06-PACK" => "Trạm KCS xuất xưởng & Đóng thùng carton",
            _ => $"Trạm máy công đoạn {seq}"
        };
    }

    // =========================================================================
    // [SC-20b & UC-64]: PHÂN ĐOẠN 5 - NGHIỆM THU LẠI, GỘP LÔ (MERGE LOT) & CHUYỂN TIẾP ĐỘC LẬP
    // =========================================================================
    /// <summary>
    /// [BE-Iter 3] SC-20b: Nghiệm thu lại (Re-inspection) cho thẻ nhánh phụ 3% Rework / Scrap Replenish (<c>REWORK_SUB_CARD</c> / <c>REPLENISH_LOT</c>) sau khi sửa chữa phôi gỗ.
    /// <para>
    /// - Chức năng &amp; Móc nối:
    ///   + Kiểm tra quy tắc 100% QC (<c>InspectedQty == subBatch.BatchQty</c> và <c>PassQty + FailQty == InspectedQty</c>).
    ///   + Tạo bản ghi <see cref="QcInspection"/> mới gắn vào <c>BatchStepId</c> của thẻ phụ, cập nhật <c>step.PassedQty</c>, <c>step.DefectQty</c> và chuyển <c>step.StepStatus = PASSED</c> (nếu <c>PassQty &gt; 0</c>).
    ///   + Nếu vẫn có phôi hỏng sau sửa chữa (<c>FailQty &gt; 0</c>), hạ <c>subBatch.BatchQty</c> và <c>TargetQty</c> các bước sau xuống <c>PassQty</c>; ghi vết <c>REWORK_REINSPECTED</c> vào <c>audit_logs</c>.
    /// </para>
    /// </summary>
    /// <param name="subBatchId">ID thẻ nhánh phụ (<c>BatchId</c>).</param>
    /// <param name="request">DTO chứa BatchStepId, InspectedQty, PassQty, FailQty, Notes.</param>
    /// <param name="currentUserId">ID nhân viên kiểm định KCS.</param>
    /// <param name="cancellationToken">Token hủy tác vụ bất đồng bộ.</param>
    /// <returns>DTO kết quả nghiệm thu lại thẻ nhánh phụ.</returns>
    /// <remarks>
    /// Đã chuẩn hóa SC-20b:
    /// 1. Bắt buộc <c>step.StageSequence == subBatch.CurrentStageSeq</c> (chặn <c>INVALID_REINSPECT_STAGE</c> nếu truyền nhầm ID công đoạn khác).
    /// 2. Khi <c>FailQty &gt; 0</c> trong lần tái kiểm, ngoài việc giảm <c>subBatch.BatchQty = request.PassQty</c>, tự động tạo thêm bản ghi <see cref="DefectLog"/> thứ cấp với <c>Disposition = SCRAP_REPLENISH</c>.
    /// </remarks>
    public async Task<ReinspectSubBatchResultDto> ReinspectSubBatchAsync(
        long subBatchId,
        ReinspectSubBatchDto request,
        long currentUserId,
        CancellationToken cancellationToken = default)
    {
        var subBatch = await _batchRepository.GetByIdAsync(subBatchId, cancellationToken);
        if (subBatch == null)
        {
            throw new NotFoundException("Không tìm thấy lô phụ được yêu cầu.");
        }

        if (subBatch.BatchType != BatchTypeEnum.REWORK_SUB_CARD && subBatch.BatchType != BatchTypeEnum.REPLENISH_LOT)
        {
            throw new DomainException("Chỉ áp dụng quy trình nghiệm thu lại cho lô phụ sửa chữa hoặc lô bù phế phẩm.", "INVALID_SUB_BATCH_TYPE");
        }

        if (subBatch.BatchStatus == BatchStatusEnum.DONE)
        {
            throw new DomainException("Lô phụ này đã hoàn tất hoặc đã được gộp/chuyển tiếp trước đó.", "SUB_BATCH_ALREADY_DONE");
        }

        if (subBatch.BatchStatus is BatchStatusEnum.LOCKED or BatchStatusEnum.HOLD_POINT_BLOCKED)
        {
            throw new DomainException("Lô phụ đang bị khóa chờ xuất kho vật tư hoặc chốt kiểm soát, chưa thể nghiệm thu lại.", "SUB_BATCH_LOCKED");
        }

        var steps = subBatch.BatchRoutingSteps.OrderBy(s => s.StageSequence).ToList();
        var step = steps.FirstOrDefault(s => s.BatchStepId == request.BatchStepId);
        if (step == null)
        {
            throw new NotFoundException("Không tìm thấy công đoạn của lô phụ cần nghiệm thu.");
        }

        if (step.StepStatus == StepStatusEnum.PASSED)
        {
            throw new DomainException($"Công đoạn {step.StageSequence} ({step.StageName}) đã nghiệm thu đạt chuẩn, không thể nghiệm thu lại.", "STEP_ALREADY_PASSED");
        }

        if (step.StepStatus != StepStatusEnum.QC_PENDING)
        {
            throw new DomainException(
                $"Công đoạn {step.StageSequence} ({step.StageName}) của lô phụ chưa được Tổ trưởng xác nhận hoàn thiện sửa chữa. Vui lòng đợi Tổ trưởng gửi đơn xác nhận hoàn thiện trước khi QC kiểm tra.",
                "LEADER_COMPLETION_REQUIRED_BEFORE_QC");
        }

        if (step.StageSequence != subBatch.CurrentStageSeq)
        {
            throw new DomainException(
                $"Công đoạn nghiệm thu lại (Công đoạn {step.StageSequence} - {step.StageName}) không khớp với công đoạn hiện tại (Công đoạn {subBatch.CurrentStageSeq}) của lô phụ {subBatch.BatchCode}.",
                "INVALID_REINSPECT_STAGE");
        }

        if (request.InspectedQty != subBatch.BatchQty)
        {
            throw new DomainException(
                $"Số lượng nghiệm thu lại ({request.InspectedQty} sản phẩm) phải bằng đúng toàn bộ sản lượng của lô phụ ({subBatch.BatchQty} sản phẩm).",
                "QC_100_RULE_VIOLATION");
        }

        if (request.PassQty + request.FailQty != request.InspectedQty)
        {
            throw new DomainException(
                $"Tổng số lượng đạt ({request.PassQty}) + lỗi ({request.FailQty}) phải bằng đúng tổng số lượng nghiệm thu lại ({request.InspectedQty}).",
                "QC_SUM_MISMATCH");
        }

        var inspectedAtUtc = DateTime.UtcNow;
        string? secondaryDefectName = null;

        await _unitOfWork.BeginTransactionAsync();
        try
        {
            var inspection = new QcInspection
            {
                BatchStepId = step.BatchStepId,
                InspectorId = currentUserId,
                InspectedQty = request.InspectedQty,
                PassQty = request.PassQty,
                FailQty = request.FailQty,
                ResultStatus = request.FailQty == 0
                    ? QcResultStatusEnum.FULL_PASS_100
                    : (request.PassQty > 0 ? QcResultStatusEnum.BRANCHED_PARTIAL : QcResultStatusEnum.FULL_REJECT),
                InspectedAt = inspectedAtUtc
            };

            await _unitOfWork.QcInspections.AddInspectionAsync(inspection, cancellationToken);

            step.PassedQty = request.PassQty;
            step.DefectQty = request.FailQty;
            step.StepStatus = request.PassQty > 0 ? StepStatusEnum.PASSED : StepStatusEnum.BLOCKED;
            step.CompletedAt ??= inspectedAtUtc;
            await _batchRepository.UpdateStepAsync(step);

            if (request.FailQty > 0)
            {
                // Nếu vẫn có phôi không đạt sau sửa chữa, giảm số lượng thẻ phụ xuống Pass thực tế và ghi DefectLog thứ cấp (SCRAP_REPLENISH)
                subBatch.BatchQty = request.PassQty;
                foreach (var ds in steps.Where(s => s.StageSequence > step.StageSequence))
                {
                    ds.TargetQty = request.PassQty;
                    await _batchRepository.UpdateStepAsync(ds);
                }

                var secondaryDefect = await BuildSecondaryScrapDefectLogAsync(
                    subBatch,
                    step,
                    inspection,
                    request.FailQty,
                    request.Notes,
                    cancellationToken);
                secondaryDefectName = secondaryDefect.DefectName;
                await _unitOfWork.QcInspections.AddDefectLogsRangeAsync(new[] { secondaryDefect }, cancellationToken);
            }

            subBatch.BatchStatus = subBatch.BatchQty == 0 ? BatchStatusEnum.DONE : BatchStatusEnum.IN_PROGRESS;
            subBatch.UpdatedAt = inspectedAtUtc;
            await _batchRepository.UpdateAsync(subBatch);

            await _bomRepository.AddAuditLogAsync(new AuditLog
            {
                UserId = currentUserId,
                ActionType = AuditActionConstants.ReworkReinspected,
                EntityName = "ProductionBatch",
                EntityId = subBatch.BatchCode,
                BeforeState = $"SubCard_{subBatch.BatchCode}_Stage_{step.StageSequence}_REPAIRING",
                AfterState = $"SubCard_{subBatch.BatchCode}_Pass_{request.PassQty}_Fail_{request.FailQty}",
                Reason = $"Nghiệm thu lại KCS thẻ nhánh {subBatch.BatchCode} tại {step.StageName}: {request.PassQty}/{request.InspectedQty} SP đạt chuẩn. Ghi chú: {request.Notes ?? "Không có"}.",
                CreatedAt = DateTime.UtcNow
            });

            await _unitOfWork.SaveChangesAsync(cancellationToken);
            await _unitOfWork.CommitTransactionAsync();

            if (_notificationHubService != null)
            {
                try
                {
                    await _notificationHubService.NotifyQcInspectionCompletedAsync(
                        subBatch.BatchId,
                        subBatch.BatchCode,
                        subBatch.OrderItemId,
                        step.StageSequence,
                        step.StageName,
                        request.PassQty,
                        request.FailQty,
                        null,
                        request.FailQty > 0,
                        currentUserId,
                        secondaryDefectName,
                        cancellationToken);
                }
                catch
                {
                    // Bỏ qua lỗi phụ khi phát thông báo
                }
            }

            return new ReinspectSubBatchResultDto
            {
                QcId = inspection.QcId,
                SubBatchId = subBatch.BatchId,
                SubBatchCode = subBatch.BatchCode,
                InspectedQty = request.InspectedQty,
                PassQty = request.PassQty,
                FailQty = request.FailQty,
                IsFullyPassed = request.FailQty == 0,
                SubBatchStatus = subBatch.BatchStatus.ToString(),
                Message = request.PassQty > 0
                    ? $"Nghiệm thu lại thành công! Lô phụ {subBatch.BatchCode} có {request.PassQty} SP đạt chuẩn, sẵn sàng gộp vào lô chính hoặc chuyển tiếp độc lập."
                    : $"Nghiệm thu lại không đạt: toàn bộ {request.FailQty} SP không thể sửa chữa và phải hủy bỏ."
            };
        }
        catch
        {
            await _unitOfWork.RollbackTransactionAsync();
            throw;
        }
    }

    private async Task<DefectLog> BuildSecondaryScrapDefectLogAsync(
        ProductionBatch subBatch,
        BatchRoutingStep step,
        QcInspection inspection,
        int failQty,
        string? notes,
        CancellationToken cancellationToken)
    {
        string? resolvedDefectCode = null;
        string? resolvedDefectName = null;

        if (subBatch.ParentBatchId.HasValue)
        {
            var parentInspections = await _unitOfWork.QcInspections.GetByBatchIdAsync(subBatch.ParentBatchId.Value, cancellationToken);
            var originDefect = parentInspections
                .SelectMany(i => i.DefectLogs)
                .FirstOrDefault(dl => dl.SpawnedSubBatchId == subBatch.BatchId);
            if (originDefect != null && !string.IsNullOrWhiteSpace(originDefect.DefectCode))
            {
                resolvedDefectCode = originDefect.DefectCode;
                resolvedDefectName = originDefect.DefectName;
            }
        }

        DefectCatalog? createdCatalog = null;
        if (string.IsNullOrWhiteSpace(resolvedDefectCode))
        {
            var catalogs = await _unitOfWork.QcInspections.GetAllDefectCatalogsAsync(cancellationToken);
            var fallback = catalogs.FirstOrDefault(c => c.DefectCode == "ERR_REWORK_SCRAP")
                ?? catalogs.FirstOrDefault();
            if (fallback != null)
            {
                resolvedDefectCode = fallback.DefectCode;
                resolvedDefectName = fallback.DefectName;
            }
            else
            {
                resolvedDefectCode = "ERR_REWORK_SCRAP";
                resolvedDefectName = "Phôi hỏng không thể sửa chữa sau tái kiểm KCS";
                createdCatalog = new DefectCatalog
                {
                    DefectCode = resolvedDefectCode,
                    DefectName = resolvedDefectName,
                    StandardStage = step.StageName
                };
            }
        }

        var secondaryDefect = new DefectLog
        {
            QcInspection = inspection,
            DefectCode = resolvedDefectCode,
            DefectName = string.IsNullOrWhiteSpace(notes)
                ? (resolvedDefectName ?? "Phôi hỏng không thể sửa chữa sau tái kiểm KCS")
                : $"{resolvedDefectName ?? "Phôi hỏng sau tái kiểm"} ({notes.Trim()})",
            DefectQty = failQty,
            Disposition = DefectDispositionEnum.SCRAP_REPLENISH,
            SpawnedSubBatchId = subBatch.BatchId
        };

        if (createdCatalog != null)
        {
            secondaryDefect.DefectCatalog = createdCatalog;
        }

        return secondaryDefect;
    }

    /// <summary>
    /// [BE-Iter 3] SC-20b: Tái hòa nhập / Gộp lô (Merge Lot) thẻ nhánh phụ (<c>REWORK_SUB_CARD</c> / <c>REPLENISH_LOT</c>) đã sửa chữa đạt chuẩn vào thẻ chính (<c>MAIN_CARD</c>).
    /// <para>
    /// - Chức năng &amp; Móc nối:
    ///   + Đối chiếu thẻ phụ với thẻ chính qua khóa ngoại tự tham chiếu <c>subBatch.ParentBatchId</c> trên bảng <c>production_batches</c>.
    ///   + Yêu cầu cả 2 thẻ đang ở cùng công đoạn (<c>mainBatch.CurrentStageSeq == subBatch.CurrentStageSeq</c>) và bước hiện tại của thẻ phụ đã đạt chuẩn KCS (<c>StepStatus == PASSED</c>).
    ///   + Cộng dồn <c>mergeQty</c> của thẻ phụ vào <c>mainBatch.BatchQty</c> và <c>TargetQty</c> của thẻ chính (chỉ cộng <c>PassedQty</c> nếu bước hiện tại của thẻ chính đã <c>PASSED</c>), đồng thời đóng thẻ phụ sang <c>DONE</c> và ghi vết <c>SUB_BATCH_MERGED</c> vào <c>audit_logs</c>.
    /// </para>
    /// </summary>
    /// <param name="subBatchId">ID thẻ nhánh phụ (<c>BatchId</c>).</param>
    /// <param name="request">DTO chứa lý do gộp lô (<c>Reason</c>).</param>
    /// <param name="currentUserId">ID Quản đốc / Tổ trưởng sản xuất.</param>
    /// <param name="cancellationToken">Token hủy tác vụ bất đồng bộ.</param>
    /// <returns>DTO kết quả gộp lô kèm số lượng mới của thẻ chính.</returns>
    /// <remarks>
    /// Đã chuẩn hóa SC-20b:
    /// 1. Điều kiện <c>mainBatch.CurrentStageSeq == subBatch.CurrentStageSeq</c> kèm <c>subCurrentStep.StepStatus == PASSED</c>.
    /// 2. Khi gộp vào thẻ chính đang ở trạng thái <c>IN_PROGRESS</c> (chưa QC tại công đoạn hiện tại), chỉ tăng <c>TargetQty</c> và giữ nguyên <c>PassedQty</c> chờ KCS kiểm định đủ 100%; chỉ cộng <c>step.PassedQty += mergeQty</c> khi bước của thẻ chính đã <c>StepStatus == PASSED</c>.
    /// </remarks>
    public async Task<MergeSubBatchResultDto> MergeSubBatchAsync(
        long subBatchId,
        MergeSubBatchDto request,
        long currentUserId,
        CancellationToken cancellationToken = default)
    {
        var subBatch = await _batchRepository.GetByIdAsync(subBatchId, cancellationToken);
        if (subBatch == null)
        {
            throw new NotFoundException("Không tìm thấy lô phụ được yêu cầu.");
        }

        if (subBatch.BatchType != BatchTypeEnum.REWORK_SUB_CARD && subBatch.BatchType != BatchTypeEnum.REPLENISH_LOT)
        {
            throw new DomainException("Chỉ có thể gộp lô đối với lô phụ sửa chữa hoặc lô sản xuất bù phế phẩm.", "INVALID_SUB_BATCH_TYPE");
        }

        if (subBatch.BatchStatus == BatchStatusEnum.DONE)
        {
            throw new DomainException("Lô phụ này đã hoàn thành hoặc đã được gộp trước đó.", "SUB_BATCH_ALREADY_MERGED");
        }

        if (subBatch.BatchQty <= 0)
        {
            throw new DomainException("Lô phụ không còn số lượng đạt chuẩn để gộp lô.", "EMPTY_SUB_BATCH_QTY");
        }

        if (!subBatch.ParentBatchId.HasValue)
        {
            throw new DomainException("Lô phụ không có thông tin liên kết với lô sản xuất chính.", "MISSING_PARENT_BATCH");
        }

        var mainBatch = await _batchRepository.GetByIdAsync(subBatch.ParentBatchId.Value, cancellationToken);
        if (mainBatch == null)
        {
            throw new NotFoundException("Không tìm thấy lô sản xuất chính tương ứng để gộp lô.");
        }

        if (mainBatch.BatchStatus == BatchStatusEnum.DONE)
        {
            throw new DomainException($"Lô chính {mainBatch.BatchCode} đã hoàn thành sản xuất. Vui lòng cho lô phụ chuyển tiếp độc lập.", "MAIN_BATCH_ALREADY_DONE");
        }

        // Quy tắc nghiệp vụ SC-20b: Chỉ cho phép gộp khi cả hai thẻ đang ở CÙNG công đoạn
        if (mainBatch.CurrentStageSeq != subBatch.CurrentStageSeq)
        {
            throw new DomainException(
                $"Không thể gộp lô vì hai lô đang ở hai công đoạn khác nhau (lô chính ở công đoạn {mainBatch.CurrentStageSeq}, lô phụ ở công đoạn {subBatch.CurrentStageSeq}). Hãy cho lô phụ chuyển tiếp độc lập.",
                "STAGE_MISMATCH_FOR_MERGE");
        }

        // Kiểm tra công đoạn hiện tại của thẻ phụ phải đạt chuẩn KCS (PASSED)
        var subCurrentStep = subBatch.BatchRoutingSteps.FirstOrDefault(s => s.StageSequence == subBatch.CurrentStageSeq);
        if (subCurrentStep == null || subCurrentStep.StepStatus != StepStatusEnum.PASSED)
        {
            throw new DomainException("Lô phụ chưa được nghiệm thu đạt chuẩn tại công đoạn hiện tại nên không thể gộp lô.", "SUB_BATCH_NOT_PASSED");
        }

        await _unitOfWork.BeginTransactionAsync();
        try
        {
            int mergeQty = subBatch.BatchQty;
            int oldMainQty = mainBatch.BatchQty;
            int newMainQty = oldMainQty + mergeQty;

            // 1. Cập nhật thẻ chính
            mainBatch.BatchQty = newMainQty;
            var mainSteps = mainBatch.BatchRoutingSteps.OrderBy(s => s.StageSequence).ToList();
            foreach (var step in mainSteps.Where(s => s.StageSequence >= mainBatch.CurrentStageSeq))
            {
                if (step.StageSequence > mainBatch.CurrentStageSeq)
                {
                    step.TargetQty = newMainQty;
                }
                else
                {
                    // Tại công đoạn hiện tại: khi tách nhánh TargetQty chưa từng bị trừ, chỉ cập nhật nếu TargetQty < newMainQty (tránh phình TargetQty > BatchQty gây kẹt Is100PercentPassed)
                    step.TargetQty = Math.Max(step.TargetQty, newMainQty);
                    if (step.StepStatus == StepStatusEnum.PASSED)
                    {
                        step.PassedQty = Math.Min(step.TargetQty, step.PassedQty + mergeQty);
                    }
                }
                await _batchRepository.UpdateStepAsync(step);
            }
            await _batchRepository.UpdateAsync(mainBatch);

            // 2. Đóng thẻ phụ (Đưa BatchQty về 0 trước khi chuyển DONE để tránh đếm đúp sản lượng khi tổng hợp tiến độ/nhập kho TP)
            subBatch.BatchQty = 0;
            subBatch.BatchStatus = BatchStatusEnum.DONE;
            foreach (var step in subBatch.BatchRoutingSteps.Where(s => s.StageSequence > subBatch.CurrentStageSeq))
            {
                step.StepStatus = StepStatusEnum.PASSED;
                await _batchRepository.UpdateStepAsync(step);
            }
            await _batchRepository.UpdateAsync(subBatch);

            // 3. Ghi vết Audit Log bất biến (GBR-05)
            await _bomRepository.AddAuditLogAsync(new AuditLog
            {
                UserId = currentUserId,
                ActionType = AuditActionConstants.SubBatchMerged,
                EntityName = "ProductionBatch",
                EntityId = mainBatch.BatchCode,
                BeforeState = $"Main_{mainBatch.BatchCode}_Qty_{oldMainQty};Sub_{subBatch.BatchCode}_Qty_{mergeQty}",
                AfterState = $"Main_{mainBatch.BatchCode}_MergedNewQty_{newMainQty};Sub_{subBatch.BatchCode}_DONE",
                Reason = $"Gộp lô {mergeQty} SP từ lô phụ {subBatch.BatchCode} vào lô chính {mainBatch.BatchCode} tại công đoạn {mainBatch.CurrentStageSeq}. Lý do: {request?.Reason ?? "Hoàn thành sửa chữa KCS"}.",
                CreatedAt = DateTime.UtcNow
            });

            await _unitOfWork.SaveChangesAsync(cancellationToken);
            await _unitOfWork.CommitTransactionAsync();

            return new MergeSubBatchResultDto
            {
                SubBatchId = subBatch.BatchId,
                SubBatchCode = subBatch.BatchCode,
                MainBatchId = mainBatch.BatchId,
                MainBatchCode = mainBatch.BatchCode,
                MergedQty = mergeQty,
                MainBatchNewQty = newMainQty,
                CurrentStageSeq = mainBatch.CurrentStageSeq,
                MainBatchStatus = mainBatch.BatchStatus.ToString(),
                SubBatchStatus = subBatch.BatchStatus.ToString(),
                Message = $"Gộp lô thành công! Đã hòa nhập {mergeQty} SP từ {subBatch.BatchCode} vào lô chính {mainBatch.BatchCode}. Tổng số lượng lô chính hiện tại: {newMainQty} SP."
            };
        }
        catch
        {
            await _unitOfWork.RollbackTransactionAsync();
            throw;
        }
    }

    /// <summary>
    /// [BE-Iter 3] SC-20b: Cho phép thẻ nhánh phụ (<c>REWORK_SUB_CARD</c> / <c>REPLENISH_LOT</c>) chuyển tiếp độc lập sang công đoạn kế tiếp (<c>S -&gt; S + 1</c>) khi thẻ chính đã chạy vượt lên trước.
    /// <para>
    /// - Chức năng &amp; Móc nối:
    ///   + Kiểm tra bước hiện tại của thẻ phụ đã được nghiệm thu đạt chuẩn (<c>StepStatus == PASSED</c> từ <see cref="ReinspectSubBatchAsync"/>).
    ///   + Cập nhật <c>subBatch.CurrentStageSeq = nextStep.StageSequence</c> và mở bước kế tiếp sang <c>IN_PROGRESS</c> (hoặc đóng thẻ phụ sang <c>DONE</c> nếu đã ở công đoạn cuối), giúp thẻ phụ đuổi kịp công đoạn của thẻ chính để gọi <see cref="MergeSubBatchAsync"/>.
    /// </para>
    /// </summary>
    /// <param name="subBatchId">ID thẻ nhánh phụ (<c>BatchId</c>).</param>
    /// <param name="request">DTO chứa ghi chú chuyển tiếp độc lập (<c>Notes</c>).</param>
    /// <param name="currentUserId">ID Quản đốc / Tổ trưởng sản xuất.</param>
    /// <param name="cancellationToken">Token hủy tác vụ bất đồng bộ.</param>
    /// <returns>DTO kết quả chuyển tiếp độc lập kèm công đoạn kế tiếp.</returns>
    /// <remarks>
    /// Đã chuẩn hóa SC-20b: Khi chuyển thẻ phụ sang <c>nextStep</c>, kiểm tra chốt chặn <c>!subBatch.GoodsIssuedUnlocked &amp;&amp; (nextStep.IsHoldPoint || nextStep.StageSequence &gt;= HoldPointStageSeq)</c>; nếu chưa mở khóa vật tư thì khóa sang <c>HOLD_POINT_BLOCKED</c>, ghi AuditLog và ném <see cref="DomainException"/> (<c>HOLD_POINT_BLOCKED</c>).
    /// </remarks>
    public async Task<ContinueSubBatchResultDto> ContinueSubBatchIndependentlyAsync(
        long subBatchId,
        ContinueSubBatchIndependentlyDto request,
        long currentUserId,
        CancellationToken cancellationToken = default)
    {
        var subBatch = await _batchRepository.GetByIdAsync(subBatchId, cancellationToken);
        if (subBatch == null)
        {
            throw new NotFoundException("Không tìm thấy lô phụ được yêu cầu.");
        }

        if (subBatch.BatchType != BatchTypeEnum.REWORK_SUB_CARD && subBatch.BatchType != BatchTypeEnum.REPLENISH_LOT)
        {
            throw new DomainException("Chỉ áp dụng chuyển tiếp độc lập cho lô phụ sửa chữa hoặc lô sản xuất bù phế phẩm.", "INVALID_SUB_BATCH_TYPE");
        }

        if (subBatch.BatchStatus == BatchStatusEnum.DONE)
        {
            throw new DomainException("Lô phụ này đã hoàn thành sản xuất, không thể chuyển tiếp thêm.", "SUB_BATCH_ALREADY_DONE");
        }

        if (subBatch.BatchStatus == BatchStatusEnum.LOCKED)
        {
            throw new DomainException("Lô phụ đang tạm khóa chờ xuất kho vật tư, không thể chuyển tiếp.", "SUB_BATCH_LOCKED");
        }

        if (subBatch.BatchStatus == BatchStatusEnum.HOLD_POINT_BLOCKED)
        {
            throw new DomainException(
                $"Lô phụ {subBatch.BatchCode} đang bị khóa tại trạm dừng kỹ thuật (Hold Point) công đoạn {subBatch.HoldPointStageSeq ?? subBatch.CurrentStageSeq} do chưa xuất kho đủ phụ kiện/vật tư bổ sung.",
                "HOLD_POINT_BLOCKED");
        }

        var steps = subBatch.BatchRoutingSteps.OrderBy(s => s.StageSequence).ToList();
        var currentStep = steps.FirstOrDefault(s => s.StageSequence == subBatch.CurrentStageSeq);
        if (currentStep == null)
        {
            throw new DomainException($"Không tìm thấy công đoạn {subBatch.CurrentStageSeq} trong quy trình của lô phụ.", "STAGE_NOT_FOUND");
        }

        if (currentStep.StepStatus != StepStatusEnum.PASSED)
        {
            throw new DomainException($"Công đoạn hiện tại ({currentStep.StageName}) chưa được nghiệm thu đạt chuẩn. Không được chuyển tiếp độc lập.", "STEP_NOT_PASSED");
        }

        var nextStep = steps.FirstOrDefault(s => s.StageSequence > subBatch.CurrentStageSeq);
        if (nextStep == null)
        {
            throw new DomainException(
                "Lô phụ đã đạt chuẩn KCS ở công đoạn cuối. Vui lòng thực hiện bước Xác nhận Hoàn tất & Nhập kho Thành phẩm.",
                "USE_FINISHED_GOODS_RECEIPT");
        }

        await _unitOfWork.BeginTransactionAsync();
        try
        {
            // Chuyển sang công đoạn tiếp theo
            subBatch.CurrentStageSeq = nextStep.StageSequence;
            nextStep.StepStatus = StepStatusEnum.IN_PROGRESS;
            await _batchRepository.UpdateStepAsync(nextStep);
            await _batchRepository.UpdateAsync(subBatch);

            await _bomRepository.AddAuditLogAsync(new AuditLog
            {
                UserId = currentUserId,
                ActionType = AuditActionConstants.SubBatchContinued,
                EntityName = "ProductionBatch",
                EntityId = subBatch.BatchCode,
                BeforeState = $"SubCard_{subBatch.BatchCode}_Stage_{currentStep.StageSequence}",
                AfterState = $"SubCard_{subBatch.BatchCode}_Stage_{nextStep.StageSequence}_IN_PROGRESS",
                Reason = $"Lô phụ {subBatch.BatchCode} chuyển tiếp độc lập sang {nextStep.StageName}. Ghi chú: {request?.Notes ?? "Điều độ phân xưởng"}.",
                CreatedAt = DateTime.UtcNow
            });

            await _unitOfWork.SaveChangesAsync(cancellationToken);
            await _unitOfWork.CommitTransactionAsync();

            return new ContinueSubBatchResultDto
            {
                SubBatchId = subBatch.BatchId,
                SubBatchCode = subBatch.BatchCode,
                NextStageSeq = nextStep.StageSequence,
                NextStageName = nextStep.StageName,
                BatchQty = subBatch.BatchQty,
                BatchStatus = subBatch.BatchStatus.ToString(),
                Message = $"Lô phụ {subBatch.BatchCode} đã chuyển tiếp độc lập sang công đoạn {nextStep.StageSequence} ({nextStep.StageName}) thành công."
            };
        }
        catch
        {
            await _unitOfWork.RollbackTransactionAsync();
            throw;
        }
    }

    /// <summary>
    /// Đối chiếu vật tư đã giữ chỗ / xuất kho cho một <see cref="OrderItem"/> theo định mức BOM
    /// để tính số lượng sản phẩm tối đa có thể sản xuất lũy kế và số lượng có thể phát hành ngay lúc này (Partial Overdrive).
    /// </summary>
    private static (int MaxCumulativeProducibleQty, int ProducibleNowQty, int IssuedNowQty) CalculateProducibleQuantities(
        OrderItem orderItem,
        List<MaterialAllocation> activeAllocations,
        int alreadyReleasedQty,
        int remainingQty)
    {
        var bom = orderItem.BomHeader;
        if (bom == null || bom.BomDetails == null || bom.BomDetails.Count == 0)
        {
            return (orderItem.OrderedQty, remainingQty, remainingQty);
        }

        int maxCumulative = orderItem.OrderedQty;
        int maxCumulativeIssued = orderItem.OrderedQty;
        var groupedDetails = bom.BomDetails.GroupBy(d => d.MaterialId).ToList();

        foreach (var group in groupedDetails)
        {
            decimal perUnitGross = group.Sum(d =>
                d.GrossTotalDemand > 0m && orderItem.OrderedQty > 0
                    ? d.GrossTotalDemand / orderItem.OrderedQty
                    : d.NetQtyPerUnit * (1m + bom.ScrapRatePercent / 100m));

            if (perUnitGross <= 0m) continue;
            decimal perUnitNet = group.Sum(d => d.NetQtyPerUnit);

            decimal coveredQty = activeAllocations
                .Where(a => a.MaterialId == group.Key)
                .Sum(a => a.ReservedQty + a.IssuedQty);

            decimal issuedQty = activeAllocations
                .Where(a => a.MaterialId == group.Key)
                .Sum(a => a.IssuedQty);

            int producibleByMaterial = (int)Math.Floor((coveredQty + 0.0001m) / perUnitGross);
            if (producibleByMaterial < maxCumulative)
            {
                maxCumulative = producibleByMaterial;
            }

            int issuedByMaterial = perUnitNet > 0m
                ? (int)Math.Floor((issuedQty + 0.0001m) / perUnitNet)
                : maxCumulativeIssued;
            if (issuedByMaterial < maxCumulativeIssued)
            {
                maxCumulativeIssued = issuedByMaterial;
            }
        }

        maxCumulative = Math.Clamp(maxCumulative, 0, orderItem.OrderedQty);
        maxCumulativeIssued = Math.Clamp(maxCumulativeIssued, 0, orderItem.OrderedQty);
        int producibleNow = Math.Min(remainingQty, Math.Max(0, maxCumulative - alreadyReleasedQty));
        int issuedNow = Math.Min(remainingQty, Math.Max(0, maxCumulativeIssued - alreadyReleasedQty));
        return (maxCumulative, producibleNow, issuedNow);
    }

    /// <summary>
    /// Đối chiếu lượng nguyên liệu còn lại trong kho/phân bổ dành cho một lô đang tạm khóa (<paramref name="targetBatch"/>),
    /// có tính đến phần nguyên liệu hao hụt thừa ra (<c>ScrapRatePercent</c>) của các sản phẩm đã bị hủy phế phẩm,
    /// và đồng thời cộng tỷ lệ hao hụt BOM (<c>1 + ScrapRatePercent / 100</c>) cho số sản phẩm sản xuất mới/bù.
    /// </summary>
    private static int CalculateProducibleForLockedBatch(
        OrderItem orderItem,
        List<MaterialAllocation> activeAllocations,
        List<ProductionBatch> allBatches,
        ProductionBatch targetBatch)
    {
        var bom = orderItem.BomHeader;
        if (bom == null || bom.BomDetails == null || bom.BomDetails.Count == 0)
        {
            return targetBatch.BatchQty;
        }

        // Các lô khác đã mở khóa / đang chạy / đã hoàn tất (không tính các lô đang LOCKED chưa chạy)
        var otherStartedBatches = allBatches
            .Where(b => b.BatchId != targetBatch.BatchId && b.BatchStatus != BatchStatusEnum.LOCKED)
            .ToList();

        int otherActiveOrDoneGoodUnits = otherStartedBatches.Sum(b => b.BatchQty);
        int otherInitialProducedUnits = otherStartedBatches
            .Where(b => b.BatchType is BatchTypeEnum.MAIN_CARD or BatchTypeEnum.REPLENISH_LOT)
            .Sum(b =>
            {
                var firstTarget = b.BatchRoutingSteps.OrderBy(s => s.StageSequence).FirstOrDefault()?.TargetQty ?? b.BatchQty;
                return Math.Max(firstTarget, b.BatchQty);
            });
        int otherScrappedUnits = Math.Max(0, otherInitialProducedUnits - otherActiveOrDoneGoodUnits);

        int maxProducible = targetBatch.BatchQty;
        var groupedDetails = bom.BomDetails.GroupBy(d => d.MaterialId).ToList();

        foreach (var group in groupedDetails)
        {
            decimal perUnitNet = group.Sum(d => d.NetQtyPerUnit);
            decimal perUnitGross = group.Sum(d =>
                d.GrossTotalDemand > 0m && orderItem.OrderedQty > 0
                    ? d.GrossTotalDemand / orderItem.OrderedQty
                    : d.NetQtyPerUnit * (1m + bom.ScrapRatePercent / 100m));

            if (perUnitGross <= 0m) continue;

            decimal coveredQty = activeAllocations
                .Where(a => a.MaterialId == group.Key)
                .Sum(a => a.ReservedQty + a.IssuedQty);

            // Các SP còn sống/đang chạy của lô chính giữ nguyên định mức gộp (có hao hụt); các SP đã hủy phế phẩm và lô bù tiêu hao phần định mức Tịnh (Net)
            // -> phần hao hụt thừa ra từ các SP hỏng được giữ lại để bù sản phẩm mới theo đúng định mức Tịnh (không cộng thêm % hao hụt).
            decimal unitDemandForTarget = targetBatch.BatchType == BatchTypeEnum.REPLENISH_LOT
                ? perUnitNet
                : perUnitGross;
            if (unitDemandForTarget <= 0m) continue;

            decimal consumedQty = (otherActiveOrDoneGoodUnits * perUnitGross) + (otherScrappedUnits * perUnitNet);
            decimal remainingMaterial = Math.Max(0m, coveredQty - consumedQty);

            int producibleByMaterial = (int)Math.Floor((remainingMaterial + 0.0001m) / unitDemandForTarget);
            if (producibleByMaterial < maxProducible)
            {
                maxProducible = producibleByMaterial;
            }
        }

        return Math.Clamp(maxProducible, 0, targetBatch.BatchQty);
    }

    private static List<RoutingStage> GetStandardWoodworkingStages()
    {
        return new List<RoutingStage>
        {
            new() { StageSequence = 1, StageName = "1. Pha phôi gỗ thô", IsHoldPoint = false },
            new() { StageSequence = 2, StageName = "2. Cắt/Xẻ định hình chi tiết", IsHoldPoint = false },
            new() { StageSequence = 3, StageName = "3. Bào 4 mặt & Chà nhám phẳng mịn", IsHoldPoint = false },
            new() { StageSequence = 4, StageName = "4. Khoan lỗ chốt & Phay mộng âm dương", IsHoldPoint = false },
            new() { StageSequence = 5, StageName = "5. Lắp ráp kết cấu & Vào mộng dán keo ép vam", IsHoldPoint = false },
            new() { StageSequence = 6, StageName = "6. Phun sơn lót PU & Sơn phủ hoàn thiện", IsHoldPoint = false },
            new() { StageSequence = 7, StageName = "7. Kiểm tra SP xuất xưởng & Đóng thùng carton", IsHoldPoint = false }
        };
    }
}

