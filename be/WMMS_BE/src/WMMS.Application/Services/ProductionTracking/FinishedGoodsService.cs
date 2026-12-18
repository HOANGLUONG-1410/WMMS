using System.Text.Json;
using WMMS.Application.Common.Helpers;
using WMMS.Application.DTOs.ProductionTracking;
using WMMS.Application.Interfaces.External;
using WMMS.Application.Interfaces.Repositories;
using WMMS.Application.Interfaces.Services;
using WMMS.Domain.Constants;
using WMMS.Domain.Entities.Identity;
using WMMS.Domain.Entities.WarehousePo;
using WMMS.Domain.Enums;
using WMMS.Domain.Exceptions;

namespace WMMS.Application.Services.ProductionTracking;

/// <summary>
/// Dịch vụ Hoàn tất Lô sản xuất &amp; Nhập kho Thành phẩm (Finished Goods Receipt - UC-63, UC-64).
/// Đảm nhận việc kiểm tra toàn bộ các bước công đoạn định tuyến của lô sản xuất đã vượt qua kiểm định chất lượng (PASSED),
/// xác nhận bàn giao nhập kho thành phẩm (`DONE`), tự động kích hoạt đồng bộ tiến độ của `OrderItem` / `CustomerOrder`,
/// và phát thông báo nhiệm vụ thời gian thực tới Thủ kho / Chủ xưởng / Kinh doanh.
/// </summary>
public class FinishedGoodsService : IFinishedGoodsService
{
    private readonly IUnitOfWork _unitOfWork;
    private readonly INotificationHubService? _notificationHubService;

    /// <summary>
    /// Khởi tạo dịch vụ hoàn tất lô sản xuất và nhập kho thành phẩm.
    /// </summary>
    public FinishedGoodsService(
        IUnitOfWork unitOfWork,
        INotificationHubService? notificationHubService = null)
    {
        _unitOfWork = unitOfWork;
        _notificationHubService = notificationHubService;
    }

    /// <inheritdoc />
    public async Task<List<FinishedGoodsBatchSummaryDto>> GetFinishedGoodsBatchesAsync(
        bool onlyReadyForReceipt = false,
        CancellationToken cancellationToken = default)
    {
        var allBatches = await _unitOfWork.ProductionBatches.GetAllActiveBatchesAsync(null, cancellationToken);

        var summaries = new List<FinishedGoodsBatchSummaryDto>();
        foreach (var batch in allBatches)
        {
            var orderedSteps = batch.BatchRoutingSteps
                .OrderBy(s => s.StageSequence)
                .ToList();

            var isAllStepsPassed = orderedSteps.Count > 0 &&
                                   orderedSteps.All(s => s.StepStatus == StepStatusEnum.PASSED);

            var isReadyForReceipt = batch.BatchStatus != BatchStatusEnum.DONE &&
                                    batch.BatchStatus != BatchStatusEnum.LOCKED &&
                                    batch.BatchQty > 0 &&
                                    isAllStepsPassed;

            if (onlyReadyForReceipt && !isReadyForReceipt)
            {
                continue;
            }

            if (!onlyReadyForReceipt && !isReadyForReceipt && (batch.BatchStatus != BatchStatusEnum.DONE || batch.BatchQty <= 0))
            {
                continue;
            }

            var currentStep = orderedSteps.FirstOrDefault(s => s.StageSequence == batch.CurrentStageSeq)
                              ?? orderedSteps.LastOrDefault();
            var initialQty = orderedSteps.FirstOrDefault()?.TargetQty ?? batch.BatchQty;
            var customerOrder = batch.OrderItem?.CustomerOrder;

            summaries.Add(new FinishedGoodsBatchSummaryDto
            {
                BatchId = batch.BatchId,
                BatchCode = batch.BatchCode,
                BatchType = batch.BatchType.ToString(),
                BatchStatus = batch.BatchStatus.ToString(),
                OrderItemId = batch.OrderItemId,
                OrderId = batch.OrderItem?.OrderId ?? customerOrder?.OrderId ?? 0,
                PoNumber = customerOrder?.PoNumber ?? string.Empty,
                CustomerName = customerOrder?.Customer?.CompanyName ?? string.Empty,
                ProductCode = batch.OrderItem?.Product?.ProductSku ?? string.Empty,
                ProductName = batch.OrderItem?.Product?.ProductName ?? string.Empty,
                InitialQty = initialQty,
                CurrentQty = batch.BatchQty,
                OrderedQty = batch.OrderItem?.OrderedQty ?? 0,
                CurrentStageCode = currentStep?.StageName ?? $"Công đoạn #{batch.CurrentStageSeq}",
                IsAllRoutingStepsPassed = isAllStepsPassed,
                IsReadyForFinishedGoodsReceipt = isReadyForReceipt,
                EtdDate = customerOrder?.EtdDate ?? DateTime.MinValue,
                CreatedAt = batch.CreatedAt
            });
        }

        return summaries
            .OrderBy(s => s.EtdDate)
            .ThenBy(s => s.BatchCode)
            .ToList();
    }

