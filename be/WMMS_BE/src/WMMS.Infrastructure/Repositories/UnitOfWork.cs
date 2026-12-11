using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.Extensions.DependencyInjection;
using WMMS.Application.Interfaces.Repositories;
using WMMS.Infrastructure.Persistence;

namespace WMMS.Infrastructure.Repositories;

/// <summary>
/// Thực thi Đơn vị Công việc (Unit of Work) cung cấp các kho lưu trữ cho toàn bộ phân hệ Iteration 1, 2 và 3.
/// Ưu tiên phân giải Repository từ Scoped DI Container để dùng chung một thể hiện trong cùng HTTP Request
/// và không tự ý <c>Dispose()</c> <see cref="WmmsDbContext"/> (do DI Container quản lý vòng đời).
/// </summary>
public class UnitOfWork : IUnitOfWork
{
    private readonly WmmsDbContext _context;
    private readonly IServiceProvider? _serviceProvider;
    private IDbContextTransaction? _transaction;

    private IBomRepository? _boms;
    private IRoutingRepository? _routings;
    private IProductRepository? _products;
    private IMaterialRepository? _materials;
    private IOrderItemRepository? _orderItems;
    private ISystemConfigRepository? _systemConfigs;
    private IMaterialStockRepository? _materialStocks;
    private IMaterialAllocationRepository? _materialAllocations;
    private IPurchaseRequestRepository? _purchaseRequests;
    private IPurchaseOrderRepository? _purchaseOrders;
    private IProductionBatchRepository? _productionBatches;
    private IQcInspectionRepository? _qcInspections;

    /// <summary>Khởi tạo UnitOfWork với DbContext và tùy chọn DI ServiceProvider.</summary>
    public UnitOfWork(WmmsDbContext context, IServiceProvider? serviceProvider = null)
    {
        _context = context;
        _serviceProvider = serviceProvider;
    }

    public IBomRepository Boms => _boms ??= ResolveOrCreate<IBomRepository>(() => new BomRepository(_context));
    public IRoutingRepository Routings => _routings ??= ResolveOrCreate<IRoutingRepository>(() => new RoutingRepository(_context));
    public IProductRepository Products => _products ??= ResolveOrCreate<IProductRepository>(() => new ProductRepository(_context));
    public IMaterialRepository Materials => _materials ??= ResolveOrCreate<IMaterialRepository>(() => new MaterialRepository(_context));
    public IOrderItemRepository OrderItems => _orderItems ??= ResolveOrCreate<IOrderItemRepository>(() => new OrderItemRepository(_context));
    public ISystemConfigRepository SystemConfigs => _systemConfigs ??= ResolveOrCreate<ISystemConfigRepository>(() => new SystemConfigRepository(_context));
    public IMaterialStockRepository MaterialStocks => _materialStocks ??= ResolveOrCreate<IMaterialStockRepository>(() => new MaterialStockRepository(_context));
    public IMaterialAllocationRepository MaterialAllocations => _materialAllocations ??= ResolveOrCreate<IMaterialAllocationRepository>(() => new MaterialAllocationRepository(_context));
    public IPurchaseRequestRepository PurchaseRequests => _purchaseRequests ??= ResolveOrCreate<IPurchaseRequestRepository>(() => new PurchaseRequestRepository(_context));
    public IPurchaseOrderRepository PurchaseOrders => _purchaseOrders ??= ResolveOrCreate<IPurchaseOrderRepository>(() => new PurchaseOrderRepository(_context));
    public IProductionBatchRepository ProductionBatches => _productionBatches ??= ResolveOrCreate<IProductionBatchRepository>(() => new ProductionBatchRepository(_context));
    public IQcInspectionRepository QcInspections => _qcInspections ??= ResolveOrCreate<IQcInspectionRepository>(() => new QcInspectionRepository(_context));

    private TRepo ResolveOrCreate<TRepo>(Func<TRepo> fallbackFactory) where TRepo : class
    {
        return _serviceProvider?.GetService<TRepo>() ?? fallbackFactory();
    }

    public async Task<int> SaveChangesAsync(CancellationToken cancellationToken = default)
    {
        return await _context.SaveChangesAsync(cancellationToken);
    }

    public async Task BeginTransactionAsync()
    {
        if (_transaction == null && _context.Database.IsRelational())
        {
            _transaction = await _context.Database.BeginTransactionAsync();
        }
    }

    public async Task CommitTransactionAsync()
    {
        if (_transaction != null)
        {
            await _transaction.CommitAsync();
            await _transaction.DisposeAsync();
            _transaction = null;
        }
    }

    public async Task RollbackTransactionAsync()
    {
        if (_transaction != null)
        {
            await _transaction.RollbackAsync();
            await _transaction.DisposeAsync();
            _transaction = null;
        }
    }

    public void Dispose()
    {
        // Chỉ giải phóng transaction còn mở; WmmsDbContext do ASP.NET Core DI Container quản lý vòng đời Scoped
        _transaction?.Dispose();
        _transaction = null;
    }
}
