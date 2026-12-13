using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.Tokens;
using Microsoft.OpenApi.Models;
using WMMS.API.Hubs;
using WMMS.API.Middlewares;
using WMMS.API.Schedulers;
using WMMS.Application;
using WMMS.Application.Common.Models;
using WMMS.Application.Interfaces.External;
using WMMS.Domain.Constants;
using WMMS.Infrastructure;
using WMMS.Infrastructure.Persistence;
using WMMS.Infrastructure.Persistence.Seed;
using WMMS.Infrastructure.Storage;

var builder = WebApplication.CreateBuilder(args);

var webRootPath = string.IsNullOrWhiteSpace(builder.Environment.WebRootPath)
    ? Path.Combine(builder.Environment.ContentRootPath, "wwwroot")
    : builder.Environment.WebRootPath;

var storageOptions = new LocalFileStorageOptions
{
    WebRootPath = webRootPath,
    ContentRootPath = builder.Environment.ContentRootPath
};

// 1. Composition Root: Đăng ký tầng Application & Infrastructure qua DependencyInjection mở rộng
builder.Services.AddApplicationServices();
builder.Services.AddInfrastructureServices(builder.Configuration, storageOptions);

// 2. Presentation Layer: SignalR Real-time Hub & Background Scheduler (JOB-01)
builder.Services.AddSignalR();
builder.Services.AddScoped<IRealtimeNotificationDispatcher, SignalRRealtimeNotificationDispatcher>();
builder.Services.AddHostedService<AccountUnlockBackgroundService>();

// 3. JWT Authentication (Fail-fast ở Production nếu thiếu hoặc dùng khóa mặc định không an toàn - BR-SEC-01)
var jwtSettings = builder.Configuration.GetSection("JwtSettings");
var configuredSecretKey = jwtSettings["SecretKey"];
if (!builder.Environment.IsDevelopment())
{
    const string insecureRepoDefaultKey = "WMMS_SECRET_KEY_WOODEN_MANUFACTURING_MANAGEMENT_SYSTEM_2026_SECURITY_KEY";
    const string insecureFallbackKey = "WMMS_DEFAULT_FALLBACK_KEY_AT_LEAST_32_CHARS_LONG";
    if (string.IsNullOrWhiteSpace(configuredSecretKey) ||
        configuredSecretKey.Length < 32 ||
        string.Equals(configuredSecretKey, insecureRepoDefaultKey, StringComparison.Ordinal) ||
        string.Equals(configuredSecretKey, insecureFallbackKey, StringComparison.Ordinal))
    {
        throw new InvalidOperationException(
            "Cấu hình bảo mật nghiêm trọng: JwtSettings:SecretKey chưa được thiết lập khóa riêng an toàn (>= 32 ký tự) cho môi trường Production.");
    }
}

var secretKey = !string.IsNullOrWhiteSpace(configuredSecretKey)
    ? configuredSecretKey
    : "WMMS_DEFAULT_FALLBACK_KEY_AT_LEAST_32_CHARS_LONG";

builder.Services.AddAuthentication(options =>
{
    options.DefaultAuthenticateScheme = JwtBearerDefaults.AuthenticationScheme;
    options.DefaultChallengeScheme = JwtBearerDefaults.AuthenticationScheme;
})
.AddJwtBearer(options =>
{
    options.RequireHttpsMetadata = !builder.Environment.IsDevelopment();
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

// 3b. IP Rate Limiting chống vét cạn mật khẩu & OTP trên nhóm API xác thực (BR-SEC-02, BR-SEC-03)
var authPermitLimit = builder.Configuration.GetValue<int?>(
    "RateLimiting:AuthPermitLimitPerMinute") ?? (builder.Environment.IsDevelopment() ? 500 : 15);

builder.Services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    options.OnRejected = async (context, cancellationToken) =>
    {
        context.HttpContext.Response.StatusCode = StatusCodes.Status429TooManyRequests;
        context.HttpContext.Response.ContentType = "application/json";
        var payload = ApiResponse<object>.Fail(
            "Hệ thống nhận quá nhiều yêu cầu xác thực từ địa chỉ IP của bạn. Vui lòng thử lại sau 1 phút.",
            new List<string> { MessageCodes.Msg09RateLimitExceeded },
            MessageCodes.Msg09RateLimitExceeded);

        await context.HttpContext.Response.WriteAsync(
            JsonSerializer.Serialize(payload, new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.CamelCase }),
            cancellationToken);
    };

    options.AddPolicy("AuthEndpoints", httpContext =>
    {
        var clientIp = httpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown";
        return RateLimitPartition.GetFixedWindowLimiter(
            partitionKey: clientIp,
            factory: _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = authPermitLimit,
                Window = TimeSpan.FromMinutes(1),
                QueueProcessingOrder = QueueProcessingOrder.OldestFirst,
                QueueLimit = 0,
                AutoReplenishment = true
            });
    });
});

