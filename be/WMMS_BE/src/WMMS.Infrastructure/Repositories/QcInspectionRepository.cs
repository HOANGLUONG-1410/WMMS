using Microsoft.EntityFrameworkCore;
using WMMS.Application.Interfaces.Repositories;
using WMMS.Domain.Entities.ProductionQc;
using WMMS.Infrastructure.Persistence;

namespace WMMS.Infrastructure.Repositories;

/// <summary>
/// Thực thi kho lưu trữ Kiểm định Chất lượng QC (<c>qc_inspections</c>), Danh mục lỗi (<c>defect_catalogs</c>),
/// Nhật ký lỗi (<c>defect_logs</c>) và Nhật ký Phá khóa Hold Point (<c>overdrive_logs</c>) phục vụ SC-20 &amp; Iteration 3.
/// </summary>
public class QcInspectionRepository : IQcInspectionRepository
{
    private readonly WmmsDbContext _context;

    public QcInspectionRepository(WmmsDbContext context)
    {
        _context = context;
    }

    public async Task<QcInspection?> GetByIdAsync(long qcId, CancellationToken cancellationToken = default)
    {
        return await _context.QcInspections
            .Include(qi => qi.Inspector)
            .Include(qi => qi.BatchRoutingStep)
                .ThenInclude(brs => brs.ProductionBatch)
            .Include(qi => qi.DefectLogs)
                .ThenInclude(dl => dl.DefectCatalog)
            .Include(qi => qi.DefectLogs)
                .ThenInclude(dl => dl.SpawnedSubBatch)
            .FirstOrDefaultAsync(qi => qi.QcId == qcId, cancellationToken);
    }

    public async Task<List<QcInspection>> GetByBatchIdAsync(long batchId, CancellationToken cancellationToken = default)
    {
        return await _context.QcInspections
            .Include(qi => qi.Inspector)
            .Include(qi => qi.BatchRoutingStep)
            .Include(qi => qi.DefectLogs)
                .ThenInclude(dl => dl.SpawnedSubBatch)
            .Where(qi => qi.BatchRoutingStep.BatchId == batchId)
            .OrderByDescending(qi => qi.InspectedAt)
            .ToListAsync(cancellationToken);
    }

    public async Task<List<QcInspection>> GetByBatchStepIdAsync(long batchStepId, CancellationToken cancellationToken = default)
    {
        return await _context.QcInspections
            .Include(qi => qi.Inspector)
            .Include(qi => qi.DefectLogs)
                .ThenInclude(dl => dl.SpawnedSubBatch)
            .Where(qi => qi.BatchStepId == batchStepId)
            .OrderByDescending(qi => qi.InspectedAt)
            .ToListAsync(cancellationToken);
    }

    public async Task<List<DefectCatalog>> GetAllDefectCatalogsAsync(CancellationToken cancellationToken = default)
    {
        return await _context.DefectCatalogs
            .AsNoTracking()
            .OrderBy(dc => dc.DefectCode)
            .ToListAsync(cancellationToken);
    }

    public async Task<DefectCatalog?> GetDefectCatalogByCodeAsync(string defectCode, CancellationToken cancellationToken = default)
    {
        return await _context.DefectCatalogs
            .FirstOrDefaultAsync(dc => dc.DefectCode == defectCode, cancellationToken);
    }

    public async Task<List<OverdriveLog>> GetOverdriveLogsByBatchIdAsync(long batchId, CancellationToken cancellationToken = default)
    {
        return await _context.OverdriveLogs
            .Include(ol => ol.Requester)
            .Include(ol => ol.Approver)
            .Where(ol => ol.BatchId == batchId)
            .OrderByDescending(ol => ol.ApprovedAt)
            .ToListAsync(cancellationToken);
    }

