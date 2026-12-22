using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using OfficeOpenXml;
using WMMS.Application.Common.Models;
using WMMS.Application.DTOs.Orders;
using WMMS.Application.Interfaces.External;
using WMMS.Application.Interfaces.Services;
using WMMS.Domain.Constants;
using WMMS.Domain.Entities.CatalogBom;
using WMMS.Domain.Entities.Identity;
using WMMS.Domain.Entities.Orders;
using WMMS.Domain.Enums;
using WMMS.Domain.Exceptions;
using WMMS.Infrastructure.Persistence;

namespace WMMS.Infrastructure.Excel;

/// <summary>
/// Triển khai Dịch vụ Tiếp nhận Đơn hàng, Phân tích Excel PO trên Staging Grid &amp; Khởi tạo Order Space (Phân hệ ORD - BF-01, UC-30 đến UC-35).
/// Tuân thủ đầy đủ quy tắc nghiệp vụ:
/// - BR-ORD-01: Tự động loại bỏ các trường thương mại/vận tải quốc tế (Container No, Shipping Port, Proforma Invoice PI, Unit Prices CBD).
/// - BR-ORD-02: Kiểm tra định dạng từng ô (SKU, Kích thước L x W x H mm, Order Qty > 0, ETD hợp lệ) và chặn Confirm nếu còn bất kỳ ô lỗi đỏ nào.
/// - BR-ORD-03: Giao dịch nguyên tử tạo <c>sales_orders</c>, <c>order_items</c>, khởi tạo <c>order_spaces</c> độc lập và ghi <c>audit_logs</c>.
/// - BR-ORD-04: Phân tách quyền Chỉ xem (View-only) đối với Material Planning Staff trong Order Space.
/// </summary>
public class OrderIntakeService : IOrderIntakeService
{
    private static readonly Regex DimensionRegex = new(
        @"^\s*(?<L>\d+(?:\.\d+)?)\s*[xX\*×]\s*(?<W>\d+(?:\.\d+)?)\s*[xX\*×]\s*(?<H>\d+(?:\.\d+)?)\s*(?:mm|cm)?\s*$",
        RegexOptions.Compiled | RegexOptions.IgnoreCase);

    private readonly WmmsDbContext _context;
    private readonly IExcelOrderParser _excelOrderParser;
    private readonly INotificationHubService? _notificationHubService;
    private readonly ILocalFileStorageService _fileStorageService;

    public OrderIntakeService(
        WmmsDbContext context,
        IExcelOrderParser? excelOrderParser = null,
        INotificationHubService? notificationHubService = null,
        ILocalFileStorageService? fileStorageService = null)
    {
        _context = context;
        _excelOrderParser = excelOrderParser ?? new ExcelOrderParser();
        _notificationHubService = notificationHubService;
        _fileStorageService = fileStorageService ?? new WMMS.Infrastructure.Storage.LocalFileStorageService();
        ExcelPackage.LicenseContext = LicenseContext.NonCommercial;
    }

    /// <inheritdoc />
    public async Task<StagingOrderGridResponseDto> ParseExcelPoToStagingGridAsync(
        Stream? excelStream,
        string fileName,
        string? poNumberOverride,
        long? customerIdOverride,
        CancellationToken cancellationToken = default)
    {
        var extractedRows = new List<StagingOrderRowDto>();
        // Không tự sinh mã PO vu vơ / tên khách hàng giả; chỉ lấy đúng dữ liệu bóc tách từ file Excel hoặc override hợp lệ
        var detectedPoNumber = !string.IsNullOrWhiteSpace(poNumberOverride) ? poNumberOverride.Trim() : string.Empty;
        var detectedCustomerName = string.Empty;
        var sheetName = "OrderDetails";
        ExcelOrderParseResultDto? parsedExcel = null;

        if (excelStream is null)
        {
            throw new AppException(
                "Vui lòng tải lên tệp Excel đơn đặt hàng (.xlsx hoặc .xls).",
                400,
                MessageCodes.Msg13ValidationError);
        }

        if (excelStream is not null)
        {
            if (excelStream.Length == 0)
            {
                throw new AppException(
                    "Tệp bảng tính tải lên rỗng (0 bytes). Vui lòng chọn tệp Excel hợp lệ có nội dung.",
                    400,
                    MessageCodes.Msg13ValidationError);
            }

            var ext = Path.GetExtension(fileName).ToLowerInvariant();
            if (ext is not ".xlsx" and not ".xls")
            {
                throw new AppException(
                    "Định dạng tệp bảng tính không hợp lệ. Vui lòng chọn tệp .xlsx hoặc .xls có dung lượng dưới 20MB.",
                    400,
                    MessageCodes.Msg13ValidationError);
            }

            try
            {
                parsedExcel = await _excelOrderParser.ParseOrderExcelAsync(excelStream, fileName, cancellationToken);
                sheetName = parsedExcel.SheetName;
                extractedRows = parsedExcel.Rows;

                if (string.IsNullOrWhiteSpace(poNumberOverride) && !string.IsNullOrWhiteSpace(parsedExcel.DetectedPoNumber))
                {
                    detectedPoNumber = parsedExcel.DetectedPoNumber;
                }

                if (!string.IsNullOrWhiteSpace(parsedExcel.DetectedCustomerName))
                {
                    detectedCustomerName = parsedExcel.DetectedCustomerName;
                }
            }
            catch (AppException)
            {
                throw;
            }
            catch (Exception ex)
            {
                throw new AppException(
                    $"Không thể đọc tệp Excel đơn hàng: {ex.Message}",
                    400,
                    MessageCodes.Msg13ValidationError);
            }
        }

        // Nếu người dùng tải lên file Excel nhưng không bóc tách được dòng sản phẩm nào -> báo lỗi 400
        if (excelStream is not null && excelStream.Length > 0 && extractedRows.Count == 0)
        {
            throw new AppException(
                "Tệp Excel tải lên không chứa dòng sản phẩm hợp lệ nào. Vui lòng kiểm tra lại cấu trúc bảng đơn đặt hàng (PO).",
                400,
                MessageCodes.Msg13ValidationError);
        }

        // Tạm ẩn luồng nạp dữ liệu mẫu khi không truyền file Excel
        // if (extractedRows.Count == 0)
        // {
        //     extractedRows = BuildDefaultSampleStagingRows();
        // }

        Customer? customer = null;
        if (customerIdOverride.HasValue)
        {
            customer = await _context.Customers
                .AsNoTracking()
                .FirstOrDefaultAsync(c => c.CustomerId == customerIdOverride.Value, cancellationToken);
        }
        else if (!string.IsNullOrWhiteSpace(detectedCustomerName))
        {
            var normalizedDetectedCustomer = detectedCustomerName.Trim().ToLower();
            customer = await _context.Customers
                .AsNoTracking()
                .FirstOrDefaultAsync(c => c.CompanyName.ToLower() == normalizedDetectedCustomer, cancellationToken);
        }

        var validateRequest = new ValidateStagingGridRequestDto
        {
            FileName = string.IsNullOrWhiteSpace(fileName) ? string.Empty : fileName.Trim(),
            PoNumber = detectedPoNumber,
            CustomerId = customer?.CustomerId,
            CustomerName = customer?.CompanyName ?? detectedCustomerName,
            Rows = extractedRows
        };

        var result = await ValidateStagingGridAsync(validateRequest, cancellationToken);
        result.SheetName = sheetName;
        result.DetectedTargetEtd = parsedExcel?.DetectedTargetEtd ?? result.Rows.FirstOrDefault()?.TargetEtd;
        result.TotalOrderQty = parsedExcel?.TotalOrderQty ?? result.Rows.Sum(r => r.OrderQty);
        result.TotalCartons = parsedExcel?.TotalCartons;
        result.TotalCbm = parsedExcel?.TotalCbm;
        result.ContainerSpec = parsedExcel?.ContainerSpec;
        if (parsedExcel?.StrippedCommercialFields is { Count: > 0 })
        {
            result.StrippedCommercialFields = parsedExcel.StrippedCommercialFields;
        }
        return result;
    }

