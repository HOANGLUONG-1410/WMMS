using System.Text.Json;
using WMMS.Application.Common.Helpers;
using WMMS.Application.DTOs.BomRouting;
using WMMS.Application.DTOs.ProductionQc;
using WMMS.Application.Interfaces.External;
using WMMS.Application.Interfaces.Repositories;
using WMMS.Application.Interfaces.Services;
using WMMS.Application.Mappers;
using WMMS.Domain.Constants;
using WMMS.Domain.Entities.CatalogBom;
using WMMS.Domain.Entities.Identity;
using WMMS.Domain.Entities.InventoryPr;
using WMMS.Domain.Enums;
using WMMS.Domain.Exceptions;

namespace WMMS.Application.Services.BomRouting;

/// <summary>
/// Triển khai Dịch vụ Bóc tách Định mức Nguyên vật liệu (BOM) &amp; Quy trình Sản xuất Động (Phân hệ 5 - QT-02, QT-03, SC-10, SC-11, UC-38..UC-41).
/// Tuân thủ đầy đủ quy tắc nghiệp vụ:
/// - BR-001: Mỗi dòng đơn hàng (<c>OrderItem</c>) chỉ có duy nhất một bản BOM Active/Draft.
/// - BR-002: Tỷ lệ hao hụt gỗ tự nhiên đối chiếu động theo tham số cấu hình hệ thống (<c>DEFAULT_SCRAP_MIN</c> .. <c>DEFAULT_SCRAP_MAX</c>).
/// - QT-03: Tự động loại trừ nguyên vật liệu đã giữ chỗ của đơn khác (<c>AllocatedStock</c>), chỉ đối chiếu trên <c>AvailableStock</c> để xác định thiếu hụt (<c>NetDemand</c>).
/// - BR-011: Kiểm tra và xác nhận import BOM từ vùng đệm Staging Grid (hỗ trợ cả file <c>.xlsx</c> và sổ bóc tách phôi <c>.xls</c> của xưởng).
/// - GBR-05: Ghi vết kiểm toán bất biến (<c>audit_logs</c>) khi khởi tạo, cập nhật và phê duyệt/chốt BOM.
/// </summary>
public class BomRoutingService : IBomRoutingService
{
    private readonly IBomRepository _bomRepository;
    private readonly IRoutingRepository _routingRepository;
    private readonly IProductRepository _productRepository;
    private readonly IMaterialRepository _materialRepository;
    private readonly IOrderItemRepository _orderItemRepository;
    private readonly ISystemConfigRepository _systemConfigRepository;
    private readonly IExcelBomParser _excelBomParser;
    private readonly IUnitOfWork _unitOfWork;
    private readonly INotificationHubService? _notificationHubService;

    public BomRoutingService(
        IBomRepository bomRepository,
        IRoutingRepository routingRepository,
        IProductRepository productRepository,
        IMaterialRepository materialRepository,
        IOrderItemRepository orderItemRepository,
        ISystemConfigRepository systemConfigRepository,
        IExcelBomParser excelBomParser,
        IUnitOfWork unitOfWork,
        INotificationHubService? notificationHubService = null)
    {
        _bomRepository = bomRepository;
        _routingRepository = routingRepository;
        _productRepository = productRepository;
        _materialRepository = materialRepository;
        _orderItemRepository = orderItemRepository;
        _systemConfigRepository = systemConfigRepository;
        _excelBomParser = excelBomParser;
        _unitOfWork = unitOfWork;
        _notificationHubService = notificationHubService;
    }

    public async Task<BomDto?> GetBomByIdAsync(long bomId)
    {
        var bom = await _bomRepository.GetByIdAsync(bomId);
        if (bom == null) return null;

        var dto = BomMappingProfile.ToBomDto(bom);
        dto.HasActivePurchaseRequest = await _bomRepository.HasActivePurchaseRequestForOrderItemAsync(bom.OrderItemId);
        var routing = await _routingRepository.GetActiveRoutingByProductIdAsync(bom.ProductId);
        if (routing != null)
        {
            dto.RoutingStages = EnrichWorkstationAndQualityGate(
                BomMappingProfile.ToRoutingStageDtos(routing.RoutingStages.OrderBy(s => s.StageSequence)));
        }

        return dto;
    }

    public async Task<BomDto?> GetBomByOrderItemIdAsync(long orderItemId)
    {
        var bom = await _bomRepository.GetByOrderItemIdAsync(orderItemId);
        if (bom == null) return null;

        var dto = BomMappingProfile.ToBomDto(bom);
        dto.HasActivePurchaseRequest = await _bomRepository.HasActivePurchaseRequestForOrderItemAsync(bom.OrderItemId);
        var routing = await _routingRepository.GetActiveRoutingByProductIdAsync(bom.ProductId);
        if (routing != null)
        {
            dto.RoutingStages = EnrichWorkstationAndQualityGate(
                BomMappingProfile.ToRoutingStageDtos(routing.RoutingStages.OrderBy(s => s.StageSequence)));
        }

        return dto;
    }

    /// <summary>
    /// QT-02: Kiểm tra và kế thừa định mức BOM sẵn có của sản phẩm trong CSDL để tự động điền sẵn vật tư và quy trình mẫu lên giao diện.
    /// </summary>
    public async Task<InheritedBomDto> CheckExistingProductBomAsync(long productId)
    {
        var existingBom = await _bomRepository.GetLatestActiveBomByProductIdAsync(productId);
        var routing = await _routingRepository.GetActiveRoutingByProductIdAsync(productId);

        var result = new InheritedBomDto
        {
            HasExistingBom = existingBom != null,
            SourceBomId = existingBom?.BomId,
            ScrapRatePercent = existingBom?.ScrapRatePercent ?? 3.00m
        };

        if (existingBom != null)
        {
            result.Details = BomMappingProfile.ToBomDetailDtos(existingBom.BomDetails);
        }

        if (routing != null)
        {
            result.RoutingStages = EnrichWorkstationAndQualityGate(
                BomMappingProfile.ToRoutingStageDtos(routing.RoutingStages.OrderBy(s => s.StageSequence)));
        }
        else
        {
            result.RoutingStages = GetStandardWoodworkingStages();
        }

        return result;
    }

    /// <summary>
    /// QT-02: Lấy danh mục sản phẩm mẫu trực quan. Khi <paramref name="onlyWithBom"/> = <c>true</c> (màn kế thừa BOM),
    /// chỉ trả về các sản phẩm ĐÃ CÓ SẴN BOM (<c>HasActiveBom == true</c>) để tránh chọn nhầm sản phẩm chưa lập BOM.
    /// </summary>
    public async Task<List<VisualCatalogProductDto>> GetVisualCatalogAsync(string? category = null, bool onlyWithBom = false)
    {
        var products = await _productRepository.GetAllAsync(category);
        var mapped = BomMappingProfile.ToVisualCatalogProductDtos(products);
        var dtos = onlyWithBom
            ? mapped.Where(d => d.HasActiveBom).ToList()
            : mapped;

        foreach (var dto in dtos)
        {
            if (!dto.DefaultRoutingStages.Any())
            {
                dto.DefaultRoutingStages = GetStandardWoodworkingStages();
            }
            else
            {
                dto.DefaultRoutingStages = EnrichWorkstationAndQualityGate(dto.DefaultRoutingStages);
            }
        }

        return dtos;
    }

    public async Task<List<RoutingStageDto>> GetDefaultRoutingAsync(long productId)
    {
        var routing = await _routingRepository.GetActiveRoutingByProductIdAsync(productId);
        if (routing != null && routing.RoutingStages.Any())
        {
            return EnrichWorkstationAndQualityGate(
                BomMappingProfile.ToRoutingStageDtos(routing.RoutingStages.OrderBy(s => s.StageSequence)));
        }

        return GetStandardWoodworkingStages();
    }

    public async Task<RoutingDto?> GetProductRoutingAsync(long productId, long? orderItemId = null)
    {
        var product = await _productRepository.GetByIdAsync(productId);
        if (product == null)
        {
            return null;
        }

        // Nếu mở từ màn hình BOM của một dòng đơn hàng cụ thể -> chỉ khóa khi BOM của chính dòng hàng đó đã duyệt hoặc đã vào sản xuất
        var isLockedForProduction = orderItemId is > 0
            ? await _routingRepository.IsOrderItemRoutingLockedAsync(orderItemId.Value)
            : await _routingRepository.IsProductInProductionAsync(productId);
        var routing = await _routingRepository.GetActiveRoutingByProductIdAsync(productId);
        if (routing != null)
        {
            var dto = BomMappingProfile.ToRoutingDto(routing);
            dto.ProductSku = product.ProductSku;
            dto.ProductName = product.ProductName;
            dto.IsLockedForProduction = isLockedForProduction;
            dto.Stages = EnrichWorkstationAndQualityGate(
                BomMappingProfile.ToRoutingStageDtos(routing.RoutingStages.OrderBy(s => s.StageSequence)));
            return dto;
        }

        return new RoutingDto
        {
            RoutingId = 0,
            ProductId = product.ProductId,
            ProductSku = product.ProductSku,
            ProductName = product.ProductName,
            VersionCode = "v1.0-default",
            IsActive = true,
            IsLockedForProduction = isLockedForProduction,
            Stages = GetStandardWoodworkingStages()
        };
    }

