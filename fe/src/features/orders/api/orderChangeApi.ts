import { apiClient } from "../../../lib/axios";
import type { ApiResponseEnvelope } from "../../../lib/api/apiError";

export interface UpsertOrderSpaceItemPayload {
  productSku: string;
  productDescription: string;
  dimensionsMm: string;
  finishColor: string;
  orderedQty: number;
  fscCertifiedReq: boolean;
  reason?: string | null;
}

export interface OrderChangeFieldDiff {
  fieldName: string;
  fieldLabel: string;
  oldValue?: string | null;
  newValue?: string | null;
}

export interface OrderChangeHistoryItem {
  logId: number;
  createdAt: string;
  actionType: string;
  actionLabel: string;
  recordCategory?: "ORDER" | "BOM" | string;
  poNumber: string;
  spaceKey: string;
  orderItemId?: number | null;
  actorName: string;
  actorRole: string;
  productSku?: string | null;
  productName?: string | null;
  summary: string;
  fieldChanges: OrderChangeFieldDiff[];
  beforeStateRaw?: string | null;
  afterStateRaw?: string | null;
}

export interface PagedOrderChangeHistory {
  items: OrderChangeHistoryItem[];
  pageNumber: number;
  pageSize: number;
  totalCount: number;
  totalPages?: number;
}

export const orderChangeApi = {
  async getChangeHistory(params: {
    actionType?: string;
    searchKeyword?: string;
    fromDate?: string;
    toDate?: string;
    pageNumber?: number;
    pageSize?: number;
  }) {
    const res = await apiClient.get<ApiResponseEnvelope<PagedOrderChangeHistory>>(
      "/orders/change-history",
      {
        params: {
          actionType: params.actionType && params.actionType !== "ALL" ? params.actionType : undefined,
          searchKeyword: params.searchKeyword?.trim() || undefined,
          fromDate: params.fromDate || undefined,
          toDate: params.toDate || undefined,
          pageNumber: params.pageNumber ?? 1,
          pageSize: params.pageSize ?? 20,
        },
      },
    );
    return res.data.data;
  },

  async addItem(spaceKey: string, payload: UpsertOrderSpaceItemPayload) {
    const res = await apiClient.post<ApiResponseEnvelope<unknown>>(
      `/orders/spaces/${encodeURIComponent(spaceKey)}/items`,
      payload,
    );
    return res.data;
  },

  async updateItem(
    spaceKey: string,
    orderItemId: number,
    payload: UpsertOrderSpaceItemPayload,
  ) {
    const res = await apiClient.put<ApiResponseEnvelope<unknown>>(
      `/orders/spaces/${encodeURIComponent(spaceKey)}/items/${orderItemId}`,
      payload,
    );
    return res.data;
  },

  async deleteItem(spaceKey: string, orderItemId: number, reason?: string) {
    const res = await apiClient.delete<ApiResponseEnvelope<unknown>>(
      `/orders/spaces/${encodeURIComponent(spaceKey)}/items/${orderItemId}`,
      {
        params: { reason: reason?.trim() || undefined },
      },
    );
    return res.data;
  },
};
