using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using WMMS.Application.Common.Models;
using WMMS.Application.DTOs.MasterData;
using WMMS.Application.Interfaces.Services;
using WMMS.Domain.Constants;

namespace WMMS.API.Controllers;

/// <summary>
/// Controller Tra cứu Danh mục Khách hàng B2B (SC-06, GBR-05).
/// Chỉ cung cấp các thao tác tra cứu chỉ đọc (GET) dành cho SALES và OWNER;
/// thông tin khách hàng mới được tự động bóc tách từ tệp Excel PO và khởi tạo khi xác nhận đơn hàng (UC-30, UC-33).
/// </summary>
[Route("api/v1/customers")]
[Authorize]
public class CustomersController : MasterDataControllerBase
{
    private const string ReadRoles = $"{RoleConstants.Owner},{RoleConstants.Sales}";

    private readonly ICustomerService _customerService;

    /// <summary>
    /// Khởi tạo controller tra cứu khách hàng B2B.
    /// </summary>
    public CustomersController(ICustomerService customerService)
    {
        _customerService = customerService;
    }

    /// <summary>
    /// [SC-06]: Lấy danh sách khách hàng phân trang, hỗ trợ tìm kiếm từ khóa.
    /// </summary>
    /// <param name="filter">Bộ lọc chứa Search, Page, PageSize.</param>
    /// <param name="ct">Token hủy tác vụ.</param>
    /// <returns>Danh sách khách hàng phân trang.</returns>
    [HttpGet]
    [Authorize(Roles = ReadRoles)]
    [ProducesResponseType(typeof(ApiResponse<PagedResult<CustomerDto>>), StatusCodes.Status200OK)]
    public async Task<IActionResult> GetCustomersAsync([FromQuery] PartnerQueryFilterDto filter, CancellationToken ct)
    {
        var result = await _customerService.GetCustomersAsync(filter, ct);
        return Ok(ApiResponse<PagedResult<CustomerDto>>.Ok(result, "Tải danh sách khách hàng thành công."));
    }

    /// <summary>
    /// [SC-06]: Lấy thông tin chi tiết một khách hàng theo định danh ID.
    /// </summary>
    /// <param name="id">ID định danh khách hàng.</param>
    /// <param name="ct">Token hủy tác vụ.</param>
    /// <returns>Thông tin chi tiết khách hàng.</returns>
    [HttpGet("{id:long}")]
    [Authorize(Roles = ReadRoles)]
    [ProducesResponseType(typeof(ApiResponse<CustomerDto>), StatusCodes.Status200OK)]
    [ProducesResponseType(typeof(ApiResponse<object>), StatusCodes.Status404NotFound)]
    public async Task<IActionResult> GetCustomerByIdAsync([FromRoute] long id, CancellationToken ct)
    {
        var result = await _customerService.GetCustomerByIdAsync(id, ct);
        return Ok(ApiResponse<CustomerDto>.Ok(result, "Tải thông tin chi tiết khách hàng thành công."));
    }

    /// <summary>
    /// [SC-06]: Tra cứu thông tin khách hàng theo mã khách hàng (CustomerCode).
    /// </summary>
    /// <param name="customerCode">Mã khách hàng duy nhất.</param>
    /// <param name="ct">Token hủy tác vụ.</param>
    /// <returns>Thông tin chi tiết khách hàng.</returns>
    [HttpGet("by-code/{customerCode}")]
    [Authorize(Roles = ReadRoles)]
    [ProducesResponseType(typeof(ApiResponse<CustomerDto>), StatusCodes.Status200OK)]
    [ProducesResponseType(typeof(ApiResponse<object>), StatusCodes.Status404NotFound)]
    public async Task<IActionResult> GetCustomerByCodeAsync([FromRoute] string customerCode, CancellationToken ct)
    {
        var result = await _customerService.GetCustomerByCodeAsync(customerCode, ct);
        return Ok(ApiResponse<CustomerDto>.Ok(result, "Tra cứu khách hàng theo mã thành công."));
    }
}
