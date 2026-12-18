using System.Data;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using ExcelDataReader;
using OfficeOpenXml;
using WMMS.Application.Common.Helpers;
using WMMS.Application.DTOs.BomRouting;
using WMMS.Application.Interfaces.External;

namespace WMMS.Infrastructure.Excel;

/// <summary>
/// Bộ bóc tách file Excel BOM hoàn toàn động (Dynamic Excel BOM Parser - SC-11, BR-011).
/// Hỗ trợ:
/// 1. File nhiều Sheet (tự khớp Sheet theo SKU sản phẩm hoặc theo Sheet người dùng chọn).
/// 2. Ánh xạ cột động theo thói quen người dùng (<see cref="BomExcelColumnMappingDto"/>) mà không phụ thuộc form cố định.
/// 3. Sổ bóc tách kích thước phôi xưởng mộc (<c>cm / mm / li</c>, <c>phi X</c>, <c>Vuông X</c>, cột <c>Tỷ lệ</c> / <c>SL/1 SP</c>).
/// 4. Nhận diện vật tư lạ ngoài danh mục (như Gương, Giấy Dán, Kính, Khung sắt, Chốt...) với ĐVT rời rạc <c>Tấm</c>/<c>Cái</c> để lưu thêm vào Master Data.
/// </summary>
public class ExcelBomParser : IExcelBomParser
{
    static ExcelBomParser()
    {
        Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
    }

    /// <inheritdoc />
    public Task<BomStagingPreviewDto> ParseBomExcelAsync(
        Stream fileStream,
        string fileName,
        BomExcelColumnMappingDto? columnMapping = null,
        string? targetProductSku = null)
    {
        ExcelPackage.LicenseContext = LicenseContext.NonCommercial;

        var result = new BomStagingPreviewDto
        {
            FileName = fileName
        };

        var allSheets = ReadAllNonEmptySheets(fileStream, fileName);
        if (allSheets.Count == 0)
        {
            return Task.FromResult(result);
        }

        result.AvailableSheets = allSheets.Select(s => s.Name).ToList();

        // Chọn Sheet: ưu tiên 100% lựa chọn người dùng -> tự khớp mã SKU sản phẩm -> sheet đầu tiên có dữ liệu
        var selectedSheet = SelectTargetSheet(allSheets, columnMapping?.SheetName, targetProductSku);
        result.SheetName = selectedSheet.Name;
        var grid = selectedSheet.Grid;

        if (grid.Count == 0)
        {
            return Task.FromResult(result);
        }

        // Trích xuất tối đa 12 dòng đầu tiên (tối đa 16 cột) để Frontend hiển thị cho người dùng chọn dòng tiêu đề nếu muốn
        result.RawPreviewRows = BuildRawPreviewRows(grid, maxRows: 12, maxCols: 16);

        var requestedMode = (columnMapping?.ParseMode ?? "AUTO").Trim().ToUpperInvariant();
        bool useWorkshopMode = requestedMode switch
        {
            "WORKSHOP_DIMENSIONS" => true,
            "STANDARD" => false,
            _ => IsWorkshopComponentBreakdownFormat(grid, columnMapping?.HeaderRowIndex)
        };

        if (useWorkshopMode)
        {
            result.DetectedParseMode = "WORKSHOP_DIMENSIONS";
            ParseWorkshopComponentBreakdown(grid, result, columnMapping);
        }
        else
        {
            result.DetectedParseMode = "STANDARD";
            ParseStandardTabularBom(grid, result, columnMapping);
        }

        result.TotalRows = result.Rows.Count;
        result.ValidRows = result.Rows.Count(r => r.IsValid);
        result.ErrorRows = result.Rows.Count(r => !r.IsValid);
        result.NewMaterialsCount = result.Rows.Count(r => r.IsNewMaterial);

        return Task.FromResult(result);
    }

    private sealed record SheetGrid(string Name, List<List<string>> Grid);

    private static List<SheetGrid> ReadAllNonEmptySheets(Stream fileStream, string fileName)
    {
        var sheets = new List<SheetGrid>();

        using var ms = new MemoryStream();
        if (fileStream.CanSeek)
        {
            fileStream.Position = 0;
        }
        fileStream.CopyTo(ms);
        ms.Position = 0;

        var headerBytes = new byte[8];
        var bytesRead = ms.Read(headerBytes, 0, headerBytes.Length);
        ms.Position = 0;

        bool isLegacyXls = (bytesRead >= 4 &&
                            headerBytes[0] == 0xD0 &&
                            headerBytes[1] == 0xCF &&
                            headerBytes[2] == 0x11 &&
                            headerBytes[3] == 0xE0)
                           || fileName.EndsWith(".xls", StringComparison.OrdinalIgnoreCase);

        if (!isLegacyXls)
        {
            try
            {
                using var package = new ExcelPackage(ms);
                foreach (var ws in package.Workbook.Worksheets)
                {
                    if (ws.Dimension == null)
                    {
                        continue;
                    }

                    int maxRows = Math.Min(ws.Dimension.Rows, 2000);
                    int maxCols = Math.Min(ws.Dimension.Columns, 40);
                    var rows = new List<List<string>>(maxRows);
                    bool hasAnyContent = false;
                    int lastNonEmptyRowIdx = -1;

                    for (int r = 1; r <= maxRows; r++)
                    {
                        var rowCells = new List<string>(maxCols);
                        bool rowHasContent = false;
                        for (int c = 1; c <= maxCols; c++)
                        {
                            var text = ws.Cells[r, c].Text?.Trim() ?? string.Empty;
                            if (!string.IsNullOrWhiteSpace(text))
                            {
                                rowHasContent = true;
                                hasAnyContent = true;
                            }
                            rowCells.Add(text);
                        }

                        rows.Add(rowCells);
                        if (rowHasContent)
                        {
                            lastNonEmptyRowIdx = rows.Count - 1;
                        }
                    }

                    if (hasAnyContent && lastNonEmptyRowIdx >= 0)
                    {
                        if (lastNonEmptyRowIdx + 1 < rows.Count)
                        {
                            rows = rows.Take(lastNonEmptyRowIdx + 1).ToList();
                        }
                        sheets.Add(new SheetGrid(ws.Name, rows));
                    }
                }

                if (sheets.Count > 0)
                {
                    return sheets;
                }
            }
            catch
            {
                // Fallback sang ExcelDataReader bên dưới nếu EPPlus không đọc được
                ms.Position = 0;
            }
        }

        ms.Position = 0;
        using var reader = ExcelReaderFactory.CreateReader(ms);
        var dataSet = reader.AsDataSet(new ExcelDataSetConfiguration
        {
            ConfigureDataTable = _ => new ExcelDataTableConfiguration
            {
                UseHeaderRow = false
            }
        });

        foreach (DataTable table in dataSet.Tables)
        {
            if (table.Rows.Count == 0 || table.Columns.Count == 0)
            {
                continue;
            }

            int maxRows = Math.Min(table.Rows.Count, 2000);
            int maxCols = Math.Min(table.Columns.Count, 40);
            var grid = new List<List<string>>(maxRows);
            bool hasAnyContent = false;
            int lastNonEmptyRowIdx = -1;

            for (int r = 0; r < maxRows; r++)
            {
                var rowList = new List<string>(maxCols);
                bool rowHasContent = false;
                for (int c = 0; c < maxCols; c++)
                {
                    var val = Convert.ToString(table.Rows[r][c], CultureInfo.InvariantCulture)?.Trim() ?? string.Empty;
                    if (!string.IsNullOrWhiteSpace(val))
                    {
                        rowHasContent = true;
                        hasAnyContent = true;
                    }
                    rowList.Add(val);
                }

                grid.Add(rowList);
                if (rowHasContent)
                {
                    lastNonEmptyRowIdx = grid.Count - 1;
                }
            }

            if (hasAnyContent && lastNonEmptyRowIdx >= 0)
            {
                if (lastNonEmptyRowIdx + 1 < grid.Count)
                {
                    grid = grid.Take(lastNonEmptyRowIdx + 1).ToList();
                }
                sheets.Add(new SheetGrid(table.TableName, grid));
            }
        }

        return sheets;
    }