    public async Task<RoutingDto> SaveDynamicRoutingAsync(long productId, RoutingConfigDto request, long currentUserId, long? orderItemId = null)
    {
        var product = await _productRepository.GetByIdAsync(productId);
        if (product == null)
        {
            throw new NotFoundException($"Không tìm thấy sản phẩm với ID {productId}.");
        }

        // Khóa chỉnh sửa quy trình theo đúng trạng thái BOM của dòng hàng hiện tại (nếu có orderItemId);
        // khi BOM chưa tạo hoặc đang Bản nháp (DRAFT) cho phép chỉnh sửa & lưu bình thường.
        if (orderItemId is > 0)
        {
            if (await _routingRepository.IsOrderItemRoutingLockedAsync(orderItemId.Value))
            {
                throw new DomainException(
                    $"Định mức BOM của sản phẩm '{product.ProductName}' ({product.ProductSku}) đã được phê duyệt hoặc đã vào sản xuất, quy trình sản xuất đã bị khóa và không được phép chỉnh sửa.",
                    "ROUTING_LOCKED_IN_PRODUCTION");
            }
        }
        else if (await _routingRepository.IsProductInProductionAsync(productId))
        {
            throw new DomainException(
                $"Sản phẩm '{product.ProductName}' ({product.ProductSku}) đã đi vào sản xuất, quy trình sản xuất đã bị khóa và không được phép chỉnh sửa.",
                "ROUTING_LOCKED_IN_PRODUCTION");
        }

        if (request.Stages == null || !request.Stages.Any())
        {
            throw new DomainException("Danh sách công đoạn quy trình sản xuất không được để trống.", "INVALID_ROUTING_SEQUENCE");
        }

        // Kiểm tra thứ tự các công đoạn phải liên tục từ 1..N không ngắt quãng (BR-007, UC-37)
        var orderedStages = request.Stages.OrderBy(s => s.StageSequence).ToList();
        for (int i = 0; i < orderedStages.Count; i++)
        {
            if (orderedStages[i].StageSequence != i + 1)
            {
                throw new DomainException(
                    $"Các công đoạn phải tạo thành chuỗi liên tục bắt đầu từ 1 (kỳ vọng thứ tự {i + 1}, nhưng nhận được {orderedStages[i].StageSequence}).",
                    "INVALID_ROUTING_SEQUENCE");
            }

            if (string.IsNullOrWhiteSpace(orderedStages[i].StageName))
            {
                throw new DomainException($"Tên công đoạn tại thứ tự {orderedStages[i].StageSequence} không được để trống.", "INVALID_STAGE_NAME");
            }
        }

        await _unitOfWork.BeginTransactionAsync();
        try
        {
            var domainStages = orderedStages.Select(s => new RoutingStage
            {
                StageSequence = s.StageSequence,
                StageName = NormalizeStageName(s.StageSequence, s.StageName),
                IsHoldPoint = false
            }).ToList();

            var template = await _routingRepository.SaveCustomRoutingAsync(productId, domainStages);
            await _unitOfWork.SaveChangesAsync();

            var now = DateTime.UtcNow;
            var afterStateJson = JsonSerializer.Serialize(new
            {
                template.RoutingId,
                ProductId = productId,
                StagesCount = domainStages.Count,
                HoldPointStages = domainStages.Where(s => s.IsHoldPoint).Select(s => new { s.StageSequence, s.StageName })
            });

            // Ghi nhận kiểm toán bất biến GBR-05 vào bảng audit_logs
            await _bomRepository.AddAuditLogAsync(new AuditLog
            {
                UserId = currentUserId,
                ActionType = AuditActionConstants.RoutingConfigured,
                EntityName = "RoutingTemplate",
                EntityId = template.RoutingId.ToString(),
                BeforeState = null,
                AfterState = afterStateJson,
                Reason = $"Cấu hình quy trình sản xuất gồm {domainStages.Count} công đoạn (trong đó có {domainStages.Count(s => s.IsHoldPoint)} trạm dừng kỹ thuật) cho sản phẩm {product.ProductSku}.",
                CreatedAt = now
            });

            await _unitOfWork.SaveChangesAsync();
            await _unitOfWork.CommitTransactionAsync();

            var updatedRouting = await _routingRepository.GetActiveRoutingByProductIdAsync(productId);
            var resultDto = new RoutingDto
            {
                RoutingId = updatedRouting?.RoutingId ?? template.RoutingId,
                ProductId = productId,
                ProductSku = product.ProductSku,
                ProductName = product.ProductName,
                VersionCode = updatedRouting?.VersionCode ?? template.VersionCode,
                IsActive = updatedRouting?.IsActive ?? template.IsActive,
                Stages = EnrichWorkstationAndQualityGate(
                    BomMappingProfile.ToRoutingStageDtos(updatedRouting?.RoutingStages != null ? updatedRouting.RoutingStages.OrderBy(s => s.StageSequence) : Enumerable.Empty<RoutingStage>()))
            };

            return resultDto;
        }
        catch
        {
            await _unitOfWork.RollbackTransactionAsync();
            throw;
        }
    }

    /// <summary>
    /// QT-02 &amp; BR-002: Tính toán tổng nhu cầu vật tư (có hao hụt) và đối chiếu tồn kho khả dụng để hiển thị nhãn "Đủ tồn / Thiếu hụt".
    /// </summary>
    public async Task<CalculateDemandResponseDto> CalculateGrossDemandAsync(CalculateDemandRequestDto request)
    {
        await ValidateScrapRateAsync(request.ScrapRatePercent);

        var materials = await LoadMaterialMapAsync(request.Items.Select(i => i.MaterialId));

        var results = new List<CalculateDemandItemResultDto>();
        foreach (var item in request.Items)
        {
            materials.TryGetValue(item.MaterialId, out var mat);

            // [1] Tính Tổng nhu cầu vật tư (BR-002): (Định mức 1 SP * Số lượng đặt) * (1 + Tỷ lệ hao hụt %)
            // Đơn vị đếm rời rạc (PCS, cái, chiếc, cặp...) tự động làm tròn lên số nguyên.
            var grossDemand = CalculateGrossDemand(item.NetQtyPerUnit, request.OrderedQty, request.ScrapRatePercent, mat?.UnitOfMeasure);

            // [2] QT-03: Lấy Tồn kho khả dụng (AvailableStock = Tồn thực tế - Đã giữ chỗ cho đơn khác)
            // Ví dụ: Khả dụng = 9,651,529.1781 M3
            var physicalStock = mat?.MaterialStock?.PhysicalQty ?? 0m;
            var allocatedStock = mat?.MaterialStock?.AllocatedQty ?? 0m;
            var availableStock = mat?.MaterialStock?.AvailableQty ?? Math.Max(0m, physicalStock - allocatedStock);

            // [3] Xác định thiếu hụt: Nếu Nhu cầu > Tồn khả dụng -> Thiếu (IsShortage = true). Ngược lại -> Đủ tồn (IsShortage = false)
            var netDemand = Math.Max(0m, Math.Round(grossDemand - availableStock, 4));

            results.Add(new CalculateDemandItemResultDto
            {
                MaterialId = item.MaterialId,
                MaterialCode = mat?.MaterialCode ?? $"MAT-{item.MaterialId}",
                MaterialName = mat?.MaterialName ?? "Vật tư chưa xác định",
                MaterialGroup = mat?.MaterialGroup.ToString() ?? string.Empty,
                UnitOfMeasure = mat?.UnitOfMeasure ?? "PCS",
                NetQtyPerUnit = item.NetQtyPerUnit,
                GrossTotalDemand = grossDemand,       // -> Hiển thị "7.7625 M3"
                PhysicalStock = physicalStock,
                AllocatedStock = allocatedStock,
                AvailableStock = availableStock,       // -> Hiển thị "Khả dụng: 9651529.1781"
                NetDemand = netDemand,
                IsShortage = netDemand > 0m            // -> Quyết định nhãn xanh "Đủ tồn" (false) hay đỏ "Thiếu hụt" (true)
            });
        }

        return new CalculateDemandResponseDto
        {
            OrderedQty = request.OrderedQty,
            ScrapRatePercent = request.ScrapRatePercent,
            CalculatedItems = results
        };
    }

