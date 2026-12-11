using System.Reflection;
using System.Text;
using FluentValidation;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.Tokens;
using Microsoft.OpenApi.Models;
using WMMS.API.Hubs;
using WMMS.API.Middlewares;
using WMMS.API.Schedulers;
using WMMS.Application.Interfaces.External;
using WMMS.Application.Interfaces.Repositories;
using WMMS.Application.Interfaces.Services;
using WMMS.Application.Mappers;
using WMMS.Application.Services.BomRouting;
using WMMS.Application.Services.InventoryPr;
using WMMS.Application.Services.ProductionQc;
using WMMS.Application.Services.ProductionTracking;
using WMMS.Application.Validators.Auth;
using WMMS.Application.Validators.BomRouting;
using WMMS.Infrastructure.Excel;
using WMMS.Infrastructure.Mail;
using WMMS.Infrastructure.Persistence;
using WMMS.Infrastructure.Persistence.Seed;
using WMMS.Infrastructure.Repositories;
using WMMS.Infrastructure.Security;

var builder = WebApplication.CreateBuilder(args);

// 1. Database Context (Code-First with SQL Server)
var connectionString = builder.Configuration.GetConnectionString("DefaultConnection");
builder.Services.AddDbContext<WmmsDbContext>(options =>
{
    options.UseSqlServer(connectionString, sqlServerOptions =>
    {
        sqlServerOptions.MigrationsAssembly(typeof(WmmsDbContext).Assembly.FullName);
    });
});

// 2. Application & Infrastructure Services (DI)
builder.Services.AddAutoMapper(typeof(BomMappingProfile).Assembly);
builder.Services.AddValidatorsFromAssemblyContaining<LoginRequestValidator>();
builder.Services.AddValidatorsFromAssemblyContaining<CreateBomRequestValidator>();
builder.Services.AddValidatorsFromAssemblyContaining<WMMS.Application.Validators.MasterData.CreateMaterialValidator>();

builder.Services.AddScoped<IJwtTokenGenerator, JwtTokenGenerator>();
builder.Services.AddScoped<IPasswordHasher, BCryptPasswordHasher>();
builder.Services.AddScoped<IEmailService, SmtpEmailService>();

// Phân hệ 1: Authentication & Session Security (AUT - UC-01..UC-05)
builder.Services.AddScoped<IAuthService, AuthService>();

// Phân hệ 3: System Administration & Multi-Role RBAC (ADM - UC-06..UC-15)
builder.Services.AddScoped<IUserService, UserService>();
builder.Services.AddScoped<IRoleService, RoleService>();
builder.Services.AddScoped<IAuditLogService, AuditLogService>();

// Phân hệ 4: Order Intake & Order Space Initialization + Hệ thống Chuông Thông báo Nhiệm vụ (ORD - UC-30..UC-35)
builder.Services.AddSignalR();
builder.Services.AddScoped<ISystemNotificationService, WMMS.Infrastructure.Services.System.SystemNotificationService>();
builder.Services.AddScoped<INotificationHubService, SignalRNotificationHubService>();
builder.Services.AddScoped<IExcelOrderParser, ExcelOrderParser>();
builder.Services.AddScoped<IOrderIntakeService, OrderIntakeService>();

// Phân hệ 5, 6, 7, 8: Repositories & Unit of Work (Iteration 1, Iteration 2 & Iteration 3)
builder.Services.AddScoped<IUnitOfWork, UnitOfWork>();
builder.Services.AddScoped<IBomRepository, BomRepository>();
builder.Services.AddScoped<IRoutingRepository, RoutingRepository>();
builder.Services.AddScoped<ISystemConfigRepository, SystemConfigRepository>();
builder.Services.AddScoped<IProductRepository, ProductRepository>();
builder.Services.AddScoped<IMaterialRepository, MaterialRepository>();
builder.Services.AddScoped<IOrderItemRepository, OrderItemRepository>();
builder.Services.AddScoped<IMaterialStockRepository, MaterialStockRepository>();
builder.Services.AddScoped<IMaterialAllocationRepository, MaterialAllocationRepository>();
builder.Services.AddScoped<IPurchaseRequestRepository, PurchaseRequestRepository>();
builder.Services.AddScoped<IPurchaseOrderRepository, PurchaseOrderRepository>();
builder.Services.AddScoped<IProductionBatchRepository, ProductionBatchRepository>();
builder.Services.AddScoped<IQcInspectionRepository, QcInspectionRepository>();

builder.Services.AddScoped<IExcelBomParser, ExcelBomParser>();
builder.Services.AddScoped<IBomRoutingService, BomRoutingService>();
// SC-18, SC-19: Cấu hình Dynamic Routing, Tách lô thông minh & Phát hành Lệnh sản xuất (UC-36, UC-37, UC-62)
builder.Services.AddScoped<IProductionOrderService, ProductionOrderService>();