    private static SheetGrid SelectTargetSheet(List<SheetGrid> sheets, string? requestedSheetName, string? targetProductSku)
    {
        if (!string.IsNullOrWhiteSpace(requestedSheetName))
        {
            var exact = sheets.FirstOrDefault(s =>
                string.Equals(s.Name, requestedSheetName, StringComparison.OrdinalIgnoreCase) ||
                string.Equals(s.Name.Trim(), requestedSheetName.Trim(), StringComparison.OrdinalIgnoreCase));
            if (exact != null)
            {
                return exact;
            }
        }

        if (!string.IsNullOrWhiteSpace(targetProductSku))
        {
            var skuNorm = targetProductSku.Trim();
            // 1. Khớp chính xác tên sheet (bỏ khoảng trắng thừa)
            var exactSkuSheet = sheets.FirstOrDefault(s =>
                string.Equals(s.Name.Trim(), skuNorm, StringComparison.OrdinalIgnoreCase));
            if (exactSkuSheet != null)
            {
                return exactSkuSheet;
            }

            // 2. Khớp tên sheet bắt đầu hoặc chứa mã SKU (ví dụ: "880506 (2)" khớp "880506", "880511 lý" khớp "880511")
            var partialSkuSheet = sheets.FirstOrDefault(s =>
                s.Name.Trim().Contains(skuNorm, StringComparison.OrdinalIgnoreCase));
            if (partialSkuSheet != null)
            {
                return partialSkuSheet;
            }
        }

        return sheets[0];
    }

    private static List<List<string>> BuildRawPreviewRows(List<List<string>> grid, int maxRows, int maxCols)
    {
        var preview = new List<List<string>>();
        int limit = Math.Min(grid.Count, maxRows);
        for (int r = 0; r < limit; r++)
        {
            var row = grid[r];
            int colLimit = Math.Min(row.Count, maxCols);
            var trimmed = new List<string>(colLimit);
            for (int c = 0; c < colLimit; c++)
            {
                trimmed.Add(Regex.Replace(row[c] ?? string.Empty, @"\s+", " ").Trim());
            }
            preview.Add(trimmed);
        }
        return preview;
    }

    private static bool IsWorkshopComponentBreakdownFormat(List<List<string>> grid, int? explicitHeaderRow1Based)
    {
        int startRow = 0;
        int endRow = Math.Min(25, grid.Count);

        if (explicitHeaderRow1Based is > 0 && explicitHeaderRow1Based.Value <= grid.Count)
        {
            startRow = explicitHeaderRow1Based.Value - 1;
            endRow = startRow + 1;
        }

        for (int r = startRow; r < endRow; r++)
        {
            if (IsWorkshopHeaderRow(grid[r]))
            {
                return true;
            }
        }

        return false;
    }

    private static bool IsWorkshopHeaderRow(List<string> row)
    {
        var cellsNorm = row
            .Select(v => NormalizeKey(v))
            .Where(v => !string.IsNullOrWhiteSpace(v))
            .ToList();

        if (cellsNorm.Count < 3)
        {
            return false;
        }

        bool hasDim = cellsNorm.Any(c => c == "dai" || c.Contains("chieu dai")) &&
                      cellsNorm.Any(c => c == "ban" || c == "rong" || c.Contains("ban rong") || c.Contains("chieu rong"));

        bool hasPartOrQty = cellsNorm.Any(c => c == "ten" || c.Contains("ten phu kien") || c.Contains("ten chi tiet") || c.Contains("chi tiet")) ||
                            cellsNorm.Any(c => c.Contains("mot sp") || c.Contains("1 sp") || c == "ty le" || c == "ti le" || c.Contains("van day") || c == "day");

        return hasDim && hasPartOrQty;
    }