    public async Task<BomDto> CreateBomAsync(CreateBomRequestDto request, long currentUserId)
    {
        // 1. Enforce BR-001 (Tính duy nhất của Active BOM)
        var exists = await _bomRepository.HasBomForOrderItemAsync(request.OrderItemId);
        if (exists)
        {
            throw new ActiveBomConflictException(
                "Định mức vật tư cho hạng mục sản phẩm này đã tồn tại. Mỗi dòng sản phẩm trong đơn hàng chỉ được phép có một định mức vật tư hoạt động.");
        }

        // 2. Validate BR-002 (Tỷ lệ hao hụt tự nhiên theo SystemConfig DEFAULT_SCRAP_MIN .. DEFAULT_SCRAP_MAX)
        await ValidateScrapRateAsync(request.ScrapRatePercent);

        // 3. Verify OrderItem & Product
        var orderItem = await _orderItemRepository.GetByIdAsync(request.OrderItemId);
        if (orderItem == null)
        {
            throw new NotFoundException("Không tìm thấy hạng mục sản phẩm trong đơn hàng.");
        }

        var product = await _productRepository.GetByIdAsync(request.ProductId);
        if (product == null)
        {
            throw new NotFoundException("Không tìm thấy sản phẩm đã chọn trong danh mục.");
        }

        await _unitOfWork.BeginTransactionAsync();
        try
        {
            var now = DateTime.UtcNow;
            var bomHeader = new BomHeader
            {
                OrderItemId = request.OrderItemId,
                ProductId = request.ProductId,
                CreatedBy = currentUserId,
                ScrapRatePercent = request.ScrapRatePercent,
                BomStatus = BomStatusEnum.DRAFT,
                CreatedAt = now
            };

            await _bomRepository.AddAsync(bomHeader);
            await _unitOfWork.SaveChangesAsync();

            // Create Bom Details
            var materialMap = await LoadMaterialMapAsync(request.Details.Select(d => d.MaterialId));
            ValidateDiscreteMaterialQuantities(request.Details, materialMap);
            var details = new List<BomDetail>();
            foreach (var d in request.Details)
            {
                materialMap.TryGetValue(d.MaterialId, out var mat);
                var grossDemand = CalculateGrossDemand(d.NetQtyPerUnit, orderItem.OrderedQty, request.ScrapRatePercent, mat?.UnitOfMeasure);
                details.Add(new BomDetail
                {
                    BomId = bomHeader.BomId,
                    MaterialId = d.MaterialId,
                    NetQtyPerUnit = d.NetQtyPerUnit,
                    GrossTotalDemand = grossDemand,
                    Notes = FormatSubAssemblyNote(d.SubAssemblyName, d.ComponentDimensionSpec, d.Notes)
                });
            }

            await _bomRepository.AddDetailsAsync(details);

            // Handle Custom Dynamic Routing (QT-02 / UC-37):
            // Chỉ khởi tạo RoutingTemplate từ payload BOM khi sản phẩm CHƯA có quy trình động active trong DB.
            // Nếu sản phẩm đã có quy trình động (đã được cấu hình qua PUT /api/v1/bom/routing/{productId}), tuyệt đối không ghi đè bằng state cũ từ màn BOM.
            if (request.CustomRoutingStages != null && request.CustomRoutingStages.Any())
            {
                var existingRouting = await _routingRepository.GetActiveRoutingByProductIdAsync(request.ProductId);
                if (existingRouting == null || !existingRouting.RoutingStages.Any())
                {
                    var stages = request.CustomRoutingStages.Select(s => new RoutingStage
                    {
                        StageSequence = s.StageSequence,
                        StageName = s.StageName,
                        IsHoldPoint = false
                    });
                    await _routingRepository.SaveCustomRoutingAsync(request.ProductId, stages);
                }
            }

            // Update OrderItem Status to BOM_DRAFT
            orderItem.Status = OrderItemStatusEnum.BOM_DRAFT;
            await _orderItemRepository.UpdateAsync(orderItem);

            // Ghi vết kiểm toán bất biến GBR-05 vào bảng audit_logs (đồng bộ hiển thị tại Lịch sử thay đổi đơn hàng)
            var (poNumber, spaceKey, productSku, productName) = await ResolveOrderItemAuditMetaAsync(orderItem.OrderItemId, product);
            var auditEntry = BuildBomAuditLog(
                currentUserId,
                now,
                bomHeader.BomId,
                orderItem.OrderItemId,
                poNumber,
                spaceKey,
                productSku,
                productName,
                defaultActionType: AuditActionConstants.BomCreated,
                defaultReason: $"Khởi tạo bản nháp định mức vật tư cho sản phẩm {productSku} với {details.Count} dòng vật tư (tỷ lệ hao hụt {request.ScrapRatePercent:0.##}%).",
                changeContext: request.ChangeContext,
                beforeScrapRate: null,
                afterScrapRate: request.ScrapRatePercent,
                beforeLinesCount: null,
                afterLinesCount: details.Count,
                beforeStatus: null,
                afterStatus: bomHeader.BomStatus.ToString());

            await _bomRepository.AddAuditLogAsync(auditEntry);

            await _unitOfWork.SaveChangesAsync();
            await _unitOfWork.CommitTransactionAsync();

            return (await GetBomByIdAsync(bomHeader.BomId))!;
        }
        catch
        {
            await _unitOfWork.RollbackTransactionAsync();
            throw;
        }
    }

    public async Task<BomDto> UpdateBomAsync(long bomId, UpdateBomRequestDto request, long currentUserId)
    {
        var bomHeader = await _bomRepository.GetByIdAsync(bomId);
        if (bomHeader == null)
        {
            throw new NotFoundException("Không tìm thấy bảng định mức vật tư cần cập nhật.");
        }

        var orderItem = await _orderItemRepository.GetByIdAsync(bomHeader.OrderItemId);
        if (bomHeader.BomStatus == BomStatusEnum.READY_FOR_PRODUCTION
            || orderItem?.Status is OrderItemStatusEnum.IN_PROD or OrderItemStatusEnum.DONE)
        {
            throw new DomainException(
                "Không thể chỉnh sửa định mức vật tư đã duyệt chốt khóa sản xuất hoặc của sản phẩm đang gia công tại xưởng.",
                "BOM_LOCKED");
        }

        if (bomHeader.BomStatus == BomStatusEnum.WAITING_FOR_MATERIALS
            || await _bomRepository.HasActivePurchaseRequestForOrderItemAsync(bomHeader.OrderItemId))
        {
            throw new DomainException(
                "Không thể chỉnh sửa định mức vật tư vì BOM đang ở trạng thái chờ nguyên vật liệu / chờ Chủ xưởng xét duyệt phiếu yêu cầu mua hàng (PR). Chỉ có thể sửa lại BOM sau khi Chủ xưởng từ chối phiếu PR.",
                "BOM_LOCKED_BY_ACTIVE_PR");
        }

        // Validate BR-002
        await ValidateScrapRateAsync(request.ScrapRatePercent);

        int orderedQty = orderItem?.OrderedQty ?? 1;

        await _unitOfWork.BeginTransactionAsync();
        try
        {
            var now = DateTime.UtcNow;
            var previousScrapRate = bomHeader.ScrapRatePercent;
            var previousLinesCount = bomHeader.BomDetails.Count;
            var previousBomStatus = bomHeader.BomStatus.ToString();

            bomHeader.ScrapRatePercent = request.ScrapRatePercent;
            if (bomHeader.BomStatus == BomStatusEnum.WAITING_FOR_MATERIALS)
            {
                // Khi Planner chỉnh sửa lại BOM từ trạng thái chờ nguyên liệu (ví dụ sau khi PR bị từ chối hoặc hủy giữ chỗ),
                // chuyển về DRAFT để có thể đối chiếu kho và duyệt lại.
                bomHeader.BomStatus = BomStatusEnum.DRAFT;
            }
            bomHeader.UpdatedAt = now;

            await _bomRepository.UpdateAsync(bomHeader);

            // Replace Details
            if (bomHeader.BomDetails.Any())
            {
                await _bomRepository.RemoveDetailsAsync(bomHeader.BomDetails.ToList());
            }

            var materialMap = await LoadMaterialMapAsync(request.Details.Select(d => d.MaterialId));
            ValidateDiscreteMaterialQuantities(request.Details, materialMap);
            var newDetails = new List<BomDetail>();
            foreach (var d in request.Details)
            {
                materialMap.TryGetValue(d.MaterialId, out var mat);
                var grossDemand = CalculateGrossDemand(d.NetQtyPerUnit, orderedQty, request.ScrapRatePercent, mat?.UnitOfMeasure);
                newDetails.Add(new BomDetail
                {
                    BomId = bomHeader.BomId,
                    MaterialId = d.MaterialId,
                    NetQtyPerUnit = d.NetQtyPerUnit,
                    GrossTotalDemand = grossDemand,
                    Notes = FormatSubAssemblyNote(d.SubAssemblyName, d.ComponentDimensionSpec, d.Notes)
                });
            }

            await _bomRepository.AddDetailsAsync(newDetails);

            // Handle Custom Dynamic Routing (QT-02 / UC-37):
            // Không ghi đè quy trình động đã lưu qua PUT /api/v1/bom/routing/{productId} khi người dùng lưu/duyệt lại BOM.
            if (request.CustomRoutingStages != null && request.CustomRoutingStages.Any())
            {
                var existingRouting = await _routingRepository.GetActiveRoutingByProductIdAsync(bomHeader.ProductId);
                if (existingRouting == null || !existingRouting.RoutingStages.Any())
                {
                    var stages = request.CustomRoutingStages.Select(s => new RoutingStage
                    {
                        StageSequence = s.StageSequence,
                        StageName = s.StageName,
                        IsHoldPoint = false
                    });
                    await _routingRepository.SaveCustomRoutingAsync(bomHeader.ProductId, stages);
                }
            }

            // Ghi vết kiểm toán bất biến GBR-05 vào bảng audit_logs (đồng bộ hiển thị tại Lịch sử thay đổi đơn hàng)
            var (poNumber, spaceKey, productSku, productName) = await ResolveOrderItemAuditMetaAsync(bomHeader.OrderItemId, bomHeader.Product);
            var auditEntry = BuildBomAuditLog(
                currentUserId,
                now,
                bomHeader.BomId,
                bomHeader.OrderItemId,
                poNumber,
                spaceKey,
                productSku,
                productName,
                defaultActionType: AuditActionConstants.BomUpdated,
                defaultReason: $"Cập nhật định mức vật tư cho sản phẩm {productSku} (tỷ lệ hao hụt {request.ScrapRatePercent:0.##}%, {newDetails.Count} dòng vật tư).",
                changeContext: request.ChangeContext,
                beforeScrapRate: previousScrapRate,
                afterScrapRate: request.ScrapRatePercent,
                beforeLinesCount: previousLinesCount,
                afterLinesCount: newDetails.Count,
                beforeStatus: previousBomStatus,
                afterStatus: bomHeader.BomStatus.ToString());

            await _bomRepository.AddAuditLogAsync(auditEntry);

            await _unitOfWork.SaveChangesAsync();
            await _unitOfWork.CommitTransactionAsync();

            return (await GetBomByIdAsync(bomHeader.BomId))!;
        }
        catch
        {
            await _unitOfWork.RollbackTransactionAsync();
            throw;
        }
    }

