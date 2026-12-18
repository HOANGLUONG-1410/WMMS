using Microsoft.EntityFrameworkCore;
using WMMS.Application.Common.Models;
using WMMS.Application.DTOs.Warehouse;
using WMMS.Application.Interfaces.External;
using WMMS.Application.Interfaces.Services;
using WMMS.Domain.Constants;
using WMMS.Domain.Entities.CatalogBom;
using WMMS.Domain.Entities.InventoryPr;
using WMMS.Domain.Entities.WarehousePo;
using WMMS.Domain.Enums;
using WMMS.Domain.Exceptions;
using WMMS.Infrastructure.Persistence;
using WMMS.Infrastructure.Services.MasterData;

namespace WMMS.Infrastructure.Services.Warehouse;

/// <summary>
/// [Dev-Iter 2] Dịch vụ Nhập kho theo đơn mua hàng PO (GRN) &amp; Phân bổ tự động vật tư mới về vào Staging kho (SC-17, UC-56, UC-57, BR-005, BR-WHS-01, GBR-05).
/// <para>
/// - Chức năng &amp; Luồng xử lý nguyên tử (Atomic Transaction + Optimistic Concurrency Retry 3 lần trên <c>RowVersion</c>):
///   1. Đối chiếu đơn <see cref="PurchaseOrder"/> (chỉ nhận khi <c>ISSUED</c> hoặc <c>PARTIALLY_RECEIVED</c>) và kiểm tra ngưỡng giao vượt tối đa 110% (<c>OverDeliveryTolerance</c> - UC056.E1).
///   2. Khởi tạo phiếu <see cref="GoodsReceipt"/> (<c>goods_receipt_notes</c>) trạng thái <c>COMMITTED</c>.
///   3. Cộng tồn vật lý <c>PhysicalQty</c> trong <c>inventory_stocks</c>, ghi bút toán <c>IN_RECEIPT</c> vào sổ kho <c>inventory_transactions</c> (móc nối SC-12, SC-13) và cập nhật trạng thái PO (<c>PARTIALLY_RECEIVED</c> / <c>FULFILLED</c>).
///   4. Kích hoạt thuật toán Auto-Allocation: Truy vấn các dòng <see cref="MaterialAllocation"/> đang thiếu vật tư (<c>ShortageQty &gt; 0</c> / BOM <c>WAITING_FOR_MATERIALS</c>), sắp xếp ưu tiên theo hạn giao hàng <c>CustomerOrder.EtdDate ASC</c> (FIFO by ETD), tự động bù vào <c>ReservedQty</c> và tăng <c>AllocatedQty</c>.
///   5. Nếu toàn bộ vật tư trong BOM của đơn hàng đã đủ 100%, tự động chuyển BOM sang <c>READY_FOR_PRODUCTION</c>, mở khóa điều kiện phát hành Lệnh sản xuất (SC-19), ghi <c>audit_logs</c> và bắn thông báo SignalR qua <see cref="INotificationHubService"/>.
/// </para>
/// </summary>
public class GoodsReceiptService : IGoodsReceiptService
{
    /// <summary>Ngưỡng cho phép giao vượt đơn PO (UC056.E1: &gt; 110% phải được Purchasing xác nhận).</summary>
    public const decimal OverDeliveryTolerance = 1.10m;

    private const int MaxConcurrencyRetries = 3;

    private readonly WmmsDbContext _context;
    private readonly INotificationHubService? _notificationHubService;

    public GoodsReceiptService(
        WmmsDbContext context,
        INotificationHubService? notificationHubService = null)
    {
        _context = context;
        _notificationHubService = notificationHubService;
    }

    /// <inheritdoc />
    public async Task<GoodsReceiptResultDto> CommitGoodsReceiptAsync(
        CommitGoodsReceiptRequestDto request,
        long warehouseKeeperId,
        string? ipAddress,
        CancellationToken cancellationToken = default)
    {
        ValidateRequest(request);

        for (var attempt = 1; ; attempt++)
        {
            await using var tx = await _context.Database.BeginTransactionAsync(cancellationToken);
            try
            {
                var result = await ExecuteCommitAsync(request, warehouseKeeperId, ipAddress, cancellationToken);
                await tx.CommitAsync(cancellationToken);

                if (_notificationHubService != null)
                {
                    try
                    {
                        await _notificationHubService.NotifyGoodsReceiptCommittedAsync(
                            result.GrnCode,
                            result.PoCode,
                            result.AllocatedOrderCount,
                            result.ReadyOrderPoNumbers,
                            cancellationToken);
                    }
                    catch
                    {
                        // SignalR notification errors should not abort a successfully committed database transaction
                    }
                }

                return result;
            }
            catch (DbUpdateConcurrencyException) when (attempt < MaxConcurrencyRetries)
            {
                await tx.RollbackAsync(cancellationToken);
                _context.ChangeTracker.Clear();
            }
            catch (DbUpdateConcurrencyException)
            {
                await tx.RollbackAsync(cancellationToken);
                _context.ChangeTracker.Clear();
                throw AppException.Conflict("Tồn kho đang được cập nhật đồng thời bởi người dùng khác. Vui lòng thử lại.");
            }
            catch
            {
                await tx.RollbackAsync(cancellationToken);
                _context.ChangeTracker.Clear();
                throw;
            }
        }
    }

