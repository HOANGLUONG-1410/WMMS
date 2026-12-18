using WMMS.Application.Common.Helpers;

namespace WMMS.Application.DTOs.BomRouting;

/// <summary>
/// Đại diện cho một dòng dữ liệu chi tiết vật tư trong lưới kiểm tra tạm thời (BOM Staging Grid - SC-11, BR-011).
/// </summary>
public class BomStagingRowDto
{
    /// <summary>Số thứ tự dòng trên lưới kiểm tra tạm.</summary>
    public int RowIndex { get; set; }

    /// <summary>Mã nguyên vật liệu (khớp danh mục Master Data hoặc mã đề xuất cho vật tư mới).</summary>
    public string MaterialCode { get; set; } = string.Empty;

    /// <summary>Tên nguyên vật liệu hiển thị.</summary>
    public string MaterialName { get; set; } = string.Empty;

    /// <summary>Mã nhóm nguyên vật liệu (LUMBER, HARDWARE, FINISH_PAINT, PACKAGING).</summary>
    public string MaterialGroup { get; set; } = string.Empty;

    /// <summary>Nhãn Tiếng Việt tương ứng của nhóm nguyên vật liệu.</summary>
    public string MaterialGroupLabel => WmmsStatusLabelHelper.ToMaterialGroupLabel(MaterialGroup);

    /// <summary>Đơn vị tính của vật tư (M3, M2, PCS, Cái, Tấm, LITER...).</summary>
    public string UnitOfMeasure { get; set; } = string.Empty;

    /// <summary>Định mức tiêu hao cho 1 đơn vị sản phẩm sau quy đổi UOM.</summary>
    public decimal NetQtyPerUnit { get; set; }

    /// <summary>Tên cụm bán thành phẩm / nhóm cấu kiện bóc tách từ file Excel xưởng (ví dụ: phụ kiện sồi, phụ kiện veneer, phụ kiện lắp ráp).</summary>
    public string? SubAssemblyName { get; set; }

    /// <summary>Tên chi tiết cấu kiện trên bản vẽ (ví dụ: mặt, chân, xà chân, giằng, bệ chân, gương, giấy dán).</summary>
    public string? ComponentPartName { get; set; }

    /// <summary>Quy cách kích thước phôi chi tiết (<c>Dài x Bản x Dầy</c>) trước khi quy đổi sang đơn vị tồn kho.</summary>
    public string? ComponentDimensionSpec { get; set; }

    /// <summary>Quy cách vật tư sạch dùng để lưu vào trường <c>DimensionSpec</c> của Master Data khi tạo mới vật tư lạ.</summary>
    public string? DimensionSpec { get; set; }

    /// <summary>Số lượng chi tiết (thanh/tấm/cái) trên 1 sản phẩm trước khi quy đổi UOM.</summary>
    public decimal? RawPiecesPerUnit { get; set; }

    /// <summary>Tồn kho khả dụng hiện tại của vật tư để KHVT thấy ngay trên lưới Staging.</summary>
    public decimal AvailableStock { get; set; }

    /// <summary>Ghi chú kỹ thuật bổ sung cho dòng BOM.</summary>
    public string? Notes { get; set; }

    /// <summary>Khóa chính vật tư trong bảng <c>materials</c> nếu đã khớp Master Data (<c>null</c> nếu là vật tư mới).</summary>
    public long? ResolvedMaterialId { get; set; }

    /// <summary>Đánh dấu vật tư lạ chưa có trong danh mục Master Data và sẽ được tự động thêm mới khi xác nhận BOM.</summary>
    public bool IsNewMaterial { get; set; }

    /// <summary>Trạng thái hợp lệ của dòng dữ liệu trên lưới Staging.</summary>
    public bool IsValid { get; set; } = true;

    /// <summary>Danh sách thông báo lỗi Tiếng Việt (nếu dòng không hợp lệ).</summary>
    public List<string> Errors { get; set; } = new();
}