    public async Task<BomDto> ApproveBomAsync(long bomId, long currentUserId)
    {
        var bomHeader = await _bomRepository.GetByIdAsync(bomId);
        if (bomHeader == null)
        {
            throw new NotFoundException("Không tìm thấy định mức vật tư được yêu cầu.");
        }

        if (!bomHeader.BomDetails.Any())
        {
            throw new DomainException("Không thể phê duyệt định mức BOM rỗng không có dòng vật tư nào.", "BOM_EMPTY");
        }

        await ValidateScrapRateAsync(bomHeader.ScrapRatePercent);

        var orderItem = await _orderItemRepository.GetByIdAsync(bomHeader.OrderItemId);
        if (orderItem?.Status is OrderItemStatusEnum.IN_PROD or OrderItemStatusEnum.DONE)
        {
            throw new DomainException(
                "Sản phẩm này đã vào sản xuất hoặc đã hoàn thành, không thể phê duyệt lại định mức vật tư.",
                "INVALID_ORDER_ITEM_STATUS");
        }

        if (bomHeader.BomStatus == BomStatusEnum.WAITING_FOR_MATERIALS
            || await _bomRepository.HasActivePurchaseRequestForOrderItemAsync(bomHeader.OrderItemId))
        {
            throw new DomainException(
                "Không thể phê duyệt lại định mức vật tư vì BOM đang ở trạng thái chờ nguyên vật liệu / chờ Chủ xưởng xét duyệt phiếu yêu cầu mua hàng (PR). Chỉ có thể chỉnh sửa và duyệt lại sau khi Chủ xưởng từ chối phiếu PR.",
                "BOM_LOCKED_BY_ACTIVE_PR");
        }

        // Cho phép Planner duyệt lại BOM từ cả DRAFT lẫn WAITING_FOR_MATERIALS (sau khi PR bị từ chối hoặc chưa lập PR),
        // miễn là sản phẩm chưa vào sản xuất (IN_PROD/DONE) và không có PR đang mở.
        // QT-03: Kiểm tra tổng nhu cầu gộp theo từng vật tư so với tồn kho khả dụng (AvailableQty)
        var hasShortage = bomHeader.BomDetails
            .GroupBy(d => d.MaterialId)
            .Any(g =>
            {
                var totalDemandForMaterial = g.Sum(x => x.GrossTotalDemand);
                var avail = g.First().Material?.MaterialStock?.AvailableQty ?? 0m;
                return totalDemandForMaterial > avail;
            });

        await _unitOfWork.BeginTransactionAsync();
        try
        {
            var now = DateTime.UtcNow;
            var previousStatus = bomHeader.BomStatus.ToString();

            // Nếu thiếu ít nhất 1 vật tư so với tồn kho khả dụng -> chuyển WAITING_FOR_MATERIALS / WAITING_MAT để MRP & mua hàng xử lý;
            // nếu đủ 100% -> chuyển READY_FOR_PRODUCTION / READY_PROD.
            bomHeader.BomStatus = hasShortage
                ? BomStatusEnum.WAITING_FOR_MATERIALS
                : BomStatusEnum.READY_FOR_PRODUCTION;
            bomHeader.UpdatedAt = now;
            await _bomRepository.UpdateAsync(bomHeader);

            if (orderItem != null)
            {
                orderItem.Status = hasShortage
                    ? OrderItemStatusEnum.WAITING_MAT
                    : OrderItemStatusEnum.READY_PROD;
                await _orderItemRepository.UpdateAsync(orderItem);
            }

            var (poNumber, spaceKey, productSku, productName) = await ResolveOrderItemAuditMetaAsync(bomHeader.OrderItemId, bomHeader.Product);
            await _bomRepository.AddAuditLogAsync(new AuditLog
            {
                UserId = currentUserId,
                ActionType = AuditActionConstants.BomApproved,
                EntityName = "BomHeader",
                EntityId = bomHeader.BomId.ToString(),
                BeforeState = JsonSerializer.Serialize(new
                {
                    PoNumber = poNumber,
                    SpaceKey = spaceKey,
                    bomHeader.OrderItemId,
                    bomHeader.BomId,
                    ProductSku = productSku,
                    ProductName = productName,
                    BomStatus = previousStatus
                }),
                AfterState = JsonSerializer.Serialize(new
                {
                    PoNumber = poNumber,
                    SpaceKey = spaceKey,
                    bomHeader.OrderItemId,
                    bomHeader.BomId,
                    ProductSku = productSku,
                    ProductName = productName,
                    BomStatus = bomHeader.BomStatus.ToString(),
                    OrderItemStatus = orderItem?.Status.ToString(),
                    HasMaterialShortage = hasShortage
                }),
                Reason = hasShortage
                    ? $"Chốt định mức BOM sản phẩm {productSku} sang trạng thái Chưa đủ nguyên liệu (WAITING_FOR_MATERIALS) do thiếu tồn kho khả dụng."
                    : $"Chốt khóa và phê duyệt định mức BOM sản phẩm {productSku} sẵn sàng sản xuất (đủ tồn kho vật tư khả dụng).",
                CreatedAt = now
            });

            await _unitOfWork.SaveChangesAsync();
            await _unitOfWork.CommitTransactionAsync();

            var approvedDto = (await GetBomByIdAsync(bomHeader.BomId))!;
            if (_notificationHubService != null)
            {
                try
                {
                    await _notificationHubService.NotifyBomApprovedAsync(
                        bomHeader.BomId,
                        approvedDto.ProductSku,
                        hasShortage);
                }
                catch
                {
                    // Bỏ qua lỗi phụ khi phát thông báo SignalR sau khi đã commit giao dịch
                }
            }

            return approvedDto;
        }
        catch
        {
            await _unitOfWork.RollbackTransactionAsync();
            throw;
        }
    }

    /// <summary>
    /// Phân tích file Excel BOM lên lưới tạm (Staging Grid) với hỗ trợ chọn Sheet, tự khớp mã SKU, ánh xạ cột động
    /// và phát hiện vật tư lạ sẽ được lưu thêm vào Master Data (SC-11, BR-011).
    /// </summary>
    public async Task<BomStagingPreviewDto> PreviewBomExcelStagingAsync(
        Stream fileStream,
        string fileName,
        long orderItemId,
        long productId,
        BomExcelColumnMappingDto? columnMapping = null,
        string? targetProductSku = null)
    {
        // Tự động tra cứu SKU sản phẩm từ DB nếu Frontend chưa truyền targetProductSku, giúp tự khớp đúng Sheet trong file nhiều sản phẩm
        if (string.IsNullOrWhiteSpace(targetProductSku) && productId > 0)
        {
            var product = await _productRepository.GetByIdAsync(productId);
            if (product != null && !string.IsNullOrWhiteSpace(product.ProductSku))
            {
                targetProductSku = product.ProductSku;
            }
        }

        var preview = await _excelBomParser.ParseBomExcelAsync(fileStream, fileName, columnMapping, targetProductSku);

        // Resolve Material Codes against DB to validate existence and populate AvailableStock
        var codes = preview.Rows
            .Where(r => !string.IsNullOrWhiteSpace(r.MaterialCode))
            .Select(r => r.MaterialCode.Trim())
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToList();

        var materialsMap = await _materialRepository.GetByCodesAsync(codes);
        List<Material>? allCatalogMaterials = null;

        foreach (var row in preview.Rows)
        {
            Material? resolvedMaterial = null;

            if (!string.IsNullOrWhiteSpace(row.MaterialCode) && materialsMap.TryGetValue(row.MaterialCode.Trim(), out var exactMat))
            {
                resolvedMaterial = exactMat;
            }
            else if (!row.IsNewMaterial && (!string.IsNullOrWhiteSpace(row.MaterialCode) || !string.IsNullOrWhiteSpace(row.MaterialName)))
            {
                // Chỉ fallback đối chiếu thông minh cho vật tư nguyên liệu quen thuộc; KHÔNG ép vật tư lạ (Gương, Giấy Dán, Sắt...) về WOOD_OAK_01
                allCatalogMaterials ??= await _materialRepository.GetAllAsync();
                resolvedMaterial = MatchFallbackCatalogMaterial(row, allCatalogMaterials);
            }

            if (string.IsNullOrWhiteSpace(row.MaterialCode) && resolvedMaterial == null)
            {
                row.IsValid = false;
                row.Errors.Add("Mã nguyên vật liệu (MaterialCode) không được để trống.");
            }
            else if (resolvedMaterial == null)
            {
                // [Master Data Auto-Creation]: Vật tư lạ chưa có trong Master Data -> giữ hợp lệ và gắn cờ IsNewMaterial để tự động lưu thêm khi xác nhận BOM
                var inferredGroup = InferMaterialGroup(row.MaterialCode, row.MaterialGroup);
                row.IsNewMaterial = true;
                row.ResolvedMaterialId = null;
                row.IsValid = row.NetQtyPerUnit > 0;
                row.MaterialGroup = inferredGroup.ToString();
                if (string.IsNullOrWhiteSpace(row.MaterialName))
                {
                    row.MaterialName = $"Vật tư {row.MaterialCode.Trim()}";
                }
                if (string.IsNullOrWhiteSpace(row.UnitOfMeasure))
                {
                    row.UnitOfMeasure = inferredGroup == MaterialGroupEnum.LUMBER ? "M3" : "Cái";
                }
                row.AvailableStock = 0m;
            }
            else
            {
                // Luôn chuẩn hóa tên, đơn vị tính và nhóm theo Master Data trong DB để không bị đơn vị/tên hardcode từ parser đè lên
                row.IsNewMaterial = false;
                row.ResolvedMaterialId = resolvedMaterial.MaterialId;
                row.MaterialCode = resolvedMaterial.MaterialCode;
                row.MaterialName = resolvedMaterial.MaterialName;
                row.UnitOfMeasure = resolvedMaterial.UnitOfMeasure;
                row.MaterialGroup = resolvedMaterial.MaterialGroup.ToString();
                row.AvailableStock = resolvedMaterial.MaterialStock?.AvailableQty ?? 0m;
            }

            if (row.NetQtyPerUnit <= 0)
            {
                row.IsValid = false;
                row.Errors.Add("Định mức 1 sản phẩm (NetQtyPerUnit) phải lớn hơn 0.");
            }
        }

        preview.ValidRows = preview.Rows.Count(r => r.IsValid);
        preview.ErrorRows = preview.Rows.Count(r => !r.IsValid);
        preview.NewMaterialsCount = preview.Rows.Count(r => r.IsNewMaterial);

        return preview;
    }