    private async Task<GoodsReceiptResultDto> ExecuteCommitAsync(
        CommitGoodsReceiptRequestDto request,
        long warehouseKeeperId,
        string? ipAddress,
        CancellationToken ct)
    {
        var now = DateTime.UtcNow;

        // 1. Đối chiếu với đơn PO
        var po = await _context.PurchaseOrders
            .Include(p => p.Details).ThenInclude(d => d.Material)
            .FirstOrDefaultAsync(p => p.PoId == request.PoId, ct)
            ?? throw AppException.NotFound("Không tìm thấy đơn mua hàng đã chọn.");

        if (po.PoStatus != PoStatusEnum.ISSUED && po.PoStatus != PoStatusEnum.PARTIALLY_RECEIVED)
        {
            throw AppException.Conflict(
                $"Đơn mua hàng '{po.PoCode}' hiện đã hoàn tất hoặc đã hủy nên không thể tiếp tục nhập kho.");
        }

        var lines = request.Lines
            .Where(l => l.ReceivedQty > 0)
            .GroupBy(l => l.MaterialId)
            .Select(g => (MaterialId: g.Key, Qty: g.Sum(x => x.ReceivedQty)))
            .ToList();

        var lineResults = new List<GoodsReceiptLineResultDto>();
        foreach (var (materialId, qty) in lines)
        {
            var detail = po.Details.FirstOrDefault(d => d.MaterialId == materialId)
                ?? throw new AppException($"Nguyên vật tư được chọn không thuộc đơn mua hàng '{po.PoCode}'.", 400, MessageCodes.Msg13ValidationError);

            if (detail.Material != null &&
                WMMS.Application.Common.Helpers.UomConversionHelper.IsDiscreteUnit(detail.Material.UnitOfMeasure) &&
                (qty < 1m || qty != Math.Truncate(qty)))
            {
                throw new AppException(
                    $"Vật tư '{detail.Material.MaterialName}' ({detail.Material.UnitOfMeasure}) bắt buộc nhập số lượng nguyên (1, 2, 3...), không được nhập số thập phân ({qty:0.####}).",
                    400,
                    MessageCodes.Msg13ValidationError);
            }

            var total = detail.ReceivedQty + qty;
            if (total > detail.OrderedQty * OverDeliveryTolerance)
            {
                throw new AppException(
                    $"Số lượng thực nhận vượt quá dung sai cho phép của đơn mua hàng " +
                    $"(vật tư {detail.Material?.MaterialCode}: đặt {detail.OrderedQty}, đã nhận {detail.ReceivedQty}, nhập lần này {qty}). Vui lòng xác nhận lại với bộ phận Thu mua.",
                    400,
                    MessageCodes.Msg13ValidationError);
            }
        }

        // 2. Tạo phiếu GRN
        var grn = new GoodsReceipt
        {
            GrnCode = $"GRN-{now:yyyyMMdd}-{Guid.NewGuid().ToString("N")[..6].ToUpperInvariant()}",
            PoId = po.PoId,
            WarehouseKeeperId = warehouseKeeperId,
            CommittedAt = now,
            Status = GrnStatusEnum.COMMITTED
        };
        _context.GoodsReceipts.Add(grn);

        // 3. Cộng tồn vật lý + ghi sổ kho INBOUND + cập nhật ReceivedQty của PO
        var stocks = new Dictionary<long, MaterialStock>();
        foreach (var (materialId, qty) in lines)
        {
            var detail = po.Details.First(d => d.MaterialId == materialId);
            var previous = detail.ReceivedQty;
            detail.ReceivedQty += qty;

            var stock = await _context.MaterialStocks.FirstOrDefaultAsync(s => s.MaterialId == materialId, ct);
            if (stock == null)
            {
                stock = new MaterialStock { MaterialId = materialId, UpdatedAt = now };
                _context.MaterialStocks.Add(stock);
            }
            stock.PhysicalQty += qty;
            stock.AvailableQty = Math.Max(0m, stock.PhysicalQty - stock.AllocatedQty);
            stock.UpdatedAt = now;
            stocks[materialId] = stock;

            _context.InventoryTransactions.Add(new InventoryTransaction
            {
                MaterialId = materialId,
                TxType = InventoryTransactionTypeEnum.IN_RECEIPT,
                Quantity = qty,
                ReferenceCode = grn.GrnCode,
                CreatedAt = now
            });

            lineResults.Add(new GoodsReceiptLineResultDto
            {
                MaterialId = materialId,
                MaterialCode = detail.Material.MaterialCode,
                MaterialName = detail.Material.MaterialName,
                UnitOfMeasure = detail.Material.UnitOfMeasure,
                OrderedQty = detail.OrderedQty,
                PreviouslyReceivedQty = previous,
                ReceivedQty = qty,
                TotalReceivedQty = detail.ReceivedQty,
                RemainingQty = Math.Max(0m, detail.OrderedQty - detail.ReceivedQty)
            });
        }

        var beforePoStatus = po.PoStatus;
        po.PoStatus = po.Details.All(d => d.ReceivedQty >= d.OrderedQty)
            ? PoStatusEnum.FULFILLED
            : PoStatusEnum.PARTIALLY_RECEIVED;
        po.UpdatedAt = now;

        await _context.SaveChangesAsync(ct);

        // 4. Auto-Allocation ưu tiên đơn hàng nguồn của PO/PR trước, sau đó mới chia tiếp theo ETD tăng dần (BR-005, BR-WHS-01)
        var prioritizedItemsByMaterial = await LoadSourceOrderItemIdsByMaterialAsync(po.PrId, ct);
        var allocationResults = new List<AutoAllocationResultDto>();
        foreach (var (materialId, _) in lines)
        {
            var stock = stocks[materialId];
            var material = po.Details.First(d => d.MaterialId == materialId).Material;
            prioritizedItemsByMaterial.TryGetValue(materialId, out var prioritizedOrderItemIds);
            var allocatedForMaterial = await AllocateWaitingDemandAsync(stock, material, prioritizedOrderItemIds, now, ct);
            if (allocatedForMaterial.Count > 0)
            {
                allocationResults.AddRange(allocatedForMaterial);
            }
            // Flush ngay sau mỗi vật tư để vòng lặp vật tư tiếp theo nhìn thấy mọi MaterialAllocation vừa khởi tạo
            await _context.SaveChangesAsync(ct);
        }

        var readyPoNumbers = new List<string>();
        if (allocationResults.Count > 0)
        {
            grn.Status = GrnStatusEnum.AUTO_ALLOCATED;
            await _context.SaveChangesAsync(ct);
            readyPoNumbers = await PromoteReadyOrdersAsync(
                allocationResults.Select(a => a.OrderItemId).Distinct().ToList(), ct);
        }

        foreach (var lr in lineResults)
        {
            var s = stocks[lr.MaterialId];
            lr.PhysicalQtyAfter = s.PhysicalQty;
            lr.AllocatedQtyAfter = s.AllocatedQty;
            lr.AvailableQtyAfter = s.AvailableQty;
        }

        // 5. Audit trail (GBR-05)
        MasterDataAudit.Add(_context, warehouseKeeperId, AuditActionConstants.CommitGrn, "GoodsReceipt",
            grn.GrnId.ToString(),
            new { PoStatus = beforePoStatus.ToString() },
            new
            {
                grn.GrnCode,
                PoCode = po.PoCode,
                PoStatus = po.PoStatus.ToString(),
                GrnStatus = grn.Status.ToString(),
                Lines = lineResults.Select(l => new { l.MaterialCode, l.ReceivedQty }),
                AllocatedOrders = allocationResults.Count,
                Note = request.Note
            },
            ipAddress,
            request.Note);
        await _context.SaveChangesAsync(ct);

        return new GoodsReceiptResultDto
        {
            GrnId = grn.GrnId,
            GrnCode = grn.GrnCode,
            PoId = po.PoId,
            PoCode = po.PoCode,
            PoStatus = po.PoStatus.ToString(),
            GrnStatus = grn.Status.ToString(),
            CommittedAt = grn.CommittedAt,
            Lines = lineResults,
            Allocations = allocationResults,
            AllocatedOrderCount = allocationResults.Select(a => a.OrderItemId).Distinct().Count(),
            ReadyOrderPoNumbers = readyPoNumbers
        };
    }