    /// <summary>
    /// Phân tích cấu trúc sổ kỹ thuật bóc tách phôi thực tế của xưởng (như <c>sampleBOM.xlsx</c>):
    /// hỗ trợ ánh xạ cột động, nhận diện đa dạng tên cột (<c>Tên</c>, <c>Tên Phụ Kiện</c>, <c>Dày</c>, <c>Tỷ lệ</c>, <c>SL/1 SP</c>),
    /// cột dịch phải (<c>880504</c>), cụm không lặp header (<c>880510</c>), đơn vị hỗn hợp <c>cm/mm/li</c>, <c>Vuông X</c>, <c>phi X</c>,
    /// và gắn ĐVT <c>Tấm</c>/<c>Cái</c> cho các sản phẩm/vật tư lạ không phải tên nguyên vật liệu thô.
    /// </summary>
    private static void ParseWorkshopComponentBreakdown(
        List<List<string>> grid,
        BomStagingPreviewDto result,
        BomExcelColumnMappingDto? userMapping)
    {
        var dimensionUnit = string.Equals(userMapping?.DimensionUnit?.Trim(), "mm", StringComparison.OrdinalIgnoreCase)
            ? "mm"
            : "cm";

        bool hasExplicitColMapping = userMapping != null && (
            userMapping.ColPartName.HasValue ||
            userMapping.ColLength.HasValue ||
            userMapping.ColWidth.HasValue ||
            userMapping.ColThickness.HasValue ||
            userMapping.ColPiecesPerUnit.HasValue);

        int detectedHeaderRow0Based = -1;
        if (userMapping?.HeaderRowIndex is > 0 && userMapping.HeaderRowIndex.Value <= grid.Count)
        {
            detectedHeaderRow0Based = userMapping.HeaderRowIndex.Value - 1;
        }
        else
        {
            for (int r = 0; r < Math.Min(25, grid.Count); r++)
            {
                if (IsWorkshopHeaderRow(grid[r]))
                {
                    detectedHeaderRow0Based = r;
                    break;
                }
            }
        }

        if (detectedHeaderRow0Based < 0)
        {
            detectedHeaderRow0Based = 0;
        }

        int colStt = 1;
        int colPartName = 2;
        int colLength = 3;
        int colWidth = 4;
        int colThickness = 5;
        int colQtyPerUnit = 6;
        int colNotes = 10;
        int? colMaterialCodeOverride = userMapping?.ColMaterialCode;

        // Tự động phát hiện chỉ số cột từ dòng tiêu đề đầu tiên tìm được
        if (detectedHeaderRow0Based < grid.Count)
        {
            DetectWorkshopColumnsFromHeaderRow(
                grid[detectedHeaderRow0Based],
                ref colStt,
                ref colPartName,
                ref colLength,
                ref colWidth,
                ref colThickness,
                ref colQtyPerUnit,
                ref colNotes);
        }

        // Ưu tiên 100% các cột do người dùng chỉ định trên UI ánh xạ động
        if (userMapping != null)
        {
            if (userMapping.ColStt.HasValue) colStt = userMapping.ColStt.Value;
            if (userMapping.ColPartName.HasValue) colPartName = userMapping.ColPartName.Value;
            if (userMapping.ColLength.HasValue) colLength = userMapping.ColLength.Value;
            if (userMapping.ColWidth.HasValue) colWidth = userMapping.ColWidth.Value;
            if (userMapping.ColThickness.HasValue) colThickness = userMapping.ColThickness.Value;
            if (userMapping.ColPiecesPerUnit.HasValue) colQtyPerUnit = userMapping.ColPiecesPerUnit.Value;
            if (userMapping.ColNotes.HasValue) colNotes = userMapping.ColNotes.Value;
        }

        result.DetectedHeaderRowIndex = detectedHeaderRow0Based + 1;
        result.DetectedColumns = BuildDetectedColumns(grid, detectedHeaderRow0Based);
        result.AppliedMapping = new BomExcelColumnMappingDto
        {
            SheetName = result.SheetName,
            ParseMode = "WORKSHOP_DIMENSIONS",
            HeaderRowIndex = detectedHeaderRow0Based + 1,
            DimensionUnit = dimensionUnit,
            ColStt = colStt,
            ColPartName = colPartName,
            ColLength = colLength,
            ColWidth = colWidth,
            ColThickness = colThickness,
            ColPiecesPerUnit = colQtyPerUnit,
            ColNotes = colNotes,
            ColMaterialCode = colMaterialCodeOverride
        };

        string currentSubAssembly = "Cụm chi tiết mộc";
        int rowIndexCounter = 1;

        for (int r = 0; r < grid.Count; r++)
        {
            var row = grid[r];
            var nonEmptyCells = row
                .Select((val, idx) => (Val: Regex.Replace(val ?? string.Empty, @"\s+", " ").Trim(), Idx: idx))
                .Where(x => !string.IsNullOrWhiteSpace(x.Val))
                .ToList();

            if (nonEmptyCells.Count == 0)
            {
                continue;
            }

            // Nhận diện Mã SP & Kích thước tổng (VD: "MÃ :880501", "880502", "L85xW40xH43", "80*45*H190")
            foreach (var cell in nonEmptyCells)
            {
                if (cell.Val.StartsWith("MÃ", StringComparison.OrdinalIgnoreCase) && cell.Val.Contains(':'))
                {
                    result.DetectedProductSku = cell.Val.Split(':', 2)[1].Trim();
                }
                else if (r <= 4 && cell.Idx == 0 && Regex.IsMatch(cell.Val, @"^\d{5,8}$"))
                {
                    result.DetectedProductSku ??= cell.Val;
                }
                else if (Regex.IsMatch(cell.Val, @"^(?:L\d+.*W\d+.*H\d+|\d+\s*[*xX]\s*\d+\s*[*xX]\s*[hH]?\d+)", RegexOptions.IgnoreCase))
                {
                    result.DetectedProductDimensions = cell.Val;
                }
            }

            // Nhận diện dòng tiêu đề cụm bán thành phẩm ("phụ kiện veneer", "phụ kiệnsồi", "phụ kiện lắp ráp"...)
            // Kiểm tra cả trường hợp cột A có chữ "kích thước" và cột B là "Phụ kiện sồi" (như sheet 880510)
            if (nonEmptyCells.Count <= 3)
            {
                var sectionCandidate = nonEmptyCells.FirstOrDefault(c =>
                {
                    var norm = NormalizeKey(c.Val);
                    return norm.Contains("phu kien") || norm.StartsWith("cum ") || norm.StartsWith("phan ");
                });

                if (!string.IsNullOrWhiteSpace(sectionCandidate.Val) && !IsWorkshopHeaderRow(row))
                {
                    currentSubAssembly = NormalizeSectionDisplayName(sectionCandidate.Val);
                    continue;
                }
            }

            // Nếu đang ở dòng trước dòng Header do người dùng chỉ định -> bỏ qua dữ liệu (chỉ lấy metadata ở trên)
            if (r < detectedHeaderRow0Based)
            {
                continue;
            }

            // Bỏ qua dòng Header (và tự cập nhật vị trí cột nếu cụm tiếp theo lặp lại header mà người dùng chưa khóa cột thủ công)
            if (r == detectedHeaderRow0Based || IsWorkshopHeaderRow(row))
            {
                if (!hasExplicitColMapping)
                {
                    DetectWorkshopColumnsFromHeaderRow(
                        row,
                        ref colStt,
                        ref colPartName,
                        ref colLength,
                        ref colWidth,
                        ref colThickness,
                        ref colQtyPerUnit,
                        ref colNotes);
                }
                continue;
            }

            var sttText = GetGridCell(row, colStt);
            var partName = GetGridCell(row, colPartName);
            var lengthText = GetGridCell(row, colLength);
            var widthText = GetGridCell(row, colWidth);
            var thicknessText = GetGridCell(row, colThickness);
            var qtyPerUnitText = GetGridCell(row, colQtyPerUnit);
            var notesText = GetGridCell(row, colNotes);
            var explicitCode = colMaterialCodeOverride.HasValue ? GetGridCell(row, colMaterialCodeOverride.Value) : string.Empty;

            // Bỏ qua dòng trống, dòng ghi chú PO footer ("PO18770604=80", "xuất cont...")
            if (string.IsNullOrWhiteSpace(partName))
            {
                continue;
            }

            var partNorm = NormalizeKey(partName);
            if (partNorm.StartsWith("po") || partNorm.Contains("xuat cont") || partNorm.StartsWith("tong") || partNorm.StartsWith("total"))
            {
                continue;
            }

            // Bỏ qua các dòng đã ghi chú hủy ("bỏ") trong xưởng (VD: sheet 880503 dòng 24)
            var notesNorm = NormalizeKey(notesText);
            if (notesNorm == "bo" || notesNorm.StartsWith("bo "))
            {
                continue;
            }

            // Yêu cầu dòng dữ liệu hợp lệ phải có STT số hoặc có định mức số dương ở cột Tỷ lệ/SL
            bool hasNumericStt = decimal.TryParse(sttText.Replace(',', '.'), NumberStyles.Any, CultureInfo.InvariantCulture, out _);
            bool hasPieces = TryParsePositiveDecimal(qtyPerUnitText, out var piecesPerUnit);

            if (!hasNumericStt && !hasPieces)
            {
                continue;
            }

            // Nếu dòng là sub-note không có STT và không có Tỷ lệ > 0 (VD: "Thùng" ở sheet 880503 R6) -> bỏ qua
            if (!hasNumericStt && piecesPerUnit <= 0)
            {
                continue;
            }

            UomConversionHelper.TryParseDimensionToCm(lengthText, dimensionUnit, out var lengthCm);
            UomConversionHelper.TryParseDimensionToCm(thicknessText, dimensionUnit, out var thicknessCm);

            // Ánh xạ sang Mã NVL chuẩn Master Data hoặc đề xuất tạo mới vật tư lạ (ĐVT Cái / Tấm)
            var inferred = InferCatalogMaterialFromWorkshopPart(
                currentSubAssembly,
                partName,
                lengthText,
                widthText,
                thicknessText,
                explicitCode);

            var cleanDimParts = new List<string>();
            if (!string.IsNullOrWhiteSpace(lengthText)) cleanDimParts.Add($"Dài {lengthText}");
            if (!string.IsNullOrWhiteSpace(widthText)) cleanDimParts.Add($"Bản {widthText}");
            if (!string.IsNullOrWhiteSpace(thicknessText)) cleanDimParts.Add($"Dày {thicknessText}");

            var cleanDimSpec = cleanDimParts.Count > 0 ? string.Join(" x ", cleanDimParts) : null;
            var componentDimSpec = cleanDimSpec != null
                ? $"{cleanDimSpec} ({piecesPerUnit:0.##} chi tiết/SP)"
                : $"{piecesPerUnit:0.##} chi tiết/SP";

            // Quy đổi UOM:
            // - Vật tư lạ / chi tiết thành phẩm (Tấm, Cái, PCS) -> giữ nguyên piecesPerUnit (Tỷ lệ / SL trên 1 SP)
            // - Nguyên vật liệu gỗ (M3) / màng bọc (M2) -> quy đổi kích thước phôi
            var convertedNetQty = hasPieces && piecesPerUnit > 0
                ? (inferred.IsUnfamiliarDiscretePart
                    ? Math.Round(piecesPerUnit, 4)
                    : UomConversionHelper.ConvertComponentSpecToMaterialUom(
                        inferred.Uom,
                        lengthCm > 0 ? lengthCm : null,
                        widthText,
                        thicknessCm > 0 ? thicknessCm : null,
                        piecesPerUnit,
                        dimensionUnit))
                : 0m;

            var combinedNotes = $"[{currentSubAssembly}] Chi tiết: {partName} ({componentDimSpec})";

            var stagingRow = new BomStagingRowDto
            {
                RowIndex = rowIndexCounter++,
                MaterialCode = inferred.Code,
                MaterialName = inferred.Name,
                MaterialGroup = inferred.Group,
                UnitOfMeasure = inferred.Uom,
                SubAssemblyName = currentSubAssembly,
                ComponentPartName = partName,
                ComponentDimensionSpec = componentDimSpec,
                DimensionSpec = cleanDimSpec,
                RawPiecesPerUnit = hasPieces ? piecesPerUnit : null,
                NetQtyPerUnit = convertedNetQty,
                Notes = combinedNotes,
                IsNewMaterial = inferred.IsUnfamiliarDiscretePart,
                IsValid = hasPieces && convertedNetQty > 0
            };

            if (!stagingRow.IsValid)
            {
                stagingRow.Errors.Add($"Số lượng/định mức chi tiết '{partName}' không hợp lệ.");
            }

            result.Rows.Add(stagingRow);
        }
    }

