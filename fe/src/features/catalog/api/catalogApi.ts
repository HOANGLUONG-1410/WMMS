import { apiClient } from "../../../lib/axios";
import type {
  VisualCatalogProductDto,
  RoutingStageDto,
  MaterialCatalogDto,
  SupplierDto,
  CreateSupplierDto,
  UpdateSupplierDto,
  SupplierFilterParams,
  PagedSupplierResult,
} from "../types";
import { DEFAULT_MASTER_MATERIALS } from "../data/defaultMaterials";

export const catalogApi = {
  /**
   * QT-02: Lấy danh mục sản phẩm trực quan (Visual Catalog) từ Backend API
   * Endpoint: GET /api/v1/bom/visual-catalog?category=...
   */
  getVisualProducts: async (category?: string): Promise<VisualCatalogProductDto[]> => {
    const params = category && category !== "ALL" ? { category } : {};
    const res = await apiClient.get<{ success: boolean; data: VisualCatalogProductDto[] }>(
      "/bom/visual-catalog",
      { params },
    );
    return res.data?.data ?? [];
  },

  /**
   * QT-02: Lấy quy trình công đoạn sản xuất mẫu (Default Routing) của sản phẩm
   * Endpoint: GET /api/v1/bom/default-routing/{productId}
   */
  getDefaultRouting: async (productId: number): Promise<RoutingStageDto[]> => {
    const res = await apiClient.get<{ success: boolean; data: RoutingStageDto[] }>(
      `/bom/default-routing/${productId}`,
    );
    return res.data?.data ?? [];
  },

  /**
   * Lấy danh mục nguyên vật liệu chuẩn xưởng (Master Raw Materials) từ GET /api/v1/materials
   * kết hợp tồn kho thực tế từ GET /api/v1/inventory/stocks (hoặc fallback mặc định).
   * Phân loại theo 4 nhóm: LUMBER, HARDWARE, FINISH_PAINT, PACKAGING
   */
  getMaterials: async (group?: string): Promise<MaterialCatalogDto[]> => {
    type RawMaterialItem = Partial<MaterialCatalogDto> & {
      physicalQty?: number;
      availableQty?: number;
    };

    const normalizeMaterialItem = (item: RawMaterialItem): MaterialCatalogDto => {
      const matchedFallback = DEFAULT_MASTER_MATERIALS.find(
        (d) =>
          d.materialCode.toUpperCase() === (item.materialCode || "").toUpperCase() ||
          d.materialId === item.materialId,
      );

      return {
        materialId: item.materialId ?? matchedFallback?.materialId ?? 0,
        materialCode: item.materialCode ?? matchedFallback?.materialCode ?? "",
        materialName: item.materialName ?? matchedFallback?.materialName ?? "",
        materialGroup: item.materialGroup ?? matchedFallback?.materialGroup ?? "LUMBER",
        materialGroupLabel: item.materialGroupLabel,
        unitOfMeasure: item.unitOfMeasure ?? matchedFallback?.unitOfMeasure ?? "PCS",
        dimensionSpec: item.dimensionSpec ?? matchedFallback?.dimensionSpec ?? null,
        fscCertified: item.fscCertified ?? matchedFallback?.fscCertified ?? false,
        safetyStockQty: Number(item.safetyStockQty ?? matchedFallback?.safetyStockQty ?? 0),
        currentStockQty: Number(
          item.currentStockQty ??
            item.physicalQty ??
            item.availableQty ??
            matchedFallback?.currentStockQty ??
            0,
        ),
        status: item.status ?? matchedFallback?.status ?? "ACTIVE",
        statusLabel: item.statusLabel,
      };
    };

    // 1. Ưu tiên lấy từ /inventory/stocks vì có sẵn cả dimensionSpec + physicalQty thực tế trong DB
    try {
      const stockParams: Record<string, string | number> = { page: 1, pageSize: 100 };
      if (group && group !== "ALL") {
        stockParams.category = group;
      }
      const stockRes = await apiClient.get<{
        success: boolean;
        data: RawMaterialItem[] | { items?: RawMaterialItem[] };
      }>("/inventory/stocks", { params: stockParams });

      const rawStockData = stockRes.data?.data;
      const stockList = Array.isArray(rawStockData) ? rawStockData : rawStockData?.items ?? [];
      if (stockList.length > 0) {
        return stockList.map(normalizeMaterialItem);
      }
    } catch (err: any) {
      // Nếu là lỗi xác thực 401, ném lỗi ra ngoài
      if (err?.status === 401) throw err;
      // Nếu role không thuộc quyền /inventory/stocks (403) hoặc 404, tiếp tục gọi /materials
    }

    // 2. Gọi /materials (Master Data SC-04) và ánh xạ đầy đủ currentStockQty & dimensionSpec
    const params: Record<string, string | number> = { page: 1, pageSize: 100, status: "ACTIVE" };
    if (group && group !== "ALL") {
      params.category = group;
    }
    const res = await apiClient.get<{
      success: boolean;
      data: RawMaterialItem[] | { items?: RawMaterialItem[] };
    }>("/materials", { params });

    const rawData = res.data?.data;
    const list = Array.isArray(rawData) ? rawData : rawData?.items ?? [];
    return list.map(normalizeMaterialItem);
  },

  /**
   * UC-19: Tạo nguyên vật liệu mới vào Master Data (POST /api/v1/materials).
   * Tự động khởi tạo dòng tồn kho 0 trong inventory_stocks ở phía Backend.
   */
  createMaterial: async (payload: {
    materialCode: string;
    materialName: string;
    materialGroup: string;
    unitOfMeasure: string;
    dimensionSpec?: string | null;
    fscCertified?: boolean;
    safetyStockQty?: number;
  }): Promise<MaterialCatalogDto> => {
    const res = await apiClient.post<{
      success: boolean;
      data: MaterialCatalogDto;
      message?: string;
    }>("/materials", {
      materialCode: payload.materialCode.trim().toUpperCase(),
      materialName: payload.materialName.trim(),
      materialGroup: payload.materialGroup,
      unitOfMeasure: payload.unitOfMeasure.trim(),
      dimensionSpec: payload.dimensionSpec?.trim() || null,
      fscCertified: payload.fscCertified ?? false,
      safetyStockQty: payload.safetyStockQty ?? 0,
    });
    return res.data.data;
  },

  /**
   * UC-26: Lấy danh sách nhà cung cấp phân trang từ Database (GET /api/v1/suppliers)
   */
  getSuppliers: async (params: SupplierFilterParams = {}): Promise<PagedSupplierResult> => {
    const query: Record<string, string | number> = {
      page: params.page || 1,
      pageSize: params.pageSize || 50,
    };
    if (params.search?.trim()) query.search = params.search.trim();
    if (params.status && params.status !== "ALL") query.status = params.status;

    const res = await apiClient.get<{
      success: boolean;
      data: PagedSupplierResult | SupplierDto[];
    }>("/suppliers", { params: query });

    const payload = res.data?.data;
    if (Array.isArray(payload)) {
      return {
        items: payload,
        totalCount: payload.length,
        pageNumber: 1,
        pageSize: payload.length || 50,
        totalPages: 1,
      };
    }

    return {
      items: Array.isArray(payload?.items) ? payload.items : [],
      totalCount: payload?.totalCount ?? 0,
      pageNumber: payload?.pageNumber ?? 1,
      pageSize: payload?.pageSize ?? 50,
      totalPages: Math.max(1, payload?.totalPages ?? 1),
    };
  },

  /**
   * UC-27: Lấy chi tiết 1 nhà cung cấp từ Database (GET /api/v1/suppliers/{id})
   */
  getSupplierById: async (supplierId: number): Promise<SupplierDto> => {
    const res = await apiClient.get<{ success: boolean; data: SupplierDto }>(
      `/suppliers/${supplierId}`,
    );
    if (!res.data?.data) {
      throw new Error(`Không tìm thấy thông tin nhà cung cấp #${supplierId}.`);
    }
    return res.data.data;
  },

  /**
   * UC-28: Tạo mới nhà cung cấp (POST /api/v1/suppliers)
   */
  createSupplier: async (
    payload: CreateSupplierDto,
  ): Promise<{ message: string; data: SupplierDto }> => {
    const res = await apiClient.post<{
      success: boolean;
      message?: string;
      data: SupplierDto;
    }>("/suppliers", payload);
    return {
      message: res.data?.message || "Đã thêm nhà cung cấp mới thành công.",
      data: res.data.data,
    };
  },

  /**
   * UC-29: Cập nhật thông tin nhà cung cấp vào Database (PUT /api/v1/suppliers/{id})
   */
  updateSupplier: async (
    supplierId: number,
    payload: UpdateSupplierDto,
  ): Promise<{ message: string; data: SupplierDto }> => {
    const res = await apiClient.put<{
      success: boolean;
      message?: string;
      data: SupplierDto;
    }>(`/suppliers/${supplierId}`, payload);
    return {
      message: res.data?.message || "Đã cập nhật thông tin nhà cung cấp thành công.",
      data: res.data.data,
    };
  },
};