    public async Task<BomDto> ConfirmBomStagingAsync(ConfirmBomStagingRequestDto request, long currentUserId)
    {
        var invalidRows = request.Rows.Where(r => !r.IsValid || r.Errors.Any()).ToList();
        if (invalidRows.Any())
        {
            throw new StagingValidationException(
                $"Không thể xác nhận nhập BOM. Còn {invalidRows.Count} dòng không hợp lệ trong lưới tạm. Vui lòng sửa tất cả lỗi trước khi xác nhận.");
        }

        // Convert staging rows to CreateBomRequestDto (Tự động lưu vật tư lạ vào Master Data & tránh tạo trùng nếu nhiều dòng cùng 1 mã mới)
        var detailDtos = new List<BomDetailItemDto>();
        var createdMaterialsCache = new Dictionary<string, Material>(StringComparer.OrdinalIgnoreCase);

        foreach (var row in request.Rows)
        {
            long materialId = row.ResolvedMaterialId ?? 0;
            if (materialId == 0)
            {
                var normalizedCode = row.MaterialCode.Trim().ToUpperInvariant();
                if (!createdMaterialsCache.TryGetValue(normalizedCode, out var mat))
                {
                    mat = await _materialRepository.GetByCodeAsync(normalizedCode);
                    if (mat == null)
                    {
                        // [Master Data Auto-Creation]: Tự động thêm vật tư lạ vào Master Data kèm quy cách DimensionSpec & khởi tạo tồn kho = 0
                        var group = InferMaterialGroup(normalizedCode, row.MaterialGroup);
                        mat = new Material
                        {
                            MaterialCode = normalizedCode,
                            MaterialName = string.IsNullOrWhiteSpace(row.MaterialName) ? $"Vật tư {normalizedCode}" : row.MaterialName.Trim(),
                            MaterialGroup = group,
                            UnitOfMeasure = string.IsNullOrWhiteSpace(row.UnitOfMeasure) ? "Cái" : row.UnitOfMeasure.Trim(),
                            DimensionSpec = string.IsNullOrWhiteSpace(row.DimensionSpec)
                                ? (string.IsNullOrWhiteSpace(row.ComponentDimensionSpec) ? null : row.ComponentDimensionSpec.Trim())
                                : row.DimensionSpec.Trim(),
                            SafetyStockQty = 0m,
                            Status = "ACTIVE",
                            CreatedAt = DateTime.UtcNow
                        };
                        mat.MaterialStock = new MaterialStock
                        {
                            Material = mat,
                            PhysicalQty = 0m,
                            AllocatedQty = 0m,
                            AvailableQty = 0m,
                            UpdatedAt = DateTime.UtcNow
                        };

                        await _materialRepository.AddAsync(mat);
                        await _unitOfWork.SaveChangesAsync();
                    }

                    createdMaterialsCache[normalizedCode] = mat;
                }

                materialId = mat.MaterialId;
            }

            detailDtos.Add(new BomDetailItemDto
            {
                MaterialId = materialId,
                NetQtyPerUnit = row.NetQtyPerUnit,
                SubAssemblyName = row.SubAssemblyName,
                ComponentDimensionSpec = row.ComponentDimensionSpec,
                Notes = row.Notes
            });
        }

        // Kiểm tra xem OrderItem đã có bản BOM nào chưa (BR-001)
        var existingBom = await _bomRepository.GetByOrderItemIdAsync(request.OrderItemId);
        if (existingBom != null)
        {
            // Nếu đã có BOM ở trạng thái đã duyệt/chốt sản xuất (READY_FOR_PRODUCTION), chặn không cho ghi đè từ Staging
            if (existingBom.BomStatus is not (BomStatusEnum.DRAFT or BomStatusEnum.WAITING_FOR_MATERIALS))
            {
                throw new DomainException(
                    "Không thể nhập lại định mức vật tư vì bảng định mức hiện tại đã được phê duyệt. Chỉ những định mức đang ở trạng thái bản nháp hoặc chờ vật tư mới được phép cập nhật.",
                    "BOM_ALREADY_APPROVED");
            }

            // Nếu BOM đang ở trạng thái DRAFT, cập nhật ghi đè các dòng chi tiết vật tư từ file Staging
            var updateRequest = new UpdateBomRequestDto
            {
                ScrapRatePercent = request.ScrapRatePercent,
                Details = detailDtos
            };
            return await UpdateBomAsync(existingBom.BomId, updateRequest, currentUserId);
        }

        var createRequest = new CreateBomRequestDto
        {
            OrderItemId = request.OrderItemId,
            ProductId = request.ProductId,
            ScrapRatePercent = request.ScrapRatePercent,
            Details = detailDtos
        };

        return await CreateBomAsync(createRequest, currentUserId);
    }

    /// <summary>
    /// Ghi nhận sự kiện thay đổi BOM trực tiếp vào bảng <c>audit_logs</c> (GBR-05),
    /// dùng khi người dùng áp dụng file Excel BOM hoặc thêm/sửa/xóa nguyên liệu mới ngay trên màn hình BOM trước khi hoàn tất lưu bản nháp vào CSDL.
    /// </summary>
    public async Task RecordBomChangeEventAsync(RecordBomChangeEventRequestDto request, long currentUserId)
    {
        if (request == null || request.OrderItemId <= 0 || request.ChangeContext == null)
        {
            throw new AppException(
                "Thiếu thông tin dòng sản phẩm hoặc ngữ cảnh thay đổi BOM để ghi nhận lịch sử.",
                400,
                MessageCodes.Msg13ValidationError);
        }

        var (poNumber, spaceKey, productSku, productName) = await ResolveOrderItemAuditMetaAsync(request.OrderItemId, null);
        var existingBom = request.BomId.HasValue && request.BomId.Value > 0
            ? await _bomRepository.GetByIdAsync(request.BomId.Value)
            : await _bomRepository.GetByOrderItemIdAsync(request.OrderItemId);

        var now = DateTime.UtcNow;
        var auditEntry = BuildBomAuditLog(
            currentUserId,
            now,
            existingBom?.BomId ?? request.BomId ?? 0,
            request.OrderItemId,
            poNumber,
            spaceKey,
            productSku,
            productName,
            defaultActionType: AuditActionConstants.BomUpdated,
            defaultReason: $"Cập nhật định mức BOM cho sản phẩm {productSku}.",
            changeContext: request.ChangeContext,
            beforeScrapRate: request.ChangeContext.PreviousScrapRatePercent,
            afterScrapRate: request.ChangeContext.TargetScrapRatePercent,
            beforeLinesCount: null,
            afterLinesCount: request.ChangeContext.AppliedRowsCount,
            beforeStatus: existingBom?.BomStatus.ToString(),
            afterStatus: existingBom?.BomStatus.ToString());

        await _bomRepository.AddAuditLogAsync(auditEntry);
        await _unitOfWork.SaveChangesAsync();
    }

    /// <summary>
    /// Tra cứu thông tin đơn hàng (PoNumber, SpaceKey, ProductSku, ProductName) của một <c>OrderItemId</c> để gắn vào AuditLog của BOM.
    /// </summary>
    private async Task<(string PoNumber, string SpaceKey, string ProductSku, string ProductName)> ResolveOrderItemAuditMetaAsync(
        long orderItemId,
        Product? fallbackProduct)
    {
        var graph = await _orderItemRepository.GetByIdWithFullMrpGraphAsync(orderItemId);
        var poNumber = graph?.CustomerOrder?.PoNumber ?? string.Empty;
        var spaceKey = graph?.CustomerOrder?.OrderSpace?.SpaceKey ?? string.Empty;
        var sku = graph?.Product?.ProductSku ?? fallbackProduct?.ProductSku ?? string.Empty;
        var name = graph?.Product?.ProductName ?? fallbackProduct?.ProductName ?? string.Empty;
        return (poNumber, spaceKey, sku, name);
    }