    private static void DetectWorkshopColumnsFromHeaderRow(
        List<string> row,
        ref int colStt,
        ref int colPartName,
        ref int colLength,
        ref int colWidth,
        ref int colThickness,
        ref int colQtyPerUnit,
        ref int colNotes)
    {
        for (int c = 0; c < row.Count; c++)
        {
            var norm = NormalizeKey(row[c]);
            if (string.IsNullOrWhiteSpace(norm))
            {
                continue;
            }

            if (norm == "stt" || norm == "tt")
            {
                colStt = c;
            }
            else if (norm == "ten" || norm.Contains("ten phu kien") || norm.Contains("ten chi tiet") || norm.Contains("chi tiet"))
            {
                colPartName = c;
            }
            else if (norm == "dai" || norm.Contains("chieu dai"))
            {
                colLength = c;
            }
            else if (norm == "ban" || norm == "rong" || norm.Contains("ban rong") || norm.Contains("chieu rong"))
            {
                colWidth = c;
            }
            else if (norm == "day" || norm.Contains("van day") || norm.Contains("do day"))
            {
                colThickness = c;
            }
            else if (norm.Contains("mot sp") || norm.Contains("1 sp") || norm == "ty le" || norm == "ti le" || norm.Contains("dinh muc") || norm == "sl/sp")
            {
                colQtyPerUnit = c;
            }
            else if (norm.Contains("ghi chu") || norm.Contains("note"))
            {
                colNotes = c;
            }
        }
    }