    /// <summary>
    /// Trích xuất danh sách <c>OrderItemId</c> nguồn gắn trong <c>SourceOrderIdsJson</c> của phiếu PR tạo nên PO đang nhập kho
    /// nhằm đảm bảo vật tư vừa mua về ưu tiên phân bổ cho đúng đơn hàng nguồn trước khi chia cho các đơn chờ khác (SC-17, BR-WHS-01).
    /// </summary>
    private async Task<Dictionary<long, HashSet<long>>> LoadSourceOrderItemIdsByMaterialAsync(long prId, CancellationToken ct)
    {
        var map = new Dictionary<long, HashSet<long>>();
        if (prId <= 0) return map;

        var prItems = await _context.PurchaseRequestItems
            .AsNoTracking()
            .Where(i => i.PrId == prId && i.SourceOrderIdsJson != null)
            .Select(i => new { i.MaterialId, i.SourceOrderIdsJson })
            .ToListAsync(ct);

        foreach (var item in prItems)
        {
            if (string.IsNullOrWhiteSpace(item.SourceOrderIdsJson)) continue;
            try
            {
                using var doc = global::System.Text.Json.JsonDocument.Parse(item.SourceOrderIdsJson);
                if (doc.RootElement.ValueKind != global::System.Text.Json.JsonValueKind.Array) continue;

                foreach (var el in doc.RootElement.EnumerateArray())
                {
                    long orderItemId = 0;
                    if (el.TryGetProperty("OrderItemId", out var p1) && p1.TryGetInt64(out var id1)) orderItemId = id1;
                    else if (el.TryGetProperty("orderItemId", out var p2) && p2.TryGetInt64(out var id2)) orderItemId = id2;

                    if (orderItemId > 0)
                    {
                        if (!map.TryGetValue(item.MaterialId, out var set))
                        {
                            set = new HashSet<long>();
                            map[item.MaterialId] = set;
                        }
                        set.Add(orderItemId);
                    }
                }
            }
            catch
            {
                // Bỏ qua chuỗi JSON không đúng chuẩn mảng nguồn
            }
        }

        return map;
    }