    /// <summary>
    /// Lấy danh sách nhật ký lỗi chất lượng (<c>defect_logs</c>) kèm thông tin công đoạn, KCS, vật tư gỗ và đơn hàng
    /// phục vụ báo cáo Defect Analytics &amp; xuất Excel Iter 3 (<c>BR-QC-02</c>, <c>GBR-05</c>).
    /// Áp dụng <c>AsSplitQuery()</c> để tách truy vấn nhiều tập hợp con, tránh tích Đề-các trên SQL Server.
    /// </summary>
    public async Task<List<DefectLog>> GetAllDefectLogsWithAnalyticsGraphAsync(
        DateTime? fromDate = null,
        DateTime? toDate = null,
        long? orderId = null,
        CancellationToken cancellationToken = default)
    {
        var query = _context.DefectLogs
            .AsNoTracking()
            .AsSplitQuery()
            .Include(dl => dl.DefectCatalog)
            .Include(dl => dl.SpawnedSubBatch)
            .Include(dl => dl.QcInspection)
                .ThenInclude(qi => qi.Inspector)
            .Include(dl => dl.QcInspection)
                .ThenInclude(qi => qi.BatchRoutingStep)
                    .ThenInclude(brs => brs.ProductionBatch)
                        .ThenInclude(pb => pb.OrderItem)
                            .ThenInclude(oi => oi.Product)
            .Include(dl => dl.QcInspection)
                .ThenInclude(qi => qi.BatchRoutingStep)
                    .ThenInclude(brs => brs.ProductionBatch)
                        .ThenInclude(pb => pb.OrderItem)
                            .ThenInclude(oi => oi.CustomerOrder)
            .Include(dl => dl.QcInspection)
                .ThenInclude(qi => qi.BatchRoutingStep)
                    .ThenInclude(brs => brs.ProductionBatch)
                        .ThenInclude(pb => pb.OrderItem)
                            .ThenInclude(oi => oi.BomHeader)
                                .ThenInclude(bh => bh!.BomDetails)
                                    .ThenInclude(bd => bd.Material)
            .AsQueryable();

        if (fromDate.HasValue)
        {
            query = query.Where(dl => dl.QcInspection.InspectedAt >= fromDate.Value);
        }

        var effectiveTo = NormalizeInclusiveEndDate(toDate);
        if (effectiveTo.HasValue)
        {
            query = query.Where(dl => dl.QcInspection.InspectedAt <= effectiveTo.Value);
        }

        if (orderId.HasValue)
        {
            query = query.Where(dl => dl.QcInspection.BatchRoutingStep.ProductionBatch.OrderItem.OrderId == orderId.Value);
        }

        return await query
            .OrderByDescending(dl => dl.QcInspection.InspectedAt)
            .ThenByDescending(dl => dl.DefectLogId)
            .ToListAsync(cancellationToken);
    }

    /// <summary>
    /// Lấy danh sách nhật ký phá khóa ngoại lệ Hold Point (<c>overdrive_logs</c>) kèm thông tin người duyệt, công đoạn và vật tư gỗ
    /// phục vụ báo cáo Overdrive Analytics &amp; xuất Excel Iter 3 (<c>SC-20</c>, <c>BR-EXC-01</c>).
    /// Áp dụng <c>AsSplitQuery()</c> để tránh tích Đề-các nhiều nhánh <c>BatchRoutingSteps</c> và <c>BomDetails</c>.
    /// </summary>
    public async Task<List<OverdriveLog>> GetAllOverdriveLogsWithAnalyticsGraphAsync(
        DateTime? fromDate = null,
        DateTime? toDate = null,
        long? orderId = null,
        CancellationToken cancellationToken = default)
    {
        var query = _context.OverdriveLogs
            .AsNoTracking()
            .AsSplitQuery()
            .Include(ol => ol.Requester)
            .Include(ol => ol.Approver)
            .Include(ol => ol.ProductionBatch)
                .ThenInclude(pb => pb.BatchRoutingSteps)
            .Include(ol => ol.ProductionBatch)
                .ThenInclude(pb => pb.OrderItem)
                    .ThenInclude(oi => oi.Product)
            .Include(ol => ol.ProductionBatch)
                .ThenInclude(pb => pb.OrderItem)
                    .ThenInclude(oi => oi.BomHeader)
                        .ThenInclude(bh => bh!.BomDetails)
                            .ThenInclude(bd => bd.Material)
            .Include(ol => ol.ProductionBatch)
                .ThenInclude(pb => pb.OrderItem)
                    .ThenInclude(oi => oi.CustomerOrder)
            .AsQueryable();

        if (fromDate.HasValue)
        {
            query = query.Where(ol => ol.ApprovedAt >= fromDate.Value);
        }

        var effectiveTo = NormalizeInclusiveEndDate(toDate);
        if (effectiveTo.HasValue)
        {
            query = query.Where(ol => ol.ApprovedAt <= effectiveTo.Value);
        }

        if (orderId.HasValue)
        {
            query = query.Where(ol => ol.ProductionBatch.OrderItem.OrderId == orderId.Value);
        }

        return await query
            .OrderByDescending(ol => ol.ApprovedAt)
            .ThenByDescending(ol => ol.OverdriveId)
            .ToListAsync(cancellationToken);
    }

