using System.Security.Claims;
using FluentValidation;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using WMMS.Application.Common.Models;
using WMMS.Application.Common.Security;
using WMMS.Application.DTOs.BomRouting;
using WMMS.Application.DTOs.ProductionQc;
using WMMS.Application.Interfaces.Services;
using WMMS.Domain.Constants;

namespace WMMS.API.Controllers;

/// <summary>
/// API Controller quản lý Bóc tách Định mức Nguyên vật liệu (BOM) &amp; Quy trình Sản xuất Động (Phân hệ 5 - QT-02, SC-10, SC-11, UC-36..UC-41).
/// </summary>
[ApiController]
[Route("api/v1/bom")]
[Authorize(Roles = $"{RoleConstants.Owner},{RoleConstants.Planner},{RoleConstants.Leader},{RoleConstants.Warehouse},{RoleConstants.Purchasing}")]
public class BomRoutingController : ControllerBase
{
    private const string BomWriteRoles = $"{RoleConstants.Owner},{RoleConstants.Planner}";
    private const string OwnerAdminRoles = $"{RoleConstants.Owner}";
    private readonly IBomRoutingService _bomRoutingService;
    private readonly IValidator<CreateBomRequestDto> _createBomValidator;
    private readonly IValidator<UpdateBomRequestDto> _updateBomValidator;
    private readonly IValidator<CalculateDemandRequestDto> _calculateDemandValidator;
    private readonly IValidator<ConfirmBomStagingRequestDto> _confirmStagingValidator;
    private readonly IValidator<RoutingConfigDto> _routingConfigValidator;

    public BomRoutingController(
        IBomRoutingService bomRoutingService,
        IValidator<CreateBomRequestDto> createBomValidator,
        IValidator<UpdateBomRequestDto> updateBomValidator,
        IValidator<CalculateDemandRequestDto> calculateDemandValidator,
        IValidator<ConfirmBomStagingRequestDto> confirmStagingValidator,
        IValidator<RoutingConfigDto> routingConfigValidator)
    {
        _bomRoutingService = bomRoutingService;
        _createBomValidator = createBomValidator;
        _updateBomValidator = updateBomValidator;
        _calculateDemandValidator = calculateDemandValidator;
        _confirmStagingValidator = confirmStagingValidator;
        _routingConfigValidator = routingConfigValidator;
    }

    /// <summary>
    /// Lấy thông tin chi tiết của một BOM theo bomId.
    /// </summary>
    [HttpGet("{bomId:long}")]
    public async Task<ActionResult<ApiResponse<BomDto>>> GetById(long bomId)
    {
        var bom = await _bomRoutingService.GetBomByIdAsync(bomId);
        if (bom == null)
        {
            return NotFound(ApiResponse<BomDto>.Fail($"BOM với ID {bomId} không tồn tại."));
        }
        return Ok(ApiResponse<BomDto>.Ok(bom));
    }

    /// <summary>
    /// Lấy thông tin BOM của một dòng sản phẩm đơn hàng (OrderItemId).
    /// </summary>
    [HttpGet("order-item/{orderItemId:long}")]
    public async Task<ActionResult<ApiResponse<BomDto>>> GetByOrderItemId(long orderItemId)
    {
        var bom = await _bomRoutingService.GetBomByOrderItemIdAsync(orderItemId);
        if (bom == null)
        {
            return NotFound(ApiResponse<BomDto>.Fail("Sản phẩm này trong đơn hàng chưa được thiết lập định mức vật tư (BOM)."));
        }
        return Ok(ApiResponse<BomDto>.Ok(bom));
    }

    /// <summary>
    /// QT-02: Kiểm tra sản phẩm đã có BOM sẵn trong hệ thống chưa để kế thừa (Inherited BOM &amp; Dynamic Routing).
    /// </summary>
    [HttpGet("check-product/{productId:long}")]
    public async Task<ActionResult<ApiResponse<InheritedBomDto>>> CheckProductBom(long productId)
    {
        var result = await _bomRoutingService.CheckExistingProductBomAsync(productId);
        return Ok(ApiResponse<InheritedBomDto>.Ok(result, result.HasExistingBom ? "Kế thừa BOM sẵn có thành công." : "Sản phẩm chưa có BOM, nạp quy trình mẫu."));
    }

