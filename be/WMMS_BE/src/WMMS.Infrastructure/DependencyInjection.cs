using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using WMMS.Application.Interfaces.External;
using WMMS.Application.Interfaces.Repositories;
using WMMS.Application.Interfaces.Services;
using WMMS.Infrastructure.Excel;
using WMMS.Infrastructure.Mail;
using WMMS.Infrastructure.Persistence;
using WMMS.Infrastructure.Repositories;
using WMMS.Infrastructure.Security;
using WMMS.Infrastructure.Services.Inventory;
using WMMS.Infrastructure.Services.MasterData;
using WMMS.Infrastructure.Services.ProductionQc;
using WMMS.Infrastructure.Services.System;
using WMMS.Infrastructure.Services.Warehouse;
using WMMS.Infrastructure.Storage;

namespace WMMS.Infrastructure;

/// <summary>
/// Điểm đăng ký tập trung toàn bộ hạ tầng CSDL (EF Core), Repositories, Unit of Work, Bảo mật,
/// Excel Parser/Exporter, Lưu trữ tệp cục bộ và các dịch vụ hạ tầng của tầng Infrastructure.
/// </summary>
public static class DependencyInjection
{
    /// <summary>
    /// Đăng ký DbContext, Repositories, UnitOfWork và các triển khai hạ tầng vào DI Container.
    /// </summary>
    public static IServiceCollection AddInfrastructureServices(
        this IServiceCollection services,
        IConfiguration configuration,
        LocalFileStorageOptions storageOptions)
    {
        var connectionString = configuration.GetConnectionString("DefaultConnection");
        services.AddDbContext<WmmsDbContext>(options =>
        {
            options.UseSqlServer(connectionString, sqlServerOptions =>
            {
                sqlServerOptions.MigrationsAssembly(typeof(WmmsDbContext).Assembly.FullName);
            });
        });

        // Bộ nhớ đệm In-Memory phục vụ chống brute-force OTP & giới hạn tần suất (BR-SEC-03)
        services.AddMemoryCache();

        // Lưu trữ tệp cục bộ (thay thế biến static ConfiguredWebRootPath)
        services.AddSingleton(storageOptions);
        services.AddScoped<ILocalFileStorageService, LocalFileStorageService>();

        // Bảo mật, JWT, Email & Hệ thống thông báo
        services.AddScoped<IJwtTokenGenerator, JwtTokenGenerator>();
        services.AddScoped<IPasswordHasher, BCryptPasswordHasher>();
        services.AddScoped<IEmailService, SmtpEmailService>();
        services.AddScoped<IAuthService, AuthService>();
        services.AddScoped<IUserService, UserService>();
        services.AddScoped<IRoleService, RoleService>();
        services.AddScoped<IAuditLogService, AuditLogService>();
        services.AddScoped<ISystemNotificationService, SystemNotificationService>();
        services.AddScoped<INotificationHubService, NotificationHubService>();

        // Excel Parsers / Exporters & Order Intake
        services.AddScoped<IExcelOrderParser, ExcelOrderParser>();
        services.AddScoped<IExcelBomParser, ExcelBomParser>();
        services.AddScoped<IProductionReportExcelExporter, ProductionReportExcelExporter>();
        services.AddScoped<IOrderIntakeService, OrderIntakeService>();

        // Repositories & Unit of Work
        services.AddScoped<IUnitOfWork, UnitOfWork>();
        services.AddScoped<IBomRepository, BomRepository>();
        services.AddScoped<IRoutingRepository, RoutingRepository>();
        services.AddScoped<ISystemConfigRepository, SystemConfigRepository>();
        services.AddScoped<IProductRepository, ProductRepository>();
        services.AddScoped<IMaterialRepository, MaterialRepository>();
        services.AddScoped<IOrderItemRepository, OrderItemRepository>();
        services.AddScoped<IMaterialStockRepository, MaterialStockRepository>();
        services.AddScoped<IMaterialAllocationRepository, MaterialAllocationRepository>();
        services.AddScoped<IPurchaseRequestRepository, PurchaseRequestRepository>();
        services.AddScoped<IPurchaseOrderRepository, PurchaseOrderRepository>();
        services.AddScoped<IProductionBatchRepository, ProductionBatchRepository>();
        services.AddScoped<IQcInspectionRepository, QcInspectionRepository>();

        // Master Data, Inventory, Warehouse & Hold Point Services
        services.AddScoped<IMaterialService, MaterialService>();
        services.AddScoped<IProductService, ProductService>();
        services.AddScoped<ISupplierService, SupplierService>();
        services.AddScoped<ICustomerService, CustomerService>();
        services.AddScoped<IInventoryService, InventoryService>();
        services.AddScoped<IGoodsReceiptService, GoodsReceiptService>();
        services.AddScoped<IHoldPointService, HoldPointService>();

        return services;
    }
}
