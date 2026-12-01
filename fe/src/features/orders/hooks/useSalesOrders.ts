import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { orderIntakeApi } from "../../../services/wmmsApi";

export interface SalesOrderQueryParams {
  status?: string;
  searchKeyword?: string;
  urgentOnly?: boolean;
  pageNumber?: number;
  pageSize?: number;
}

export interface SalesOrderListItemDto {
  orderId: number;
  spaceId: number;
  orderSpaceKey: string;
  spaceName: string;
  customerId: number;
  customerName: string;
  customerCountry?: string | null;
  poNumber: string;
  orderDate: string;
  etdDate: string;
  daysRemaining: number;
  isUrgentEtd: boolean;
  totalOrderedUnits: number;
  lineItemsVolumeSummary: string;
  orderStatus: string;
  orderStatusLabel?: string;
  lifecycleStatusBadge: string;
  lifecycleStatusLabel?: string;
  overallProgressPct: number;
}

export interface SalesOrderListSummaryDto {
  activeOrdersCount: number;
  inProductionCount: number;
  bomSettingCount: number;
  newlyReceivedCount: number;
  urgentEtdCount: number;
  totalUnitsOnFloor: number;
  items: SalesOrderListItemDto[];
  pageNumber: number;
  pageSize: number;
  totalCount: number;
}

export function useSalesOrders(params: SalesOrderQueryParams = {}) {
  return useQuery<SalesOrderListSummaryDto>({
    queryKey: ["sales-orders", params],
    queryFn: async () => {
      const res = await orderIntakeApi.getSalesOrders(
        params as Record<string, unknown>,
      );
      return res.data;
    },
    placeholderData: keepPreviousData,
    staleTime: 1000 * 30,
  });
}