    /// <summary>
    /// QT-02: Lấy danh mục sản phẩm trực quan (Visual Catalog) kèm quy trình sản xuất mẫu theo nhóm SP (Bàn, Ghế, Tủ...).
    /// </summary>
    /// <param name="category">Mã nhóm sản phẩm (tùy chọn).</param>
    /// <param name="onlyWithBom">Khi <c>true</c> (màn kế thừa BOM), chỉ trả về các sản phẩm đã có sẵn định mức BOM hoạt động.</param>
    [HttpGet("visual-catalog")]
    public async Task<ActionResult<ApiResponse<List<VisualCatalogProductDto>>>> GetVisualCatalog(
        [FromQuery] string? category = null,
        [FromQuery] bool onlyWithBom = false)
    {
        var catalog = await _bomRoutingService.GetVisualCatalogAsync(category, onlyWithBom);
        return Ok(ApiResponse<List<VisualCatalogProductDto>>.Ok(catalog));
    }

    /// <summary>
    /// QT-02: Lấy quy trình sản xuất mẫu (Default Routing) của sản phẩm.
    /// </summary>
    [HttpGet("default-routing/{productId:long}")]
    public async Task<ActionResult<ApiResponse<List<RoutingStageDto>>>> GetDefaultRouting(long productId)
    {
        var routing = await _bomRoutingService.GetDefaultRoutingAsync(productId);
        return Ok(ApiResponse<List<RoutingStageDto>>.Ok(routing));
    }

    /// <summary>
    /// UC-36 &amp; Screen 14: Lấy chi tiết quy trình công đoạn sản xuất (Dynamic Routing) của sản phẩm.
    /// Khi truyền <paramref name="orderItemId"/>, trạng thái khóa quy trình được xác định theo đúng vòng đời BOM của dòng hàng đó.
    /// </summary>
    /// <param name="productId">ID sản phẩm cần lấy quy trình.</param>
    /// <param name="orderItemId">ID dòng sản phẩm trong đơn hàng hiện tại (tùy chọn).</param>
    [HttpGet("routing/{productId:long}")]
    public async Task<ActionResult<ApiResponse<RoutingDto>>> GetProductRouting(
        long productId,
        [FromQuery] long? orderItemId = null)
    {
        var routing = await _bomRoutingService.GetProductRoutingAsync(productId, orderItemId);
        if (routing == null)
        {
            return NotFound(ApiResponse<RoutingDto>.Fail($"Sản phẩm với ID {productId} không tồn tại."));
        }
        return Ok(ApiResponse<RoutingDto>.Ok(routing, "Lấy thông tin quy trình sản xuất thành công."));
    }

    /// <summary>
    /// UC-37 &amp; BR-007 (Report 4 BOM01, Screen 14): Cấu hình quy trình sản xuất động (Dynamic Routing) &amp; trạm dừng kỹ thuật (Hold Points) cho sản phẩm.
    /// Cho phép Kỹ sư Kế hoạch / Kỹ sư BOM (Planner), Chủ xưởng (Owner) và Quản trị viên (Admin) cấu hình quy trình khi BOM chưa duyệt.
    /// </summary>
    /// <param name="productId">ID sản phẩm cần cấu hình quy trình.</param>
    /// <param name="request">Danh sách công đoạn sản xuất theo thứ tự.</param>
    /// <param name="orderItemId">ID dòng sản phẩm trong đơn hàng hiện tại để kiểm tra trạng thái khóa theo BOM của dòng hàng đó (tùy chọn).</param>
    [HttpPut("routing/{productId:long}")]
    [Authorize(Roles = BomWriteRoles)]
    public async Task<ActionResult<ApiResponse<RoutingDto>>> ConfigureDynamicRouting(
        long productId,
        [FromBody] RoutingConfigDto request,
        [FromQuery] long? orderItemId = null)
    {
        var validation = await _routingConfigValidator.ValidateAsync(request);
        if (!validation.IsValid)
        {
            return BadRequest(ApiResponse<RoutingDto>.Fail("Dữ liệu cấu hình quy trình sản xuất không hợp lệ.", validation.Errors.Select(e => e.ErrorMessage).ToList()));
        }

        long currentUserId = GetCurrentUserId();
        var result = await _bomRoutingService.SaveDynamicRoutingAsync(productId, request, currentUserId, orderItemId);
        return Ok(ApiResponse<RoutingDto>.Ok(result, "Cấu hình quy trình công đoạn sản xuất thành công."));
    }