    /// <inheritdoc />
    public async Task<FinishedGoodsReceiptResultDto> CompleteBatchAndReceiveFinishedGoodsAsync(
        long batchId,
        CompleteFinishedBatchRequestDto request,
        long currentUserId,
        CancellationToken cancellationToken = default)
    {
        var batch = await _unitOfWork.ProductionBatches.GetByIdAsync(batchId, cancellationToken);
        if (batch == null)
        {
            throw AppException.NotFound(
                "Không tìm thấy lô sản xuất được yêu cầu.");
        }

        if (batch.BatchStatus == BatchStatusEnum.DONE)
        {
            throw AppException.Conflict(
                $"Lô sản xuất '{batch.BatchCode}' đã được xác nhận hoàn tất và nhập kho thành phẩm trước đó.",
                MessageCodes.Msg08DuplicateConflict);
        }

        if (batch.BatchStatus == BatchStatusEnum.LOCKED)
        {
            throw new AppException(
                $"Lô sản xuất '{batch.BatchCode}' đang ở trạng thái khóa (chưa xuất kho nguyên vật liệu) nên không thể nhập kho thành phẩm.",
                400,
                MessageCodes.Msg13ValidationError);
        }

        var orderedSteps = batch.BatchRoutingSteps
            .OrderBy(s => s.StageSequence)
            .ToList();

        if (orderedSteps.Count == 0)
        {
            throw new AppException(
                $"Lô sản xuất '{batch.BatchCode}' chưa được khởi tạo danh sách bước công đoạn sản xuất.",
                400,
                MessageCodes.Msg13ValidationError);
        }

        var incompleteStep = orderedSteps.FirstOrDefault(s => s.StepStatus != StepStatusEnum.PASSED);
        if (incompleteStep != null)
        {
            var stepStatusVi = incompleteStep.StepStatus switch
            {
                StepStatusEnum.WAITING => "Chờ thực hiện",
                StepStatusEnum.IN_PROGRESS => "Đang gia công",
                StepStatusEnum.QC_PENDING => "Đang chờ Kiểm tra SP",
                StepStatusEnum.BLOCKED => "Đang bị khóa tại trạm dừng kỹ thuật",
                _ => incompleteStep.StepStatus.ToString()
            };

            throw new AppException(
                $"Không thể nhập kho thành phẩm cho lô '{batch.BatchCode}' vì công đoạn '{incompleteStep.StageName}' (Thứ tự {incompleteStep.StageSequence}) đang ở trạng thái '{stepStatusVi}' (yêu cầu hoàn tất kiểm định chất lượng đạt chuẩn).",
                400,
                MessageCodes.Msg13ValidationError);
        }

        var finalCompletedQty = request.ReceivedQty ?? batch.BatchQty;
        if (finalCompletedQty <= 0)
        {
            throw new AppException(
                "Số lượng thành phẩm thực nhận nhập kho phải lớn hơn 0.",
                400,
                MessageCodes.Msg13ValidationError);
        }

        if (finalCompletedQty > batch.BatchQty)
        {
            throw new AppException(
                $"Số lượng thành phẩm bàn giao ({finalCompletedQty}) không được vượt quá sản lượng hiện có đạt chuẩn của lô ({batch.BatchQty}).",
                400,
                MessageCodes.Msg13ValidationError);
        }

        if (finalCompletedQty < batch.BatchQty)
        {
            throw new AppException(
                $"Số lượng thành phẩm bàn giao ({finalCompletedQty}) phải khớp với toàn bộ sản lượng đã nghiệm thu đạt chuẩn của lô ({batch.BatchQty}). Nếu phát sinh hao hụt/lỗi ở khâu đóng gói, vui lòng ghi nhận tại bước Kiểm tra SP trước khi đóng lô.",
                400,
                MessageCodes.Msg13ValidationError);
        }

        var now = DateTime.UtcNow;
        var previousBatchStatus = batch.BatchStatus;
        var previousBatchQty = batch.BatchQty;

        await _unitOfWork.BeginTransactionAsync();
        try
        {
            batch.BatchQty = finalCompletedQty;
            batch.BatchStatus = BatchStatusEnum.DONE;

            var lastStep = orderedSteps.Last();
            batch.CurrentStageSeq = lastStep.StageSequence;
            lastStep.CompletedAt ??= now;

            await _unitOfWork.ProductionBatches.UpdateAsync(batch);

            // Ghi nhận Audit Log hoàn tất lô sản xuất và nhập kho thành phẩm
            await _unitOfWork.Boms.AddAuditLogAsync(new AuditLog
            {
                UserId = currentUserId > 0 ? currentUserId : null,
                ActionType = AuditActionConstants.FinishedGoodsBatchCompleted,
                EntityName = "ProductionBatch",
                EntityId = batch.BatchCode,
                BeforeState = JsonSerializer.Serialize(new
                {
                    BatchStatus = previousBatchStatus.ToString(),
                    BatchQty = previousBatchQty
                }),
                AfterState = JsonSerializer.Serialize(new
                {
                    BatchStatus = batch.BatchStatus.ToString(),
                    CompletedQty = finalCompletedQty,
                    WarehouseLocation = request.WarehouseLocation,
                    HandoverNote = request.HandoverNote
                }),
                Reason = request.HandoverNote ?? $"Hoàn tất công đoạn đóng gói cuối cùng và nhập kho {finalCompletedQty} thành phẩm cho lô {batch.BatchCode}.",
                CreatedAt = now
            });

            var orderId = batch.OrderItem?.OrderId ?? batch.OrderItem?.CustomerOrder?.OrderId ?? 0;

            // Tải toàn bộ cấu trúc đơn hàng để tính toán và đồng bộ tiến độ OrderItem & SalesOrder
            var order = (orderId > 0 ? await _unitOfWork.OrderItems.GetOrderWithFullProgressGraphAsync(orderId, cancellationToken) : null)
                        ?? batch.OrderItem?.CustomerOrder;

            var targetOrderItem = order?.OrderItems.FirstOrDefault(oi => oi.OrderItemId == batch.OrderItemId)
                                  ?? batch.OrderItem;

            int orderedQty = targetOrderItem?.OrderedQty ?? 0;
            int totalCompletedForOrderItem = finalCompletedQty;
            bool isOrderItemDone = false;
            bool isSalesOrderDone = false;
            string orderItemStatusStr = targetOrderItem?.Status.ToString() ?? OrderItemStatusEnum.IN_PROD.ToString();
            string salesOrderStatusStr = order?.Status.ToString() ?? OrderStatusEnum.IN_PRODUCTION.ToString();
            var returnedUnusedMaterials = new List<ReturnedUnusedMaterialDto>();

            if (targetOrderItem != null)
            {
                var itemBatches = targetOrderItem.ProductionBatches.ToList();
                if (!itemBatches.Any(b => b.BatchId == batch.BatchId))
                {
                    itemBatches.Add(batch);
                }
                else
                {
                    var trackedBatch = itemBatches.First(b => b.BatchId == batch.BatchId);
                    trackedBatch.BatchStatus = BatchStatusEnum.DONE;
                    trackedBatch.BatchQty = finalCompletedQty;
                }

                // Tính tổng sản lượng thành phẩm của OrderItem từ cả thẻ chính (MAIN_CARD) và các thẻ nhánh phụ 97-3 (REWORK_SUB_CARD / REPLENISH_LOT) đã hoàn tất (DONE)
                totalCompletedForOrderItem = itemBatches
                    .Where(b => b.BatchStatus == BatchStatusEnum.DONE &&
                                (b.BatchType == BatchTypeEnum.MAIN_CARD ||
                                 b.BatchType == BatchTypeEnum.REWORK_SUB_CARD ||
                                 b.BatchType == BatchTypeEnum.REPLENISH_LOT))
                    .Sum(b => b.BatchQty);

                var previousItemStatus = targetOrderItem.Status;
                if (orderedQty > 0 && totalCompletedForOrderItem >= orderedQty)
                {
                    targetOrderItem.Status = OrderItemStatusEnum.DONE;
                    isOrderItemDone = true;
                }
                else if (targetOrderItem.Status != OrderItemStatusEnum.DONE)
                {
                    targetOrderItem.Status = OrderItemStatusEnum.IN_PROD;
                }

                orderItemStatusStr = targetOrderItem.Status.ToString();
                await _unitOfWork.OrderItems.UpdateAsync(targetOrderItem);

                if (isOrderItemDone && previousItemStatus != OrderItemStatusEnum.DONE)
                {
                    await _unitOfWork.Boms.AddAuditLogAsync(new AuditLog
                    {
                        UserId = currentUserId > 0 ? currentUserId : null,
                        ActionType = AuditActionConstants.OrderItemProductionCompleted,
                        EntityName = "OrderItem",
                        EntityId = targetOrderItem.OrderItemId.ToString(),
                        BeforeState = JsonSerializer.Serialize(new { Status = previousItemStatus.ToString() }),
                        AfterState = JsonSerializer.Serialize(new
                        {
                            Status = targetOrderItem.Status.ToString(),
                            OrderedQty = orderedQty,
                            TotalCompletedQty = totalCompletedForOrderItem
                        }),
                        Reason = $"Hạng mục sản phẩm '{targetOrderItem.Product?.ProductName ?? "trong đơn hàng"}' đã hoàn thành đủ sản lượng đặt hàng ({totalCompletedForOrderItem}/{orderedQty}).",
                        CreatedAt = now
                    });

                    // Hoàn trả phần nguyên vật liệu hao hụt dư chưa sử dụng về kho (lưu lịch sử loại Trả nguyên liệu - IN_RETURN)
                    var fullMrpItem = await _unitOfWork.OrderItems.GetByIdWithFullMrpGraphAsync(
                        targetOrderItem.OrderItemId,
                        cancellationToken);

                    if (fullMrpItem?.BomHeader?.BomDetails != null && fullMrpItem.BomHeader.BomDetails.Count > 0)
                    {
                        var totalReplenishQty = itemBatches
                            .Where(b => b.BatchType == BatchTypeEnum.REPLENISH_LOT)
                            .Sum(b => b.BatchRoutingSteps.OrderBy(s => s.StageSequence).FirstOrDefault()?.TargetQty ?? b.BatchQty);

                        var returnPo = order?.PoNumber ?? batch.OrderItem?.CustomerOrder?.PoNumber ?? $"ORDER-{orderId}";
                        var returnSku = targetOrderItem.Product?.ProductSku ?? batch.OrderItem?.Product?.ProductSku ?? $"ITEM-{targetOrderItem.OrderItemId}";
                        var returnRefCode = $"{returnPo} ({returnSku})";
                        var returnTransactions = new List<InventoryTransaction>();

                        foreach (var g in fullMrpItem.BomHeader.BomDetails.GroupBy(d => d.MaterialId))
                        {
                            var mat = g.First().Material;
                            var uom = mat?.UnitOfMeasure ?? string.Empty;
                            var perUnitNet = g.Sum(d => d.NetQtyPerUnit);
                            if (perUnitNet <= 0m) continue;

                            var activeMatAllocs = fullMrpItem.MaterialAllocations
                                .Where(a => a.MaterialId == g.Key && a.AllocationStatus != AllocationStatusEnum.RELEASED)
                                .ToList();
                            var totalIssuedForMat = activeMatAllocs.Sum(a => a.IssuedQty);
                            if (totalIssuedForMat <= 0m) continue;

                            // Tổng nguyên liệu Tịnh thực tế đã dùng để làm đủ 100% sản phẩm + các lô làm bù
                            var totalConsumedNet = Math.Round((orderedQty + totalReplenishQty) * perUnitNet, 4);
                            var rawUnused = Math.Max(0m, Math.Round(totalIssuedForMat - totalConsumedNet, 4));
                            var returnQty = UomConversionHelper.IsDiscreteUnit(uom)
                                ? Math.Floor(rawUnused)
                                : Math.Round(rawUnused, 4);

                            if (returnQty <= 0m) continue;

                            var stock = await _unitOfWork.MaterialStocks.GetOrCreateByMaterialIdAsync(g.Key, cancellationToken);
                            stock.ReceiveStock(returnQty);
                            await _unitOfWork.MaterialStocks.UpdateAsync(stock);

                            // Đồng bộ quyết toán lượng thực xuất trên MaterialAllocation sau khi hoàn trả phần dư
                            var remainingToDeduct = returnQty;
                            foreach (var alloc in activeMatAllocs.OrderByDescending(a => a.IssuedQty))
                            {
                                if (remainingToDeduct <= 0m) break;
                                var deduct = Math.Min(alloc.IssuedQty, remainingToDeduct);
                                alloc.IssuedQty = Math.Round(alloc.IssuedQty - deduct, 4);
                                alloc.RequiredQty = Math.Max(alloc.IssuedQty, Math.Round(alloc.RequiredQty - deduct, 4));
                                await _unitOfWork.MaterialAllocations.UpdateAsync(alloc);
                                remainingToDeduct = Math.Round(remainingToDeduct - deduct, 4);
                            }

                            returnTransactions.Add(new InventoryTransaction
                            {
                                MaterialId = g.Key,
                                TxType = InventoryTransactionTypeEnum.IN_RETURN,
                                Quantity = returnQty,
                                ReferenceCode = returnRefCode,
                                CreatedAt = now
                            });

                            returnedUnusedMaterials.Add(new ReturnedUnusedMaterialDto
                            {
                                MaterialId = g.Key,
                                MaterialCode = mat?.MaterialCode ?? string.Empty,
                                MaterialName = mat?.MaterialName ?? $"Vật tư #{g.Key}",
                                UnitOfMeasure = uom,
                                ReturnedQty = returnQty
                            });
                        }

                        if (returnTransactions.Count > 0)
                        {
                            await _unitOfWork.MaterialStocks.AddTransactionsRangeAsync(returnTransactions, cancellationToken);

                            await _unitOfWork.Boms.AddAuditLogAsync(new AuditLog
                            {
                                UserId = currentUserId > 0 ? currentUserId : null,
                                ActionType = "UNUSED_SCRAP_RETURNED_TO_STOCK",
                                EntityName = "OrderItem",
                                EntityId = targetOrderItem.OrderItemId.ToString(),
                                BeforeState = null,
                                AfterState = JsonSerializer.Serialize(new
                                {
                                    PoNumber = returnPo,
                                    ProductSku = returnSku,
                                    ReturnedMaterials = returnedUnusedMaterials
                                }),
                                Reason = $"Tự động hoàn trả {returnedUnusedMaterials.Count} loại nguyên vật liệu hao hụt dư về kho sau khi hoàn tất 100% sản lượng ({orderedQty} SP) mã {returnSku}.",
                                CreatedAt = now
                            });
                        }
                    }
                }
            }

            if (order != null && order.OrderItems.Count > 0)
            {
                var previousOrderStatus = order.Status;
                if (order.OrderItems.All(oi => oi.Status == OrderItemStatusEnum.DONE))
                {
                    order.Status = OrderStatusEnum.COMPLETED;
                    isSalesOrderDone = true;
                }
                else if (order.Status == OrderStatusEnum.CONFIRMED || order.Status == OrderStatusEnum.IN_PLANNING)
                {
                    order.Status = OrderStatusEnum.IN_PRODUCTION;
                }

                salesOrderStatusStr = order.Status.ToString();
                await _unitOfWork.OrderItems.UpdateOrderAsync(order);

                if (order.OrderSpace != null)
                {
                    var totalOrderUnits = order.OrderItems.Sum(oi => oi.OrderedQty);
                    var doneOrderUnits = order.OrderItems.Sum(oi =>
                        oi.OrderItemId == targetOrderItem?.OrderItemId
                            ? Math.Min(oi.OrderedQty, totalCompletedForOrderItem)
                            : Math.Min(oi.OrderedQty, oi.ProductionBatches
                                .Where(b => b.BatchStatus == BatchStatusEnum.DONE &&
                                            (b.BatchType == BatchTypeEnum.MAIN_CARD ||
                                             b.BatchType == BatchTypeEnum.REWORK_SUB_CARD ||
                                             b.BatchType == BatchTypeEnum.REPLENISH_LOT))
                                .Sum(b => b.BatchQty)));
                    order.OrderSpace.OverallProgressPct = order.Status == OrderStatusEnum.COMPLETED
                        ? 100m
                        : (totalOrderUnits > 0 ? Math.Min(100m, Math.Round((decimal)doneOrderUnits * 100m / totalOrderUnits, 2)) : 0m);
                    await _unitOfWork.OrderItems.UpdateOrderSpaceAsync(order.OrderSpace);
                }

                if (isSalesOrderDone && previousOrderStatus != OrderStatusEnum.COMPLETED)
                {
                    await _unitOfWork.Boms.AddAuditLogAsync(new AuditLog
                    {
                        UserId = currentUserId > 0 ? currentUserId : null,
                        ActionType = AuditActionConstants.SalesOrderProductionCompleted,
                        EntityName = "CustomerOrder",
                        EntityId = order.PoNumber,
                        BeforeState = JsonSerializer.Serialize(new { OrderStatus = previousOrderStatus.ToString() }),
                        AfterState = JsonSerializer.Serialize(new { OrderStatus = order.Status.ToString() }),
                        Reason = $"Đơn hàng {order.PoNumber} đã hoàn tất toàn bộ các dòng sản phẩm và sẵn sàng xuất xưởng.",
                        CreatedAt = now
                    });
                }
            }

            await _unitOfWork.SaveChangesAsync(cancellationToken);
            await _unitOfWork.CommitTransactionAsync();

            var resolvedPoNumber = order?.PoNumber ?? batch.OrderItem?.CustomerOrder?.PoNumber ?? string.Empty;
            var resolvedProductSku = targetOrderItem?.Product?.ProductSku ?? batch.OrderItem?.Product?.ProductSku ?? string.Empty;
            var resolvedProductName = targetOrderItem?.Product?.ProductName ?? batch.OrderItem?.Product?.ProductName ?? string.Empty;
            var resolvedSpaceKey = order?.OrderSpace?.SpaceKey;

            if (_notificationHubService != null)
            {
                try
                {
                    await _notificationHubService.NotifyFinishedGoodsReceivedAsync(
                        batch.BatchId,
                        batch.BatchCode,
                        batch.OrderItemId,
                        resolvedPoNumber,
                        resolvedSpaceKey,
                        resolvedProductSku,
                        resolvedProductName,
                        finalCompletedQty,
                        request.WarehouseLocation,
                        isOrderItemDone,
                        isSalesOrderDone,
                        currentUserId > 0 ? currentUserId : null,
                        cancellationToken);

                    if (returnedUnusedMaterials.Count > 0)
                    {
                        var summaryParts = returnedUnusedMaterials.Select(m =>
                            $"{m.MaterialCode} (+{m.ReturnedQty:0.####} {m.UnitOfMeasure})");
                        await _notificationHubService.NotifyUnusedScrapReturnedToWarehouseAsync(
                            batch.OrderItemId,
                            resolvedPoNumber,
                            resolvedSpaceKey,
                            resolvedProductSku,
                            resolvedProductName,
                            string.Join(", ", summaryParts),
                            returnedUnusedMaterials.Count,
                            currentUserId > 0 ? currentUserId : null,
                            cancellationToken);
                    }
                }
                catch
                {
                    // Bỏ qua lỗi phụ khi phát thông báo sau khi đã commit giao dịch CSDL
                }
            }

            var remainingQty = Math.Max(0, orderedQty - totalCompletedForOrderItem);
            var completionPercent = orderedQty > 0
                ? Math.Min(100m, Math.Round((decimal)totalCompletedForOrderItem * 100m / orderedQty, 2))
                : 100m;

            var returnSummarySuffix = returnedUnusedMaterials.Count > 0
                ? $" Đã hoàn trả {returnedUnusedMaterials.Count} loại nguyên liệu hao hụt dư về kho (" +
                  string.Join(", ", returnedUnusedMaterials.Select(m => $"{m.MaterialCode}: +{m.ReturnedQty:0.####} {m.UnitOfMeasure}")) + ")."
                : string.Empty;

            return new FinishedGoodsReceiptResultDto
            {
                BatchId = batch.BatchId,
                BatchCode = batch.BatchCode,
                BatchType = batch.BatchType.ToString(),
                BatchStatus = batch.BatchStatus.ToString(),
                CompletedBatchQty = finalCompletedQty,
                OrderItemId = batch.OrderItemId,
                OrderId = order?.OrderId ?? orderId,
                PoNumber = order?.PoNumber ?? batch.OrderItem?.CustomerOrder?.PoNumber ?? string.Empty,
                ProductCode = targetOrderItem?.Product?.ProductSku ?? batch.OrderItem?.Product?.ProductSku ?? string.Empty,
                ProductName = targetOrderItem?.Product?.ProductName ?? batch.OrderItem?.Product?.ProductName ?? string.Empty,
                OrderedQty = orderedQty,
                TotalCompletedQtyForOrderItem = totalCompletedForOrderItem,
                RemainingQtyForOrderItem = remainingQty,
                OrderItemCompletionPercent = completionPercent,
                OrderItemStatus = orderItemStatusStr,
                SalesOrderStatus = salesOrderStatusStr,
                IsOrderItemFullyCompleted = isOrderItemDone,
                IsSalesOrderFullyCompleted = isSalesOrderDone,
                WarehouseLocation = request.WarehouseLocation,
                HandoverNote = request.HandoverNote,
                CompletedAt = now,
                ReturnedUnusedMaterials = returnedUnusedMaterials,
                Message = (isSalesOrderDone
                    ? $"Đã nhập kho thành phẩm lô '{batch.BatchCode}' ({finalCompletedQty} sản phẩm). Đơn hàng '{order?.PoNumber}' đã hoàn tất!"
                    : $"Đã nhập kho thành phẩm lô '{batch.BatchCode}' ({finalCompletedQty} sản phẩm). Đã hoàn thành {totalCompletedForOrderItem}/{orderedQty} sản phẩm của hạng mục.")
                    + returnSummarySuffix
            };
        }
        catch
        {
            await _unitOfWork.RollbackTransactionAsync();
            throw;
        }
    }