// Master Data & Inventory & MRP Auto-Allocation (SC-04..SC-06, SC-12..SC-14)
builder.Services.AddScoped<IMaterialService, WMMS.Infrastructure.Services.MasterData.MaterialService>();
builder.Services.AddScoped<IProductService, WMMS.Infrastructure.Services.MasterData.ProductService>();
builder.Services.AddScoped<ISupplierService, WMMS.Infrastructure.Services.MasterData.SupplierService>();
builder.Services.AddScoped<ICustomerService, WMMS.Infrastructure.Services.MasterData.CustomerService>();
builder.Services.AddScoped<IInventoryService, WMMS.Infrastructure.Services.Inventory.InventoryService>();
builder.Services.AddScoped<IMrpAllocationService, MrpAllocationService>();
// SC-15: Quản lý PR gộp & luồng phê duyệt của Chủ xưởng (UC-45..UC-48, BR-PUR-02)
builder.Services.AddScoped<IPurchaseRequestService, PurchaseRequestService>();
// SC-16: PO gom theo Supplier & theo dõi ETA (UC-49..UC-53, BR-PUR-02, BR-PUR-03)
builder.Services.AddScoped<IPurchaseOrderService, WMMS.Application.Services.Purchasing.PurchaseOrderService>();
builder.Services.AddScoped<IGoodsReceiptService, WMMS.Infrastructure.Services.Warehouse.GoodsReceiptService>();
// SC-20: Kiểm soát Hold Point & luồng phê duyệt ghi đè Overdriver (KBN02, GBR-05)
builder.Services.AddScoped<IHoldPointService, WMMS.Infrastructure.Services.ProductionQc.HoldPointService>();

// Phân hệ 9 (Iteration 3): Hoàn tất Lô sản xuất, Nhập kho Thành phẩm, Theo dõi Tiến độ Đơn hàng & Dashboard Chủ xưởng (UC-63, UC-64)
builder.Services.AddScoped<IProductionReportExcelExporter, ProductionReportExcelExporter>();
builder.Services.AddScoped<IFinishedGoodsService, FinishedGoodsService>();
builder.Services.AddScoped<IOrderProgressService, OrderProgressService>();
builder.Services.AddScoped<IProductionDashboardService, ProductionDashboardService>();

// Background Scheduler JOB-01: Auto-unlock expired locked accounts
builder.Services.AddHostedService<AccountUnlockBackgroundService>();

// 3. JWT Authentication
var jwtSettings = builder.Configuration.GetSection("JwtSettings");
var secretKey = jwtSettings["SecretKey"] ?? "WMMS_DEFAULT_FALLBACK_KEY_AT_LEAST_32_CHARS_LONG";

builder.Services.AddAuthentication(options =>
{
    options.DefaultAuthenticateScheme = JwtBearerDefaults.AuthenticationScheme;
    options.DefaultChallengeScheme = JwtBearerDefaults.AuthenticationScheme;
})
.AddJwtBearer(options =>
{
    options.RequireHttpsMetadata = false;
    options.SaveToken = true;
    options.TokenValidationParameters = new TokenValidationParameters
    {
        ValidateIssuer = true,
        ValidateAudience = true,
        ValidateLifetime = true,
        ValidateIssuerSigningKey = true,
        ValidIssuer = jwtSettings["Issuer"],
        ValidAudience = jwtSettings["Audience"],
        IssuerSigningKey = new SymmetricSecurityKey(Encoding.UTF8.GetBytes(secretKey)),
        ClockSkew = TimeSpan.Zero
    };

    // Cho phép WebSocket SignalR gửi JWT qua query string ?access_token=... tại /hubs/notifications
    options.Events = new JwtBearerEvents
    {
        OnMessageReceived = context =>
        {
            var accessToken = context.Request.Query["access_token"];
            var path = context.HttpContext.Request.Path;
            if (!string.IsNullOrEmpty(accessToken) && path.StartsWithSegments("/hubs/notifications"))
            {
                context.Token = accessToken;
            }
            return Task.CompletedTask;
        }
    };
});

builder.Services.AddAuthorization();

// 4. CORS
var allowedOrigins = builder.Configuration.GetSection("Cors:AllowedOrigins").Get<string[]>() ?? new[] { "http://localhost:5173" };
builder.Services.AddCors(options =>
{
    options.AddPolicy("WmmsCorsPolicy", policy =>
    {
        policy.WithOrigins(allowedOrigins)
              .AllowAnyHeader()
              .AllowAnyMethod()
              .AllowCredentials();
    });
});

// 5. API Controllers & JSON Formatting
builder.Services.AddControllers()
    .AddJsonOptions(options =>
    {
        options.JsonSerializerOptions.ReferenceHandler = System.Text.Json.Serialization.ReferenceHandler.IgnoreCycles;
        options.JsonSerializerOptions.Converters.Add(new UtcDateTimeJsonConverter());
    });