    /// <summary>
    /// Gom nhu cầu đang chờ vật tư (MaterialAllocation còn thiếu + dòng BOM WAITING_FOR_MATERIALS chưa có allocation),
    /// ưu tiên các dòng đơn hàng nguồn thuộc PR/PO đang nhập trước, sau đó sắp xếp ETD ASC rồi CreatedAt ASC để phân bổ tồn khả dụng mới về.
    /// </summary>
    private async Task<List<AutoAllocationResultDto>> AllocateWaitingDemandAsync(
        MaterialStock stock,
        Material material,
        HashSet<long>? prioritizedOrderItemIds,
        DateTime now,
        CancellationToken ct)
    {
        var materialId = material.MaterialId;

        var waiting = await _context.MaterialAllocations
            .Include(a => a.OrderItem).ThenInclude(oi => oi.CustomerOrder).ThenInclude(co => co.OrderSpace)
            .Where(a => a.MaterialId == materialId
                        && a.AllocationStatus == AllocationStatusEnum.RESERVED
                        && a.RequiredQty > (a.ReservedQty + a.IssuedQty)
                        && a.OrderItem.CustomerOrder.Status != OrderStatusEnum.CANCELLED)
            .ToListAsync(ct);

        var coveredItemIds = (await _context.MaterialAllocations
                .Where(a => a.MaterialId == materialId && a.AllocationStatus != AllocationStatusEnum.RELEASED)
                .Select(a => a.OrderItemId)
                .ToListAsync(ct))
            .ToHashSet();

        var bomDemand = await _context.BomDetails
            .Include(bd => bd.BomHeader).ThenInclude(bh => bh.OrderItem)
                .ThenInclude(oi => oi.CustomerOrder).ThenInclude(co => co.OrderSpace)
            .Where(bd => bd.MaterialId == materialId
                         && (bd.BomHeader.BomStatus == BomStatusEnum.WAITING_FOR_MATERIALS
                             || bd.BomHeader.OrderItem.Status == OrderItemStatusEnum.WAITING_MAT)
                         && bd.BomHeader.OrderItem.CustomerOrder.Status != OrderStatusEnum.CANCELLED)
            .ToListAsync(ct);

        var groupedBomDemand = bomDemand
            .Where(bd => !coveredItemIds.Contains(bd.BomHeader.OrderItemId))
            .GroupBy(bd => bd.BomHeader.OrderItemId)
            .Select(g => new
            {
                OrderItemId = g.Key,
                BomId = g.First().BomId,
                OrderItem = g.First().BomHeader.OrderItem,
                TotalGrossDemand = Math.Round(g.Sum(x => x.GrossTotalDemand), 4)
            })
            .ToList();

        foreach (var group in groupedBomDemand)
        {
            coveredItemIds.Add(group.OrderItemId);

            var created = new MaterialAllocation
            {
                OrderItemId = group.OrderItemId,
                OrderItem = group.OrderItem,
                MaterialId = materialId,
                RequiredQty = group.TotalGrossDemand,
                ReservedQty = 0m,
                AllocationStatus = AllocationStatusEnum.RESERVED,
                AllocatedAt = now
            };
            _context.MaterialAllocations.Add(created);
            waiting.Add(created);

            // Đồng bộ khởi tạo khung MaterialAllocation (ReservedQty = 0) cho các vật tư khác trong cùng BOM của OrderItem này
            // Tuyệt đối không chiếm trước tồn kho của vật tư khác ở đây để không phá vỡ thứ tự ưu tiên ETD (BR-WHS-01)
            var otherBomDetails = await _context.BomDetails
                .Where(other => other.BomId == group.BomId && other.MaterialId != materialId)
                .ToListAsync(ct);

            foreach (var otherGroup in otherBomDetails.GroupBy(o => o.MaterialId))
            {
                var otherMaterialId = otherGroup.Key;
                var existingOtherAlloc = _context.MaterialAllocations.Local
                    .FirstOrDefault(a => a.OrderItemId == group.OrderItemId && a.MaterialId == otherMaterialId && a.AllocationStatus != AllocationStatusEnum.RELEASED)
                    ?? await _context.MaterialAllocations
                        .FirstOrDefaultAsync(a => a.OrderItemId == group.OrderItemId && a.MaterialId == otherMaterialId && a.AllocationStatus != AllocationStatusEnum.RELEASED, ct);

                if (existingOtherAlloc == null)
                {
                    var otherCreated = new MaterialAllocation
                    {
                        OrderItemId = group.OrderItemId,
                        OrderItem = group.OrderItem,
                        MaterialId = otherMaterialId,
                        RequiredQty = Math.Round(otherGroup.Sum(x => x.GrossTotalDemand), 4),
                        ReservedQty = 0m,
                        AllocationStatus = AllocationStatusEnum.RESERVED,
                        AllocatedAt = now
                    };
                    _context.MaterialAllocations.Add(otherCreated);
                }
            }
        }

        var ordered = waiting
            .OrderBy(a => prioritizedOrderItemIds != null && prioritizedOrderItemIds.Contains(a.OrderItemId) ? 0 : 1)
            .ThenBy(a => a.OrderItem.CustomerOrder.EtdDate)
            .ThenBy(a => a.OrderItem.CustomerOrder.CreatedAt)
            .ThenBy(a => a.OrderItem.OrderItemId)
            .ToList();

        var results = new List<AutoAllocationResultDto>();
        var available = stock.AvailableQty;
        foreach (var alloc in ordered)
        {
            if (available <= 0m) break;

            var shortage = alloc.RequiredQty - (alloc.ReservedQty + alloc.IssuedQty);
            var give = Math.Min(available, shortage);
            if (give <= 0m) continue;

            alloc.ReservedQty += give;
            alloc.AllocationStatus = AllocationStatusEnum.RESERVED;
            alloc.AllocatedAt = now;
            available -= give;
            stock.AllocatedQty += give;

            var co = alloc.OrderItem.CustomerOrder;
            results.Add(new AutoAllocationResultDto
            {
                AllocationId = alloc.AllocationId,
                OrderId = co.OrderId,
                PoNumber = co.PoNumber,
                SpaceKey = co.OrderSpace?.SpaceKey ?? string.Empty,
                EtdDate = co.EtdDate,
                OrderItemId = alloc.OrderItemId,
                MaterialId = materialId,
                MaterialCode = material.MaterialCode,
                AllocatedNowQty = give,
                RequiredQty = alloc.RequiredQty,
                ReservedQty = alloc.ReservedQty,
                ShortageQty = Math.Max(0m, alloc.RequiredQty - (alloc.ReservedQty + alloc.IssuedQty))
            });
        }

        if (results.Count > 0)
        {
            stock.AvailableQty = Math.Max(0m, stock.PhysicalQty - stock.AllocatedQty);
            stock.UpdatedAt = now;
        }

        return results;
    }

