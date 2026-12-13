import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { warehouseApi } from "../api/warehouseApi";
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

export function useGoodsReceiptHistory(filter: GoodsReceiptHistoryFilter) {
  return useQuery<PagedResult<GoodsReceiptHistoryItem>>({
    queryKey: ["warehouse", "goods-receipts-history", filter],
    queryFn: () => warehouseApi.getGoodsReceiptHistory(filter),
    placeholderData: keepPreviousData,
    staleTime: 1000 * 15,
  });
}

export function useWarehouseDailyHistory(filter: WarehouseHistoryFilter) {
  return useQuery<PagedResult<WarehouseDailyHistoryGroup>>({
    queryKey: ["warehouse", "daily-history", filter],
    queryFn: () => warehouseApi.getWarehouseDailyHistory(filter),
    placeholderData: keepPreviousData,
    staleTime: 1000 * 15,
  });
}

export function useOpenPurchaseOrders(search: string) {
  return useQuery<OpenPurchaseOrder[]>({
    queryKey: ["warehouse", "open-pos", search],
    queryFn: () => warehouseApi.getOpenPurchaseOrders(search),
    placeholderData: keepPreviousData,
    staleTime: 1000 * 15,
  });
}

/** Xác nhận nhập kho; sau đó tải lại PO đang mở, tồn kho, PO và phân bổ liên quan. */
export function useCommitGoodsReceipt() {
  const qc = useQueryClient();
  return useMutation<GoodsReceiptResult, Error, CommitGoodsReceiptPayload>({
    mutationFn: (payload) => warehouseApi.commitGoodsReceipt(payload),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["warehouse"] });
      qc.invalidateQueries({ queryKey: ["inventory"] });
      qc.invalidateQueries({ queryKey: ["purchase-orders"] });
      qc.invalidateQueries({ queryKey: ["order-space"] });
      qc.invalidateQueries({ queryKey: ["sales-orders"] });
    },
  });
}

export function useOrdersForIssue(search: string) {
  return useQuery<IssueOrderOption[]>({
    queryKey: ["warehouse", "issue-orders", search],
    queryFn: () => warehouseApi.getOrdersForIssue(search),
    placeholderData: keepPreviousData,
    staleTime: 1000 * 30,
  });
}

export function useOrderAllocations(orderId: number | null) {
  return useQuery<OrderAllocation[]>({
    queryKey: ["warehouse", "order-allocations", orderId],
    queryFn: () => warehouseApi.getOrderAllocations(orderId as number),
    enabled: orderId !== null,
  });
}

/** Xác nhận xuất kho cấp phát vật tư bàn giao xuống xưởng; sau đó tải lại dữ liệu phân bổ, tồn kho và tiến độ. */
export function useIssueOrderAllocations() {
  const qc = useQueryClient();
  return useMutation({
    meta: { skipGlobalErrorToast: true },
    mutationFn: ({ orderId, reason }: { orderId: number; reason?: string }) =>
      warehouseApi.issueOrderAllocations(orderId, reason),
    onSuccess: (_, variables) => {
      qc.invalidateQueries({ queryKey: ["warehouse"] });
      qc.invalidateQueries({ queryKey: ["warehouse", "order-allocations", variables.orderId] });
      qc.invalidateQueries({ queryKey: ["warehouse", "issue-orders"] });
      qc.invalidateQueries({ queryKey: ["inventory"] });
      qc.invalidateQueries({ queryKey: ["production"] });
      qc.invalidateQueries({ queryKey: ["order-space"] });
      qc.invalidateQueries({ queryKey: ["order-space-batches"] });
      qc.invalidateQueries({ queryKey: ["sales-orders"] });
    },
  });
}