    /// <summary>
    /// SC-18: Lấy danh mục Trạm gia công tiêu chuẩn của xưởng gỗ (Workstation Catalog).
    /// </summary>
    [HttpGet("workstations")]
    public ActionResult<ApiResponse<List<StandardWorkstationDto>>> GetWorkstations()
    {
        var workstations = _bomRoutingService.GetStandardWorkstations();
        return Ok(ApiResponse<List<StandardWorkstationDto>>.Ok(workstations, "Lấy danh mục trạm gia công thành công."));
    }

    /// <summary>
    /// SC-18: Lấy danh mục Cổng kiểm tra chất lượng &amp; Trạm dừng kỹ thuật bắt buộc (Quality Gates &amp; Hold Points Catalog).
    /// </summary>
    [HttpGet("quality-gates")]
    public ActionResult<ApiResponse<List<StandardQualityGateDto>>> GetQualityGates()
    {
        var gates = _bomRoutingService.GetStandardQualityGates();
        return Ok(ApiResponse<List<StandardQualityGateDto>>.Ok(gates, "Lấy danh mục cổng kiểm soát chất lượng thành công."));
    }

    /// <summary>
    /// QT-02 &amp; BR-002: Xem trước tính toán tổng nhu cầu nguyên vật liệu có hao hụt:
    /// GrossTotalDemand = (NetQtyPerUnit * OrderedQty) * (1 + ScrapRatePercent / 100)
    /// </summary>
    [HttpPost("calculate-demand")]
    public async Task<ActionResult<ApiResponse<CalculateDemandResponseDto>>> CalculateDemand([FromBody] CalculateDemandRequestDto request)
    {
        var validation = await _calculateDemandValidator.ValidateAsync(request);
        if (!validation.IsValid)
        {
            return BadRequest(ApiResponse<CalculateDemandResponseDto>.Fail("Dữ liệu tính toán không hợp lệ.", validation.Errors.Select(e => e.ErrorMessage).ToList()));
        }

        var result = await _bomRoutingService.CalculateGrossDemandAsync(request);
        return Ok(ApiResponse<CalculateDemandResponseDto>.Ok(result));
    }

    /// <summary>
    /// SC-10, QT-02, BR-001 &amp; BR-002: Bóc tách &amp; Khởi tạo BOM mới ở trạng thái Draft kèm quy trình tùy biến.
    /// </summary>
    [HttpPost]
    [Authorize(Roles = BomWriteRoles)]
    public async Task<ActionResult<ApiResponse<BomDto>>> CreateBom([FromBody] CreateBomRequestDto request)
    {
        var validation = await _createBomValidator.ValidateAsync(request);
        if (!validation.IsValid)
        {
            return BadRequest(ApiResponse<BomDto>.Fail("Dữ liệu BOM không hợp lệ.", validation.Errors.Select(e => e.ErrorMessage).ToList()));
        }

        long currentUserId = GetCurrentUserId();
        var result = await _bomRoutingService.CreateBomAsync(request, currentUserId);
        return CreatedAtAction(nameof(GetById), new { bomId = result.BomId }, ApiResponse<BomDto>.Ok(result, "Đã khởi tạo bản nháp định mức BOM thành công."));
    }