    /// <summary>
    /// Dựng bản ghi <c>AuditLog</c> chuẩn hóa (GBR-05) cho các thao tác BOM: Áp dụng Excel, Đổi mã NVL (cũ → mới),
    /// Sửa định mức, Thêm/Xóa vật tư và Lưu mã nguyên liệu mới vào Master Data.
    /// </summary>
    private static AuditLog BuildBomAuditLog(
        long currentUserId,
        DateTime now,
        long bomId,
        long orderItemId,
        string poNumber,
        string spaceKey,
        string productSku,
        string productName,
        string defaultActionType,
        string defaultReason,
        BomChangeContextDto? changeContext,
        decimal? beforeScrapRate,
        decimal? afterScrapRate,
        int? beforeLinesCount,
        int? afterLinesCount,
        string? beforeStatus,
        string? afterStatus)
    {
        var actionKey = (changeContext?.ChangeAction ?? string.Empty).Trim().ToUpperInvariant();
        var actionType = actionKey switch
        {
            "EXCEL_APPLIED" => AuditActionConstants.BomExcelApplied,
            "ITEM_ADDED" => AuditActionConstants.BomItemAdded,
            "ITEM_UPDATED" => AuditActionConstants.BomItemUpdated,
            "ITEM_REMOVED" => AuditActionConstants.BomItemRemoved,
            "MASTER_MATERIAL_SAVED" => AuditActionConstants.BomMasterMaterialSaved,
            _ => defaultActionType
        };

        var beforeDict = new Dictionary<string, object?>
        {
            ["PoNumber"] = poNumber,
            ["SpaceKey"] = spaceKey,
            ["OrderItemId"] = orderItemId,
            ["BomId"] = bomId,
            ["ProductSku"] = productSku,
            ["ProductName"] = productName
        };

        var afterDict = new Dictionary<string, object?>
        {
            ["PoNumber"] = poNumber,
            ["SpaceKey"] = spaceKey,
            ["OrderItemId"] = orderItemId,
            ["BomId"] = bomId,
            ["ProductSku"] = productSku,
            ["ProductName"] = productName
        };

        var createdMaterialsSummary = changeContext?.CreatedMasterMaterials != null && changeContext.CreatedMasterMaterials.Count > 0
            ? string.Join(", ", changeContext.CreatedMasterMaterials.Select(m =>
                string.IsNullOrWhiteSpace(m.MaterialName)
                    ? m.MaterialCode
                    : $"{m.MaterialCode} ({m.MaterialName}{(string.IsNullOrWhiteSpace(m.UnitOfMeasure) ? "" : $" - {m.UnitOfMeasure}")})"))
            : null;

        var pendingNewSummary = changeContext?.PendingNewMaterialCodes != null && changeContext.PendingNewMaterialCodes.Count > 0
            ? string.Join(", ", changeContext.PendingNewMaterialCodes.Where(c => !string.IsNullOrWhiteSpace(c)).Distinct(StringComparer.OrdinalIgnoreCase))
            : null;

        var sourceFileSummary = !string.IsNullOrWhiteSpace(changeContext?.SourceFileName)
            ? (!string.IsNullOrWhiteSpace(changeContext.SourceSheetName)
                ? $"{changeContext.SourceFileName} (Sheet: {changeContext.SourceSheetName})"
                : changeContext.SourceFileName)
            : null;

        string FormatQtyWithUom(decimal? qty, string? uom)
        {
            if (!qty.HasValue) return string.Empty;
            var qtyText = qty.Value.ToString("0.####", System.Globalization.CultureInfo.InvariantCulture);
            return string.IsNullOrWhiteSpace(uom) ? qtyText : $"{qtyText} {uom.Trim()}";
        }

        string reason = defaultReason;
        bool includeBefore = false;
        bool includeAfter = true;

        if (actionType == AuditActionConstants.BomExcelApplied)
        {
            var rowsCount = changeContext?.AppliedRowsCount ?? afterLinesCount ?? 0;
            if (!string.IsNullOrWhiteSpace(sourceFileSummary))
            {
                afterDict["SourceFile"] = sourceFileSummary;
            }
            if (rowsCount > 0)
            {
                afterDict["MaterialLinesCount"] = $"{rowsCount} dòng";
            }
            if (changeContext != null && !string.IsNullOrWhiteSpace(changeContext.SubAssemblyName))
            {
                afterDict["SubAssemblyName"] = changeContext.SubAssemblyName.Trim();
            }
            if (!string.IsNullOrWhiteSpace(createdMaterialsSummary))
            {
                afterDict["CreatedMasterMaterials"] = createdMaterialsSummary;
            }
            if (!string.IsNullOrWhiteSpace(pendingNewSummary))
            {
                afterDict["PendingNewMaterials"] = pendingNewSummary;
            }

            reason = $"Áp dụng định mức BOM từ file Excel {sourceFileSummary ?? "Excel"} ({rowsCount} dòng) cho sản phẩm {productSku}.";
            if (!string.IsNullOrWhiteSpace(createdMaterialsSummary))
            {
                reason += $" Đã lưu mã mới vào Master Data: {createdMaterialsSummary}.";
            }
            else if (!string.IsNullOrWhiteSpace(pendingNewSummary))
            {
                reason += $" Có nguyên liệu mới chưa lưu Master Data: {pendingNewSummary}.";
            }
        }
        else if (actionType == AuditActionConstants.BomItemUpdated && changeContext != null)
        {
            includeBefore = true;
            if (!string.IsNullOrWhiteSpace(changeContext.PreviousMaterialCode))
                beforeDict["MaterialCode"] = changeContext.PreviousMaterialCode.Trim().ToUpperInvariant();
            if (!string.IsNullOrWhiteSpace(changeContext.TargetMaterialCode))
                afterDict["MaterialCode"] = changeContext.TargetMaterialCode.Trim().ToUpperInvariant();

            if (!string.IsNullOrWhiteSpace(changeContext.PreviousMaterialName))
                beforeDict["MaterialName"] = changeContext.PreviousMaterialName.Trim();
            if (!string.IsNullOrWhiteSpace(changeContext.TargetMaterialName))
                afterDict["MaterialName"] = changeContext.TargetMaterialName.Trim();

            var oldQty = FormatQtyWithUom(changeContext.PreviousNetQtyPerUnit, changeContext.PreviousUnitOfMeasure);
            var newQty = FormatQtyWithUom(changeContext.TargetNetQtyPerUnit, changeContext.TargetUnitOfMeasure);
            if (!string.IsNullOrWhiteSpace(oldQty)) beforeDict["NetQtyPerUnit"] = oldQty;
            if (!string.IsNullOrWhiteSpace(newQty)) afterDict["NetQtyPerUnit"] = newQty;

            if (!string.IsNullOrWhiteSpace(changeContext.SubAssemblyName))
            {
                afterDict["SubAssemblyName"] = changeContext.SubAssemblyName.Trim();
            }
            if (!string.IsNullOrWhiteSpace(createdMaterialsSummary))
            {
                afterDict["CreatedMasterMaterials"] = createdMaterialsSummary;
            }

            var codeChanged = !string.Equals(
                changeContext.PreviousMaterialCode?.Trim(),
                changeContext.TargetMaterialCode?.Trim(),
                StringComparison.OrdinalIgnoreCase);

            if (codeChanged && !string.IsNullOrWhiteSpace(changeContext.PreviousMaterialCode) && !string.IsNullOrWhiteSpace(changeContext.TargetMaterialCode))
            {
                reason = $"Đổi mã nguyên vật liệu BOM sản phẩm {productSku}: từ {changeContext.PreviousMaterialCode.Trim().ToUpperInvariant()} sang {changeContext.TargetMaterialCode.Trim().ToUpperInvariant()}.";
            }
            else
            {
                var targetCode = changeContext.TargetMaterialCode?.Trim().ToUpperInvariant() ?? changeContext.PreviousMaterialCode?.Trim().ToUpperInvariant() ?? "vật tư";
                reason = $"Cập nhật định mức nguyên vật liệu {targetCode} trong BOM sản phẩm {productSku}.";
            }

            if (!string.IsNullOrWhiteSpace(createdMaterialsSummary))
            {
                reason += $" Đã lưu thêm mã mới vào Master Data: {createdMaterialsSummary}.";
            }
        }
        else if (actionType == AuditActionConstants.BomItemAdded && changeContext != null)
        {
            if (!string.IsNullOrWhiteSpace(changeContext.TargetMaterialCode))
                afterDict["MaterialCode"] = changeContext.TargetMaterialCode.Trim().ToUpperInvariant();
            if (!string.IsNullOrWhiteSpace(changeContext.TargetMaterialName))
                afterDict["MaterialName"] = changeContext.TargetMaterialName.Trim();
            var newQty = FormatQtyWithUom(changeContext.TargetNetQtyPerUnit, changeContext.TargetUnitOfMeasure);
            if (!string.IsNullOrWhiteSpace(newQty)) afterDict["NetQtyPerUnit"] = newQty;
            if (!string.IsNullOrWhiteSpace(createdMaterialsSummary))
                afterDict["CreatedMasterMaterials"] = createdMaterialsSummary;

            var addedCode = changeContext.TargetMaterialCode?.Trim().ToUpperInvariant() ?? "vật tư";
            reason = $"Thêm nguyên vật liệu {addedCode} ({newQty}) vào BOM sản phẩm {productSku}.";
            if (!string.IsNullOrWhiteSpace(createdMaterialsSummary))
            {
                reason += $" Đã lưu mã mới vào Master Data: {createdMaterialsSummary}.";
            }
        }
        else if (actionType == AuditActionConstants.BomItemRemoved && changeContext != null)
        {
            includeBefore = true;
            includeAfter = false;
            if (!string.IsNullOrWhiteSpace(changeContext.PreviousMaterialCode))
                beforeDict["MaterialCode"] = changeContext.PreviousMaterialCode.Trim().ToUpperInvariant();
            if (!string.IsNullOrWhiteSpace(changeContext.PreviousMaterialName))
                beforeDict["MaterialName"] = changeContext.PreviousMaterialName.Trim();
            var oldQty = FormatQtyWithUom(changeContext.PreviousNetQtyPerUnit, changeContext.PreviousUnitOfMeasure);
            if (!string.IsNullOrWhiteSpace(oldQty)) beforeDict["NetQtyPerUnit"] = oldQty;

            var removedCode = changeContext.PreviousMaterialCode?.Trim().ToUpperInvariant() ?? "vật tư";
            reason = $"Xóa nguyên vật liệu {removedCode} ({oldQty}) khỏi BOM sản phẩm {productSku}.";
        }
        else if (actionType == AuditActionConstants.BomMasterMaterialSaved && changeContext != null)
        {
            if (!string.IsNullOrWhiteSpace(changeContext.TargetMaterialCode))
                afterDict["MaterialCode"] = changeContext.TargetMaterialCode.Trim().ToUpperInvariant();
            if (!string.IsNullOrWhiteSpace(changeContext.TargetMaterialName))
                afterDict["MaterialName"] = changeContext.TargetMaterialName.Trim();
            if (!string.IsNullOrWhiteSpace(createdMaterialsSummary))
                afterDict["CreatedMasterMaterials"] = createdMaterialsSummary;

            reason = !string.IsNullOrWhiteSpace(createdMaterialsSummary)
                ? $"Lưu thêm nguyên vật liệu mới vào Master Data từ BOM sản phẩm {productSku}: {createdMaterialsSummary}."
                : $"Lưu thêm nguyên vật liệu mới vào Master Data từ BOM sản phẩm {productSku}.";
        }
        else if (actionKey == "CATALOG_INHERITED" && changeContext != null)
        {
            var rowsCount = changeContext.AppliedRowsCount ?? afterLinesCount ?? 0;
            if (!string.IsNullOrWhiteSpace(changeContext.SourceFileName))
                afterDict["SourceFile"] = $"Mẫu SKU {changeContext.SourceFileName}";
            if (rowsCount > 0)
                afterDict["MaterialLinesCount"] = $"{rowsCount} dòng";
            if (afterScrapRate.HasValue)
                afterDict["ScrapRatePercent"] = $"{afterScrapRate.Value:0.##}%";

            reason = !string.IsNullOrWhiteSpace(changeContext.SourceFileName)
                ? $"Kế thừa định mức BOM ({rowsCount} dòng) từ sản phẩm mẫu {changeContext.SourceFileName} cho sản phẩm {productSku}."
                : defaultReason;
        }
        else
        {
            if (beforeScrapRate.HasValue || beforeLinesCount.HasValue || !string.IsNullOrWhiteSpace(beforeStatus))
            {
                includeBefore = true;
                if (beforeScrapRate.HasValue) beforeDict["ScrapRatePercent"] = $"{beforeScrapRate.Value:0.##}%";
                if (beforeLinesCount.HasValue) beforeDict["MaterialLinesCount"] = $"{beforeLinesCount.Value} dòng";
                if (!string.IsNullOrWhiteSpace(beforeStatus)) beforeDict["BomStatus"] = beforeStatus;
            }
            if (afterScrapRate.HasValue) afterDict["ScrapRatePercent"] = $"{afterScrapRate.Value:0.##}%";
            if (afterLinesCount.HasValue) afterDict["MaterialLinesCount"] = $"{afterLinesCount.Value} dòng";
            if (!string.IsNullOrWhiteSpace(afterStatus)) afterDict["BomStatus"] = afterStatus;
            if (!string.IsNullOrWhiteSpace(createdMaterialsSummary))
                afterDict["CreatedMasterMaterials"] = createdMaterialsSummary;
        }

        return new AuditLog
        {
            UserId = currentUserId,
            ActionType = actionType,
            EntityName = "BomHeader",
            EntityId = bomId > 0 ? bomId.ToString() : $"ITEM-{orderItemId}",
            BeforeState = includeBefore ? JsonSerializer.Serialize(beforeDict) : null,
            AfterState = includeAfter ? JsonSerializer.Serialize(afterDict) : null,
            Reason = reason,
            CreatedAt = now
        };
    }