/// <summary>
/// Mô tả một cột thực tế được phát hiện tại dòng tiêu đề của sheet Excel để người dùng ánh xạ động trên UI.
/// </summary>
public class ExcelDetectedColumnDto
{
    /// <summary>Chỉ số cột (0-based).</summary>
    public int ColIndex { get; set; }

    /// <summary>Ký hiệu cột Excel (A, B, C, ..., AA).</summary>
    public string ColumnLetter { get; set; } = string.Empty;

    /// <summary>Nội dung tiêu đề tại dòng header.</summary>
    public string HeaderText { get; set; } = string.Empty;

    /// <summary>Giá trị mẫu lấy từ dòng dữ liệu hợp lệ đầu tiên của cột.</summary>
    public string SampleValue { get; set; } = string.Empty;
}

/// <summary>
/// Cấu hình ánh xạ cột động (Dynamic Column Mapping) cho phép người dùng tự chọn Sheet, dòng tiêu đề và vị trí cột theo thói quen riêng.
/// </summary>
public class BomExcelColumnMappingDto
{
    /// <summary>Tên Sheet cần đọc (nếu để trống hệ thống sẽ tự khớp theo mã SKU sản phẩm hoặc chọn sheet đầu tiên có dữ liệu).</summary>
    public string? SheetName { get; set; }

    /// <summary>Chế độ đọc bảng: <c>AUTO</c>, <c>STANDARD</c> (bảng vật tư trực tiếp) hoặc <c>WORKSHOP_DIMENSIONS</c> (sổ bóc tách kích thước phôi).</summary>
    public string? ParseMode { get; set; }

    /// <summary>Chỉ số dòng tiêu đề (1-based). Nếu để trống hệ thống sẽ tự dò trong 25 dòng đầu.</summary>
    public int? HeaderRowIndex { get; set; }

    /// <summary>Đơn vị mặc định của các cột kích thước không ghi hậu tố: <c>cm</c> (mặc định) hoặc <c>mm</c>.</summary>
    public string? DimensionUnit { get; set; }

    /// <summary>Chỉ số cột Mã NVL (0-based, chế độ STANDARD hoặc bổ sung cho WORKSHOP).</summary>
    public int? ColMaterialCode { get; set; }

    /// <summary>Chỉ số cột Tên NVL (0-based, chế độ STANDARD).</summary>
    public int? ColMaterialName { get; set; }

    /// <summary>Chỉ số cột Nhóm NVL (0-based, chế độ STANDARD).</summary>
    public int? ColMaterialGroup { get; set; }

    /// <summary>Chỉ số cột Đơn vị tính (0-based, chế độ STANDARD).</summary>
    public int? ColUnitOfMeasure { get; set; }

    /// <summary>Chỉ số cột Định mức / 1 SP (0-based, chế độ STANDARD).</summary>
    public int? ColNetQtyPerUnit { get; set; }

    /// <summary>Chỉ số cột Ghi chú (0-based).</summary>
    public int? ColNotes { get; set; }

    /// <summary>Chỉ số cột STT (0-based, chế độ WORKSHOP_DIMENSIONS).</summary>
    public int? ColStt { get; set; }

    /// <summary>Chỉ số cột Tên chi tiết / phụ kiện (0-based, chế độ WORKSHOP_DIMENSIONS).</summary>
    public int? ColPartName { get; set; }

    /// <summary>Chỉ số cột Chiều dài phôi (0-based, chế độ WORKSHOP_DIMENSIONS).</summary>
    public int? ColLength { get; set; }

    /// <summary>Chỉ số cột Bản rộng / Phi / Vuông (0-based, chế độ WORKSHOP_DIMENSIONS).</summary>
    public int? ColWidth { get; set; }

    /// <summary>Chỉ số cột Độ dày phôi (0-based, chế độ WORKSHOP_DIMENSIONS).</summary>
    public int? ColThickness { get; set; }

    /// <summary>Chỉ số cột Số lượng chi tiết / 1 SP hoặc Tỷ lệ (0-based, chế độ WORKSHOP_DIMENSIONS).</summary>
    public int? ColPiecesPerUnit { get; set; }
}