    /// <inheritdoc />
    public async Task<StagingOrderGridResponseDto> ValidateStagingGridAsync(
        ValidateStagingGridRequestDto request,
        CancellationToken cancellationToken = default)
    {
        var catalogProducts = await _context.Products
            .AsNoTracking()
            .Where(p => p.Status == "ACTIVE")
            .ToListAsync(cancellationToken);

        var productBySku = catalogProducts
            .GroupBy(p => p.ProductSku.Trim().ToUpperInvariant())
            .ToDictionary(g => g.Key, g => g.First());

        var validatedRows = new List<StagingOrderRowDto>();
        var totalErrorCells = 0;
        var invalidRowCount = 0;
        var matchedCatalogCount = 0;
        var newProductCount = 0;

        for (var i = 0; i < request.Rows.Count; i++)
        {
            var row = request.Rows[i];
            row.RowNumber = i + 1;
            row.CellErrors = new List<StagingCellErrorDto>();

            // 1. Kiểm tra mã SKU (Internal Product SKU)
            if (string.IsNullOrWhiteSpace(row.ProductSku))
            {
                row.CellErrors.Add(new StagingCellErrorDto
                {
                    FieldName = nameof(row.ProductSku),
                    ErrorMessage = "Mã sản phẩm (SKU) không được để trống."
                });
            }
            else
            {
                row.ProductSku = row.ProductSku.Trim().ToUpperInvariant();
            }

            // 2. Kiểm tra tên mô tả sản phẩm (Product Description)
            if (string.IsNullOrWhiteSpace(row.ProductDescription))
            {
                row.CellErrors.Add(new StagingCellErrorDto
                {
                    FieldName = nameof(row.ProductDescription),
                    ErrorMessage = "Tên / mô tả sản phẩm không được để trống."
                });
            }
            else
            {
                row.ProductDescription = row.ProductDescription.Trim();
            }

            // 3. Kiểm tra quy cách kích thước (Dimensions L x W x H mm) theo BR-ORD-02
            if (string.IsNullOrWhiteSpace(row.DimensionsMm))
            {
                row.CellErrors.Add(new StagingCellErrorDto
                {
                    FieldName = nameof(row.DimensionsMm),
                    ErrorMessage = "Quy cách kích thước (Dài x Rộng x Cao mm) không được để trống."
                });
            }
            else
            {
                var normalizedDim = ExcelOrderParser.NormalizeRawDimensionString(row.DimensionsMm);
                var match = DimensionRegex.Match(normalizedDim);
                if (!match.Success)
                {
                    row.CellErrors.Add(new StagingCellErrorDto
                    {
                        FieldName = nameof(row.DimensionsMm),
                        ErrorMessage = "Sai định dạng kích thước. Vui lòng nhập theo mẫu: Dài x Rộng x Cao (ví dụ: 450 x 520 x 850)."
                    });
                }
                else
                {
                    var l = decimal.Parse(match.Groups["L"].Value, CultureInfo.InvariantCulture);
                    var w = decimal.Parse(match.Groups["W"].Value, CultureInfo.InvariantCulture);
                    var h = decimal.Parse(match.Groups["H"].Value, CultureInfo.InvariantCulture);
                    if (l <= 0 || w <= 0 || h <= 0)
                    {
                        row.CellErrors.Add(new StagingCellErrorDto
                        {
                            FieldName = nameof(row.DimensionsMm),
                            ErrorMessage = "Các thông số kích thước Dài, Rộng, Cao phải là số dương lớn hơn 0."
                        });
                    }
                    else
                    {
                        row.LengthMm = l;
                        row.WidthMm = w;
                        row.HeightMm = h;
                        row.DimensionsMm = $"{l:0.##} x {w:0.##} x {h:0.##}";
                    }
                }
            }

            // 4. Kiểm tra màu sơn / bề mặt hoàn thiện (Finish / Color)
            if (string.IsNullOrWhiteSpace(row.FinishColor))
            {
                row.CellErrors.Add(new StagingCellErrorDto
                {
                    FieldName = nameof(row.FinishColor),
                    ErrorMessage = "Vui lòng nhập màu sơn hoặc quy cách hoàn thiện bề mặt."
                });
            }
            else
            {
                row.FinishColor = row.FinishColor.Trim();
            }

            // 5. Kiểm tra số lượng đặt hàng (Order Qty > 0)
            if (row.OrderQty <= 0)
            {
                row.CellErrors.Add(new StagingCellErrorDto
                {
                    FieldName = nameof(row.OrderQty),
                    ErrorMessage = "Số lượng đặt hàng phải là số nguyên dương lớn hơn 0."
                });
            }

            // 6. Kiểm tra hạn giao hàng (Customer Target ETD)
            if (string.IsNullOrWhiteSpace(row.TargetEtd) || !TryParseFlexibleDate(row.TargetEtd, out var parsedEtd))
            {
                row.CellErrors.Add(new StagingCellErrorDto
                {
                    FieldName = nameof(row.TargetEtd),
                    ErrorMessage = "Định dạng ngày giao hàng (ETD) không hợp lệ. Vui lòng nhập theo mẫu YYYY-MM-DD (ví dụ: 2026-11-15)."
                });
            }
            else
            {
                row.TargetEtd = parsedEtd.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
            }

            // 7. Đối chiếu SKU với Visual Product Catalog (UC-30)
            if (!string.IsNullOrWhiteSpace(row.ProductSku) && productBySku.TryGetValue(row.ProductSku, out var matchedProduct))
            {
                row.MatchedProductId = matchedProduct.ProductId;
                row.IsNewProduct = false;
                matchedCatalogCount++;
                if (string.IsNullOrWhiteSpace(row.ProductImageUrl))
                {
                    row.ProductImageUrl = matchedProduct.ImageUrl ?? matchedProduct.CadDrawingUrl;
                }
                if (string.IsNullOrWhiteSpace(row.TechnicalDrawingUrl))
                {
                    row.TechnicalDrawingUrl = row.ProductImageUrl ?? matchedProduct.CadDrawingUrl;
                }
                if (string.IsNullOrWhiteSpace(row.TechnicalDrawingName))
                {
                    row.TechnicalDrawingName = !string.IsNullOrWhiteSpace(matchedProduct.CadDrawingUrl)
                        ? Path.GetFileName(matchedProduct.CadDrawingUrl)
                        : $"CAD_{row.ProductSku}.pdf";
                }
            }
            else
            {
                row.MatchedProductId = null;
                row.IsNewProduct = true;
                newProductCount++;
                if (string.IsNullOrWhiteSpace(row.TechnicalDrawingName) && !string.IsNullOrWhiteSpace(row.ProductSku))
                {
                    row.TechnicalDrawingName = $"CAD_{row.ProductSku}_V1.pdf";
                }
            }

            row.IsRowValid = row.CellErrors.Count == 0;
            if (!row.IsRowValid)
            {
                invalidRowCount++;
                totalErrorCells += row.CellErrors.Count;
            }

            validatedRows.Add(row);
        }

        var trimmedPoNumber = string.IsNullOrWhiteSpace(request.PoNumber) ? string.Empty : request.PoNumber.Trim();
        var trimmedCustomerName = string.IsNullOrWhiteSpace(request.CustomerName) ? string.Empty : request.CustomerName.Trim();
        var resolvedCustomerId = request.CustomerId;

        if (!resolvedCustomerId.HasValue && !string.IsNullOrWhiteSpace(trimmedCustomerName))
        {
            var customerNameLower = trimmedCustomerName.ToLower();
            var existingCustomer = await _context.Customers
                .AsNoTracking()
                .FirstOrDefaultAsync(c => c.CompanyName.ToLower() == customerNameLower, cancellationToken);
            if (existingCustomer is not null)
            {
                resolvedCustomerId = existingCustomer.CustomerId;
                trimmedCustomerName = existingCustomer.CompanyName;
            }
        }

        var missingHeaderFields = new List<string>();
        if (string.IsNullOrWhiteSpace(trimmedPoNumber))
        {
            missingHeaderFields.Add("Mã đơn hàng (PO#)");
        }
        if (string.IsNullOrWhiteSpace(trimmedCustomerName))
        {
            missingHeaderFields.Add("Tên khách hàng");
        }

        var canConfirm = validatedRows.Count > 0 && totalErrorCells == 0 && missingHeaderFields.Count == 0;
        string summaryMsg;
        if (totalErrorCells > 0)
        {
            var missingSuffix = missingHeaderFields.Count > 0
                ? $" Đồng thời tệp Excel đang thiếu: {string.Join(", ", missingHeaderFields)}."
                : string.Empty;
            summaryMsg = $"Phát hiện {totalErrorCells} ô dữ liệu sai định dạng trên {invalidRowCount} dòng (được đánh dấu màu đỏ). Vui lòng kiểm tra và chỉnh sửa trước khi xác nhận.{missingSuffix}";
        }
        else if (missingHeaderFields.Count > 0)
        {
            summaryMsg = $"Tệp Excel đang thiếu thông tin bắt buộc: {string.Join(", ", missingHeaderFields)}. Vui lòng kiểm tra và bổ sung trong tệp Excel trước khi tải lên xác nhận.";
        }
        else
        {
            summaryMsg = $"Đã đọc thành công {validatedRows.Count} dòng sản phẩm ({matchedCatalogCount} sản phẩm có sẵn trong danh mục, {newProductCount} sản phẩm mới, 0 lỗi) của khách hàng '{trimmedCustomerName}'. Sẵn sàng xác nhận đơn hàng.";
        }

        return new StagingOrderGridResponseDto
        {
            FileName = string.IsNullOrWhiteSpace(request.FileName) ? string.Empty : request.FileName.Trim(),
            SheetName = "OrderDetails",
            PoNumber = trimmedPoNumber,
            CustomerId = resolvedCustomerId,
            CustomerName = trimmedCustomerName,
            TotalRows = validatedRows.Count,
            MatchedCatalogCount = matchedCatalogCount,
            NewProductCount = newProductCount,
            ErrorCellCount = totalErrorCells,
            InvalidRowCount = invalidRowCount,
            CanConfirm = canConfirm,
            SummaryMessage = summaryMsg,
            Rows = validatedRows
        };
    }

