using WMMS.Application.Common.Helpers;

namespace WMMS.Application.DTOs.Warehouse;

// =============================================================================
// DTO Nhập kho theo đơn mua hàng PO (GRN) & Phân bổ tự động vào Staging (SC-17, UC-56, UC-57, BR-WHS-01)
// =============================================================================

/// <summary>Một dòng vật tư thực nhận trong phiếu nhập kho (GRN).</summary>
public class GoodsReceiptLineRequestDto
{
    /// <summary>Mã vật tư (phải thuộc đơn PO).</summary>
    public long MaterialId { get; set; }

    /// <summary>Số lượng thực nhận (ReceivedQty). Không được âm hoặc để trống (MSG-WHS-02).</summary>
    public decimal ReceivedQty { get; set; }
}

/// <summary>Yêu cầu Commit phiếu nhập kho theo PO (POST /api/v1/warehouse/goods-receipts).</summary>
public class CommitGoodsReceiptRequestDto
{
    public long PoId { get; set; }
    public List<GoodsReceiptLineRequestDto> Lines { get; set; } = new();

    /// <summary>Ghi chú / số hóa đơn giao hàng của NCC (tùy chọn).</summary>
    public string? Note { get; set; }
}

/// <summary>Kết quả đối chiếu số lượng thực nhận với đơn PO cho từng dòng.</summary>
public class GoodsReceiptLineResultDto
{
    public long MaterialId { get; set; }
    public string MaterialCode { get; set; } = string.Empty;
    public string MaterialName { get; set; } = string.Empty;
    public string UnitOfMeasure { get; set; } = string.Empty;
    public decimal OrderedQty { get; set; }
    public decimal PreviouslyReceivedQty { get; set; }
    public decimal ReceivedQty { get; set; }
    public decimal TotalReceivedQty { get; set; }
    public decimal RemainingQty { get; set; }
    public decimal PhysicalQtyAfter { get; set; }
    public decimal AllocatedQtyAfter { get; set; }
    public decimal AvailableQtyAfter { get; set; }
}

/// <summary>Một lượt phân bổ tự động vật tư mới về vào khu vực Staging cho đơn hàng đang chờ.</summary>
public class AutoAllocationResultDto
{
    public long AllocationId { get; set; }
    public long OrderId { get; set; }
    public string PoNumber { get; set; } = string.Empty;
    public string SpaceKey { get; set; } = string.Empty;
    public DateTime EtdDate { get; set; }
    public long OrderItemId { get; set; }
    public long MaterialId { get; set; }
    public string MaterialCode { get; set; } = string.Empty;
    public decimal AllocatedNowQty { get; set; }
    public decimal RequiredQty { get; set; }
    public decimal ReservedQty { get; set; }
    public decimal ShortageQty { get; set; }
}

/// <summary>Kết quả Commit GRN: đối chiếu PO, tồn kho mới, danh sách phân bổ tự động.</summary>
public class GoodsReceiptResultDto
{
    public long GrnId { get; set; }
    public string GrnCode { get; set; } = string.Empty;
    public long PoId { get; set; }
    public string PoCode { get; set; } = string.Empty;
    public string PoStatus { get; set; } = string.Empty;
    public string PoStatusLabel => WmmsStatusLabelHelper.ToPoStatusLabel(PoStatus);
    public string GrnStatus { get; set; } = string.Empty;
    public string GrnStatusLabel => WmmsStatusLabelHelper.ToGrnStatusLabel(GrnStatus);
    public DateTime CommittedAt { get; set; }
    public List<GoodsReceiptLineResultDto> Lines { get; set; } = new();
    public List<AutoAllocationResultDto> Allocations { get; set; } = new();

    /// <summary>Số đơn hàng (order item) được phân bổ vật tư mới về.</summary>
    public int AllocatedOrderCount { get; set; }

    /// <summary>Danh sách mã đơn hàng đã đủ 100% vật tư → BOM chuyển READY_FOR_PRODUCTION.</summary>
    public List<string> ReadyOrderPoNumbers { get; set; } = new();
}

/// <summary>Dòng chi tiết đơn PO còn chờ nhận hàng.</summary>
public class OpenPurchaseOrderLineDto
{
    public long MaterialId { get; set; }
    public string MaterialCode { get; set; } = string.Empty;
    public string MaterialName { get; set; } = string.Empty;
    public string UnitOfMeasure { get; set; } = string.Empty;
    public decimal OrderedQty { get; set; }
    public decimal ReceivedQty { get; set; }
    public decimal RemainingQty { get; set; }
}