    /// <summary>Đơn hàng đủ 100% vật tư theo BOM → BOM = READY_FOR_PRODUCTION, OrderItem = READY_PROD.</summary>
    private async Task<List<string>> PromoteReadyOrdersAsync(List<long> orderItemIds, CancellationToken ct)
    {
        var ready = new List<string>();

        var boms = await _context.BomHeaders
            .Include(b => b.BomDetails)
            .Include(b => b.OrderItem).ThenInclude(oi => oi.CustomerOrder)
            .Where(b => orderItemIds.Contains(b.OrderItemId) 
                        && (b.BomStatus == BomStatusEnum.WAITING_FOR_MATERIALS || b.OrderItem.Status == OrderItemStatusEnum.WAITING_MAT))
            .ToListAsync(ct);

        foreach (var bom in boms)
        {
            var allocations = await _context.MaterialAllocations
                .Where(a => a.OrderItemId == bom.OrderItemId && a.AllocationStatus != AllocationStatusEnum.RELEASED)
                .ToListAsync(ct);

            var groupedBomLines = bom.BomDetails
                .GroupBy(bd => bd.MaterialId)
                .Select(g => new
                {
                    MaterialId = g.Key,
                    TotalGrossDemand = Math.Round(g.Sum(x => x.GrossTotalDemand), 4)
                })
                .ToList();

            var fullyCovered = groupedBomLines.Count > 0 && groupedBomLines.All(line =>
            {
                var alloc = allocations.FirstOrDefault(a => a.MaterialId == line.MaterialId);
                if (alloc == null) return false;
                var effectiveRequired = Math.Max(line.TotalGrossDemand, alloc.RequiredQty);
                return (alloc.ReservedQty + alloc.IssuedQty) >= effectiveRequired;
            });

            if (!fullyCovered) continue;

            bom.BomStatus = BomStatusEnum.READY_FOR_PRODUCTION;
            bom.UpdatedAt = DateTime.UtcNow;
            if (bom.OrderItem.Status != OrderItemStatusEnum.IN_PROD && bom.OrderItem.Status != OrderItemStatusEnum.DONE)
            {
                bom.OrderItem.Status = OrderItemStatusEnum.READY_PROD;
            }
            ready.Add(bom.OrderItem.CustomerOrder.PoNumber);
        }

        if (ready.Count > 0)
        {
            await _context.SaveChangesAsync(ct);
        }
        return ready.Distinct().ToList();
    }