    /// <summary>
    /// Lấy danh sách toàn bộ phiếu kiểm định KCS (<c>qc_inspections</c>) kèm danh sách lỗi, thẻ phụ và định mức gỗ
    /// phục vụ báo cáo Chất lượng Tổng hợp &amp; xuất Workbook Excel Iter 3 (<c>UC-64</c>, <c>BR-008</c>).
    /// Áp dụng <c>AsSplitQuery()</c> để tránh tích Đề-các giữa <c>DefectLogs</c> và <c>BomDetails</c>.
    /// </summary>
    public async Task<List<QcInspection>> GetAllInspectionsWithFullGraphAsync(
        DateTime? fromDate = null,
        DateTime? toDate = null,
        long? orderId = null,
        CancellationToken cancellationToken = default)
    {
        var query = _context.QcInspections
            .AsNoTracking()
            .AsSplitQuery()
            .Include(qi => qi.Inspector)
            .Include(qi => qi.DefectLogs)
                .ThenInclude(dl => dl.DefectCatalog)
            .Include(qi => qi.DefectLogs)
                .ThenInclude(dl => dl.SpawnedSubBatch)
            .Include(qi => qi.BatchRoutingStep)
                .ThenInclude(brs => brs.ProductionBatch)
                    .ThenInclude(pb => pb.OrderItem)
                        .ThenInclude(oi => oi.Product)
            .Include(qi => qi.BatchRoutingStep)
                .ThenInclude(brs => brs.ProductionBatch)
                    .ThenInclude(pb => pb.OrderItem)
                        .ThenInclude(oi => oi.BomHeader)
                            .ThenInclude(bh => bh!.BomDetails)
                                .ThenInclude(bd => bd.Material)
            .Include(qi => qi.BatchRoutingStep)
                .ThenInclude(brs => brs.ProductionBatch)
                    .ThenInclude(pb => pb.OrderItem)
                        .ThenInclude(oi => oi.CustomerOrder)
            .AsQueryable();

        if (fromDate.HasValue)
        {
            query = query.Where(qi => qi.InspectedAt >= fromDate.Value);
        }

        var effectiveTo = NormalizeInclusiveEndDate(toDate);
        if (effectiveTo.HasValue)
        {
            query = query.Where(qi => qi.InspectedAt <= effectiveTo.Value);
        }

        if (orderId.HasValue)
        {
            query = query.Where(qi => qi.BatchRoutingStep.ProductionBatch.OrderItem.OrderId == orderId.Value);
        }

        return await query
            .OrderByDescending(qi => qi.InspectedAt)
            .ThenByDescending(qi => qi.QcId)
            .ToListAsync(cancellationToken);
    }

    /// <summary>
    /// Chuẩn hóa mốc kết thúc <paramref name="toDate"/> khi người dùng truyền dạng ngày thuần (00:00:00) thành cuối ngày (23:59:59.9999999).
    /// </summary>
    private static DateTime? NormalizeInclusiveEndDate(DateTime? toDate)
    {
        if (!toDate.HasValue)
        {
            return null;
        }

        return toDate.Value.TimeOfDay == TimeSpan.Zero
            ? toDate.Value.Date.AddDays(1).AddTicks(-1)
            : toDate.Value;
    }

    public async Task AddInspectionAsync(QcInspection inspection, CancellationToken cancellationToken = default)
    {
        await _context.QcInspections.AddAsync(inspection, cancellationToken);
    }

    public async Task AddDefectLogsRangeAsync(IEnumerable<DefectLog> defectLogs, CancellationToken cancellationToken = default)
    {
        await _context.DefectLogs.AddRangeAsync(defectLogs, cancellationToken);
    }

    public async Task AddOverdriveLogAsync(OverdriveLog overdriveLog, CancellationToken cancellationToken = default)
    {
        await _context.OverdriveLogs.AddAsync(overdriveLog, cancellationToken);
    }
}
