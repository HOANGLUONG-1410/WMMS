import { apiClient } from "../../../lib/axios";
import type {
  CommitGoodsReceiptPayload,
  GoodsReceiptHistoryFilter,
  GoodsReceiptHistoryItem,
  GoodsReceiptResult,
  IssueOrderOption,
  OpenPurchaseOrder,
  OrderAllocation,
  PagedResult,
  WarehouseDailyHistoryGroup,
  WarehouseHistoryFilter,
} from "../types";

/** API nghiệp vụ kho. Không dùng dữ liệu giả: lỗi được ném ra cho bộ xử lý lỗi toàn cục. */
export const warehouseApi = {
  getOpenPurchaseOrders: async (search?: string): Promise<OpenPurchaseOrder[]> =>
    (await apiClient.get("/warehouse/purchase-orders/open", { params: { search: search || undefined } }))
      .data.data,

  commitGoodsReceipt: async (payload: CommitGoodsReceiptPayload): Promise<GoodsReceiptResult> =>
    (await apiClient.post("/warehouse/goods-receipts", payload)).data.data,

  getGoodsReceiptHistory: async (
    filter: GoodsReceiptHistoryFilter
  ): Promise<PagedResult<GoodsReceiptHistoryItem>> =>
    (
      await apiClient.get("/warehouse/goods-receipts", {
        params: {
          poId: filter.poId || undefined,
          search: filter.search || undefined,
          fromDate: filter.fromDate || undefined,
          toDate: filter.toDate || undefined,
          page: filter.page ?? 1,
          pageSize: filter.pageSize ?? 50,
        },
      })
    ).data.data,

  getWarehouseDailyHistory: async (
    filter: WarehouseHistoryFilter
  ): Promise<PagedResult<WarehouseDailyHistoryGroup>> =>
    (
      await apiClient.get("/warehouse/history", {
        params: {
          txType: filter.txType || undefined,
          search: filter.search || undefined,
          fromDate: filter.fromDate || undefined,
          toDate: filter.toDate || undefined,
          page: filter.page ?? 1,
          pageSize: filter.pageSize ?? 15,
        },
      })
    ).data.data,

  getOrdersForIssue: async (search?: string): Promise<IssueOrderOption[]> =>
    (
      await apiClient.get("/orders", {
        params: { searchKeyword: search || undefined, pageNumber: 1, pageSize: 50 },
      })
    ).data.data.items,

  getOrderAllocations: async (orderId: number): Promise<OrderAllocation[]> =>
    (await apiClient.get(`/mrp/orders/${orderId}/allocations`)).data.data,

  issueOrderAllocations: async (
    orderId: number,
    reason?: string
  ): Promise<import("../types").IssueOrderAllocationsResult> =>
    (
      await apiClient.post(`/warehouse/orders/${orderId}/issue`, {
        reason: reason || undefined,
      })
    ).data.data,
};