    /// <inheritdoc />
    public async Task<IReadOnlyList<OpenPurchaseOrderDto>> GetOpenPurchaseOrdersAsync(
        string? search, CancellationToken cancellationToken = default)
    {
        var query = _context.PurchaseOrders
            .AsNoTracking()
            .Include(p => p.Supplier)
            .Include(p => p.Details).ThenInclude(d => d.Material)
            .Where(p => p.PoStatus == PoStatusEnum.ISSUED || p.PoStatus == PoStatusEnum.PARTIALLY_RECEIVED);

        if (!string.IsNullOrWhiteSpace(search))
        {
            var kw = search.Trim().ToLower();
            query = query.Where(p => p.PoCode.ToLower().Contains(kw) || p.Supplier.SupplierName.ToLower().Contains(kw));
        }

        var pos = await query.OrderBy(p => p.ExpectedArrivalDate).ToListAsync(cancellationToken);

        return pos.Select(p => new OpenPurchaseOrderDto
        {
            PoId = p.PoId,
            PoCode = p.PoCode,
            SupplierName = p.Supplier.SupplierName,
            PoStatus = p.PoStatus.ToString(),
            IssueDate = p.IssueDate,
            EarliestDeliveryDate = p.Details
                .Where(d => d.ExpectedDeliveryDate.HasValue)
                .Select(d => (DateTime?)d.ExpectedDeliveryDate!.Value.Date)
                .Min() ?? p.ExpectedArrivalDate.Date,
            ExpectedArrivalDate = p.ExpectedArrivalDate,
            Lines = p.Details.Select(d => new OpenPurchaseOrderLineDto
            {
                MaterialId = d.MaterialId,
                MaterialCode = d.Material.MaterialCode,
                MaterialName = d.Material.MaterialName,
                UnitOfMeasure = d.Material.UnitOfMeasure,
                OrderedQty = d.OrderedQty,
                ReceivedQty = d.ReceivedQty,
                RemainingQty = Math.Max(0m, d.OrderedQty - d.ReceivedQty)
            }).ToList()
        }).ToList();
    }