/// <summary>Đơn PO đang mở (ISSUED / PARTIALLY_RECEIVED) để Thủ kho tra cứu khi nhập kho.</summary>
public class OpenPurchaseOrderDto
{
    public long PoId { get; set; }
    public string PoCode { get; set; } = string.Empty;
    public string SupplierName { get; set; } = string.Empty;
    public string PoStatus { get; set; } = string.Empty;
    public string PoStatusLabel => WmmsStatusLabelHelper.ToPoStatusLabel(PoStatus);
    public DateTime IssueDate { get; set; }
    /// <summary>Ngày giao sớm nhất trong các dòng vật tư của đơn PO.</summary>
    public DateTime? EarliestDeliveryDate { get; set; }
    /// <summary>Ngày giao muộn nhất (Hạn chót) cam kết của đơn PO.</summary>
    public DateTime ExpectedArrivalDate { get; set; }
    public List<OpenPurchaseOrderLineDto> Lines { get; set; } = new();
}

/// <summary>Bộ lọc truy vấn lịch sử phiếu nhập kho theo PO &amp; ngày nhận (SC-17, UC-56).</summary>
public class GoodsReceiptHistoryFilterDto
{
    /// <summary>Lọc theo ID đơn mua hàng (PO).</summary>
    public long? PoId { get; set; }

    /// <summary>Từ khóa tìm theo mã GRN, mã PO hoặc tên nhà cung cấp.</summary>
    public string? Search { get; set; }

    /// <summary>Từ ngày nhận hàng.</summary>
    public DateTime? FromDate { get; set; }

    /// <summary>Đến ngày nhận hàng.</summary>
    public DateTime? ToDate { get; set; }

    public int Page { get; set; } = 1;
    public int PageSize { get; set; } = 20;
}

/// <summary>Chi tiết một dòng vật tư đã nhập trong một lần nhận hàng (GRN).</summary>
public class GoodsReceiptHistoryLineDto
{
    public long MaterialId { get; set; }
    public string MaterialCode { get; set; } = string.Empty;
    public string MaterialName { get; set; } = string.Empty;
    public string UnitOfMeasure { get; set; } = string.Empty;
    public decimal ReceivedQty { get; set; }
}

/// <summary>Thông tin một phiếu nhập kho (GRN) kèm ngày nhận thực tế và danh sách vật tư đã nhận (SC-17, UC-56).</summary>
public class GoodsReceiptHistoryDto
{
    public long GrnId { get; set; }
    public string GrnCode { get; set; } = string.Empty;
    public long PoId { get; set; }
    public string PoCode { get; set; } = string.Empty;
    public string SupplierName { get; set; } = string.Empty;
    public string PoStatus { get; set; } = string.Empty;
    public string PoStatusLabel => WmmsStatusLabelHelper.ToPoStatusLabel(PoStatus);
    public long WarehouseKeeperId { get; set; }
    public string WarehouseKeeperName { get; set; } = string.Empty;
    public DateTime CommittedAt { get; set; }
    public DateTime ReceivedDate => CommittedAt.Date;
    public decimal TotalReceivedQty { get; set; }
    public List<GoodsReceiptHistoryLineDto> Lines { get; set; } = new();
}

/// <summary>Bộ lọc lịch sử nhập &amp; xuất vật liệu kho theo từng ngày (SC-17, UC-56, UC-59).</summary>
public class WarehouseHistoryFilterDto
{
    /// <summary>Lọc theo loại giao dịch: IN_RECEIPT (nhập kho), OUT_ISSUE (xuất kho) hoặc IN_RETURN (trả nguyên liệu). Để trống để lấy tất cả.</summary>
    public string? TxType { get; set; }

    /// <summary>Từ khóa tìm theo mã phiếu GRN, mã đơn PO/khách, mã hoặc tên vật tư.</summary>
    public string? Search { get; set; }

    public DateTime? FromDate { get; set; }
    public DateTime? ToDate { get; set; }
    public int Page { get; set; } = 1;
    public int PageSize { get; set; } = 20;
}

/// <summary>Một dòng log nhập hoặc xuất vật liệu trong lịch sử kho hàng ngày (SC-17, UC-56, UC-59).</summary>
public class WarehouseHistoryEntryDto
{
    public long TransactionId { get; set; }
    public DateTime CreatedAt { get; set; }
    public string TxType { get; set; } = string.Empty;
    public string TxTypeLabel { get; set; } = string.Empty;
    public string ReferenceCode { get; set; } = string.Empty;
    public string? PoCode { get; set; }
    public long MaterialId { get; set; }
    public string MaterialCode { get; set; } = string.Empty;
    public string MaterialName { get; set; } = string.Empty;
    public string UnitOfMeasure { get; set; } = string.Empty;
    public decimal Quantity { get; set; }
    public string? ActorName { get; set; }
}

/// <summary>Nhóm lịch sử nhập &amp; xuất vật liệu theo từng ngày (SC-17, UC-56, UC-59).</summary>
public class WarehouseDailyHistoryGroupDto
{
    public DateTime Date { get; set; }
    public int TotalReceiptsCount { get; set; }
    public int TotalIssuesCount { get; set; }
    public int TotalReturnsCount { get; set; }
    public List<WarehouseHistoryEntryDto> Items { get; set; } = new();
}