    private sealed record InferredWorkshopMaterial(
        string Code,
        string Name,
        string Group,
        string Uom,
        bool IsUnfamiliarDiscretePart);

    /// <summary>
    /// Ánh xạ chi tiết từ sổ bóc tách xưởng sang mã nguyên vật liệu chuẩn trong Master Data (<c>materials</c>),
    /// hoặc đề xuất tạo mới vật tư lạ với ĐVT <c>Tấm</c> / <c>Cái</c> khi chi tiết không phải tên nguyên vật liệu thô.
    /// </summary>
    private static InferredWorkshopMaterial InferCatalogMaterialFromWorkshopPart(
        string subAssembly,
        string partName,
        string lengthText,
        string widthText,
        string thicknessText,
        string? explicitCode = null)
    {
        if (!string.IsNullOrWhiteSpace(explicitCode))
        {
            return new InferredWorkshopMaterial(
                explicitCode.Trim().ToUpperInvariant(),
                partName.Trim(),
                "HARDWARE",
                "Cái",
                false);
        }

        var sectionNorm = NormalizeKey(subAssembly);
        var partNorm = NormalizeKey(partName);
        var partLower = partName.Trim().ToLowerInvariant();
        bool isWoodSection = sectionNorm.Contains("soi") || sectionNorm.Contains("oak") ||
                             sectionNorm.Contains("veneer") || sectionNorm.Contains("mdf") ||
                             sectionNorm.Contains("plywood") || sectionNorm.Contains("tan bi") ||
                             sectionNorm.Contains("cao su");

        // 0. Ưu tiên tách các sản phẩm/chi tiết đặt mua rời không phải tên nguyên vật liệu thô -> ĐVT "Tấm" hoặc "Cái" (lưu mới vào Master Data)
        // 0a. Dạng Tấm phẳng đặt cắt sẵn: Gương, Kính, Giấy dán, Mica...
        if (partNorm.Contains("guong") || partNorm.Contains("kinh") || partNorm.Contains("giay dan") || partNorm.Contains("mica"))
        {
            var group = partNorm.Contains("giay dan") ? "PACKAGING" : "HARDWARE";
            var code = BuildSuggestedMaterialCode(partName, lengthText, widthText);
            return new InferredWorkshopMaterial(code, partName.Trim(), group, "Tấm", true);
        }

        // 0b. Dạng Cái / chi tiết cơ khí - khung rời mua ngoài không có trong danh mục gỗ: Sắt khung, Sắt giằng, Sắt 3 chạc, Chốt...
        if (Regex.IsMatch(partNorm, @"\bsat\b") || partNorm.Contains("khung sat") ||
            Regex.IsMatch(partNorm, @"\bchot\b"))
        {
            var code = BuildSuggestedMaterialCode(partName, lengthText, widthText);
            return new InferredWorkshopMaterial(code, partName.Trim(), "HARDWARE", "Cái", true);
        }

        // 1. Nhóm Đóng gói & Mút xốp đệm -> khớp mã chuẩn FOAM_PE_01 (M2) / BOX_CARTON_01 (PCS)
        if (Regex.IsMatch(partLower, @"\b(?:đệm|nệm|mút|foam)\b"))
        {
            return new InferredWorkshopMaterial("FOAM_PE_01", "Màng xốp PE Foam 2mm bọc chống sốc bề mặt", "PACKAGING", "M2", false);
        }

        if (partNorm.Contains("carton") || partNorm.Contains("thung carton") || sectionNorm.Contains("dong goi"))
        {
            return new InferredWorkshopMaterial("BOX_CARTON_01", "Thùng carton 5 lớp xuất khẩu Master Case", "PACKAGING", "PCS", false);
        }

        // 2. Nhóm Phụ kiện kim khí quen thuộc -> khớp đúng mã HARDWARE (PCS)
        // Dùng ranh giới từ có dấu để tránh khớp nhầm "nóc" / "ke góc" / "trước" -> "ốc", và không ghi đè chi tiết gỗ "thanh hậu bắt ốc khế"
        if (partNorm.Contains("ban le") || partNorm.Contains("hinge"))
        {
            return new InferredWorkshopMaterial("HW_HINGE_01", "Bản lề giảm chấn Hafele SUS304 trùm nửa", "HARDWARE", "PCS", false);
        }

        if (partNorm.Contains("tay nam") || partNorm.Contains("handle"))
        {
            return new InferredWorkshopMaterial("HW_HANDLE_01", "Tay nắm hợp kim nhôm xước mờ cao cấp", "HARDWARE", "PCS", false);
        }

        if (partNorm.Contains("ray truot") || partNorm.Contains("ray bi") || partNorm.Contains("slide"))
        {
            return new InferredWorkshopMaterial("HW_SLIDE_450", "Ray trượt bi 3 tầng giảm chấn 450mm", "HARDWARE", "PCS", false);
        }

        if (!isWoodSection && Regex.IsMatch(partLower, @"(?:^|\s)(?:ốc|vít|bu\s*lông|screw|bolt)(?:\s|$|\d)"))
        {
            if (partNorm.Contains("m5") || partNorm.Contains("50") || partNorm.Contains("khe"))
            {
                return new InferredWorkshopMaterial("HW_SCREW_M5", "Vít liên kết mộng giàn chân chìm M5x50", "HARDWARE", "PCS", false);
            }

            return new InferredWorkshopMaterial("HW_SCREW_M4", "Vít bắt gỗ tự khoan mạ kẽm M4x30", "HARDWARE", "PCS", false);
        }

        // 3. Nhóm Sơn & Keo -> khớp mã FINISH_PAINT (LITER)
        // Kiểm tra trên chuỗi có dấu để KHÔNG khớp nhầm "ngăn kéo" ("kéo") thành "keo" dán gỗ!
        if (Regex.IsMatch(partLower, @"(?:^|\s)(?:keo|glue)(?:\s|$)"))
        {
            return new InferredWorkshopMaterial("GLUE_WOOD_T3", "Keo dán mộng gỗ công nghiệp Titebond II", "FINISH_PAINT", "LITER", false);
        }

        if (partNorm.Contains("son lot") || partNorm.Contains("sealer"))
        {
            return new InferredWorkshopMaterial("PAINT_SEALER_01", "Sơn lót PU 2K kháng ẩm gốc nước", "FINISH_PAINT", "LITER", false);
        }

        if (Regex.IsMatch(partLower, @"(?:^|\s)(?:sơn|pu)(?:\s|$)") || sectionNorm.Contains("son"))
        {
            return new InferredWorkshopMaterial("PAINT_TOP_MATT", "Sơn phủ bóng mờ PU 50% chống trầy xước", "FINISH_PAINT", "LITER", false);
        }

        // 4. Nhóm Ván Veneer / MDF / Plywood -> khớp mã chuẩn WOOD_PLY_04 (M3)
        if (sectionNorm.Contains("veneer") || partNorm.Contains("veneer") ||
            sectionNorm.Contains("mdf") || partNorm.Contains("mdf") ||
            sectionNorm.Contains("plywood") || partNorm.Contains("plywood") || partNorm.Contains("van dan"))
        {
            return new InferredWorkshopMaterial("WOOD_PLY_04", "Gỗ dán Plywood cốt Birch phủ Veneer", "LUMBER", "M3", false);
        }

        // 5. Nhóm Gỗ nguyên liệu (Tần bì / Cao su / Sồi) -> chỉ khớp khi cụm hoặc tên chi tiết chỉ rõ loại gỗ nguyên liệu
        if (sectionNorm.Contains("tan bi") || partNorm.Contains("tan bi") || sectionNorm.Contains("ash") || partNorm.Contains("ash"))
        {
            return new InferredWorkshopMaterial("WOOD_ASH_02", "Gỗ tần bì nhập khẩu sấy đạt chuẩn (Ash Timber)", "LUMBER", "M3", false);
        }

        if (sectionNorm.Contains("cao su") || partNorm.Contains("cao su") || sectionNorm.Contains("rubber") || partNorm.Contains("rubber"))
        {
            return new InferredWorkshopMaterial("WOOD_RUBBER_03", "Gỗ cao su ghép thanh tiêu chuẩn AB", "LUMBER", "M3", false);
        }

        if (sectionNorm.Contains("soi") || partNorm.Contains("soi") || sectionNorm.Contains("oak") || partNorm.Contains("oak"))
        {
            return new InferredWorkshopMaterial("WOOD_OAK_01", "Gỗ sồi Bắc Mỹ xẻ sấy FAS (Oak Timber)", "LUMBER", "M3", false);
        }

        // 6. Các chi tiết/sản phẩm lạ còn lại (không phải tên nguyên vật liệu thô) -> ĐVT mặc định "Cái" (hoặc "Tấm" nếu có chữ tấm/ván)
        var defaultUnit = (partNorm.Contains("tam") || partNorm.Contains("van")) ? "Tấm" : "Cái";
        var fallbackCode = BuildSuggestedMaterialCode(partName, lengthText, widthText);
        return new InferredWorkshopMaterial(fallbackCode, partName.Trim(), "HARDWARE", defaultUnit, true);
    }