// 4. CORS & Reverse Proxy Forwarded Headers (Nginx -> Kestrel)
builder.Services.Configure<ForwardedHeadersOptions>(options =>
{
    options.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
    options.KnownNetworks.Clear();
    options.KnownProxies.Clear();
});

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

// Đọc X-Forwarded-Proto / X-Forwarded-For từ Nginx Reverse Proxy để Request.IsHttps và IP thật chính xác
app.UseForwardedHeaders();

// Global Exception Handling Middleware (standardized JSON ApiResponse with MSG01..MSG13)
app.UseMiddleware<GlobalExceptionMiddleware>();

// CORS MUST be placed before UseRateLimiter and UseStaticFiles to handle cross-origin browser requests properly
app.UseCors("WmmsCorsPolicy");
app.UseRateLimiter();

// Auto-seed database during development if needed
if (app.Environment.IsDevelopment())
{
    app.UseSwagger();
    app.UseSwaggerUI(c =>
    {
        c.SwaggerEndpoint("/swagger/v1/swagger.json", "WMMS API v1");
    });
}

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

// Tự động chạy EF Core Migration (với retry khi SQL Server container đang khởi động) và Seed dữ liệu
using (var scope = app.Services.CreateScope())
{
    var services = scope.ServiceProvider;
    var logger = services.GetRequiredService<ILogger<Program>>();
    try
    {
        var context = services.GetRequiredService<WmmsDbContext>();
        if (context.Database.IsRelational() &&
            context.Database.ProviderName?.Contains("SqlServer", StringComparison.OrdinalIgnoreCase) == true)
        {
            const int maxRetries = 10;
            for (var attempt = 1; attempt <= maxRetries; attempt++)
            {
                try
                {
                    var canConnect = await context.Database.CanConnectAsync();
                    var shouldRunMigrations = true;

                    if (canConnect)
                    {
                        await using var conn = context.Database.GetDbConnection();
                        if (conn.State != System.Data.ConnectionState.Open)
                        {
                            await conn.OpenAsync();
                        }

                        await using var checkCmd = conn.CreateCommand();
                        checkCmd.CommandText = @"
                            SELECT CASE
                                WHEN OBJECT_ID(N'[users]', N'U') IS NOT NULL
                                 AND OBJECT_ID(N'[__EFMigrationsHistory]', N'U') IS NULL
                                THEN 0 ELSE 1 END";
                        var scalar = await checkCmd.ExecuteScalarAsync();
                        shouldRunMigrations = Convert.ToInt32(scalar) == 1;
                    }

                    if (shouldRunMigrations)
                    {
                        await context.Database.MigrateAsync();
                    }
                    break;
                }
                catch (Exception ex) when (attempt < maxRetries)
                {
                    logger.LogWarning(ex, "Database not ready yet (attempt {Attempt}/{MaxRetries}). Retrying in 3s...", attempt, maxRetries);
                    await Task.Delay(TimeSpan.FromSeconds(3));
                }
            }
        }

        await DbInitializer.SeedAsync(context);
    }
    catch (Exception ex)
    {
        logger.LogError(ex, "An error occurred while migrating or seeding the database.");
    }
}

app.MapGet("/health", () => Results.Ok(new { status = "ok", utc = DateTime.UtcNow })).AllowAnonymous();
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