    /// <summary>
    /// SC-10: Cập nhật thông tin BOM (định mức, tỷ lệ hao hụt hoặc quy trình công đoạn).
    /// </summary>
    [HttpPut("{bomId:long}")]
    [Authorize(Roles = BomWriteRoles)]
    public async Task<ActionResult<ApiResponse<BomDto>>> UpdateBom(long bomId, [FromBody] UpdateBomRequestDto request)
    {
        var validation = await _updateBomValidator.ValidateAsync(request);
        if (!validation.IsValid)
        {
            return BadRequest(ApiResponse<BomDto>.Fail("Dữ liệu cập nhật không hợp lệ.", validation.Errors.Select(e => e.ErrorMessage).ToList()));
        }

        long currentUserId = GetCurrentUserId();
        var result = await _bomRoutingService.UpdateBomAsync(bomId, request, currentUserId);
        return Ok(ApiResponse<BomDto>.Ok(result, "Cập nhật định mức BOM thành công."));
    }

    /// <summary>
    /// QT-02, QT-03 &amp; SC-10: Phê duyệt / Chốt khóa BOM từ trạng thái DRAFT sang READY_FOR_PRODUCTION (nếu đủ tồn kho khả dụng)
    /// hoặc WAITING_FOR_MATERIALS (nếu thiếu vật tư) và ghi Audit Log (GBR-05).
    /// </summary>
    [HttpPatch("{bomId:long}/approve")]
    [Authorize(Roles = BomWriteRoles)]
    public async Task<ActionResult<ApiResponse<BomDto>>> ApproveBom(long bomId)
    {
        long currentUserId = GetCurrentUserId();
        var result = await _bomRoutingService.ApproveBomAsync(bomId, currentUserId);
        var message = result.BomStatus == Domain.Enums.BomStatusEnum.WAITING_FOR_MATERIALS
            ? "Đã chốt định mức BOM nhưng tồn kho chưa đủ nguyên vật liệu (Chưa đủ nguyên liệu). Vui lòng sang Đối chiếu tồn kho để giữ chỗ và lập yêu cầu mua hàng."
            : "Đã chốt và phê duyệt định mức BOM sẵn sàng cho sản xuất.";
        return Ok(ApiResponse<BomDto>.Ok(result, message));
    }

    /// <summary>
    /// SC-11 &amp; BR-011: Tải file Excel BOM lên vùng đệm Staging Grid UI với hỗ trợ ánh xạ cột động (Dynamic Column Mapping),
    /// tự khớp Sheet theo mã SKU sản phẩm và phát hiện vật tư lạ sẽ lưu thêm vào Master Data.
    /// </summary>
    /// <param name="file">Tệp Excel BOM (.xlsx, .xls).</param>
    /// <param name="orderItemId">ID dòng sản phẩm trong đơn hàng.</param>
    /// <param name="productId">ID sản phẩm đang lập BOM.</param>
    /// <param name="columnMappingJson">Chuỗi JSON cấu hình ánh xạ cột động (tùy chọn).</param>
    /// <param name="targetProductSku">Mã SKU sản phẩm để tự khớp đúng Sheet trong file nhiều sản phẩm (tùy chọn).</param>
    [HttpPost("staging-preview")]
    [Authorize(Roles = BomWriteRoles)]
    [RequestSizeLimit(10 * 1024 * 1024)]
    [Consumes("multipart/form-data")]
    public async Task<ActionResult<ApiResponse<BomStagingPreviewDto>>> PreviewStaging(
        IFormFile file,
        [FromForm] long orderItemId,
        [FromForm] long productId,
        [FromForm] string? columnMappingJson = null,
        [FromForm] string? targetProductSku = null)
    {
        if (file == null || file.Length == 0)
        {
            return BadRequest(ApiResponse<BomStagingPreviewDto>.Fail("Vui lòng chọn file Excel BOM hợp lệ (.xlsx, .xls)."));
        }

        if (!file.FileName.EndsWith(".xlsx", StringComparison.OrdinalIgnoreCase) &&
            !file.FileName.EndsWith(".xls", StringComparison.OrdinalIgnoreCase))
        {
            return BadRequest(ApiResponse<BomStagingPreviewDto>.Fail("Định dạng file không được hỗ trợ. Chỉ chấp nhận file Excel (.xlsx, .xls)."));
        }

        BomExcelColumnMappingDto? columnMapping = null;
        if (!string.IsNullOrWhiteSpace(columnMappingJson))
        {
            try
            {
                columnMapping = System.Text.Json.JsonSerializer.Deserialize<BomExcelColumnMappingDto>(
                    columnMappingJson,
                    new System.Text.Json.JsonSerializerOptions { PropertyNameCaseInsensitive = true });
            }
            catch
            {
                return BadRequest(ApiResponse<BomStagingPreviewDto>.Fail("Cấu hình ánh xạ cột Excel không đúng định dạng JSON hợp lệ."));
            }
        }

        using var stream = file.OpenReadStream();
        FileSignatureValidator.ValidateExcelStreamOrThrow(stream, file.FileName);
        var preview = await _bomRoutingService.PreviewBomExcelStagingAsync(stream, file.FileName, orderItemId, productId, columnMapping, targetProductSku);

        var msg = preview.HasErrors
            ? $"Tệp Excel có {preview.ErrorRows} dòng dữ liệu lỗi, vui lòng kiểm tra hoặc điều chỉnh ánh xạ cột trên bảng tạm."
            : preview.NewMaterialsCount > 0
                ? $"Đã đọc {preview.TotalRows} dòng từ sheet \"{preview.SheetName}\" (gồm {preview.NewMaterialsCount} vật tư mới sẽ tự động lưu thêm vào Master Data)."
                : $"Đã đọc {preview.TotalRows} dòng hợp lệ từ sheet \"{preview.SheetName}\", sẵn sàng xác nhận định mức BOM.";

        return Ok(ApiResponse<BomStagingPreviewDto>.Ok(preview, msg));
    }