    /// <inheritdoc />
    public async Task<PagedResult<GoodsReceiptHistoryDto>> GetGoodsReceiptHistoryAsync(
        GoodsReceiptHistoryFilterDto filter, CancellationToken cancellationToken = default)
    {
        var page = Math.Max(1, filter.Page);
        var pageSize = Math.Clamp(filter.PageSize, 1, 100);

        var query = _context.GoodsReceipts
            .AsNoTracking()
            .Include(g => g.PurchaseOrder).ThenInclude(p => p.Supplier)
            .Include(g => g.WarehouseKeeper)
            .AsQueryable();

        if (filter.PoId.HasValue && filter.PoId.Value > 0)
        {
            query = query.Where(g => g.PoId == filter.PoId.Value);
        }

        if (!string.IsNullOrWhiteSpace(filter.Search))
        {
            var kw = filter.Search.Trim().ToLower();
            query = query.Where(g =>
                g.GrnCode.ToLower().Contains(kw) ||
                g.PurchaseOrder.PoCode.ToLower().Contains(kw) ||
                g.PurchaseOrder.Supplier.SupplierName.ToLower().Contains(kw));
        }

        if (filter.FromDate.HasValue)
        {
            var from = filter.FromDate.Value.Date;
            query = query.Where(g => g.CommittedAt >= from);
        }

        if (filter.ToDate.HasValue)
        {
            var toEnd = filter.ToDate.Value.Date.AddDays(1).AddTicks(-1);
            query = query.Where(g => g.CommittedAt <= toEnd);
        }

        var totalCount = await query.CountAsync(cancellationToken);

        var receipts = await query
            .OrderByDescending(g => g.CommittedAt)
            .ThenByDescending(g => g.GrnId)
            .Skip((page - 1) * pageSize)
            .Take(pageSize)
            .ToListAsync(cancellationToken);

        var grnCodes = receipts.Select(r => r.GrnCode).Distinct().ToList();
        var txByGrn = grnCodes.Count == 0
            ? new Dictionary<string, List<GoodsReceiptHistoryLineDto>>()
            : (await _context.InventoryTransactions
                .AsNoTracking()
                .Include(t => t.Material)
                .Where(t => t.TxType == InventoryTransactionTypeEnum.IN_RECEIPT
                    && t.ReferenceCode != null
                    && grnCodes.Contains(t.ReferenceCode))
                .OrderBy(t => t.TransactionId)
                .ToListAsync(cancellationToken))
                .GroupBy(t => t.ReferenceCode!)
                .ToDictionary(
                    g => g.Key,
                    g => g.Select(t => new GoodsReceiptHistoryLineDto
                    {
                        MaterialId = t.MaterialId,
                        MaterialCode = t.Material.MaterialCode,
                        MaterialName = t.Material.MaterialName,
                        UnitOfMeasure = t.Material.UnitOfMeasure,
                        ReceivedQty = t.Quantity
                    }).ToList());

        var items = receipts.Select(r =>
        {
            var lines = txByGrn.GetValueOrDefault(r.GrnCode) ?? new List<GoodsReceiptHistoryLineDto>();
            return new GoodsReceiptHistoryDto
            {
                GrnId = r.GrnId,
                GrnCode = r.GrnCode,
                PoId = r.PoId,
                PoCode = r.PurchaseOrder.PoCode,
                SupplierName = r.PurchaseOrder.Supplier.SupplierName,
                PoStatus = r.PurchaseOrder.PoStatus.ToString(),
                WarehouseKeeperId = r.WarehouseKeeperId,
                WarehouseKeeperName = r.WarehouseKeeper.FullName,
                CommittedAt = r.CommittedAt,
                TotalReceivedQty = lines.Sum(l => l.ReceivedQty),
                Lines = lines
            };
        }).ToList();

        return new PagedResult<GoodsReceiptHistoryDto>
        {
            Items = items,
            TotalCount = totalCount,
            PageNumber = page,
            PageSize = pageSize
        };
    }

