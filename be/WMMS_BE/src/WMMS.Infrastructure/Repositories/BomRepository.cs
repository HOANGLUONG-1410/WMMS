using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using WMMS.Application.Interfaces.Repositories;
using WMMS.Domain.Entities.CatalogBom;
using WMMS.Domain.Entities.Identity;
using WMMS.Domain.Enums;
using WMMS.Infrastructure.Persistence;

namespace WMMS.Infrastructure.Repositories;

/// <summary>
/// Triển khai kho lưu trữ BOM (<c>bom_headers</c>, <c>bom_details</c>) và lưu vết kiểm toán bất biến (<c>audit_logs</c>) (GBR-05, QT-02).
/// </summary>
public class BomRepository : IBomRepository
{
    private readonly WmmsDbContext _context;

    public BomRepository(WmmsDbContext context)
    {
        _context = context;
    }

    /// <summary>
    /// Lấy chi tiết BOM theo bomId kèm thông tin vật tư và tồn kho.
    /// </summary>
    public async Task<BomHeader?> GetByIdAsync(long bomId)
    {
        return await _context.BomHeaders
            .Include(b => b.Product)
            .Include(b => b.OrderItem)
            .Include(b => b.Creator)
            .Include(b => b.BomDetails)
                .ThenInclude(d => d.Material)
                    .ThenInclude(m => m.MaterialStock)
            .FirstOrDefaultAsync(b => b.BomId == bomId);
    }

    /// <summary>
    /// Lấy BOM riêng của dòng sản phẩm đơn hàng (OrderItemId).
    /// </summary>
    public async Task<BomHeader?> GetByOrderItemIdAsync(long orderItemId)
    {
        return await _context.BomHeaders
            .Include(b => b.Product)
            .Include(b => b.OrderItem)
            .Include(b => b.Creator)
            .Include(b => b.BomDetails)
                .ThenInclude(d => d.Material)
                    .ThenInclude(m => m.MaterialStock)
            .FirstOrDefaultAsync(b => b.OrderItemId == orderItemId);
    }

    /// <summary>
    /// QT-02: Lấy BOM mẫu sẵn có gần nhất của sản phẩm (ProductId) để tự động kế thừa và điền sẵn dữ liệu.
    /// </summary>
    public async Task<BomHeader?> GetLatestActiveBomByProductIdAsync(long productId)
    {
        return await _context.BomHeaders
            .Include(b => b.Product)
            .Include(b => b.BomDetails)
                .ThenInclude(d => d.Material)
                    .ThenInclude(m => m.MaterialStock)
            .Where(b => b.ProductId == productId &&
                       (b.BomStatus == BomStatusEnum.READY_FOR_PRODUCTION || b.BomStatus == BomStatusEnum.DRAFT))
            .OrderByDescending(b => b.CreatedAt)
            .FirstOrDefaultAsync();
    }

    /// <summary>
    /// BR-001: Kiểm tra dòng đơn hàng đã có BOM chưa để chống tạo trùng lặp.
    /// </summary>
    public async Task<bool> HasBomForOrderItemAsync(long orderItemId)
    {
        return await _context.BomHeaders.AnyAsync(b => b.OrderItemId == orderItemId);
    }

    /// <summary>
    /// Kiểm tra dòng đơn hàng có Phiếu yêu cầu mua hàng (PR) đang xử lý (chưa bị từ chối) hay không.
    /// </summary>
    public async Task<bool> HasActivePurchaseRequestForOrderItemAsync(long orderItemId)
    {
        var activePrJsons = await _context.PurchaseRequestItems
            .AsNoTracking()
            .Where(i => i.PurchaseRequest.PrStatus != PrStatusEnum.REJECTED && i.SourceOrderIdsJson != null)
            .Select(i => i.SourceOrderIdsJson!)
            .ToListAsync();

        foreach (var json in activePrJsons)
        {
            try
            {
                using var doc = JsonDocument.Parse(json);
                if (doc.RootElement.ValueKind != JsonValueKind.Array) continue;

                foreach (var el in doc.RootElement.EnumerateArray())
                {
                    if (el.ValueKind != JsonValueKind.Object) continue;
                    foreach (var prop in el.EnumerateObject())
                    {
                        if (prop.Name.Equals("OrderItemId", StringComparison.OrdinalIgnoreCase) &&
                            prop.Value.ValueKind == JsonValueKind.Number &&
                            prop.Value.TryGetInt64(out var parsedId) &&
                            parsedId == orderItemId)
                        {
                            return true;
                        }
                    }
                }
            }
            catch (JsonException)
            {
                // Bỏ qua bản ghi JSON không hợp lệ
            }
        }

        return false;
    }

    public async Task AddAsync(BomHeader bom)
    {
        await _context.BomHeaders.AddAsync(bom);
    }

    public Task UpdateAsync(BomHeader bom)
    {
        _context.BomHeaders.Update(bom);
        return Task.CompletedTask;
    }

    public Task DeleteAsync(BomHeader bom)
    {
        _context.BomHeaders.Remove(bom);
        return Task.CompletedTask;
    }

    public async Task AddDetailsAsync(IEnumerable<BomDetail> details)
    {
        await _context.BomDetails.AddRangeAsync(details);
    }

    public Task RemoveDetailsAsync(IEnumerable<BomDetail> details)
    {
        _context.BomDetails.RemoveRange(details);
        return Task.CompletedTask;
    }

    public async Task AddAuditLogAsync(AuditLog auditLog)
    {
        await _context.AuditLogs.AddAsync(auditLog);
    }

    public async Task<List<AuditLog>> GetAuditLogsAsync(string entityName, IEnumerable<string> entityIds, string? actionType = null, CancellationToken cancellationToken = default)
    {
        var idList = entityIds.ToList();
        if (idList.Count == 0) return new List<AuditLog>();

        var query = _context.AuditLogs
            .Where(a => a.EntityName == entityName && idList.Contains(a.EntityId));
        if (!string.IsNullOrEmpty(actionType))
        {
            query = query.Where(a => a.ActionType == actionType);
        }
        return await query.ToListAsync(cancellationToken);
    }
}
