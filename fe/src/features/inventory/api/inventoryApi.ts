import { apiClient } from "../../../lib/axios";
import type {
  FinishedGoodsInventoryOverviewDto,
  InventoryLedgerFilterDto,
  InventoryStockDetailDto,
  InventoryStockDto,
  InventoryStockFilterDto,
  InventoryTransactionDto,
  PagedResult,
} from "../types";

interface ApiResponse<T> {
  success: boolean;
  message?: string;
  data: T;
}

/**
 * Gắn danh sách preview Order Space giữ chỗ cho từng dòng tồn kho.
 * Lưu ý: Với server live, chỉ giữ nguyên preview nếu backend trả về, KHÔNG tự ý chèn dữ liệu mẫu hardcode.
 */
function enrichAllocationsPreview(item: InventoryStockDto): InventoryStockDto {
  if (item.activeAllocationsPreview && item.activeAllocationsPreview.length > 0) {
    return item;
  }

  return {
    ...item,
    activeAllocationsPreview: item.activeAllocationsPreview || [],
  };
}

export const inventoryApi = {
  /**
   * SC-12: Truy vấn danh sách tồn kho 3 cấp (Physical - Allocated = Available)
   * Endpoint: GET /api/v1/inventory/stocks
   */
  getStocks: async (
    filter: InventoryStockFilterDto = {},
  ): Promise<PagedResult<InventoryStockDto> & { isLiveServer: boolean }> => {
    const page = Math.max(1, filter.page || 1);
    const pageSize = Math.max(1, filter.pageSize || 10);
    const params: Record<string, string | number | boolean> = {
      page,
      pageSize,
    };
    if (filter.search?.trim()) params.search = filter.search.trim();
    if (filter.category && filter.category !== "ALL") params.category = filter.category;
    if (filter.group && filter.group !== "ALL") params.group = filter.group;
    if (filter.belowSafetyStock !== undefined) {
      params.belowSafetyStock = filter.belowSafetyStock;
    }

    const res = await apiClient.get<ApiResponse<PagedResult<InventoryStockDto>>>(
      "/inventory/stocks",
      { params },
    );

    const payload = res.data?.data;
    if (payload && Array.isArray(payload.items)) {
      return {
        ...payload,
        items: payload.items.map((st) => ({
          ...enrichAllocationsPreview(st),
          isBelowSafetyStock:
            st.isBelowSafetyStock ?? st.availableQty < st.safetyStockQty,
        })),
        isLiveServer: true,
      };
    }

    return {
      items: [],
      totalCount: 0,
      pageNumber: page,
      pageIndex: page,
      pageSize,
      totalPages: 1,
      hasPreviousPage: false,
      hasNextPage: false,
      isLiveServer: true,
    };
  },

  /**
   * SC-12 Detail: Truy vấn chi tiết tồn kho 3 cấp & các đơn hàng đang giữ chỗ của 1 vật tư
   * Endpoint: GET /api/v1/inventory/stocks/{materialId}
   */
  getStockByMaterialId: async (materialId: number): Promise<InventoryStockDetailDto> => {
    const res = await apiClient.get<ApiResponse<InventoryStockDetailDto>>(
      `/inventory/stocks/${materialId}`,
    );
    if (res.data?.data) {
      return res.data.data;
    }
    throw new Error(`Không tìm thấy thông tin tồn kho của vật tư #${materialId}.`);
  },

  /**
   * SC-13: Truy vấn Sổ kho điện tử (Electronic Stock Ledger)
   * Endpoint: GET /api/v1/inventory/ledger
   */
  getLedger: async (
    filter: InventoryLedgerFilterDto = {},
  ): Promise<PagedResult<InventoryTransactionDto> & { isLiveServer: boolean }> => {
    const page = Math.max(1, filter.page || 1);
    const pageSize = Math.max(1, filter.pageSize || 10);
    const params: Record<string, string | number> = {
      page,
      pageSize,
    };
    if (filter.materialId && filter.materialId > 0) {
      params.materialId = filter.materialId;
    }
    if (filter.txType && filter.txType !== "ALL") {
      params.txType = filter.txType;
    }
    if (filter.search?.trim()) {
      params.search = filter.search.trim();
    }
    if (filter.startDate) {
      params.startDate = filter.startDate;
    }
    if (filter.endDate) {
      params.endDate = filter.endDate;
    }

    const res = await apiClient.get<ApiResponse<PagedResult<InventoryTransactionDto>>>(
      "/inventory/ledger",
      { params },
    );

    const payload = res.data?.data;
    if (payload && Array.isArray(payload.items)) {
      return {
        ...payload,
        isLiveServer: true,
      };
    }

    return {
      items: [],
      totalCount: 0,
      pageNumber: page,
      pageIndex: page,
      pageSize,
      totalPages: 1,
      hasPreviousPage: false,
      hasNextPage: false,
      isLiveServer: true,
    };
  },

  getFinishedGoodsInventory: async (
    search?: string,
  ): Promise<FinishedGoodsInventoryOverviewDto> => {
    const res = await apiClient.get<ApiResponse<FinishedGoodsInventoryOverviewDto>>(
      "/finished-goods/inventory",
      { params: { search: search?.trim() || undefined } },
    );
    return (
      res.data?.data ?? {
        totalFinishedQty: 0,
        totalSkuCount: 0,
        totalCompletedBatchesCount: 0,
        skuSummaries: [],
        receipts: [],
      }
    );
  },
};