    /// <inheritdoc />
    public async Task<PagedResult<WarehouseDailyHistoryGroupDto>> GetWarehouseDailyHistoryAsync(
        WarehouseHistoryFilterDto filter, CancellationToken cancellationToken = default)
    {
        var page = Math.Max(1, filter.Page);
        var pageSize = Math.Clamp(filter.PageSize, 1, 100);

        var query = _context.InventoryTransactions
            .AsNoTracking()
            .Include(t => t.Material)
            .Where(t => t.TxType == InventoryTransactionTypeEnum.IN_RECEIPT
                     || t.TxType == InventoryTransactionTypeEnum.OUT_ISSUE
                     || t.TxType == InventoryTransactionTypeEnum.IN_RETURN);

        if (!string.IsNullOrWhiteSpace(filter.TxType)
            && Enum.TryParse<InventoryTransactionTypeEnum>(filter.TxType.Trim(), true, out var parsedType)
            && (parsedType == InventoryTransactionTypeEnum.IN_RECEIPT
                || parsedType == InventoryTransactionTypeEnum.OUT_ISSUE
                || parsedType == InventoryTransactionTypeEnum.IN_RETURN))
        {
            query = query.Where(t => t.TxType == parsedType);
        }

        if (!string.IsNullOrWhiteSpace(filter.Search))
        {
            var kw = filter.Search.Trim().ToLower();
            query = query.Where(t =>
                (t.ReferenceCode != null && t.ReferenceCode.ToLower().Contains(kw)) ||
                t.Material.MaterialCode.ToLower().Contains(kw) ||
                t.Material.MaterialName.ToLower().Contains(kw));
        }

        if (filter.FromDate.HasValue)
        {
            var from = filter.FromDate.Value.Date;
            query = query.Where(t => t.CreatedAt >= from);
        }

        if (filter.ToDate.HasValue)
        {
            var toEnd = filter.ToDate.Value.Date.AddDays(1).AddTicks(-1);
            query = query.Where(t => t.CreatedAt <= toEnd);
        }

        var distinctDatesQuery = query
            .Select(t => t.CreatedAt.Date)
            .Distinct();

        var totalDates = await distinctDatesQuery.CountAsync(cancellationToken);
        var pagedDates = await distinctDatesQuery
            .OrderByDescending(d => d)
            .Skip((page - 1) * pageSize)
            .Take(pageSize)
            .ToListAsync(cancellationToken);

        if (pagedDates.Count == 0)
        {
            return new PagedResult<WarehouseDailyHistoryGroupDto>
            {
                Items = new List<WarehouseDailyHistoryGroupDto>(),
                TotalCount = totalDates,
                PageNumber = page,
                PageSize = pageSize
            };
        }

        var minDate = pagedDates.Min();
        var maxDateEnd = pagedDates.Max().AddDays(1).AddTicks(-1);

        var txs = await query
            .Where(t => t.CreatedAt >= minDate && t.CreatedAt <= maxDateEnd)
            .OrderByDescending(t => t.CreatedAt)
            .ThenByDescending(t => t.TransactionId)
            .ToListAsync(cancellationToken);

        var grnCodes = txs
            .Where(t => t.TxType == InventoryTransactionTypeEnum.IN_RECEIPT && !string.IsNullOrWhiteSpace(t.ReferenceCode))
            .Select(t => t.ReferenceCode!)
            .Distinct()
            .ToList();

        var grnMetaByCode = grnCodes.Count == 0
            ? new Dictionary<string, (string PoCode, string ActorName)>()
            : (await _context.GoodsReceipts
                .AsNoTracking()
                .Include(g => g.PurchaseOrder)
                .Include(g => g.WarehouseKeeper)
                .Where(g => grnCodes.Contains(g.GrnCode))
                .ToListAsync(cancellationToken))
                .ToDictionary(g => g.GrnCode, g => (PoCode: g.PurchaseOrder.PoCode, ActorName: g.WarehouseKeeper.FullName));

        var dateSet = pagedDates.ToHashSet();
        var groups = txs
            .Where(t => dateSet.Contains(t.CreatedAt.Date))
            .GroupBy(t => t.CreatedAt.Date)
            .OrderByDescending(g => g.Key)
            .Select(g =>
            {
                var entries = g.Select(t =>
                {
                    var isReceipt = t.TxType == InventoryTransactionTypeEnum.IN_RECEIPT;
                    var isReturn = t.TxType == InventoryTransactionTypeEnum.IN_RETURN;
                    string? poCode = null;
                    string? actorName = null;
                    if (isReceipt && t.ReferenceCode != null && grnMetaByCode.TryGetValue(t.ReferenceCode, out var meta))
                    {
                        poCode = meta.PoCode;
                        actorName = meta.ActorName;
                    }

                    return new WarehouseHistoryEntryDto
                    {
                        TransactionId = t.TransactionId,
                        CreatedAt = t.CreatedAt,
                        TxType = t.TxType.ToString(),
                        TxTypeLabel = isReturn
                            ? "Trả nguyên liệu"
                            : isReceipt
                                ? "Nhập vật liệu (GRN)"
                                : "Xuất vật liệu sản xuất",
                        ReferenceCode = t.ReferenceCode ?? string.Empty,
                        PoCode = poCode,
                        MaterialId = t.MaterialId,
                        MaterialCode = t.Material.MaterialCode,
                        MaterialName = t.Material.MaterialName,
                        UnitOfMeasure = t.Material.UnitOfMeasure,
                        Quantity = t.Quantity,
                        ActorName = actorName ?? (isReturn ? "Hệ thống quyết toán" : null)
                    };
                }).ToList();

                return new WarehouseDailyHistoryGroupDto
                {
                    Date = g.Key,
                    TotalReceiptsCount = entries.Count(e => e.TxType == nameof(InventoryTransactionTypeEnum.IN_RECEIPT)),
                    TotalIssuesCount = entries.Count(e => e.TxType == nameof(InventoryTransactionTypeEnum.OUT_ISSUE)),
                    TotalReturnsCount = entries.Count(e => e.TxType == nameof(InventoryTransactionTypeEnum.IN_RETURN)),
                    Items = entries
                };
            })
            .ToList();

        return new PagedResult<WarehouseDailyHistoryGroupDto>
        {
            Items = groups,
            TotalCount = totalDates,
            PageNumber = page,
            PageSize = pageSize
        };
    }

    private static void ValidateRequest(CommitGoodsReceiptRequestDto request)
    {
        if (request.PoId <= 0)
        {
            throw new AppException("Vui lòng chọn đơn mua hàng cần nhập kho.", messageCode: MessageCodes.Msg01RequiredField);
        }
        if (request.Lines == null || request.Lines.Count == 0)
        {
            throw new AppException("Phiếu nhập kho phải có ít nhất một dòng vật tư.", messageCode: MessageCodes.Msg01RequiredField);
        }
        if (request.Lines.Any(l => l.ReceivedQty < 0))
        {
            throw new AppException("Số lượng vật tư thực nhận không được là số âm.", 400, MessageCodes.Msg13ValidationError);
        }
        if (request.Lines.All(l => l.ReceivedQty == 0))
        {
            throw new AppException("Phải có ít nhất một dòng vật tư có số lượng thực nhận lớn hơn 0.", 400, MessageCodes.Msg13ValidationError);
        }
    }
}