    private static void ParseStandardTabularBom(
        List<List<string>> grid,
        BomStagingPreviewDto result,
        BomExcelColumnMappingDto? userMapping)
    {
        int rowCount = grid.Count;

        int colMaterialCode = -1;
        int colMaterialName = -1;
        int colMaterialGroup = -1;
        int colUnit = -1;
        int colNetQty = -1;
        int colNotes = -1;

        int headerRow = -1;
        if (userMapping?.HeaderRowIndex is > 0 && userMapping.HeaderRowIndex.Value <= rowCount)
        {
            headerRow = userMapping.HeaderRowIndex.Value - 1;
            DetectStandardColumnsFromRow(grid[headerRow], ref colMaterialCode, ref colMaterialName, ref colMaterialGroup, ref colUnit, ref colNetQty, ref colNotes);
        }
        else
        {
            int scanLimit = Math.Min(rowCount, 25);
            for (int r = 0; r < scanLimit; r++)
            {
                int cCode = -1, cName = -1, cGroup = -1, cUnit = -1, cQty = -1, cNote = -1;
                DetectStandardColumnsFromRow(grid[r], ref cCode, ref cName, ref cGroup, ref cUnit, ref cQty, ref cNote);

                if ((cCode != -1 || cName != -1) && cQty != -1)
                {
                    headerRow = r;
                    colMaterialCode = cCode;
                    colMaterialName = cName;
                    colMaterialGroup = cGroup;
                    colUnit = cUnit;
                    colNetQty = cQty;
                    colNotes = cNote;
                    break;
                }
            }
        }

        if (headerRow < 0)
        {
            headerRow = 0;
        }

        bool hasExplicitMapping = userMapping != null && (
            userMapping.ColMaterialCode.HasValue ||
            userMapping.ColMaterialName.HasValue ||
            userMapping.ColMaterialGroup.HasValue ||
            userMapping.ColUnitOfMeasure.HasValue ||
            userMapping.ColNetQtyPerUnit.HasValue ||
            userMapping.ColNotes.HasValue);

        if (hasExplicitMapping)
        {
            // Tôn trọng tuyệt đối lựa chọn người dùng (null = không dùng cột đó)
            colMaterialCode = userMapping!.ColMaterialCode ?? -1;
            colMaterialName = userMapping.ColMaterialName ?? -1;
            colMaterialGroup = userMapping.ColMaterialGroup ?? -1;
            colUnit = userMapping.ColUnitOfMeasure ?? -1;
            colNetQty = userMapping.ColNetQtyPerUnit ?? -1;
            colNotes = userMapping.ColNotes ?? -1;
        }
        else
        {
            if (colMaterialCode == -1 && colMaterialName == -1) colMaterialCode = 0;
            if (colMaterialName == -1) colMaterialName = 1;
            if (colMaterialGroup == -1) colMaterialGroup = 2;
            if (colUnit == -1) colUnit = 3;
            if (colNetQty == -1) colNetQty = 4;
            if (colNotes == -1) colNotes = 5;
        }

        result.DetectedHeaderRowIndex = headerRow + 1;
        result.DetectedColumns = BuildDetectedColumns(grid, headerRow);
        result.AppliedMapping = new BomExcelColumnMappingDto
        {
            SheetName = result.SheetName,
            ParseMode = "STANDARD",
            HeaderRowIndex = headerRow + 1,
            DimensionUnit = "cm",
            ColMaterialCode = colMaterialCode >= 0 ? colMaterialCode : null,
            ColMaterialName = colMaterialName >= 0 ? colMaterialName : null,
            ColMaterialGroup = colMaterialGroup >= 0 ? colMaterialGroup : null,
            ColUnitOfMeasure = colUnit >= 0 ? colUnit : null,
            ColNetQtyPerUnit = colNetQty >= 0 ? colNetQty : null,
            ColNotes = colNotes >= 0 ? colNotes : null
        };

        int rowIndexCounter = 1;
        for (int row = headerRow + 1; row < rowCount; row++)
        {
            var rCells = grid[row];
            var codeText = GetGridCell(rCells, colMaterialCode);
            var nameText = GetGridCell(rCells, colMaterialName);
            var groupText = GetGridCell(rCells, colMaterialGroup);
            var unitText = GetGridCell(rCells, colUnit);
            var qtyText = GetGridCell(rCells, colNetQty);
            var notesText = GetGridCell(rCells, colNotes);

            if (string.IsNullOrWhiteSpace(codeText) && string.IsNullOrWhiteSpace(qtyText) && string.IsNullOrWhiteSpace(nameText))
            {
                continue;
            }

            // Bỏ qua dòng tổng cộng cuối bảng nếu có
            var lowerFirst = NormalizeKey(string.IsNullOrWhiteSpace(codeText) ? nameText : codeText);
            if (lowerFirst.StartsWith("tong") || lowerFirst.StartsWith("total") || lowerFirst.StartsWith("sum"))
            {
                continue;
            }

            // Nếu file người dùng chỉ có cột Tên vật tư (không có cột Mã), tự sinh mã chuẩn hóa sạch để hỗ trợ tạo mới Master Data
            var resolvedCode = !string.IsNullOrWhiteSpace(codeText)
                ? codeText.Trim().ToUpperInvariant()
                : (!string.IsNullOrWhiteSpace(nameText) ? BuildSuggestedMaterialCode(nameText, null, null) : string.Empty);

            var stagingRow = new BomStagingRowDto
            {
                RowIndex = rowIndexCounter++,
                MaterialCode = resolvedCode,
                MaterialName = nameText,
                MaterialGroup = groupText,
                UnitOfMeasure = unitText,
                Notes = string.IsNullOrWhiteSpace(notesText) ? null : notesText,
                IsValid = true
            };

            if (string.IsNullOrWhiteSpace(qtyText))
            {
                stagingRow.IsValid = false;
                stagingRow.Errors.Add("Định mức 1 sản phẩm (NetQtyPerUnit) không được để trống.");
            }
            else if (!TryParsePositiveDecimal(qtyText, out var parsedQty))
            {
                stagingRow.IsValid = false;
                stagingRow.Errors.Add($"Định mức '{qtyText}' không đúng định dạng số dương hợp lệ.");
            }
            else
            {
                stagingRow.NetQtyPerUnit = parsedQty;
                stagingRow.RawPiecesPerUnit = parsedQty;
            }

            result.Rows.Add(stagingRow);
        }
    }