    /// <inheritdoc />
    public async Task<OrderSpaceDetailDto> ConfirmSalesOrderAndInitSpaceAsync(
        ConfirmSalesOrderRequestDto request,
        long salesUserId,
        string? ipAddress,
        CancellationToken cancellationToken = default)
    {
        // 1. Chạy lại bước kiểm tra toàn bộ lưới Staging để đảm bảo 100% không còn lỗi đỏ (BR-ORD-02)
        var validationResult = await ValidateStagingGridAsync(new ValidateStagingGridRequestDto
        {
            PoNumber = request.PoNumber,
            CustomerId = request.CustomerId,
            CustomerName = request.CustomerName,
            Rows = request.Rows
        }, cancellationToken);

        if (!validationResult.CanConfirm)
        {
            throw new AppException(
                validationResult.SummaryMessage,
                400,
                MessageCodes.Msg13ValidationError);
        }

        var normalizedPoNumber = request.PoNumber.Trim().ToUpperInvariant();
        var duplicatePo = await _context.CustomerOrders
            .AnyAsync(o => o.PoNumber.ToUpper() == normalizedPoNumber, cancellationToken);

        if (duplicatePo)
        {
            throw AppException.Conflict(
                $"Mã đơn đặt hàng '{normalizedPoNumber}' đã tồn tại trong hệ thống.",
                MessageCodes.Msg08DuplicateConflict);
        }

        var now = DateTime.UtcNow;
        await using var transaction = await _context.Database.BeginTransactionAsync(cancellationToken);

        try
        {
            // 2. Tìm hoặc tạo mới khách hàng B2B
            Customer? customer = null;
            if (request.CustomerId.HasValue)
            {
                customer = await _context.Customers
                    .FirstOrDefaultAsync(c => c.CustomerId == request.CustomerId.Value, cancellationToken);
            }

            if (customer is null && !string.IsNullOrWhiteSpace(request.CustomerName))
            {
                var customerNameLower = request.CustomerName.Trim().ToLower();
                customer = await _context.Customers
                    .FirstOrDefaultAsync(c => c.CompanyName.ToLower() == customerNameLower, cancellationToken);
            }

            if (customer is null)
            {
                var generatedCode = !string.IsNullOrWhiteSpace(request.CustomerCode)
                    ? request.CustomerCode.Trim().ToUpperInvariant()
                    : await GenerateUniqueCustomerCodeAsync(request.CustomerName, cancellationToken);

                customer = new Customer
                {
                    CustomerCode = generatedCode,
                    CompanyName = request.CustomerName.Trim(),
                    Country = string.IsNullOrWhiteSpace(request.CustomerCountry) ? null : request.CustomerCountry.Trim(),
                    CreatedAt = now,
                    UpdatedAt = now
                };
                await _context.Customers.AddAsync(customer, cancellationToken);
                await _context.SaveChangesAsync(cancellationToken);
            }

            // 3. Xác định ngày đặt hàng và hạn giao ETD sớm nhất trong các dòng PO
            var orderDate = request.OrderDate?.Date ?? now.Date;
            DateTime? parsedRowMinEtd = null;
            foreach (var r in validationResult.Rows)
            {
                if (TryParseFlexibleDate(r.TargetEtd, out var rowEtd))
                {
                    if (!parsedRowMinEtd.HasValue || rowEtd.Date < parsedRowMinEtd.Value)
                    {
                        parsedRowMinEtd = rowEtd.Date;
                    }
                }
            }
            var earliestEtd = request.TargetEtd?.Date ?? parsedRowMinEtd ?? now.Date.AddDays(25);

            // 4. Tạo bản ghi CustomerOrder (bảng sales_orders)
            var salesOrder = new CustomerOrder
            {
                PoNumber = normalizedPoNumber,
                CustomerId = customer.CustomerId,
                CreatedBy = salesUserId,
                OrderDate = orderDate,
                EtdDate = earliestEtd,
                Status = OrderStatusEnum.CONFIRMED,
                CreatedAt = now,
                UpdatedAt = now
            };

            await _context.CustomerOrders.AddAsync(salesOrder, cancellationToken);
            await _context.SaveChangesAsync(cancellationToken);

            // 5. Tạo các bản ghi OrderItem và tự động đăng ký Product mới nếu dòng mang cờ [New Product] (UC-33 Bước 5)
            decimal totalCbm = 0m;
            foreach (var row in validationResult.Rows)
            {
                Product? product = null;
                var persistedImageUrl = await PersistProductImageFromDataUriAsync(row.ProductSku, row.ProductImageUrl ?? row.TechnicalDrawingUrl, cancellationToken);
                if (row.MatchedProductId.HasValue)
                {
                    product = await _context.Products
                        .FirstOrDefaultAsync(p => p.ProductId == row.MatchedProductId.Value, cancellationToken);
                }


                if (product is null)
                {
                    product = await _context.Products
                        .FirstOrDefaultAsync(p => p.ProductSku.ToUpper() == row.ProductSku, cancellationToken);
                }


                if (product is null)
                {
                    product = new Product
                    {
                        ProductSku = row.ProductSku,
                        ProductName = row.ProductDescription,
                        CategoryName = InferCategoryFromSku(row.ProductSku),
                        DimensionsCm = row.DimensionsMm,
                        WoodSpecies = "Gỗ sồi trắng Bắc Mỹ",
                        FinishColor = row.FinishColor,


                        ImageUrl = persistedImageUrl,
                        CadDrawingUrl = persistedImageUrl ?? $"/drawings/{row.TechnicalDrawingName ?? $"CAD_{row.ProductSku}.pdf"}",
                        Status = "ACTIVE",
                        CreatedAt = now,
                        UpdatedAt = now
                    };
                    await _context.Products.AddAsync(product, cancellationToken);
                }
                else if (!string.IsNullOrWhiteSpace(persistedImageUrl))
                {
                    product.ImageUrl = persistedImageUrl;
                    if (string.IsNullOrWhiteSpace(product.CadDrawingUrl))
                    {
                        product.CadDrawingUrl = persistedImageUrl;
                    }
                    product.UpdatedAt = now;
                    await _context.SaveChangesAsync(cancellationToken);
                }
                if (product.ProductId == 0)
                {
                    await _context.SaveChangesAsync(cancellationToken);
                }

                var lMm = row.LengthMm ?? 500m;
                var wMm = row.WidthMm ?? 500m;
                var hMm = row.HeightMm ?? 800m;
                var unitCbm = Math.Round((lMm * wMm * hMm) / 1_000_000_000m, 4);
                totalCbm += unitCbm * row.OrderQty;

                var orderItem = new OrderItem
                {
                    OrderId = salesOrder.OrderId,
                    ProductId = product.ProductId,
                    OrderedQty = row.OrderQty,
                    FscCertifiedReq = row.FscRequired,
                    LengthMm = row.LengthMm,
                    WidthMm = row.WidthMm,
                    HeightMm = row.HeightMm,
                    Status = OrderItemStatusEnum.PENDING_BOM
                };

                await _context.OrderItems.AddAsync(orderItem, cancellationToken);
            }

            salesOrder.TotalCbm = Math.Round(totalCbm, 4);

            // 6. Khởi tạo không gian làm việc độc lập OrderSpace (bảng order_spaces - BR-ORD-03)
            var suffix = ExtractNumericSuffix(normalizedPoNumber);
            var spaceKey = $"SPACE-PO-{suffix}";
            if (await _context.OrderSpaces.AnyAsync(s => s.SpaceKey == spaceKey, cancellationToken))
            {
                spaceKey = $"SPACE-PO-{suffix}-{salesOrder.OrderId}";
            }

            var firstItemDesc = validationResult.Rows.First().ProductDescription;
            var spaceName = $"{spaceKey} ({firstItemDesc} - {customer.CompanyName})";

            var orderSpace = new OrderSpace
            {
                OrderId = salesOrder.OrderId,
                SpaceKey = spaceKey,
                SpaceName = spaceName.Length > 250 ? spaceName[..250] : spaceName,
                DrawingFolderUrl = request.DrawingFolderUrl ?? $"/spaces/{spaceKey}/drawings",
                OverallProgressPct = 0m,
                Status = SpaceStatusEnum.ACTIVE,
                CreatedAt = now,
                UpdatedAt = now
            };

            await _context.OrderSpaces.AddAsync(orderSpace, cancellationToken);

            // 7. Ghi nhận vào bảng nhật ký kiểm toán bất biến audit_logs (BR-ADM-03, BR-ORD-03, SCR-ADM-02)
            var totalUnits = validationResult.Rows.Sum(r => r.OrderQty);
            var afterSnapshot = JsonSerializer.Serialize(new
            {
                orderSpace.SpaceKey,
                salesOrder.PoNumber,
                Customer = customer.CompanyName,
                LineItemsCount = validationResult.Rows.Count,
                TotalUnits = totalUnits,
                EtdDate = salesOrder.EtdDate.ToString("yyyy-MM-dd")
            });

            await _context.AuditLogs.AddAsync(new AuditLog
            {
                UserId = salesUserId,
                ActionType = AuditActionConstants.OrderStagingConfirmed,
                EntityName = $"Order Space #{spaceKey}",
                EntityId = spaceKey,
                BeforeState = "STAGING_RAW",
                AfterState = JsonSerializer.Serialize(new
                {
                    PoNumber = salesOrder.PoNumber,
                    SpaceKey = orderSpace.SpaceKey,
                    Customer = customer.CompanyName,
                    LineItemsCount = validationResult.Rows.Count,
                    TotalUnits = totalUnits,
                    EtdDate = salesOrder.EtdDate.ToString("yyyy-MM-dd")
                }),
                Reason = $"Đã xác nhận đơn hàng và khởi tạo không gian đơn hàng cho {totalUnits} sản phẩm thuộc {validationResult.Rows.Count} mã hàng.",
                IpAddress = ipAddress,
                CreatedAt = now
            }, cancellationToken);

            // Ghi vết chi tiết từng dòng sản phẩm Thêm / Sửa / Xóa so với file Excel gốc (GBR-05)
            await AppendStagingDiffAuditLogsAsync(
                request.OriginalRows,
                validationResult.Rows,
                salesOrder.PoNumber,
                orderSpace.SpaceKey,
                salesUserId,
                ipAddress,
                now,
                cancellationToken);

            await _context.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);

            try
            {
                if (_notificationHubService != null)
                {
                    await _notificationHubService.NotifyOrderSpaceCreatedAsync(
                        orderSpace.SpaceKey,
                        salesOrder.PoNumber,
                        customer.CompanyName,
                        totalUnits,
                        validationResult.Rows.Count,
                        cancellationToken);
                }
            }
            catch
            {
                // Lỗi phát thông báo SignalR sau khi đã Commit CSDL không được làm rollback hoặc trả lỗi 500
            }

            return await GetOrderSpaceDetailAsync(orderSpace.SpaceKey, false, cancellationToken);
        }
        catch
        {
            try
            {
                await transaction.RollbackAsync(cancellationToken);
            }
            catch
            {
                // Bỏ qua nếu transaction đã hoàn tất trước đó
            }
            throw;
        }
    }

    /// <inheritdoc />
    public async Task<SalesOrderListSummaryDto> GetSalesOrdersAsync(
        SalesOrderFilterDto filter,
        CancellationToken cancellationToken = default)
    {
        var pageNumber = Math.Max(1, filter.PageNumber);
        var pageSize = Math.Clamp(filter.PageSize, 1, 100);
        var today = DateTime.UtcNow.Date;

        var allOrders = await _context.CustomerOrders
            .AsNoTracking()
            .Include(o => o.Customer)
            .Include(o => o.OrderSpace)
            .Include(o => o.OrderItems)
                .ThenInclude(oi => oi.Product)
            .OrderBy(o => o.EtdDate)
            .ThenByDescending(o => o.CreatedAt)
            .ToListAsync(cancellationToken);

        var mappedItems = allOrders.Select(o => MapToSalesOrderListItem(o, today)).ToList();

        // Tính toán 3 KPI Cards trên đầu màn hình SCR-ORD-01
        var activeOrders = mappedItems.Where(i =>
            i.OrderStatus != nameof(OrderStatusEnum.CANCELLED) &&
            i.OrderStatus != nameof(OrderStatusEnum.COMPLETED)).ToList();
        var inProductionCount = activeOrders.Count(i => i.LifecycleStatusBadge == "IN_PRODUCTION");
        var bomSettingCount = activeOrders.Count(i => i.LifecycleStatusBadge == "BOM_SETTING");
        var newlyReceivedCount = activeOrders.Count(i => i.LifecycleStatusBadge == "NEWLY_RECEIVED");
        var urgentEtdCount = activeOrders.Count(i => i.DaysRemaining <= 10 && i.OrderStatus != nameof(OrderStatusEnum.COMPLETED));
        var totalUnitsOnFloor = activeOrders.Sum(i => i.TotalOrderedUnits);

        // Áp dụng bộ lọc tìm kiếm và trạng thái
        IEnumerable<SalesOrderListItemDto> filtered = mappedItems;

        if (!string.IsNullOrWhiteSpace(filter.Status) && !filter.Status.Equals("ALL", StringComparison.OrdinalIgnoreCase))
        {
            var st = filter.Status.Trim().ToUpperInvariant();
            filtered = filtered.Where(i =>
                i.LifecycleStatusBadge.Equals(st, StringComparison.OrdinalIgnoreCase) ||
                i.OrderStatus.Equals(st, StringComparison.OrdinalIgnoreCase));
        }

        if (filter.UrgentOnly == true)
        {
            filtered = filtered.Where(i => i.IsUrgentEtd);
        }

        if (!string.IsNullOrWhiteSpace(filter.SearchKeyword))
        {
            var kw = filter.SearchKeyword.Trim().ToLowerInvariant();
            filtered = filtered.Where(i =>
                i.OrderSpaceKey.ToLowerInvariant().Contains(kw) ||
                i.CustomerName.ToLowerInvariant().Contains(kw) ||
                i.PoNumber.ToLowerInvariant().Contains(kw) ||
                i.LineItemsVolumeSummary.ToLowerInvariant().Contains(kw));
        }

        var filteredList = filtered.ToList();
        var pagedItems = filteredList
            .Skip((pageNumber - 1) * pageSize)
            .Take(pageSize)
            .ToList();

        return new SalesOrderListSummaryDto
        {
            ActiveOrdersCount = activeOrders.Count,
            InProductionCount = inProductionCount,
            BomSettingCount = bomSettingCount,
            NewlyReceivedCount = newlyReceivedCount,
            UrgentEtdCount = urgentEtdCount,
            TotalUnitsOnFloor = totalUnitsOnFloor,
            Items = pagedItems,
            PageNumber = pageNumber,
            PageSize = pageSize,
            TotalCount = filteredList.Count
        };
    }

    /// <inheritdoc />
    public async Task<OrderSpaceDetailDto> GetOrderSpaceDetailAsync(
        string idOrKey,
        bool isViewOnlyRole,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(idOrKey))
        {
            throw new AppException("Vui lòng cung cấp mã định danh hoặc mã không gian đơn hàng.", 400, MessageCodes.Msg01RequiredField);
        }

        var trimmed = idOrKey.Trim();
        var query = _context.OrderSpaces
            .AsNoTracking()
            .Include(s => s.CustomerOrder)
                .ThenInclude(o => o.Customer)
            .Include(s => s.CustomerOrder)
                .ThenInclude(o => o.Creator)
            .Include(s => s.CustomerOrder)
                .ThenInclude(o => o.OrderItems)
                    .ThenInclude(oi => oi.Product)
            .Include(s => s.CustomerOrder)
                .ThenInclude(o => o.OrderItems)
                    .ThenInclude(oi => oi.BomHeader)
                        .ThenInclude(bh => bh!.BomDetails)
            .Include(s => s.CustomerOrder)
                .ThenInclude(o => o.OrderItems)
                    .ThenInclude(oi => oi.MaterialAllocations)
            .Include(s => s.CustomerOrder)
                .ThenInclude(o => o.OrderItems)
                    .ThenInclude(oi => oi.ProductionBatches)
            .AsQueryable();

        OrderSpace? space = null;
        if (long.TryParse(trimmed, out var numericId))
        {
            space = await query.FirstOrDefaultAsync(
                s => s.SpaceId == numericId || s.OrderId == numericId,
                cancellationToken);
        }

        if (space is null)
        {
            var upperKey = trimmed.ToUpperInvariant();
            space = await query.FirstOrDefaultAsync(
                s => s.SpaceKey.ToUpper() == upperKey || s.CustomerOrder.PoNumber.ToUpper() == upperKey,
                cancellationToken);
        }

        if (space is null)
        {
            throw AppException.NotFound($"Không tìm thấy không gian đơn hàng '{idOrKey}'.");
        }

        var order = space.CustomerOrder;
        var today = DateTime.UtcNow.Date;
        var daysRemaining = (order.EtdDate.Date - today).Days;
        var totalUnits = order.OrderItems.Sum(i => i.OrderedQty);

        var lineDtos = order.OrderItems.Select(oi =>
        {
            var dims = oi.LengthMm.HasValue && oi.WidthMm.HasValue && oi.HeightMm.HasValue
                ? $"{oi.LengthMm:0.##} x {oi.WidthMm:0.##} x {oi.HeightMm:0.##} mm"
                : oi.Product.DimensionsCm;

            var cadFile = !string.IsNullOrWhiteSpace(oi.Product.CadDrawingUrl)
                ? Path.GetFileName(oi.Product.CadDrawingUrl)
                : $"CAD_{oi.Product.ProductSku}_Rev1.pdf";

            var bomBadge = oi.BomHeader != null
                ? oi.BomHeader.BomStatus.ToString()
                : oi.Status switch
                {
                    OrderItemStatusEnum.READY_PROD or OrderItemStatusEnum.IN_PROD or OrderItemStatusEnum.DONE => "READY_FOR_PRODUCTION",
                    OrderItemStatusEnum.WAITING_MAT => "WAITING_FOR_MATERIALS",
                    OrderItemStatusEnum.BOM_DRAFT => "DRAFT",
                    _ => "PENDING_BOM"
                };

            var activeItemAllocs = oi.MaterialAllocations
                .Where(a => a.AllocationStatus != AllocationStatusEnum.RELEASED)
                .ToList();
            var isMaterialIssuedToShop = activeItemAllocs.Count > 0 &&
                activeItemAllocs.All(a => a.AllocationStatus == AllocationStatusEnum.ISSUED_TO_SHOP);

            var alreadyReleasedQty = oi.ProductionBatches
                .Where(b => b.BatchType is BatchTypeEnum.MAIN_CARD or BatchTypeEnum.REWORK_SUB_CARD or BatchTypeEnum.REPLENISH_LOT)
                .Sum(b => b.BatchQty);
            var remainingQty = Math.Max(0, oi.OrderedQty - alreadyReleasedQty);

            int producibleNowQty = 0;
            bool hasFullGrossMaterials = false;

            if (remainingQty > 0 && oi.BomHeader != null && oi.BomHeader.BomDetails.Count > 0)
            {
                var scrapFactor = 1m + (oi.BomHeader.ScrapRatePercent / 100m);
                var bomByMaterial = oi.BomHeader.BomDetails
                    .GroupBy(d => d.MaterialId)
                    .Select(g => new { MaterialId = g.Key, NetQtyPerUnit = g.Sum(x => x.NetQtyPerUnit) })
                    .Where(x => x.NetQtyPerUnit > 0m)
                    .ToList();

                if (bomByMaterial.Count > 0 && activeItemAllocs.Count > 0)
                {
                    int minProducibleTotal = oi.OrderedQty;
                    bool allGrossMet = true;

                    foreach (var bomLine in bomByMaterial)
                    {
                        var availableForMat = activeItemAllocs
                            .Where(a => a.MaterialId == bomLine.MaterialId)
                            .Sum(a => a.ReservedQty + a.IssuedQty);

                        var totalUnitsForMat = (int)Math.Floor((availableForMat + 0.000001m) / bomLine.NetQtyPerUnit);
                        if (totalUnitsForMat < minProducibleTotal)
                        {
                            minProducibleTotal = totalUnitsForMat;
                        }

                        var requiredGrossForOrder = bomLine.NetQtyPerUnit * scrapFactor * oi.OrderedQty;
                        if (availableForMat + 0.00005m < requiredGrossForOrder)
                        {
                            allGrossMet = false;
                        }
                    }

                    producibleNowQty = Math.Clamp(minProducibleTotal - alreadyReleasedQty, 0, remainingQty);
                    hasFullGrossMaterials = allGrossMet && producibleNowQty >= remainingQty;
                }
            }

            return new OrderSpaceLineItemDto
            {
                OrderItemId = oi.OrderItemId,
                ProductId = oi.ProductId,
                ProductSku = oi.Product.ProductSku,
                ProductName = oi.Product.ProductName,
                DimensionsSpec = dims,
                WoodSpecies = TranslateLegacyWoodOrFinish(oi.Product.WoodSpecies, "Gỗ sồi trắng Bắc Mỹ"),
                FinishSpec = TranslateLegacyWoodOrFinish(oi.Product.FinishColor, "Sơn PU bóng mờ tự nhiên"),
                OrderedQty = oi.OrderedQty,
                FscCertifiedReq = oi.FscCertifiedReq,
                AttachedCadFileName = cadFile,
                ProductImageUrl = oi.Product.ImageUrl ?? oi.Product.CadDrawingUrl,
                AttachedCadUrl = oi.Product.CadDrawingUrl ?? oi.Product.ImageUrl ?? $"/drawings/{cadFile}",
                BomId = oi.BomHeader?.BomId,
                ScrapRatePct = oi.BomHeader?.ScrapRatePercent,
                ItemStatus = oi.Status.ToString(),
                BomLifecycleBadge = bomBadge,
                ProducibleNowQty = producibleNowQty,
                HasFullGrossMaterials = hasFullGrossMaterials,
                IsMaterialIssuedToShop = isMaterialIssuedToShop
            };
        }).ToList();

        // Tính toán 4 thẻ KPI trên màn hình SCR-ORD-03
        var readyBomCount = lineDtos.Count(l => l.BomLifecycleBadge is "READY_FOR_PRODUCTION" or "APPROVED" or "WAITING_FOR_MATERIALS");
        var bomReadyPct = lineDtos.Count > 0 ? (int)Math.Round(readyBomCount * 100.0 / lineDtos.Count) : 0;
        var avgScrap = lineDtos.Where(l => l.ScrapRatePct.HasValue).Select(l => l.ScrapRatePct!.Value).DefaultIfEmpty(3.5m).Average();

        var bomStatusTitle = lineDtos.Count > 0 && readyBomCount == lineDtos.Count
            ? "Sẵn sàng"
            : readyBomCount > 0
                ? $"Đã duyệt {readyBomCount}/{lineDtos.Count} dòng"
                : "Chờ thiết lập";
        var bomStatusSubtitle = readyBomCount > 0
            ? $"Đã bóc tách định mức với tỷ lệ hao hụt {avgScrap:0.#}%"
            : "Đang chờ thiết lập định mức BOM & quy trình sản xuất";

        var activeAllocations = order.OrderItems
            .SelectMany(oi => oi.MaterialAllocations)
            .Where(a => a.AllocationStatus != AllocationStatusEnum.RELEASED)
            .ToList();
        var allItemsHaveAlloc = order.OrderItems.Count > 0 &&
            order.OrderItems.All(oi => oi.MaterialAllocations.Any(a => a.AllocationStatus != AllocationStatusEnum.RELEASED));
        var materialAllocationTitle = allItemsHaveAlloc && activeAllocations.All(a => a.ShortageQty <= 0)
            ? "Đã khóa đủ vật tư"
            : activeAllocations.Count > 0
                ? "Tạm giữ một phần / Chờ mua"
                : "Chưa phân bổ";
        var materialAllocationSubtitle = materialAllocationTitle == "Đã khóa đủ vật tư"
            ? "Kho đã giữ chỗ đủ tồn kho vật tư cho đơn hàng"
            : "Đang chờ đối chiếu tồn kho và phân bổ vật tư";

        var lifecycleBadge = DetermineLifecycleBadge(order);
        var floorProgressPct = ResolveOrderProgressPct(order);
        var floorSubtitle = floorProgressPct >= 100
            ? "Đã hoàn tất toàn bộ công đoạn và đóng gói thành phẩm"
            : floorProgressPct > 0
                ? "Đang gia công sản xuất tại xưởng"
                : "Đang chờ phát lệnh sản xuất xuống xưởng";

        // Xây dựng dòng thời gian hoạt động dựa trên dữ liệu thực tế từ DB (không gán tên/giờ giả)
        var milestones = new List<OrderSpaceMilestoneDto>();
        if (floorProgressPct > 0)
        {
            var prodAt = order.UpdatedAt ?? order.CreatedAt;
            milestones.Add(new OrderSpaceMilestoneDto
            {
                Title = "Đơn hàng đang gia công sản xuất tại xưởng",
                ActorAndTimestamp = $"{prodAt:dd/MM/yyyy HH:mm}",
                Description = floorSubtitle,
                DotColor = "green",
                OccurredAt = prodAt
            });
        }

        if (bomReadyPct > 0)
        {
            var latestBomAt = order.OrderItems
                .Where(oi => oi.BomHeader != null)
                .Select(oi => oi.BomHeader!.UpdatedAt ?? oi.BomHeader.CreatedAt)
                .DefaultIfEmpty(order.UpdatedAt ?? order.CreatedAt)
                .Max();

            milestones.Add(new OrderSpaceMilestoneDto
            {
                Title = "Đã thiết lập & phê duyệt Định mức BOM",
                ActorAndTimestamp = $"{latestBomAt:dd/MM/yyyy HH:mm}",
                Description = $"Đã duyệt {readyBomCount}/{lineDtos.Count} dòng sản phẩm (hao hụt trung bình {avgScrap:0.#}%).",
                DotColor = "blue",
                OccurredAt = latestBomAt
            });
        }

        var creatorLabel = !string.IsNullOrWhiteSpace(order.Creator?.FullName)
            ? $" bởi {order.Creator.FullName}"
            : string.Empty;
        milestones.Add(new OrderSpaceMilestoneDto
        {
            Title = "Khởi tạo Không gian Đơn hàng (Order Space)",
            ActorAndTimestamp = $"{order.CreatedAt:dd/MM/yyyy HH:mm}{creatorLabel}",
            Description = $"Đã xác nhận đơn hàng {order.PoNumber} gồm {lineDtos.Count} dòng sản phẩm ({totalUnits} sản phẩm).",
            DotColor = "slate",
            OccurredAt = order.CreatedAt
        });

        var itemSummaryParts = lineDtos.Take(2).Select(l => $"{l.OrderedQty} {l.ProductName}").ToList();

        return new OrderSpaceDetailDto
        {
            SpaceId = space.SpaceId,
            SpaceKey = space.SpaceKey,
            SpaceName = space.SpaceName,
            OrderId = order.OrderId,
            PoNumber = order.PoNumber,
            CustomerId = order.CustomerId,
            CustomerName = string.IsNullOrWhiteSpace(order.Customer.Country)
                ? order.Customer.CompanyName
                : $"{order.Customer.CompanyName} ({order.Customer.Country})",
            CustomerCountry = order.Customer.Country,
            OrderDate = order.OrderDate,
            EtdDate = order.EtdDate,
            DaysRemaining = daysRemaining,
            IsUrgentEtd = daysRemaining <= 10 && order.Status != OrderStatusEnum.COMPLETED,
            OrderStatus = order.Status.ToString(),
            LifecycleStatusBadge = lifecycleBadge,
            FscCertified100 = lineDtos.All(l => l.FscCertifiedReq),
            DrawingFolderUrl = space.DrawingFolderUrl,
            TotalOrderedUnits = totalUnits,
            TotalOrderedSubtitle = string.Join(" + ", itemSummaryParts),
            BomStatusTitle = bomStatusTitle,
            BomStatusSubtitle = bomStatusSubtitle,
            MaterialAllocationTitle = materialAllocationTitle,
            MaterialAllocationSubtitle = materialAllocationSubtitle,
            FloorProgressPct = floorProgressPct,
            FloorProgressSubtitle = floorSubtitle,
            IsViewOnlyForCurrentUser = isViewOnlyRole,
            LineItems = lineDtos,
            Milestones = milestones
        };
    }

    /// <inheritdoc />
    public async Task<IReadOnlyList<CustomerDto>> GetCustomersAsync(CancellationToken cancellationToken = default)
    {
        return await _context.Customers
            .AsNoTracking()
            .OrderBy(c => c.CompanyName)
            .Select(c => new CustomerDto
            {
                CustomerId = c.CustomerId,
                CustomerCode = c.CustomerCode,
                CompanyName = c.CompanyName,
                ContactPerson = c.ContactPerson,
                Email = c.Email,
                Country = c.Country
            })
            .ToListAsync(cancellationToken);
    }

    /// <inheritdoc />
    public async Task<OrderSpaceDetailDto> AttachTechnicalDrawingAsync(
        string spaceIdOrKey,
        UpdateOrderSpaceDrawingDto dto,
        long actorUserId,
        string? ipAddress,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(dto.DrawingUrl))
        {
            throw new AppException("Vui lòng chọn hoặc nhập đường dẫn bản vẽ kỹ thuật.", 400, MessageCodes.Msg01RequiredField);
        }

        var detail = await GetOrderSpaceDetailAsync(spaceIdOrKey, false, cancellationToken);
        var space = await _context.OrderSpaces.FirstAsync(s => s.SpaceId == detail.SpaceId, cancellationToken);

        var beforeUrl = space.DrawingFolderUrl;
        space.DrawingFolderUrl = dto.DrawingUrl.Trim();
        space.UpdatedAt = DateTime.UtcNow;

        if (dto.OrderItemId.HasValue)
        {
            var orderItem = await _context.OrderItems
                .Include(oi => oi.Product)
                .FirstOrDefaultAsync(oi => oi.OrderItemId == dto.OrderItemId.Value && oi.OrderId == detail.OrderId, cancellationToken);

            if (orderItem?.Product is not null)
            {
                orderItem.Product.CadDrawingUrl = dto.DrawingUrl.Trim();
                orderItem.Product.UpdatedAt = DateTime.UtcNow;
            }
        }

        await _context.AuditLogs.AddAsync(new AuditLog
        {
            UserId = actorUserId,
            ActionType = AuditActionConstants.OrderSpaceDrawingUpdated,
            EntityName = nameof(OrderSpace),
            EntityId = space.SpaceKey,
            BeforeState = beforeUrl,
            AfterState = space.DrawingFolderUrl,
            Reason = $"Cập nhật tệp bản vẽ kỹ thuật đính kèm cho không gian đơn hàng {space.SpaceKey}.",
            IpAddress = ipAddress,
            CreatedAt = DateTime.UtcNow
        }, cancellationToken);

        await _context.SaveChangesAsync(cancellationToken);
        return await GetOrderSpaceDetailAsync(space.SpaceKey, false, cancellationToken);
    }

    /// <inheritdoc />
    public async Task<OrderSpaceDetailDto> AddOrderSpaceItemAsync(
        string spaceIdOrKey,
        UpsertOrderSpaceItemRequestDto dto,
        long actorUserId,
        string? ipAddress,
        CancellationToken cancellationToken = default)
    {
        var (sku, desc, dims, lMm, wMm, hMm, finish, qty) = ValidateUpsertOrderItemDto(dto);
        var space = await LoadOrderSpaceForItemMutationAsync(spaceIdOrKey, cancellationToken);
        var order = space.CustomerOrder;

        if (order.Status is OrderStatusEnum.COMPLETED or OrderStatusEnum.CANCELLED)
        {
            throw AppException.Conflict(
                "Đơn hàng đã hoàn tất hoặc đã hủy nên không thể thêm sản phẩm mới.",
                MessageCodes.Msg08DuplicateConflict);
        }

        var now = DateTime.UtcNow;
        var product = await _context.Products
            .FirstOrDefaultAsync(p => p.ProductSku.ToUpper() == sku, cancellationToken);

        if (product is null)
        {
            product = new Product
            {
                ProductSku = sku,
                ProductName = desc,
                CategoryName = InferCategoryFromSku(sku),
                DimensionsCm = dims,
                WoodSpecies = "Gỗ sồi trắng Bắc Mỹ",
                FinishColor = finish,
                Status = "ACTIVE",
                CreatedAt = now,
                UpdatedAt = now
            };
            await _context.Products.AddAsync(product, cancellationToken);
            await _context.SaveChangesAsync(cancellationToken);
        }

        var newItem = new OrderItem
        {
            OrderId = order.OrderId,
            ProductId = product.ProductId,
            OrderedQty = qty,
            FscCertifiedReq = dto.FscCertifiedReq,
            LengthMm = lMm,
            WidthMm = wMm,
            HeightMm = hMm,
            Status = OrderItemStatusEnum.PENDING_BOM
        };

        await _context.OrderItems.AddAsync(newItem, cancellationToken);
        order.OrderItems.Add(newItem);
        RecalculateOrderTotalCbm(order);
        order.UpdatedAt = now;

        var afterObj = BuildOrderItemAuditSnapshot(order.PoNumber, space.SpaceKey, sku, desc, dims, finish, qty, order.EtdDate.ToString("yyyy-MM-dd"), dto.FscCertifiedReq);
        await _context.AuditLogs.AddAsync(new AuditLog
        {
            UserId = actorUserId,
            ActionType = AuditActionConstants.OrderItemAdded,
            EntityName = nameof(OrderItem),
            EntityId = space.SpaceKey,
            BeforeState = null,
            AfterState = JsonSerializer.Serialize(afterObj),
            Reason = string.IsNullOrWhiteSpace(dto.Reason)
                ? $"Thêm mới sản phẩm {sku} (SL: {qty}) vào đơn hàng {order.PoNumber}."
                : dto.Reason.Trim(),
            IpAddress = ipAddress,
            CreatedAt = now
        }, cancellationToken);

        await _context.SaveChangesAsync(cancellationToken);
        return await GetOrderSpaceDetailAsync(space.SpaceKey, false, cancellationToken);
    }

    /// <inheritdoc />
    public async Task<OrderSpaceDetailDto> UpdateOrderSpaceItemAsync(
        string spaceIdOrKey,
        long orderItemId,
        UpsertOrderSpaceItemRequestDto dto,
        long actorUserId,
        string? ipAddress,
        CancellationToken cancellationToken = default)
    {
        var (sku, desc, dims, lMm, wMm, hMm, finish, qty) = ValidateUpsertOrderItemDto(dto);
        var space = await LoadOrderSpaceForItemMutationAsync(spaceIdOrKey, cancellationToken);
        var order = space.CustomerOrder;

        if (order.Status is OrderStatusEnum.COMPLETED or OrderStatusEnum.CANCELLED)
        {
            throw AppException.Conflict(
                "Đơn hàng đã hoàn tất hoặc đã hủy nên không thể chỉnh sửa sản phẩm.",
                MessageCodes.Msg08DuplicateConflict);
        }

        var item = order.OrderItems.FirstOrDefault(oi => oi.OrderItemId == orderItemId)
            ?? throw AppException.NotFound($"Không tìm thấy dòng sản phẩm #{orderItemId} trong đơn hàng {order.PoNumber}.");

        EnsureOrderItemEditableBeforeBomApproval(item);

        var oldDims = item.LengthMm.HasValue && item.WidthMm.HasValue && item.HeightMm.HasValue
            ? $"{item.LengthMm:0.##} x {item.WidthMm:0.##} x {item.HeightMm:0.##}"
            : item.Product?.DimensionsCm ?? string.Empty;
        var beforeObj = BuildOrderItemAuditSnapshot(
            order.PoNumber,
            space.SpaceKey,
            item.Product?.ProductSku ?? string.Empty,
            item.Product?.ProductName ?? string.Empty,
            oldDims,
            item.Product?.FinishColor ?? string.Empty,
            item.OrderedQty,
            order.EtdDate.ToString("yyyy-MM-dd"),
            item.FscCertifiedReq);

        var now = DateTime.UtcNow;
        if (!string.Equals(item.Product?.ProductSku, sku, StringComparison.OrdinalIgnoreCase))
        {
            var targetProduct = await _context.Products
                .FirstOrDefaultAsync(p => p.ProductSku.ToUpper() == sku, cancellationToken);
            if (targetProduct is null)
            {
                targetProduct = new Product
                {
                    ProductSku = sku,
                    ProductName = desc,
                    CategoryName = InferCategoryFromSku(sku),
                    DimensionsCm = dims,
                    WoodSpecies = item.Product?.WoodSpecies ?? "Gỗ sồi trắng Bắc Mỹ",
                    FinishColor = finish,
                    Status = "ACTIVE",
                    CreatedAt = now,
                    UpdatedAt = now
                };
                await _context.Products.AddAsync(targetProduct, cancellationToken);
                await _context.SaveChangesAsync(cancellationToken);
            }
            item.ProductId = targetProduct.ProductId;
            item.Product = targetProduct;
        }
        else if (item.Product is not null)
        {
            item.Product.ProductName = desc;
            item.Product.DimensionsCm = dims;
            item.Product.FinishColor = finish;
            item.Product.UpdatedAt = now;
        }

        item.OrderedQty = qty;
        item.FscCertifiedReq = dto.FscCertifiedReq;
        item.LengthMm = lMm;
        item.WidthMm = wMm;
        item.HeightMm = hMm;

        RecalculateOrderTotalCbm(order);
        order.UpdatedAt = now;

        var afterObj = BuildOrderItemAuditSnapshot(order.PoNumber, space.SpaceKey, sku, desc, dims, finish, qty, order.EtdDate.ToString("yyyy-MM-dd"), dto.FscCertifiedReq);
        await _context.AuditLogs.AddAsync(new AuditLog
        {
            UserId = actorUserId,
            ActionType = AuditActionConstants.OrderItemUpdated,
            EntityName = nameof(OrderItem),
            EntityId = space.SpaceKey,
            BeforeState = JsonSerializer.Serialize(beforeObj),
            AfterState = JsonSerializer.Serialize(afterObj),
            Reason = string.IsNullOrWhiteSpace(dto.Reason)
                ? $"Cập nhật sản phẩm {sku} trong đơn hàng {order.PoNumber}."
                : dto.Reason.Trim(),
            IpAddress = ipAddress,
            CreatedAt = now
        }, cancellationToken);

        await _context.SaveChangesAsync(cancellationToken);
        return await GetOrderSpaceDetailAsync(space.SpaceKey, false, cancellationToken);
    }

    /// <inheritdoc />
    public async Task<OrderSpaceDetailDto> DeleteOrderSpaceItemAsync(
        string spaceIdOrKey,
        long orderItemId,
        string? reason,
        long actorUserId,
        string? ipAddress,
        CancellationToken cancellationToken = default)
    {
        var space = await LoadOrderSpaceForItemMutationAsync(spaceIdOrKey, cancellationToken);
        var order = space.CustomerOrder;

        if (order.Status is OrderStatusEnum.COMPLETED or OrderStatusEnum.CANCELLED)
        {
            throw AppException.Conflict(
                "Đơn hàng đã hoàn tất hoặc đã hủy nên không thể xóa sản phẩm.",
                MessageCodes.Msg08DuplicateConflict);
        }

        var item = order.OrderItems.FirstOrDefault(oi => oi.OrderItemId == orderItemId)
            ?? throw AppException.NotFound($"Không tìm thấy dòng sản phẩm #{orderItemId} trong đơn hàng {order.PoNumber}.");

        EnsureOrderItemEditableBeforeBomApproval(item);

        if (order.OrderItems.Count <= 1)
        {
            throw new AppException(
                "Đơn hàng phải có ít nhất 1 dòng sản phẩm, không thể xóa dòng cuối cùng.",
                400,
                MessageCodes.Msg13ValidationError);
        }

        var oldDims = item.LengthMm.HasValue && item.WidthMm.HasValue && item.HeightMm.HasValue
            ? $"{item.LengthMm:0.##} x {item.WidthMm:0.##} x {item.HeightMm:0.##}"
            : item.Product?.DimensionsCm ?? string.Empty;
        var sku = item.Product?.ProductSku ?? string.Empty;
        var desc = item.Product?.ProductName ?? string.Empty;
        var beforeObj = BuildOrderItemAuditSnapshot(
            order.PoNumber,
            space.SpaceKey,
            sku,
            desc,
            oldDims,
            item.Product?.FinishColor ?? string.Empty,
            item.OrderedQty,
            order.EtdDate.ToString("yyyy-MM-dd"),
            item.FscCertifiedReq);

        // Nếu có BOM DRAFT chưa duyệt thì xóa cùng dòng sản phẩm
        if (item.BomHeader != null)
        {
            _context.BomHeaders.Remove(item.BomHeader);
        }

        _context.OrderItems.Remove(item);
        order.OrderItems.Remove(item);
        RecalculateOrderTotalCbm(order);
        var now = DateTime.UtcNow;
        order.UpdatedAt = now;

        await _context.AuditLogs.AddAsync(new AuditLog
        {
            UserId = actorUserId,
            ActionType = AuditActionConstants.OrderItemRemoved,
            EntityName = nameof(OrderItem),
            EntityId = space.SpaceKey,
            BeforeState = JsonSerializer.Serialize(beforeObj),
            AfterState = null,
            Reason = string.IsNullOrWhiteSpace(reason)
                ? $"Xóa sản phẩm {sku} (SL: {item.OrderedQty}) khỏi đơn hàng {order.PoNumber}."
                : reason.Trim(),
            IpAddress = ipAddress,
            CreatedAt = now
        }, cancellationToken);

        await _context.SaveChangesAsync(cancellationToken);
        return await GetOrderSpaceDetailAsync(space.SpaceKey, false, cancellationToken);
    }

    /// <inheritdoc />
    public async Task<PagedResult<OrderChangeHistoryItemDto>> GetOrderChangeHistoryAsync(
        OrderChangeHistoryFilterDto filter,
        CancellationToken cancellationToken = default)
    {
        var pageNumber = Math.Max(1, filter.PageNumber);
        var pageSize = Math.Clamp(filter.PageSize, 1, 100);

        var allowedActions = new[]
        {
            AuditActionConstants.OrderStagingConfirmed,
            AuditActionConstants.OrderItemAdded,
            AuditActionConstants.OrderItemUpdated,
            AuditActionConstants.OrderItemRemoved,
            AuditActionConstants.BomExcelApplied,
            AuditActionConstants.BomItemAdded,
            AuditActionConstants.BomItemUpdated,
            AuditActionConstants.BomItemRemoved,
            AuditActionConstants.BomMasterMaterialSaved,
            AuditActionConstants.BomCreated,
            AuditActionConstants.BomUpdated,
            AuditActionConstants.BomApproved
        };

        var query = _context.AuditLogs
            .AsNoTracking()
            .Include(a => a.User)
                .ThenInclude(u => u!.UserRoles)
                    .ThenInclude(ur => ur.Role)
            .Where(a => allowedActions.Contains(a.ActionType));

        if (!string.IsNullOrWhiteSpace(filter.ActionType) &&
            !filter.ActionType.Equals("ALL", StringComparison.OrdinalIgnoreCase))
        {
            var actionUpper = filter.ActionType.Trim().ToUpperInvariant();
            query = query.Where(a => a.ActionType == actionUpper);
        }

        if (filter.FromDate.HasValue)
        {
            query = query.Where(a => a.CreatedAt >= filter.FromDate.Value);
        }

        if (filter.ToDate.HasValue)
        {
            var toExclusive = filter.ToDate.Value.TimeOfDay == TimeSpan.Zero
                ? filter.ToDate.Value.Date.AddDays(1)
                : filter.ToDate.Value;
            query = query.Where(a => a.CreatedAt <= toExclusive);
        }

        if (!string.IsNullOrWhiteSpace(filter.SearchKeyword))
        {
            var kw = filter.SearchKeyword.Trim().ToLower();
            query = query.Where(a =>
                (a.EntityId != null && a.EntityId.ToLower().Contains(kw)) ||
                (a.Reason != null && a.Reason.ToLower().Contains(kw)) ||
                (a.BeforeState != null && a.BeforeState.ToLower().Contains(kw)) ||
                (a.AfterState != null && a.AfterState.ToLower().Contains(kw)) ||
                (a.User != null && (a.User.FullName.ToLower().Contains(kw) || a.User.Username.ToLower().Contains(kw))));
        }

        var totalCount = await query.CountAsync(cancellationToken);
        var rawLogs = await query
            .OrderByDescending(a => a.CreatedAt)
            .ThenByDescending(a => a.LogId)
            .Skip((pageNumber - 1) * pageSize)
            .Take(pageSize)
            .ToListAsync(cancellationToken);

        var bomIdsToEnrich = rawLogs
            .Where(a => a.EntityName == "BomHeader" && long.TryParse(a.EntityId, out _))
            .Select(a => long.Parse(a.EntityId!))
            .Distinct()
            .ToList();

        var bomMetaLookup = new Dictionary<long, (string PoNumber, string SpaceKey, long OrderItemId, string ProductSku, string ProductName)>();
        if (bomIdsToEnrich.Count > 0)
        {
            var bomHeaders = await _context.BomHeaders
                .AsNoTracking()
                .Include(b => b.Product)
                .Include(b => b.OrderItem)
                    .ThenInclude(oi => oi.CustomerOrder)
                        .ThenInclude(co => co.OrderSpace)
                .Where(b => bomIdsToEnrich.Contains(b.BomId))
                .ToListAsync(cancellationToken);

            foreach (var b in bomHeaders)
            {
                bomMetaLookup[b.BomId] = (
                    b.OrderItem?.CustomerOrder?.PoNumber ?? string.Empty,
                    b.OrderItem?.CustomerOrder?.OrderSpace?.SpaceKey ?? string.Empty,
                    b.OrderItemId,
                    b.Product?.ProductSku ?? string.Empty,
                    b.Product?.ProductName ?? string.Empty);
            }
        }

        var mapped = rawLogs.Select(log => MapAuditLogToOrderChangeHistory(log, bomMetaLookup)).ToList();

        return new PagedResult<OrderChangeHistoryItemDto>
        {
            Items = mapped,
            PageNumber = pageNumber,
            PageSize = pageSize,
            TotalCount = totalCount
        };
    }

    private async Task<OrderSpace> LoadOrderSpaceForItemMutationAsync(string idOrKey, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(idOrKey))
        {
            throw new AppException("Vui lòng cung cấp mã định danh hoặc mã không gian đơn hàng.", 400, MessageCodes.Msg01RequiredField);
        }

        var trimmed = idOrKey.Trim();
        var query = _context.OrderSpaces
            .Include(s => s.CustomerOrder)
                .ThenInclude(o => o.OrderItems)
                    .ThenInclude(oi => oi.Product)
            .Include(s => s.CustomerOrder)
                .ThenInclude(o => o.OrderItems)
                    .ThenInclude(oi => oi.BomHeader)
            .Include(s => s.CustomerOrder)
                .ThenInclude(o => o.OrderItems)
                    .ThenInclude(oi => oi.MaterialAllocations)
            .Include(s => s.CustomerOrder)
                .ThenInclude(o => o.OrderItems)
                    .ThenInclude(oi => oi.ProductionBatches)
            .AsQueryable();

        OrderSpace? space = null;
        if (long.TryParse(trimmed, out var numericId))
        {
            space = await query.FirstOrDefaultAsync(s => s.SpaceId == numericId || s.OrderId == numericId, cancellationToken);
        }

        if (space is null)
        {
            var upperKey = trimmed.ToUpperInvariant();
            space = await query.FirstOrDefaultAsync(
                s => s.SpaceKey.ToUpper() == upperKey || s.CustomerOrder.PoNumber.ToUpper() == upperKey,
                cancellationToken);
        }

        return space ?? throw AppException.NotFound($"Không tìm thấy không gian đơn hàng '{idOrKey}'.");
    }

    private static void EnsureOrderItemEditableBeforeBomApproval(OrderItem item)
    {
        var isBomApprovedOrWaiting = item.BomHeader?.BomStatus is
            BomStatusEnum.READY_FOR_PRODUCTION or
            BomStatusEnum.APPROVED or
            BomStatusEnum.WAITING_FOR_MATERIALS;

        var isItemLockedStatus = item.Status is
            OrderItemStatusEnum.READY_PROD or
            OrderItemStatusEnum.WAITING_MAT or
            OrderItemStatusEnum.IN_PROD or
            OrderItemStatusEnum.DONE;

        var hasActiveAllocations = item.MaterialAllocations.Any(a => a.AllocationStatus != AllocationStatusEnum.RELEASED);
        var hasProductionBatches = item.ProductionBatches.Any();

        if (isBomApprovedOrWaiting || isItemLockedStatus || hasActiveAllocations || hasProductionBatches)
        {
            throw AppException.Conflict(
                $"Không thể chỉnh sửa hoặc xóa sản phẩm '{item.Product?.ProductSku ?? $"#{item.OrderItemId}"}' vì định mức BOM đã được phê duyệt hoặc đã đưa vào phân bổ/sản xuất.",
                MessageCodes.Msg08DuplicateConflict);
        }
    }

    private static (string Sku, string Desc, string Dims, decimal LMm, decimal WMm, decimal HMm, string Finish, int Qty)
        ValidateUpsertOrderItemDto(UpsertOrderSpaceItemRequestDto dto)
    {
        if (dto is null)
        {
            throw new AppException("Dữ liệu sản phẩm không được để trống.", 400, MessageCodes.Msg01RequiredField);
        }

        if (string.IsNullOrWhiteSpace(dto.ProductSku))
        {
            throw new AppException("Mã sản phẩm (SKU) không được để trống.", 400, MessageCodes.Msg01RequiredField);
        }

        if (string.IsNullOrWhiteSpace(dto.ProductDescription))
        {
            throw new AppException("Tên / mô tả sản phẩm không được để trống.", 400, MessageCodes.Msg01RequiredField);
        }

        if (string.IsNullOrWhiteSpace(dto.DimensionsMm))
        {
            throw new AppException("Quy cách kích thước (Dài x Rộng x Cao mm) không được để trống.", 400, MessageCodes.Msg01RequiredField);
        }

        var normalizedDim = ExcelOrderParser.NormalizeRawDimensionString(dto.DimensionsMm);
        var match = DimensionRegex.Match(normalizedDim);
        if (!match.Success)
        {
            throw new AppException("Sai định dạng kích thước. Vui lòng nhập theo mẫu: Dài x Rộng x Cao (ví dụ: 450 x 520 x 850).", 400, MessageCodes.Msg13ValidationError);
        }

        var l = decimal.Parse(match.Groups["L"].Value, CultureInfo.InvariantCulture);
        var w = decimal.Parse(match.Groups["W"].Value, CultureInfo.InvariantCulture);
        var h = decimal.Parse(match.Groups["H"].Value, CultureInfo.InvariantCulture);
        if (l <= 0 || w <= 0 || h <= 0)
        {
            throw new AppException("Các thông số kích thước Dài, Rộng, Cao phải lớn hơn 0.", 400, MessageCodes.Msg13ValidationError);
        }

        if (string.IsNullOrWhiteSpace(dto.FinishColor))
        {
            throw new AppException("Vui lòng nhập màu sơn hoặc quy cách hoàn thiện bề mặt.", 400, MessageCodes.Msg01RequiredField);
        }

        if (dto.OrderedQty <= 0)
        {
            throw new AppException("Số lượng đặt hàng phải lớn hơn 0.", 400, MessageCodes.Msg13ValidationError);
        }

        return (
            dto.ProductSku.Trim().ToUpperInvariant(),
            dto.ProductDescription.Trim(),
            $"{l:0.##} x {w:0.##} x {h:0.##}",
            l,
            w,
            h,
            dto.FinishColor.Trim(),
            dto.OrderedQty);
    }

    private static void RecalculateOrderTotalCbm(CustomerOrder order)
    {
        decimal totalCbm = 0m;
        foreach (var oi in order.OrderItems)
        {
            var lMm = oi.LengthMm ?? 500m;
            var wMm = oi.WidthMm ?? 500m;
            var hMm = oi.HeightMm ?? 800m;
            var unitCbm = Math.Round((lMm * wMm * hMm) / 1_000_000_000m, 4);
            totalCbm += unitCbm * oi.OrderedQty;
        }
        order.TotalCbm = Math.Round(totalCbm, 4);
    }

    private async Task AppendStagingDiffAuditLogsAsync(
        List<StagingOrderRowDto>? originalRows,
        List<StagingOrderRowDto> finalRows,
        string poNumber,
        string spaceKey,
        long actorUserId,
        string? ipAddress,
        DateTime now,
        CancellationToken cancellationToken)
    {
        if (originalRows is null || originalRows.Count == 0)
        {
            return;
        }

        var origMap = new Dictionary<string, StagingOrderRowDto>(StringComparer.OrdinalIgnoreCase);
        for (var i = 0; i < originalRows.Count; i++)
        {
            var orig = originalRows[i];
            var key = !string.IsNullOrWhiteSpace(orig.SourceRowKey) ? orig.SourceRowKey.Trim() : $"ROW-{orig.RowNumber}";
            origMap[key] = orig;
        }

        var matchedOrigKeys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        foreach (var finalRow in finalRows)
        {
            var key = !string.IsNullOrWhiteSpace(finalRow.SourceRowKey) ? finalRow.SourceRowKey.Trim() : null;
            if (key != null && origMap.TryGetValue(key, out var origRow))
            {
                matchedOrigKeys.Add(key);
                var beforeObj = BuildOrderItemAuditSnapshot(
                    poNumber, spaceKey, origRow.ProductSku, origRow.ProductDescription, origRow.DimensionsMm,
                    origRow.FinishColor, origRow.OrderQty, origRow.TargetEtd, origRow.FscRequired);
                var afterObj = BuildOrderItemAuditSnapshot(
                    poNumber, spaceKey, finalRow.ProductSku, finalRow.ProductDescription, finalRow.DimensionsMm,
                    finalRow.FinishColor, finalRow.OrderQty, finalRow.TargetEtd, finalRow.FscRequired);

                var diffs = ComputeSnapshotFieldDiffs(
                    JsonSerializer.Serialize(beforeObj),
                    JsonSerializer.Serialize(afterObj));
                if (diffs.Count > 0)
                {
                    await _context.AuditLogs.AddAsync(new AuditLog
                    {
                        UserId = actorUserId,
                        ActionType = AuditActionConstants.OrderItemUpdated,
                        EntityName = nameof(OrderItem),
                        EntityId = spaceKey,
                        BeforeState = JsonSerializer.Serialize(beforeObj),
                        AfterState = JsonSerializer.Serialize(afterObj),
                        Reason = $"Chỉnh sửa sản phẩm {finalRow.ProductSku} trước khi tạo không gian đơn hàng {spaceKey}.",
                        IpAddress = ipAddress,
                        CreatedAt = now
                    }, cancellationToken);
                }
            }
            else
            {
                var afterObj = BuildOrderItemAuditSnapshot(
                    poNumber, spaceKey, finalRow.ProductSku, finalRow.ProductDescription, finalRow.DimensionsMm,
                    finalRow.FinishColor, finalRow.OrderQty, finalRow.TargetEtd, finalRow.FscRequired);
                await _context.AuditLogs.AddAsync(new AuditLog
                {
                    UserId = actorUserId,
                    ActionType = AuditActionConstants.OrderItemAdded,
                    EntityName = nameof(OrderItem),
                    EntityId = spaceKey,
                    BeforeState = null,
                    AfterState = JsonSerializer.Serialize(afterObj),
                    Reason = $"Thêm mới sản phẩm {finalRow.ProductSku} (SL: {finalRow.OrderQty}) trước khi tạo không gian đơn hàng {spaceKey}.",
                    IpAddress = ipAddress,
                    CreatedAt = now
                }, cancellationToken);
            }
        }

        foreach (var (origKey, origRow) in origMap)
        {
            if (matchedOrigKeys.Contains(origKey))
            {
                continue;
            }

            var beforeObj = BuildOrderItemAuditSnapshot(
                poNumber, spaceKey, origRow.ProductSku, origRow.ProductDescription, origRow.DimensionsMm,
                origRow.FinishColor, origRow.OrderQty, origRow.TargetEtd, origRow.FscRequired);
            await _context.AuditLogs.AddAsync(new AuditLog
            {
                UserId = actorUserId,
                ActionType = AuditActionConstants.OrderItemRemoved,
                EntityName = nameof(OrderItem),
                EntityId = spaceKey,
                BeforeState = JsonSerializer.Serialize(beforeObj),
                AfterState = null,
                Reason = $"Xóa sản phẩm {origRow.ProductSku} (SL: {origRow.OrderQty}) khỏi đơn hàng trước khi tạo không gian {spaceKey}.",
                IpAddress = ipAddress,
                CreatedAt = now
            }, cancellationToken);
        }
    }

    private static object BuildOrderItemAuditSnapshot(
        string poNumber,
        string spaceKey,
        string sku,
        string productName,
        string dimensionsMm,
        string finishColor,
        int orderedQty,
        string targetEtd,
        bool fscRequired) => new
        {
            PoNumber = poNumber?.Trim() ?? string.Empty,
            SpaceKey = spaceKey?.Trim() ?? string.Empty,
            ProductSku = sku?.Trim().ToUpperInvariant() ?? string.Empty,
            ProductName = productName?.Trim() ?? string.Empty,
            DimensionsMm = dimensionsMm?.Trim() ?? string.Empty,
            FinishColor = finishColor?.Trim() ?? string.Empty,
            OrderedQty = orderedQty,
            TargetEtd = targetEtd?.Trim() ?? string.Empty,
            FscRequired = fscRequired
        };

    private static readonly HashSet<string> BomHistoryActions = new(StringComparer.OrdinalIgnoreCase)
    {
        AuditActionConstants.BomExcelApplied,
        AuditActionConstants.BomItemAdded,
        AuditActionConstants.BomItemUpdated,
        AuditActionConstants.BomItemRemoved,
        AuditActionConstants.BomMasterMaterialSaved,
        AuditActionConstants.BomCreated,
        AuditActionConstants.BomUpdated,
        AuditActionConstants.BomApproved
    };

    private static readonly (string Key, string Label)[] TrackedBomFields =
    {
        ("SourceFile", "Nguồn / File Excel"),
        ("SubAssemblyName", "Cụm / Chi tiết"),
        ("MaterialCode", "Mã nguyên liệu"),
        ("MaterialName", "Tên nguyên liệu"),
        ("NetQtyPerUnit", "Định mức / SP"),
        ("CreatedMasterMaterials", "Lưu mới Master Data"),
        ("PendingNewMaterials", "Nguyên liệu mới chưa lưu"),
        ("ScrapRatePercent", "Tỷ lệ hao hụt"),
        ("MaterialLinesCount", "Số dòng vật tư"),
        ("BomStatus", "Trạng thái BOM")
    };

    private static OrderChangeHistoryItemDto MapAuditLogToOrderChangeHistory(
        AuditLog log,
        Dictionary<long, (string PoNumber, string SpaceKey, long OrderItemId, string ProductSku, string ProductName)> bomMetaLookup)
    {
        var beforeDict = TryExtractJsonProps(log.BeforeState);
        var afterDict = TryExtractJsonProps(log.AfterState);

        var isBomAction = BomHistoryActions.Contains(log.ActionType) ||
                          string.Equals(log.EntityName, "BomHeader", StringComparison.OrdinalIgnoreCase);

        var poNumber = afterDict.GetValueOrDefault("PoNumber") ?? beforeDict.GetValueOrDefault("PoNumber") ?? string.Empty;
        var spaceKey = afterDict.GetValueOrDefault("SpaceKey") ?? beforeDict.GetValueOrDefault("SpaceKey") ?? (isBomAction ? string.Empty : log.EntityId ?? string.Empty);
        var sku = afterDict.GetValueOrDefault("ProductSku") ?? beforeDict.GetValueOrDefault("ProductSku");
        var productName = afterDict.GetValueOrDefault("ProductName") ?? beforeDict.GetValueOrDefault("ProductName");
        long? orderItemId = long.TryParse(afterDict.GetValueOrDefault("OrderItemId") ?? beforeDict.GetValueOrDefault("OrderItemId"), out var parsedOrderItemId)
            ? parsedOrderItemId
            : null;

        if (isBomAction && long.TryParse(log.EntityId, out var bomIdKey) && bomMetaLookup.TryGetValue(bomIdKey, out var meta))
        {
            if (string.IsNullOrWhiteSpace(poNumber)) poNumber = meta.PoNumber;
            if (string.IsNullOrWhiteSpace(spaceKey)) spaceKey = meta.SpaceKey;
            if (!orderItemId.HasValue || orderItemId.Value <= 0) orderItemId = meta.OrderItemId;
            if (string.IsNullOrWhiteSpace(sku)) sku = meta.ProductSku;
            if (string.IsNullOrWhiteSpace(productName)) productName = meta.ProductName;
        }

        var fieldChanges = log.ActionType switch
        {
            AuditActionConstants.OrderItemUpdated => ComputeSnapshotFieldDiffs(log.BeforeState, log.AfterState),
            AuditActionConstants.OrderItemAdded => BuildSingleSideFieldList(afterDict, isBefore: false),
            AuditActionConstants.OrderItemRemoved => BuildSingleSideFieldList(beforeDict, isBefore: true),
            AuditActionConstants.BomItemUpdated or AuditActionConstants.BomUpdated or AuditActionConstants.BomApproved
                => ComputeFieldDiffsBySchema(beforeDict, afterDict, TrackedBomFields),
            AuditActionConstants.BomExcelApplied or AuditActionConstants.BomItemAdded or AuditActionConstants.BomMasterMaterialSaved or AuditActionConstants.BomCreated
                => BuildSingleSideFieldListBySchema(afterDict, TrackedBomFields, isBefore: false),
            AuditActionConstants.BomItemRemoved
                => BuildSingleSideFieldListBySchema(beforeDict, TrackedBomFields, isBefore: true),
            _ => new List<OrderChangeFieldDiffDto>()
        };

        var actionLabel = log.ActionType switch
        {
            AuditActionConstants.OrderStagingConfirmed => "Khởi tạo Order Space",
            AuditActionConstants.OrderItemAdded => "Thêm sản phẩm",
            AuditActionConstants.OrderItemUpdated => "Sửa sản phẩm",
            AuditActionConstants.OrderItemRemoved => "Xóa sản phẩm",
            AuditActionConstants.BomExcelApplied => "Áp dụng BOM Excel",
            AuditActionConstants.BomItemAdded => "Thêm NVL BOM",
            AuditActionConstants.BomItemUpdated => "Sửa / Đổi mã NVL BOM",
            AuditActionConstants.BomItemRemoved => "Xóa NVL BOM",
            AuditActionConstants.BomMasterMaterialSaved => "Lưu mã mới Master Data",
            AuditActionConstants.BomCreated => "Khởi tạo BOM",
            AuditActionConstants.BomUpdated => "Cập nhật BOM",
            AuditActionConstants.BomApproved => "Duyệt BOM",
            _ => log.ActionType
        };

        var primaryRole = log.User?.UserRoles
            .OrderBy(ur => ur.RoleId)
            .Select(ur => ur.Role.RoleCode)
            .FirstOrDefault() ?? string.Empty;

        return new OrderChangeHistoryItemDto
        {
            LogId = log.LogId,
            CreatedAt = log.CreatedAt,
            ActionType = log.ActionType,
            ActionLabel = actionLabel,
            RecordCategory = isBomAction ? "BOM" : "ORDER",
            PoNumber = poNumber,
            SpaceKey = spaceKey,
            OrderItemId = orderItemId,
            ActorName = log.User?.FullName ?? log.User?.Username ?? "Hệ thống",
            ActorRole = primaryRole,
            ProductSku = sku,
            ProductName = productName,
            Summary = log.Reason ?? actionLabel,
            FieldChanges = fieldChanges,
            BeforeStateRaw = log.BeforeState,
            AfterStateRaw = log.AfterState
        };
    }

    private static List<OrderChangeFieldDiffDto> ComputeFieldDiffsBySchema(
        Dictionary<string, string?> before,
        Dictionary<string, string?> after,
        (string Key, string Label)[] schema)
    {
        var diffs = new List<OrderChangeFieldDiffDto>();
        foreach (var (key, label) in schema)
        {
            var oldVal = before.GetValueOrDefault(key);
            var newVal = after.GetValueOrDefault(key);
            if (string.IsNullOrWhiteSpace(oldVal) && string.IsNullOrWhiteSpace(newVal)) continue;
            if (!string.Equals(oldVal, newVal, StringComparison.OrdinalIgnoreCase))
            {
                diffs.Add(new OrderChangeFieldDiffDto
                {
                    FieldName = key,
                    FieldLabel = label,
                    OldValue = string.IsNullOrWhiteSpace(oldVal) ? null : oldVal,
                    NewValue = string.IsNullOrWhiteSpace(newVal) ? null : newVal
                });
            }
        }
        return diffs;
    }

    private static List<OrderChangeFieldDiffDto> BuildSingleSideFieldListBySchema(
        Dictionary<string, string?> dict,
        (string Key, string Label)[] schema,
        bool isBefore)
    {
        var list = new List<OrderChangeFieldDiffDto>();
        foreach (var (key, label) in schema)
        {
            if (!dict.TryGetValue(key, out var raw) || string.IsNullOrWhiteSpace(raw)) continue;
            list.Add(new OrderChangeFieldDiffDto
            {
                FieldName = key,
                FieldLabel = label,
                OldValue = isBefore ? raw : null,
                NewValue = isBefore ? null : raw
            });
        }
        return list;
    }

    private static readonly (string Key, string Label)[] TrackedItemFields =
    {
        ("ProductSku", "Mã SKU"),
        ("ProductName", "Tên sản phẩm"),
        ("DimensionsMm", "Kích thước (mm)"),
        ("FinishColor", "Màu / Hoàn thiện"),
        ("OrderedQty", "Số lượng"),
        ("TargetEtd", "Ngày ETD"),
        ("FscRequired", "Chứng chỉ FSC")
    };

    private static List<OrderChangeFieldDiffDto> ComputeSnapshotFieldDiffs(string? beforeJson, string? afterJson)
    {
        var before = TryExtractJsonProps(beforeJson);
        var after = TryExtractJsonProps(afterJson);
        var diffs = new List<OrderChangeFieldDiffDto>();

        foreach (var (key, label) in TrackedItemFields)
        {
            var oldVal = FormatSnapshotValue(key, before.GetValueOrDefault(key));
            var newVal = FormatSnapshotValue(key, after.GetValueOrDefault(key));
            if (!string.Equals(oldVal, newVal, StringComparison.OrdinalIgnoreCase))
            {
                diffs.Add(new OrderChangeFieldDiffDto
                {
                    FieldName = key,
                    FieldLabel = label,
                    OldValue = oldVal,
                    NewValue = newVal
                });
            }
        }
        return diffs;
    }

    private static List<OrderChangeFieldDiffDto> BuildSingleSideFieldList(Dictionary<string, string?> dict, bool isBefore)
    {
        var list = new List<OrderChangeFieldDiffDto>();
        foreach (var (key, label) in TrackedItemFields)
        {
            if (!dict.TryGetValue(key, out var raw) || string.IsNullOrWhiteSpace(raw)) continue;
            var formatted = FormatSnapshotValue(key, raw);
            list.Add(new OrderChangeFieldDiffDto
            {
                FieldName = key,
                FieldLabel = label,
                OldValue = isBefore ? formatted : null,
                NewValue = isBefore ? null : formatted
            });
        }
        return list;
    }

    private static string? FormatSnapshotValue(string key, string? raw)
    {
        if (raw is null) return null;
        if (key == "FscRequired")
        {
            return raw.Equals("true", StringComparison.OrdinalIgnoreCase) ? "FSC 100%" : "Không";
        }
        return raw;
    }

    private static Dictionary<string, string?> TryExtractJsonProps(string? raw)
    {
        var dict = new Dictionary<string, string?>(StringComparer.OrdinalIgnoreCase);
        if (string.IsNullOrWhiteSpace(raw)) return dict;

        var trimmed = raw.Trim();
        var startIdx = trimmed.IndexOf('{');
        var endIdx = trimmed.LastIndexOf('}');
        if (startIdx < 0 || endIdx <= startIdx) return dict;

        try
        {
            using var doc = JsonDocument.Parse(trimmed[startIdx..(endIdx + 1)]);
            if (doc.RootElement.ValueKind != JsonValueKind.Object) return dict;
            foreach (var prop in doc.RootElement.EnumerateObject())
            {
                dict[prop.Name] = prop.Value.ValueKind switch
                {
                    JsonValueKind.String => prop.Value.GetString(),
                    JsonValueKind.Number => prop.Value.GetRawText(),
                    JsonValueKind.True => "true",
                    JsonValueKind.False => "false",
                    JsonValueKind.Null => null,
                    _ => prop.Value.GetRawText()
                };
            }
        }
        catch
        {
            // Bỏ qua nếu dữ liệu audit cũ không phải JSON chuẩn
        }

        return dict;
    }

    private static SalesOrderListItemDto MapToSalesOrderListItem(CustomerOrder order, DateTime today)
    {
        var daysRemaining = (order.EtdDate.Date - today).Days;
        var totalUnits = order.OrderItems.Sum(oi => oi.OrderedQty);
        var spaceKey = order.OrderSpace?.SpaceKey ?? $"SPACE-PO-{ExtractNumericSuffix(order.PoNumber)}";
        var lifecycleBadge = DetermineLifecycleBadge(order);

        var itemDescriptions = order.OrderItems
            .Select(oi => ShortenProductSummaryName(oi.Product?.ProductName))
            .Distinct()
            .ToList();

        var volumeSummary = order.OrderItems.Count > 1
            ? $"{totalUnits} bộ"
            : $"{totalUnits} chiếc {itemDescriptions.FirstOrDefault() ?? "sản phẩm gỗ"}";

        var customerDisplay = !string.IsNullOrWhiteSpace(order.Customer?.Country)
            ? $"{order.Customer.CompanyName} ({order.Customer.Country})"
            : order.Customer?.CompanyName ?? "Khách hàng doanh nghiệp";

        return new SalesOrderListItemDto
        {
            OrderId = order.OrderId,
            SpaceId = order.OrderSpace?.SpaceId ?? order.OrderId,
            OrderSpaceKey = spaceKey,
            SpaceName = order.OrderSpace?.SpaceName ?? $"{spaceKey} ({customerDisplay})",
            CustomerId = order.CustomerId,
            CustomerName = customerDisplay,
            CustomerCountry = order.Customer?.Country,
            PoNumber = order.PoNumber,
            OrderDate = order.OrderDate,
            EtdDate = order.EtdDate,
            DaysRemaining = daysRemaining,
            IsUrgentEtd = daysRemaining <= 10 && order.Status != OrderStatusEnum.COMPLETED,
            TotalOrderedUnits = totalUnits,
            LineItemsVolumeSummary = volumeSummary,
            OrderStatus = order.Status.ToString(),
            LifecycleStatusBadge = lifecycleBadge,
            OverallProgressPct = ResolveOrderProgressPct(order)
        };
    }

    /// <summary>
    /// Rút gọn tên sản phẩm trên cột Dòng hàng / Số lượng (ví dụ: "Tủ sideboard gỗ tần bì 3 ngăn" -> "Tủ sideboard").
    /// </summary>
    private static string ShortenProductSummaryName(string? productName)
    {
        if (string.IsNullOrWhiteSpace(productName))
        {
            return "sản phẩm gỗ";
        }

        var trimmed = productName.Trim();
        var lower = trimmed.ToLowerInvariant();
        if (lower.Contains("sideboard")) return "Tủ sideboard";
        if (lower.Contains("bàn cà phê")) return "Bàn cà phê";
        if (lower.Contains("khung giường")) return "Khung giường";
        if (lower.Contains("ghế đẩu")) return "Ghế đẩu gỗ";
        if (lower.Contains("ghế ăn")) return "Ghế ăn";
        if (lower.Contains("bàn ăn")) return "Bàn ăn";

        var woodIdx = lower.IndexOf(" gỗ ", StringComparison.Ordinal);
        if (woodIdx > 0)
        {
            return trimmed[..woodIdx].Trim();
        }

        return trimmed;
    }

    private static decimal ResolveOrderProgressPct(CustomerOrder order)
    {
        if (order.Status == OrderStatusEnum.COMPLETED)
        {
            return 100m;
        }

        if (order.OrderSpace != null && order.OrderSpace.OverallProgressPct > 0m)
        {
            return order.OrderSpace.OverallProgressPct;
        }

        var totalUnits = order.OrderItems.Sum(oi => oi.OrderedQty);
        if (totalUnits <= 0)
        {
            return 0m;
        }

        var doneUnits = order.OrderItems
            .Where(oi => oi.Status == OrderItemStatusEnum.DONE)
            .Sum(oi => oi.OrderedQty);

        return doneUnits > 0
            ? Math.Min(100m, Math.Round((decimal)doneUnits * 100m / totalUnits, 2))
            : 0m;
    }

    private static string DetermineLifecycleBadge(CustomerOrder order)
    {
        return order.Status switch
        {
            OrderStatusEnum.IN_PRODUCTION => "IN_PRODUCTION",
            OrderStatusEnum.IN_PLANNING => "BOM_SETTING",
            OrderStatusEnum.COMPLETED => "COMPLETED",
            OrderStatusEnum.CANCELLED => "CANCELLED",
            _ => order.OrderItems.Any(oi => oi.Status != OrderItemStatusEnum.PENDING_BOM)
                ? "BOM_SETTING"
                : "NEWLY_RECEIVED"
        };
    }

    private static bool TryParseFlexibleDate(string input, out DateTime parsedDate)
    {
        var normalized = ExcelOrderParser.NormalizeDateString(input);
        var formats = new[] { "yyyy-MM-dd", "dd/MM/yyyy", "MM/dd/yyyy", "yyyy/MM/dd", "d/M/yyyy" };
        return DateTime.TryParseExact(
                   normalized,
                   formats,
                   CultureInfo.InvariantCulture,
                   DateTimeStyles.None,
                   out parsedDate)
               || DateTime.TryParse(normalized, CultureInfo.InvariantCulture, DateTimeStyles.None, out parsedDate);
    }

    private async Task<string> GenerateUniqueCustomerCodeAsync(string? companyName, CancellationToken cancellationToken)
    {
        var initials = BuildCompanyInitials(companyName);
        var nextIndex = await _context.Customers.CountAsync(cancellationToken) + 1;
        while (true)
        {
            var candidate = $"CUST-{initials}-{nextIndex:000}";
            var exists = await _context.Customers.AnyAsync(
                c => c.CustomerCode.ToLower() == candidate.ToLower(),
                cancellationToken);
            if (!exists)
            {
                return candidate;
            }
            nextIndex++;
        }
    }

    private static string BuildCompanyInitials(string? companyName)
    {
        if (string.IsNullOrWhiteSpace(companyName))
        {
            return "KH";
        }

        var normalized = companyName.Normalize(System.Text.NormalizationForm.FormD);
        var asciiChars = normalized
            .Where(ch => CharUnicodeInfo.GetUnicodeCategory(ch) != UnicodeCategory.NonSpacingMark)
            .Select(ch => ch is 'đ' or 'Đ' ? 'D' : ch)
            .ToArray();
        var clean = new string(asciiChars);
        var words = Regex.Matches(clean, @"[A-Za-z0-9]+")
            .Select(m => char.ToUpperInvariant(m.Value[0]))
            .Take(4)
            .ToArray();

        return words.Length > 0 ? new string(words) : "KH";
    }

    private static string ExtractNumericSuffix(string poNumber)
    {
        var match = Regex.Match(poNumber ?? string.Empty, @"(\d{4,8})$");
        if (match.Success)
        {
            return match.Groups[1].Value;
        }

        var anyDigits = Regex.Match(poNumber ?? string.Empty, @"(\d+)");
        if (anyDigits.Success)
        {
            return anyDigits.Groups[1].Value;
        }

        var sanitized = Regex.Replace(poNumber ?? string.Empty, @"[^A-Za-z0-9]", "").ToUpperInvariant();
        return !string.IsNullOrWhiteSpace(sanitized) ? sanitized : DateTime.UtcNow.ToString("yyyyMMddHHmmss");
    }

    private static string InferCategoryFromSku(string sku)
    {
        var upper = (sku ?? string.Empty).ToUpperInvariant();
        if (upper.Contains("CHAIR") || upper.Contains("BENCH") || upper.Contains("STOOL"))
        {
            return "Ghế ăn";
        }
        if (upper.Contains("TABLE") || upper.Contains("DESK"))
        {
            return "Bàn ăn";
        }
        if (upper.Contains("BED") || upper.Contains("WARDROBE") || upper.Contains("CABINET"))
        {
            return "Tủ trang trí";
        }
        return "Nội thất gỗ tự nhiên";
    }

    internal static string TranslateLegacyWoodOrFinish(string? raw, string defaultValue)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            return defaultValue;
        }

        return raw.Trim() switch
        {
            "White Oak" or "American White Oak" => "Gỗ sồi trắng Bắc Mỹ",
            "Ash" or "European Ash" or "Imported Ash" => "Gỗ tần bì nhập khẩu",
            "Rubberwood" or "Rubber Wood" or "Rubberwood + Oak Veneer" => "Gỗ cao su + Veneer sồi",
            "Natural Walnut" or "Walnut Stain" => "Màu gỗ óc chó tự nhiên",
            "Smoked Oak" => "Màu gỗ sồi khói",
            "Warm Chestnut" => "Màu hạt dẻ ấm",
            "Natural Oak" or "Natural Finish" or "Natural PU Clear" or "Natural PU Clear Coat" => "Màu gỗ sồi tự nhiên",
            _ => raw.Trim()
        };
    }

    /// <summary>
    /// Giai đoạn 2 của kiến trúc Hybrid: Giải mã chuỗi Base64 Data URI (nếu có) khi bấm Confirm
    /// và lưu thành file ảnh vật lý thông qua <see cref="ILocalFileStorageService"/>, trả về URL tĩnh lưu vào CSDL.
    /// </summary>
    private async Task<string?> PersistProductImageFromDataUriAsync(
        string? sku,
        string? imageUrlOrDataUri,
        CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(imageUrlOrDataUri))
        {
            return null;
        }

        var trimmed = imageUrlOrDataUri.Trim();
        if (!trimmed.StartsWith("data:image/", StringComparison.OrdinalIgnoreCase))
        {
            return trimmed;
        }

        var commaIndex = trimmed.IndexOf(',');
        if (commaIndex <= 0 || commaIndex >= trimmed.Length - 1)
        {
            return null;
        }

        var header = trimmed[..commaIndex].ToLowerInvariant();
        var base64Payload = trimmed[(commaIndex + 1)..];

        var ext = header.Contains("jpeg") || header.Contains("jpg")
            ? ".jpg"
            : header.Contains("gif")
                ? ".gif"
                : header.Contains("webp")
                    ? ".webp"
                    : ".png";

        byte[] imageBytes;
        try
        {
            imageBytes = Convert.FromBase64String(base64Payload);
        }
        catch
        {
            return null;
        }

        var safeSku = Regex.Replace(string.IsNullOrWhiteSpace(sku) ? "ITEM" : sku.Trim(), @"[^a-zA-Z0-9_\-]", "_");
        return await _fileStorageService.SaveProductImageAsync(safeSku, ext, imageBytes, cancellationToken);
    }
}