// 6. Swagger with JWT Support & XML Comments
builder.Services.AddEndpointsApiExplorer();
builder.Services.AddSwaggerGen(options =>
{
    options.CustomSchemaIds(type => (type.FullName ?? type.Name).Replace("+", "."));
    options.SwaggerDoc("v1", new OpenApiInfo
    {
        Title = "WMMS Web API",
        Version = "v1",
        Description = "Wooden Manufacturing Management System API - Clean Architecture & Multi-Role RBAC"
    });

    var xmlFilename = $"{Assembly.GetExecutingAssembly().GetName().Name}.xml";
    var xmlPath = Path.Combine(AppContext.BaseDirectory, xmlFilename);
    if (File.Exists(xmlPath))
    {
        options.IncludeXmlComments(xmlPath);
    }

    options.AddSecurityDefinition("Bearer", new OpenApiSecurityScheme
    {
        Name = "Authorization",
        Type = SecuritySchemeType.Http,
        Scheme = "Bearer",
        BearerFormat = "JWT",
        In = ParameterLocation.Header,
        Description = "Enter JWT Bearer token format: Bearer {your token}"
    });

    options.AddSecurityRequirement(new OpenApiSecurityRequirement
    {
        {
            new OpenApiSecurityScheme
            {
                Reference = new OpenApiReference
                {
                    Type = ReferenceType.SecurityScheme,
                    Id = "Bearer"
                }
            },
            Array.Empty<string>()
        }
    });
});

var app = builder.Build();

// Global Exception Handling Middleware (standardized JSON ApiResponse with MSG01..MSG13)
app.UseMiddleware<GlobalExceptionMiddleware>();

// CORS MUST be placed before UseStaticFiles and UseHttpsRedirection to handle cross-origin browser requests properly
app.UseCors("WmmsCorsPolicy");

// Auto-seed database during development if needed
if (app.Environment.IsDevelopment())
{
    app.UseSwagger();
    app.UseSwaggerUI(c =>
    {
        c.SwaggerEndpoint("/swagger/v1/swagger.json", "WMMS API v1");
    });
}
else
{
    app.UseHttpsRedirection();
}

var webRootPath = string.IsNullOrWhiteSpace(app.Environment.WebRootPath)
    ? Path.Combine(app.Environment.ContentRootPath, "wwwroot")
    : app.Environment.WebRootPath;
WMMS.Infrastructure.Excel.OrderIntakeService.ConfiguredWebRootPath = webRootPath;
Directory.CreateDirectory(Path.Combine(webRootPath, "uploads", "products"));
app.UseStaticFiles();

var uploadsRoot = Path.Combine(app.Environment.ContentRootPath, "uploads");
Directory.CreateDirectory(uploadsRoot);
app.UseStaticFiles(new StaticFileOptions
{
    FileProvider = new Microsoft.Extensions.FileProviders.PhysicalFileProvider(uploadsRoot),
    RequestPath = "/uploads"
});

app.UseAuthentication();
app.UseAuthorization();

// Seed initial database records
using (var scope = app.Services.CreateScope())
{
    var services = scope.ServiceProvider;
    try
    {
        var context = services.GetRequiredService<WmmsDbContext>();
        await DbInitializer.SeedAsync(context);
    }
    catch (Exception ex)
    {
        var logger = services.GetRequiredService<ILogger<Program>>();
        logger.LogError(ex, "An error occurred while seeding the database.");
    }
}

app.MapControllers();
app.MapHub<WmmsNotificationHub>("/hubs/notifications");

app.Run();

/// <summary>
/// Cho phép WebApplicationFactory&lt;Program&gt; khởi tạo toàn bộ HTTP Pipeline phục vụ Integration Test.
/// </summary>
public partial class Program { }

/// <summary>
/// Chuẩn hóa toàn bộ giá trị DateTime (đặc biệt cột datetime2 có Kind = Unspecified từ SQL Server)
/// sang chuẩn ISO-8601 UTC có hậu tố "Z" khi serialize JSON, giúp Frontend tự động quy đổi chuẩn sang giờ Việt Nam (UTC+7).
/// </summary>
internal sealed class UtcDateTimeJsonConverter : System.Text.Json.Serialization.JsonConverter<DateTime>
{
    public override DateTime Read(ref System.Text.Json.Utf8JsonReader reader, Type typeToConvert, System.Text.Json.JsonSerializerOptions options)
    {
        var value = reader.GetDateTime();
        return value.Kind == DateTimeKind.Local ? value.ToUniversalTime() : DateTime.SpecifyKind(value, DateTimeKind.Utc);
    }

    public override void Write(System.Text.Json.Utf8JsonWriter writer, DateTime value, System.Text.Json.JsonSerializerOptions options)
    {
        var utc = value.Kind == DateTimeKind.Local
            ? value.ToUniversalTime()
            : DateTime.SpecifyKind(value, DateTimeKind.Utc);
        writer.WriteStringValue(utc);
    }
}