    private static void DetectStandardColumnsFromRow(
        List<string> row,
        ref int colMaterialCode,
        ref int colMaterialName,
        ref int colMaterialGroup,
        ref int colUnit,
        ref int colNetQty,
        ref int colNotes)
    {
        for (int col = 0; col < row.Count; col++)
        {
            var val = NormalizeKey(row[col]);
            if (string.IsNullOrWhiteSpace(val))
            {
                continue;
            }

            if (colMaterialCode == -1 && (val.Contains("ma ") || val == "ma" || val.Contains("code") || val.Contains("sku") || val.Contains("item")))
            {
                colMaterialCode = col;
            }
            else if (colMaterialName == -1 && (val.Contains("ten") || val.Contains("name") || val.Contains("desc") || val.Contains("vat tu") || val.Contains("nguyen lieu")))
            {
                colMaterialName = col;
            }
            else if (colMaterialGroup == -1 && (val.Contains("nhom") || val.Contains("group") || val.Contains("loai") || val.Contains("category")))
            {
                colMaterialGroup = col;
            }
            else if (colUnit == -1 && (val.Contains("dvt") || val.Contains("don vi") || val.Contains("unit") || val.Contains("uom")))
            {
                colUnit = col;
            }
            else if (colNetQty == -1 && (val.Contains("dinh muc") || val.Contains("qty") || val.Contains("so luong") || val == "sl" || val.Contains("sl/") || val == "ty le" || val == "ti le" || val.Contains("net")))
            {
                colNetQty = col;
            }
            else if (colNotes == -1 && (val.Contains("ghi chu") || val.Contains("note") || val.Contains("remark")))
            {
                colNotes = col;
            }
        }
    }

