using FluentValidation;
using Microsoft.Extensions.DependencyInjection;
using WMMS.Application.Interfaces.Services;
using WMMS.Application.Mappers;
using WMMS.Application.Services.BomRouting;
using WMMS.Application.Services.InventoryPr;
using WMMS.Application.Services.ProductionQc;
using WMMS.Application.Services.ProductionTracking;
using WMMS.Application.Services.Purchasing;
using WMMS.Application.Validators.Auth;

namespace WMMS.Application;

/// <summary>
/// Điểm đăng ký tập trung các dịch vụ, AutoMapper và FluentValidation của tầng Application (Clean Architecture Composition).
/// </summary>
public static class DependencyInjection
{
    /// <summary>
    /// Đăng ký toàn bộ Application Services, Mapping Profiles và Validators vào DI Container.
    /// </summary>
    public static IServiceCollection AddApplicationServices(this IServiceCollection services)
    {
        services.AddAutoMapper(typeof(BomMappingProfile).Assembly);
        services.AddValidatorsFromAssemblyContaining<LoginRequestValidator>();

        // Nghiệp vụ BOM, Dynamic Routing, MRP Allocation, PR/PO, Production Execution & Tracking
        services.AddScoped<IBomRoutingService, BomRoutingService>();
        services.AddScoped<IMrpAllocationService, MrpAllocationService>();
        services.AddScoped<IPurchaseRequestService, PurchaseRequestService>();
        services.AddScoped<IPurchaseOrderService, PurchaseOrderService>();
        services.AddScoped<IProductionOrderService, ProductionOrderService>();
        services.AddScoped<IFinishedGoodsService, FinishedGoodsService>();
        services.AddScoped<IOrderProgressService, OrderProgressService>();
        services.AddScoped<IProductionDashboardService, ProductionDashboardService>();

        return services;
    }
}