/// <summary>
/// Kết quả phân tích và xem trước dữ liệu BOM từ tệp Excel (SC-11, BR-011), kèm siêu dữ liệu phục vụ ánh xạ cột động trên giao diện.
/// </summary>
public class BomStagingPreviewDto
{
    /// <summary>Tên tệp Excel đã tải lên.</summary>
    public string FileName { get; set; } = string.Empty;

    /// <summary>Tên Sheet đang được phân tích.</summary>
    public string SheetName { get; set; } = string.Empty;

    /// <summary>Danh sách toàn bộ các Sheet có dữ liệu trong tệp Excel để người dùng chuyển đổi trực tiếp.</summary>
    public List<string> AvailableSheets { get; set; } = new();

    /// <summary>Chế độ đọc đang áp dụng (<c>STANDARD</c> hoặc <c>WORKSHOP_DIMENSIONS</c>).</summary>
    public string DetectedParseMode { get; set; } = "STANDARD";

    /// <summary>Chỉ số dòng tiêu đề đang sử dụng (1-based).</summary>
    public int DetectedHeaderRowIndex { get; set; } = 1;

    /// <summary>Danh sách cột thực tế tại dòng tiêu đề đang dùng để hiển thị dropdown ánh xạ trên UI.</summary>
    public List<ExcelDetectedColumnDto> DetectedColumns { get; set; } = new();

    /// <summary>Bản đồ ánh xạ cột đang được áp dụng (tự nhận diện hoặc theo lựa chọn người dùng).</summary>
    public BomExcelColumnMappingDto AppliedMapping { get; set; } = new();

    /// <summary>Tối đa 12 dòng dữ liệu thô đầu tiên của Sheet để người dùng quan sát và chọn lại dòng tiêu đề khi cần.</summary>
    public List<List<string>> RawPreviewRows { get; set; } = new();

    /// <summary>Mã SKU sản phẩm phát hiện được từ Sheet (nếu có).</summary>
    public string? DetectedProductSku { get; set; }

    /// <summary>Kích thước tổng thể sản phẩm phát hiện được từ Sheet (nếu có).</summary>
    public string? DetectedProductDimensions { get; set; }

    /// <summary>Tổng số dòng vật tư trích xuất được.</summary>
    public int TotalRows { get; set; }

    /// <summary>Số dòng hợp lệ sẵn sàng lưu BOM.</summary>
    public int ValidRows { get; set; }

    /// <summary>Số dòng có lỗi cần chỉnh sửa.</summary>
    public int ErrorRows { get; set; }

    /// <summary>Số dòng là vật tư lạ (chưa có trong Master Data) sẽ được tự động thêm mới khi xác nhận.</summary>
    public int NewMaterialsCount { get; set; }

    /// <summary>Cờ báo hiệu bảng tạm còn dòng lỗi hay không.</summary>
    public bool HasErrors => ErrorRows > 0;

    /// <summary>Danh sách các dòng dữ liệu vật tư trên lưới Staging.</summary>
    public List<BomStagingRowDto> Rows { get; set; } = new();
}

/// <summary>
/// Yêu cầu xác nhận lưu dữ liệu từ lưới BOM Staging xuống CSDL chính (SC-11, BR-011).
/// </summary>
public class ConfirmBomStagingRequestDto
{
    /// <summary>ID dòng sản phẩm trong đơn hàng cần lập/cập nhật BOM.</summary>
    public long OrderItemId { get; set; }

    /// <summary>ID sản phẩm tương ứng.</summary>
    public long ProductId { get; set; }

    /// <summary>Tỷ lệ hao hụt dự phòng (%) áp dụng cho BOM (3% - 15%).</summary>
    public decimal ScrapRatePercent { get; set; } = 3.00m;

    /// <summary>Danh sách các dòng vật tư đã kiểm tra/chỉnh sửa trên lưới Staging.</summary>
    public List<BomStagingRowDto> Rows { get; set; } = new();
}