    private static List<ExcelDetectedColumnDto> BuildDetectedColumns(List<List<string>> grid, int headerRow0Based)
    {
        var cols = new List<ExcelDetectedColumnDto>();
        if (headerRow0Based < 0 || headerRow0Based >= grid.Count)
        {
            return cols;
        }

        var headerRow = grid[headerRow0Based];
        int maxCols = Math.Min(Math.Max(headerRow.Count, grid.Skip(headerRow0Based).Take(10).Select(r => r.Count).DefaultIfEmpty(0).Max()), 26);

        for (int c = 0; c < maxCols; c++)
        {
            var headerText = GetGridCell(headerRow, c);
            var sampleVal = string.Empty;
            for (int r = headerRow0Based + 1; r < Math.Min(grid.Count, headerRow0Based + 15); r++)
            {
                var candidate = GetGridCell(grid[r], c);
                if (!string.IsNullOrWhiteSpace(candidate) && !candidate.StartsWith('#'))
                {
                    sampleVal = candidate;
                    break;
                }
            }

            if (string.IsNullOrWhiteSpace(headerText) && string.IsNullOrWhiteSpace(sampleVal))
            {
                continue;
            }

            cols.Add(new ExcelDetectedColumnDto
            {
                ColIndex = c,
                ColumnLetter = ToExcelColumnLetter(c),
                HeaderText = string.IsNullOrWhiteSpace(headerText) ? $"(Cột {ToExcelColumnLetter(c)})" : headerText,
                SampleValue = sampleVal
            });
        }

        return cols;
    }

    private static string ToExcelColumnLetter(int colIndex0Based)
    {
        var dividend = colIndex0Based + 1;
        var columnName = string.Empty;
        while (dividend > 0)
        {
            int modulo = (dividend - 1) % 26;
            columnName = Convert.ToChar('A' + modulo) + columnName;
            dividend = (dividend - modulo) / 26;
        }
        return columnName;
    }

    private static string BuildSuggestedMaterialCode(string partName, string? lengthText, string? widthText)
    {
        var norm = NormalizeKey(partName);
        var slug = Regex.Replace(norm, @"[^a-z0-9]+", "_").Trim('_').ToUpperInvariant();
        if (string.IsNullOrWhiteSpace(slug))
        {
            slug = "NEW";
        }
        if (slug.Length > 24)
        {
            slug = slug[..24].TrimEnd('_');
        }

        var lClean = Regex.Replace(lengthText ?? string.Empty, @"[^0-9.]", string.Empty);
        var wClean = Regex.Replace(widthText ?? string.Empty, @"[^0-9.]", string.Empty);
        if (!string.IsNullOrWhiteSpace(lClean) && !string.IsNullOrWhiteSpace(wClean))
        {
            return $"MAT_{slug}_{lClean}X{wClean}".ToUpperInvariant();
        }

        return $"MAT_{slug}".ToUpperInvariant();
    }

    private static string NormalizeSectionDisplayName(string raw)
    {
        var cleaned = Regex.Replace(raw.Trim(), @"(?i)phụ\s*kiện\s*sồi", "Phụ kiện sồi");
        cleaned = Regex.Replace(cleaned, @"\s+", " ").Trim();
        return CultureInfo.CurrentCulture.TextInfo.ToTitleCase(cleaned.ToLowerInvariant());
    }

    private static bool TryParsePositiveDecimal(string raw, out decimal value)
    {
        value = 0m;
        if (string.IsNullOrWhiteSpace(raw) || raw.TrimStart().StartsWith('#'))
        {
            return false;
        }

        var normalized = raw.Trim().Replace(',', '.');
        return decimal.TryParse(normalized, NumberStyles.Any, CultureInfo.InvariantCulture, out value) && value > 0m;
    }

    private static string NormalizeKey(string? input)
    {
        if (string.IsNullOrWhiteSpace(input))
        {
            return string.Empty;
        }

        var collapsed = Regex.Replace(input.Trim(), @"\s+", " ");
        var formD = collapsed.Normalize(NormalizationForm.FormD);
        var sb = new StringBuilder(formD.Length);
        foreach (var ch in formD)
        {
            var uc = CharUnicodeInfo.GetUnicodeCategory(ch);
            if (uc != UnicodeCategory.NonSpacingMark)
            {
                sb.Append(ch == 'đ' ? 'd' : (ch == 'Đ' ? 'D' : ch));
            }
        }
        return sb.ToString().Normalize(NormalizationForm.FormC).ToLowerInvariant();
    }

    private static string GetGridCell(List<string> row, int colIdx)
    {
        if (colIdx < 0 || colIdx >= row.Count)
        {
            return string.Empty;
        }

        return Regex.Replace(row[colIdx] ?? string.Empty, @"\s+", " ").Trim();
    }
}