    /// <summary>
    /// SC-11 &amp; BR-011: Xác nhận Confirm dữ liệu từ Staging Grid sau khi KHVT kiểm tra/sửa lỗi để lưu vào CSDL chính.
    /// </summary>
    [HttpPost("staging-confirm")]
    [Authorize(Roles = BomWriteRoles)]
    public async Task<ActionResult<ApiResponse<BomDto>>> ConfirmStaging([FromBody] ConfirmBomStagingRequestDto request)
    {
        var validation = await _confirmStagingValidator.ValidateAsync(request);
        if (!validation.IsValid)
        {
            return BadRequest(ApiResponse<BomDto>.Fail("Dữ liệu xác nhận định mức BOM không hợp lệ.", validation.Errors.Select(e => e.ErrorMessage).ToList()));
        }

        long currentUserId = GetCurrentUserId();
        var result = await _bomRoutingService.ConfirmBomStagingAsync(request, currentUserId);
        return Ok(ApiResponse<BomDto>.Ok(result, "Nhập định mức BOM thành công và đã lưu ở trạng thái bản nháp."));
    }

    /// <summary>
    /// Ghi nhận sự kiện thay đổi BOM trực tiếp vào Lịch sử thay đổi đơn hàng (GBR-05),
    /// dùng khi áp dụng file Excel hoặc thêm/sửa/xóa nguyên vật liệu mới ngay trên màn hình BOM.
    /// </summary>
    [HttpPost("change-events")]
    [Authorize(Roles = BomWriteRoles)]
    public async Task<ActionResult<ApiResponse<object>>> RecordBomChangeEvent([FromBody] RecordBomChangeEventRequestDto request)
    {
        long currentUserId = GetCurrentUserId();
        await _bomRoutingService.RecordBomChangeEventAsync(request, currentUserId);
        return Ok(ApiResponse<object>.Ok(new { recorded = true }, "Đã ghi nhận lịch sử thay đổi định mức BOM."));
    }

    private long GetCurrentUserId()
    {
        var claim = User.FindFirst(ClaimTypes.NameIdentifier)?.Value
                    ?? User.FindFirst("sub")?.Value;
        if (!string.IsNullOrWhiteSpace(claim) && long.TryParse(claim, out var userId))
        {
            return userId;
        }

        // Fallback to default user (Admin / Planner ID: 1) in development or when unauthenticated
        return 1;
    }
}