    /// <inheritdoc />
    public async Task<FinishedGoodsInventoryOverviewDto> GetFinishedGoodsInventoryAsync(
        string? search = null,
        CancellationToken cancellationToken = default)
    {
        var allBatches = await _unitOfWork.ProductionBatches.GetAllActiveBatchesAsync(null, cancellationToken);
        var doneBatches = allBatches
            .Where(b => b.BatchStatus == BatchStatusEnum.DONE && b.BatchQty > 0)
            .ToList();

        if (!string.IsNullOrWhiteSpace(search))
        {
            var kw = search.Trim().ToLowerInvariant();
            doneBatches = doneBatches.Where(b =>
            {
                var sku = b.OrderItem?.Product?.ProductSku?.ToLowerInvariant() ?? string.Empty;
                var name = b.OrderItem?.Product?.ProductName?.ToLowerInvariant() ?? string.Empty;
                var po = b.OrderItem?.CustomerOrder?.PoNumber?.ToLowerInvariant() ?? string.Empty;
                var code = b.BatchCode.ToLowerInvariant();
                return sku.Contains(kw) || name.Contains(kw) || po.Contains(kw) || code.Contains(kw);
            }).ToList();
        }

        var batchCodes = doneBatches.Select(b => b.BatchCode).Distinct().ToList();
        var auditLogs = batchCodes.Count == 0
            ? new List<AuditLog>()
            : await _unitOfWork.Boms.GetAuditLogsAsync(
                "ProductionBatch",
                batchCodes,
                AuditActionConstants.FinishedGoodsBatchCompleted,
                cancellationToken);

        var latestAuditByCode = auditLogs
            .GroupBy(a => a.EntityId)
            .ToDictionary(g => g.Key, g => g.OrderByDescending(a => a.CreatedAt).First());

        var entries = new List<FinishedGoodsInventoryEntryDto>();
        foreach (var batch in doneBatches)
        {
            var location = "KHO-TP-A1";
            string? note = null;
            DateTime receivedAt = batch.BatchRoutingSteps
                .OrderByDescending(s => s.StageSequence)
                .FirstOrDefault()?.CompletedAt ?? batch.CreatedAt;

            if (latestAuditByCode.TryGetValue(batch.BatchCode, out var audit))
            {
                receivedAt = audit.CreatedAt;
                note = audit.Reason;
                if (!string.IsNullOrWhiteSpace(audit.AfterState))
                {
                    try
                    {
                        using var doc = JsonDocument.Parse(audit.AfterState);
                        if (doc.RootElement.TryGetProperty("WarehouseLocation", out var locProp) &&
                            locProp.ValueKind == JsonValueKind.String &&
                            !string.IsNullOrWhiteSpace(locProp.GetString()))
                        {
                            location = locProp.GetString()!;
                        }
                        if (doc.RootElement.TryGetProperty("HandoverNote", out var noteProp) &&
                            noteProp.ValueKind == JsonValueKind.String &&
                            !string.IsNullOrWhiteSpace(noteProp.GetString()))
                        {
                            note = noteProp.GetString();
                        }
                    }
                    catch
                    {
                        // Bỏ qua nếu JSON cũ không đúng định dạng chuẩn
                    }
                }
            }

            var customerOrder = batch.OrderItem?.CustomerOrder;
            entries.Add(new FinishedGoodsInventoryEntryDto
            {
                BatchId = batch.BatchId,
                BatchCode = batch.BatchCode,
                OrderId = batch.OrderItem?.OrderId ?? customerOrder?.OrderId ?? 0,
                PoNumber = customerOrder?.PoNumber ?? string.Empty,
                CustomerName = customerOrder?.Customer?.CompanyName ?? string.Empty,
                OrderStatus = customerOrder?.Status.ToString() ?? string.Empty,
                ProductCode = batch.OrderItem?.Product?.ProductSku ?? string.Empty,
                ProductName = batch.OrderItem?.Product?.ProductName ?? string.Empty,
                Quantity = batch.BatchQty,
                WarehouseLocation = location,
                HandoverNote = note,
                ReceivedAt = receivedAt,
                EtdDate = customerOrder?.EtdDate ?? DateTime.MinValue
            });
        }

        var orderedEntries = entries
            .OrderByDescending(e => e.ReceivedAt)
            .ThenBy(e => e.BatchCode)
            .ToList();

        var skuSummaries = orderedEntries
            .GroupBy(e => new { e.ProductCode, e.ProductName })
            .Select(g => new FinishedGoodsSkuSummaryDto
            {
                ProductCode = g.Key.ProductCode,
                ProductName = g.Key.ProductName,
                TotalQty = g.Sum(x => x.Quantity),
                BatchCount = g.Count(),
                LatestReceivedAt = g.Max(x => x.ReceivedAt),
                WarehouseLocations = g.Select(x => x.WarehouseLocation)
                    .Where(l => !string.IsNullOrWhiteSpace(l))
                    .Distinct()
                    .ToList()
            })
            .OrderByDescending(s => s.LatestReceivedAt)
            .ToList();

        return new FinishedGoodsInventoryOverviewDto
        {
            TotalFinishedQty = orderedEntries.Sum(e => e.Quantity),
            TotalSkuCount = skuSummaries.Count,
            TotalCompletedBatchesCount = orderedEntries.Count,
            SkuSummaries = skuSummaries,
            Receipts = orderedEntries
        };
    }
}