    /// <summary>
    /// Đối chiếu fallback an toàn theo tiền tố 2 cấp (VD: <c>WOOD_OAK_*</c> -&gt; <c>WOOD_OAK_01</c>).
    /// Không fallback mù theo tiền tố 1 cấp <c>WOOD</c> để tránh gộp nhầm Veneer/MDF vào Gỗ Sồi.
    /// </summary>
    private static Material? MatchFallbackCatalogMaterial(BomStagingRowDto row, List<Material> catalog)
    {
        if (catalog.Count == 0) return null;

        var codeUpper = (row.MaterialCode ?? string.Empty).Trim().ToUpperInvariant();
        if (!string.IsNullOrWhiteSpace(codeUpper))
        {
            // Khớp theo tiền tố 2 cấp (VD: WOOD_OAK_40 -> WOOD_OAK_01, HW_SCREW_M6 -> HW_SCREW_M4)
            var prefixParts = codeUpper.Split('_');
            if (prefixParts.Length >= 2)
            {
                var prefix2 = $"{prefixParts[0]}_{prefixParts[1]}";
                var byPrefix = catalog.FirstOrDefault(m => m.MaterialCode.StartsWith(prefix2, StringComparison.OrdinalIgnoreCase));
                if (byPrefix != null) return byPrefix;
            }
        }

        // Khớp theo tên vật tư gần đúng nếu file Excel có tên rõ ràng
        var nameLower = (row.MaterialName ?? string.Empty).Trim().ToLowerInvariant();
        if (!string.IsNullOrWhiteSpace(nameLower))
        {
            var byName = catalog.FirstOrDefault(m =>
                !string.IsNullOrWhiteSpace(m.MaterialName) &&
                (m.MaterialName.Contains(nameLower, StringComparison.OrdinalIgnoreCase) ||
                 nameLower.Contains(m.MaterialName, StringComparison.OrdinalIgnoreCase)));
            if (byName != null) return byName;
        }

        return null;
    }

