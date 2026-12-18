using Microsoft.EntityFrameworkCore;
using WMMS.Application.Interfaces.Repositories;
using WMMS.Domain.Entities.CatalogBom;
using WMMS.Domain.Enums;
using WMMS.Infrastructure.Persistence;

namespace WMMS.Infrastructure.Repositories;

public class RoutingRepository : IRoutingRepository
{
    private readonly WmmsDbContext _context;

    public RoutingRepository(WmmsDbContext context)
    {
        _context = context;
    }

    public async Task<RoutingTemplate?> GetActiveRoutingByProductIdAsync(long productId)
    {
        return await _context.RoutingTemplates
            .Include(r => r.Product)
            .Include(r => r.RoutingStages)
            .FirstOrDefaultAsync(r => r.ProductId == productId && r.IsActive);
    }

    public async Task<List<RoutingTemplate>> GetTemplatesByCategoryAsync(string categoryName)
    {
        return await _context.RoutingTemplates
            .Include(r => r.Product)
            .Include(r => r.RoutingStages)
            .Where(r => r.Product.CategoryName == categoryName && r.IsActive)
            .ToListAsync();
    }

    public async Task<RoutingTemplate> SaveCustomRoutingAsync(long productId, IEnumerable<RoutingStage> stages)
    {
        var existing = await _context.RoutingTemplates
            .Include(r => r.Product)
            .Include(r => r.RoutingStages)
            .FirstOrDefaultAsync(r => r.ProductId == productId && r.IsActive);

        if (existing != null)
        {
            _context.RoutingStages.RemoveRange(existing.RoutingStages);
            existing.UpdatedAt = DateTime.UtcNow;

            var newStages = stages.Select(s => new RoutingStage
            {
                RoutingId = existing.RoutingId,
                StageSequence = s.StageSequence,
                StageName = s.StageName,
                IsHoldPoint = s.IsHoldPoint
            }).ToList();

            await _context.RoutingStages.AddRangeAsync(newStages);
            return existing;
        }
        else
        {
            var template = new RoutingTemplate
            {
                ProductId = productId,
                VersionCode = "v1.0",
                IsActive = true,
                CreatedAt = DateTime.UtcNow
            };

            await _context.RoutingTemplates.AddAsync(template);
            await _context.SaveChangesAsync();

            var newStages = stages.Select(s => new RoutingStage
            {
                RoutingId = template.RoutingId,
                StageSequence = s.StageSequence,
                StageName = s.StageName,
                IsHoldPoint = s.IsHoldPoint
            }).ToList();

            await _context.RoutingStages.AddRangeAsync(newStages);
            return template;
        }
    }

    /// <summary>
    /// Kiểm tra xem sản phẩm đã đi vào sản xuất hay chưa (có dòng đơn hàng <c>IN_PROD</c>/<c>DONE</c> hoặc đã phát hành lô sản xuất).
    /// </summary>
    public async Task<bool> IsProductInProductionAsync(long productId)
    {
        return await _context.OrderItems
            .AsNoTracking()
            .AnyAsync(oi => oi.ProductId == productId &&
                            (oi.Status == OrderItemStatusEnum.IN_PROD ||
                             oi.Status == OrderItemStatusEnum.DONE ||
                             oi.ProductionBatches.Any()));
    }

    /// <summary>
    /// Kiểm tra khóa quy trình sản xuất theo đúng vòng đời BOM của một dòng đơn hàng cụ thể (<paramref name="orderItemId"/>).
    /// Chỉ khóa khi BOM của chính dòng hàng này đã được phê duyệt hoặc dòng hàng đã đi vào sản xuất.
    /// </summary>
    public async Task<bool> IsOrderItemRoutingLockedAsync(long orderItemId)
    {
        return await _context.OrderItems
            .AsNoTracking()
            .AnyAsync(oi => oi.OrderItemId == orderItemId &&
                            (oi.Status == OrderItemStatusEnum.IN_PROD ||
                             oi.Status == OrderItemStatusEnum.DONE ||
                             oi.ProductionBatches.Any() ||
                             (oi.BomHeader != null &&
                              (oi.BomHeader.BomStatus == BomStatusEnum.READY_FOR_PRODUCTION ||
                               oi.BomHeader.BomStatus == BomStatusEnum.APPROVED ||
                               oi.BomHeader.BomStatus == BomStatusEnum.WAITING_FOR_MATERIALS))));
    }
}