    private static string? FormatSubAssemblyNote(string? subAssemblyName, string? componentDimSpec, string? notes)
    {
        if (!string.IsNullOrWhiteSpace(subAssemblyName) && !string.IsNullOrWhiteSpace(componentDimSpec))
        {
            return $"[{subAssemblyName.Trim()}] {componentDimSpec.Trim()}";
        }

        if (!string.IsNullOrWhiteSpace(subAssemblyName))
        {
            return $"[{subAssemblyName.Trim()}]";
        }

        if (!string.IsNullOrWhiteSpace(componentDimSpec))
        {
            return componentDimSpec.Trim();
        }

        // Bảo toàn thông tin kỹ thuật cụm/chi tiết nếu dữ liệu cũ gửi qua chuỗi có định dạng "[Cụm] Chi tiết: ...", bỏ phần ghi chú tự do
        if (!string.IsNullOrWhiteSpace(notes))
        {
            var trimmed = notes.Trim();
            var workshopMatch = System.Text.RegularExpressions.Regex.Match(
                trimmed,
                @"^\[([^\]]+)\]\s*Chi tiết:\s*(.+?)\s*\(((?:[^()]+|\([^()]*\))*)\)",
                System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            if (workshopMatch.Success)
            {
                return $"[{workshopMatch.Groups[1].Value.Trim()}] Chi tiết: {workshopMatch.Groups[2].Value.Trim()} ({workshopMatch.Groups[3].Value.Trim()})";
            }
        }

        return null;
    }

    private async Task ValidateScrapRateAsync(decimal scrapRate)
    {
        var minScrap = await _systemConfigRepository.GetDecimalConfigAsync(SystemConfigKeys.DefaultScrapMin, 3.00m);
        var maxScrap = await _systemConfigRepository.GetDecimalConfigAsync(SystemConfigKeys.DefaultScrapMax, 15.00m);

        // Đối chiếu chính xác với ngưỡng [DEFAULT_SCRAP_MIN .. DEFAULT_SCRAP_MAX] cấu hình trong system_configs (BR-002, UC-15)
        if (scrapRate < minScrap || scrapRate > maxScrap)
        {
            throw new InvalidScrapRateException(
                $"Tỷ lệ hao hụt {scrapRate:F2}% không hợp lệ. Tỷ lệ hao hụt gỗ tự nhiên phải nằm trong khoảng từ {minScrap:F2}% đến {maxScrap:F2}%.");
        }
    }

    /// <summary>
    /// Kiểm tra hợp lệ định mức theo Đơn vị tính (UOM): các vật tư đếm rời rạc (đinh, vít, cái, bộ, thùng, PCS...)
    /// bắt buộc nhập số nguyên dương (&gt;= 1, không được có phần thập phân); vật tư đo liên tục (gỗ m³, m², lít...) cho phép số thập phân.
    /// </summary>
    private static void ValidateDiscreteMaterialQuantities(
        IEnumerable<BomDetailItemDto> details,
        Dictionary<long, Material> materialMap)
    {
        foreach (var d in details)
        {
            if (!materialMap.TryGetValue(d.MaterialId, out var mat))
            {
                continue;
            }

            if (UomConversionHelper.IsDiscreteUnit(mat.UnitOfMeasure))
            {
                if (d.NetQtyPerUnit < 1m || d.NetQtyPerUnit != Math.Truncate(d.NetQtyPerUnit))
                {
                    throw new AppException(
                        $"Vật tư '{mat.MaterialName}' ({mat.MaterialCode}) tính theo đơn vị '{mat.UnitOfMeasure}' bắt buộc nhập định mức là số nguyên dương (1, 2, 3...), không được nhập số thập phân ({d.NetQtyPerUnit:0.####}).",
                        400,
                        MessageCodes.Msg13ValidationError);
                }
            }
        }
    }

    private async Task<Dictionary<long, Material>> LoadMaterialMapAsync(IEnumerable<long> materialIds)
    {
        var map = new Dictionary<long, Material>();
        foreach (var id in materialIds.Distinct())
        {
            var mat = await _materialRepository.GetByIdAsync(id);
            if (mat != null)
            {
                map[id] = mat;
            }
        }
        return map;
    }

    /// <summary>
    /// BR-002: Công thức tính Tổng nhu cầu vật tư có tính hao hụt tự nhiên (gỗ 3% - 15%).
    /// Công thức: GrossTotalDemand = (NetQtyPerUnit * OrderedQty) * (1 + ScrapRatePercent / 100).
    /// Với đơn vị đếm rời rạc (PCS, cái, chiếc, cặp...), kết quả được làm tròn lên số nguyên gần nhất.
    /// </summary>
    private static decimal CalculateGrossDemand(decimal netQtyPerUnit, int orderedQty, decimal scrapRatePercent, string? unitOfMeasure = null)
    {
        var total = (netQtyPerUnit * orderedQty) * (1m + (scrapRatePercent / 100m));
        return UomConversionHelper.RoundQuantityByUom(total, unitOfMeasure);
    }

    private static string NormalizeStageName(int seq, string? stageName)
    {
        var raw = (stageName ?? string.Empty).Trim();
        var cleaned = System.Text.RegularExpressions.Regex.Replace(raw, @"^\d+\s*[\.\-\):]\s*", string.Empty).Trim();
        return string.IsNullOrWhiteSpace(cleaned) ? $"{seq}. Công đoạn {seq}" : $"{seq}. {cleaned}";
    }

    private static List<RoutingStageDto> EnrichWorkstationAndQualityGate(List<RoutingStageDto> stages)
    {
        foreach (var stage in stages)
        {
            stage.StageName = NormalizeStageName(stage.StageSequence, stage.StageName);

            if (string.IsNullOrWhiteSpace(stage.WorkstationCode))
            {
                stage.WorkstationCode = InferWorkstationCode(stage.StageSequence, stage.StageName);
            }
        }

        return stages;
    }

    private static string InferWorkstationCode(int seq, string stageName)
    {
        var lower = (stageName ?? string.Empty).ToLowerInvariant();
        if (lower.Contains("pha phôi") || lower.Contains("xẻ") || lower.Contains("cắt")) return "WC-01-SAW";
        if (lower.Contains("bào") || lower.Contains("nhám")) return "WC-02-SAND";
        if (lower.Contains("lắp ráp") || lower.Contains("dựng") || lower.Contains("ép vam")) return "WC-04-ASSY";
        if (lower.Contains("khoan") || lower.Contains("phay") || lower.Contains("mộng") || lower.Contains("cnc")) return "WC-03-CNC";
        if (lower.Contains("sơn") || lower.Contains("pu") || lower.Contains("màu")) return "WC-05-PAINT";
        if (lower.Contains("đóng gói") || lower.Contains("đóng thùng") || lower.Contains("carton") || lower.Contains("kcs") || lower.Contains("tem")) return "WC-06-PACK";
        return $"WC-0{Math.Clamp(seq, 1, 9)}";
    }

    public List<StandardWorkstationDto> GetStandardWorkstations()
    {
        return new List<StandardWorkstationDto>
        {
            new()
            {
                WorkstationCode = "WC-01-SAW",
                WorkstationName = "Trạm Pha phôi & Xẻ gỗ thô (Rough Mill)",
                DefaultStageSequence = 1,
                StandardCapacityPerHour = 120,
                Description = "Máy cưa bàn trượt, máy cưa nhiều lưỡi định hình phôi gỗ xẻ thanh và ván công nghiệp MDF/Plywood."
            },
            new()
            {
                WorkstationCode = "WC-02-SAND",
                WorkstationName = "Trạm Bào 4 mặt & Chà nhám phẳng mịn (Planing & Sanding)",
                DefaultStageSequence = 3,
                StandardCapacityPerHour = 100,
                Description = "Máy bào 4 mặt cao tốc, máy chà nhám thùng tạo độ phẳng mịn bề mặt đạt độ nhám Ra <= 3.2µm."
            },
            new()
            {
                WorkstationCode = "WC-03-CNC",
                WorkstationName = "Trạm Khoan chốt & Phay mộng âm dương CNC (CNC Tenoning & Boring)",
                DefaultStageSequence = 4,
                StandardCapacityPerHour = 80,
                Description = "Gia công liên kết chốt gỗ, khoan lỗ cam chốt, phay mộng âm dương chính xác theo bản vẽ CAD."
            },
            new()
            {
                WorkstationCode = "WC-04-ASSY",
                WorkstationName = "Trạm Lắp ráp kết cấu & Vào mộng dán keo ép vam (Assembly & Clamping)",
                DefaultStageSequence = 5,
                StandardCapacityPerHour = 60,
                Description = "Lắp ráp khung bàn ghế, bơm keo dán mộng chuyên dụng và ép vam giữ lực cố định. Điểm dừng kỹ thuật (Hold Point) bắt buộc."
            },
            new()
            {
                WorkstationCode = "WC-05-PAINT",
                WorkstationName = "Trạm Phun sơn lót PU & Sơn phủ hoàn thiện (Finishing & Painting)",
                DefaultStageSequence = 6,
                StandardCapacityPerHour = 75,
                Description = "Phun sơn lót PU 2 thành phần, sấy khô và phủ bóng/mờ bảo vệ bề mặt chống trầy xước ẩm mốc."
            },
            new()
            {
                WorkstationCode = "WC-06-PACK",
                WorkstationName = "Trạm Kiểm tra SP xuất xưởng & Đóng thùng Carton (QC & Packing)",
                DefaultStageSequence = 7,
                StandardCapacityPerHour = 150,
                Description = "Kiểm tra chất lượng xuất xưởng toàn bộ sản phẩm, dán nhãn tem Kiểm tra SP, bọc xốp màng PE và đóng thùng carton 5 lớp."
            }
        };
    }

    public List<StandardQualityGateDto> GetStandardQualityGates()
    {
        return new List<StandardQualityGateDto>
        {
            new()
            {
                QualityGateCode = "QC-GATE-01",
                QualityGateName = "Cổng kiểm soát độ ẩm & Kích thước phôi (Rough Mill Gate)",
                StageSequence = 1,
                IsHoldPoint = false,
                InspectionType = "Tự kiểm tra trên chuyền",
                InspectionCriteria = "Độ ẩm gỗ tự nhiên < 12%, kích thước phôi sai lệch chiều dài/dày không quá ±1.0mm."
            },
            new()
            {
                QualityGateCode = "QC-GATE-02",
                QualityGateName = "Cổng kiểm soát độ nhẵn & Độ phẳng bề mặt (Sanding Gate)",
                StageSequence = 3,
                IsHoldPoint = false,
                InspectionType = "Tự kiểm tra trên chuyền",
                InspectionCriteria = "Bề mặt gỗ phẳng đều, không vết lẹm dao bào, độ nhám Ra <= 3.2µm."
            },
            new()
            {
                QualityGateCode = "QC-GATE-03",
                QualityGateName = "Cổng kiểm soát độ khít mộng & Tim lỗ khoan (CNC Joinery Gate)",
                StageSequence = 4,
                IsHoldPoint = false,
                InspectionType = "Tự kiểm tra trên chuyền",
                InspectionCriteria = "Mộng âm dương khít chặt (khe hở <= 0.2mm), tim lỗ cam chốt chuẩn xác theo bản vẽ CAD."
            },
            new()
            {
                QualityGateCode = "QC-GATE-04",
                QualityGateName = "Cổng Kiểm tra SP Kết cấu khung & Mộng dán keo (Assembly Gate)",
                StageSequence = 5,
                IsHoldPoint = false,
                InspectionType = "Cổng kiểm định chất lượng",
                InspectionCriteria = "Độ vuông góc chéo sai lệch <= 1.0mm, keo ghép mộng ngấu đều, kết cấu chịu lực đạt chuẩn trước khi chuyển sang sơn."
            },
            new()
            {
                QualityGateCode = "QC-GATE-05",
                QualityGateName = "Cổng kiểm soát màng sơn & Màu sắc hoàn thiện (Finish Coating Gate)",
                StageSequence = 6,
                IsHoldPoint = false,
                InspectionType = "Tự kiểm tra trên chuyền",
                InspectionCriteria = "Màng sơn phủ bóng đều màu, không da cam, không bọt khí rộp, độ bám dính đạt cấp 1."
            },
            new()
            {
                QualityGateCode = "QC-GATE-06",
                QualityGateName = "Cổng Kiểm tra SP xuất xưởng & Đóng gói hoàn thiện (Final QC Gate)",
                StageSequence = 7,
                IsHoldPoint = false,
                InspectionType = "Cổng kiểm định bắt buộc",
                InspectionCriteria = "Kiểm tra ngoại quan toàn bộ sản phẩm không trầy xước, đầy đủ tem mác barcode, phụ kiện ốc vít kèm theo và đóng thùng đạt chuẩn."
            }
        };
    }

    private static List<RoutingStageDto> GetStandardWoodworkingStages()
    {
        return new List<RoutingStageDto>
        {
            new() { StageSequence = 1, StageName = "1. Pha phôi gỗ thô", IsHoldPoint = false, WorkstationCode = "WC-01-SAW" },
            new() { StageSequence = 2, StageName = "2. Cắt/Xẻ định hình chi tiết", IsHoldPoint = false, WorkstationCode = "WC-01-SAW" },
            new() { StageSequence = 3, StageName = "3. Bào 4 mặt & Chà nhám phẳng mịn", IsHoldPoint = false, WorkstationCode = "WC-02-SAND" },
            new() { StageSequence = 4, StageName = "4. Khoan lỗ chốt & Phay mộng âm dương", IsHoldPoint = false, WorkstationCode = "WC-03-CNC" },
            new() { StageSequence = 5, StageName = "5. Lắp ráp kết cấu & Vào mộng dán keo ép vam", IsHoldPoint = false, WorkstationCode = "WC-04-ASSY" },
            new() { StageSequence = 6, StageName = "6. Phun sơn lót PU & Sơn phủ hoàn thiện", IsHoldPoint = false, WorkstationCode = "WC-05-PAINT" },
            new() { StageSequence = 7, StageName = "7. Kiểm tra SP xuất xưởng & Đóng thùng carton", IsHoldPoint = false, WorkstationCode = "WC-06-PACK" }
        };
    }

    private static MaterialGroupEnum InferMaterialGroup(string? code, string? groupStr)
    {
        if (!string.IsNullOrWhiteSpace(groupStr) && Enum.TryParse<MaterialGroupEnum>(groupStr.Trim(), true, out var parsedGroup))
        {
            return parsedGroup;
        }

        var codeUpper = (code ?? string.Empty).Trim().ToUpperInvariant();
        if (codeUpper.StartsWith("WOOD") || codeUpper.StartsWith("LUMBER") || codeUpper.Contains("OAK") || codeUpper.Contains("ASH") || codeUpper.Contains("WALNUT"))
        {
            return MaterialGroupEnum.LUMBER;
        }
        if (codeUpper.StartsWith("HW") || codeUpper.StartsWith("SCREW") || codeUpper.StartsWith("BOLT") || codeUpper.StartsWith("HINGE"))
        {
            return MaterialGroupEnum.HARDWARE;
        }
        if (codeUpper.StartsWith("PAINT") || codeUpper.StartsWith("PU") || codeUpper.StartsWith("STAIN") || codeUpper.StartsWith("VARNISH"))
        {
            return MaterialGroupEnum.FINISH_PAINT;
        }
        if (codeUpper.StartsWith("PACK") || codeUpper.StartsWith("FOAM") || codeUpper.StartsWith("BOX") || codeUpper.StartsWith("CARTON") || codeUpper.StartsWith("TAPE"))
        {
            return MaterialGroupEnum.PACKAGING;
        }

        return MaterialGroupEnum.PACKAGING;
    }
}
