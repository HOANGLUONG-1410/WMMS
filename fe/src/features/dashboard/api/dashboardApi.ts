import { apiClient } from "../../../lib/axios";
import type {
  DefectAnalyticsReportDto,
  IssueReplenishLotRequestDto,
  IssuedReplenishBatchDto,
  OrderProductionProgressDto,
  OverdriveAnalyticsReportDto,
  ProductionOverviewDashboardDto,
  QualityAnalyticsFilterDto,
  ScrapVarianceReportDto,
} from "../types";

interface ApiResponse<T> {
  success: boolean;
  message?: string;
  data: T;
}

export type ExcelReportEndpoint =
  | "production-statistics-excel"
  | "quality-inspection-excel"
  | "workshop-dispatch-history-excel"
  | "comprehensive-workbook-excel";

function buildFilterParams(filter?: QualityAnalyticsFilterDto): Record<string, string | number> {
  if (!filter) return {};
  const params: Record<string, string | number> = {};
  if (filter.orderId) params.orderId = filter.orderId;
  if (filter.fromDate) params.fromDate = filter.fromDate;
  if (filter.toDate) params.toDate = filter.toDate;
  if (filter.woodType?.trim()) params.woodType = filter.woodType.trim();
  if (filter.stageSequence) params.stageSequence = filter.stageSequence;
  if (filter.topN) params.topN = filter.topN;
  return params;
}

function extractDownloadFileName(contentDisposition: string | undefined, fallback: string): string {
  if (!contentDisposition) return fallback;
  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(contentDisposition);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].replace(/["']/g, "").trim());
    } catch {
      return utf8Match[1].replace(/["']/g, "").trim();
    }
  }
  const plainMatch = /filename=([^;]+)/i.exec(contentDisposition);
  if (plainMatch?.[1]) {
    return plainMatch[1].replace(/["']/g, "").trim();
  }
  return fallback;
}

export interface ScrapMaterialReconciliationLineDto {
  materialId: number;
  materialCode: string;
  materialName: string;
  unitOfMeasure: string;
  netQtyPerUnit?: number;
  initialBaseNetQty?: number;
  initialBaseGrossQty?: number;
  initialTotalScrapAllowanceQty?: number;
  remakeNetQty?: number;
  grossRequiredQty: number;
  initialScrapAllowanceQty?: number;
  coveredByInitialScrapQty?: number;
  netAdditionalBeforeRoundingQty?: number;
  netAdditionalRequiredQty?: number;
  availableStockQty?: number;
  allocatedFromStockQty: number;
  shortageQty: number;
  formulaBreakdown?: string;
  allocationStatus: string;
}

export interface ScrapReplenishmentPreviewDataDto {
  orderItemId: number;
  poNumber?: string;
  productSku?: string;
  productName?: string;
  orderedQty?: number;
  scrapRatePercent?: number;
  previousReplenishedQty?: number;
  scrappedQty: number;
  isFullyCoveredByStock: boolean;
  isCoveredByInitialScrapAllowance?: boolean;
  totalCoveredByInitialScrap?: number;
  totalAllocatedFromStock: number;
  totalShortageQty: number;
  recommendation: string;
  materialRequirements: ScrapMaterialReconciliationLineDto[];
}

export interface ScrapReplenishmentHistoryItemDto {
  roundNumber: number;
  batchCode: string;
  scrappedQty: number;
  scrapRatePercent: number;
  approvedAt: string;
  approvalNote?: string | null;
  isFullyCoveredByStock: boolean;
  isCoveredByInitialScrapAllowance: boolean;
  totalCoveredByInitialScrap: number;
  totalAllocatedFromStock: number;
  totalShortageQty: number;
  createdPurchaseRequestId?: number | null;
  purchaseRequestCode?: string | null;
  hasSavedSnapshot: boolean;
  allocations: ScrapMaterialReconciliationLineDto[];
}

export const dashboardApi_scrapHelpers = {
  /** Gửi đơn đối chiếu cấp bù phế phẩm từ QC/Quản đốc tới Chủ xưởng duyệt */
  requestScrapReplenishment: async (payload: {
    orderItemId: number;
    scrappedQty: number;
    reason?: string;
    autoCreatePrIfShortage?: boolean;
  }): Promise<
    ApiResponse<{
      orderItemId: number;
      scrappedQty: number;
      scrapRatePercent?: number;
      isFullyCoveredByStock: boolean;
      isCoveredByInitialScrapAllowance?: boolean;
      totalCoveredByInitialScrap?: number;
      totalAllocatedFromStock: number;
      totalShortageQty: number;
      createdPurchaseRequestId?: number | null;
      purchaseRequestCode?: string | null;
      message: string;
    }>
  > => {
    const res = await apiClient.post("/mrp/scrap-replenishment-request", payload);
    return res.data;
  },
};

export const dashboardApi = {
  /** Tổng hợp bức tranh điều hành sản xuất toàn xưởng (SCR-DSH-01) */
  getOverview: async (): Promise<ProductionOverviewDashboardDto> => {
    const res = await apiClient.get<ApiResponse<ProductionOverviewDashboardDto>>(
      "/production-dashboard/overview",
    );
    return res.data.data;
  },

  /** Đối chiếu hao hụt BOM kế hoạch so với thực tế sản xuất & phế phẩm */
  getScrapVariance: async (orderId?: number): Promise<ScrapVarianceReportDto> => {
    const res = await apiClient.get<ApiResponse<ScrapVarianceReportDto>>(
      "/production-dashboard/scrap-variance",
      { params: orderId ? { orderId } : undefined },
    );
    return res.data.data;
  },

  /** Phân tích lỗi chất lượng KCS theo công đoạn, loại gỗ và mã lỗi (SCR-RPT-01) */
  getDefectAnalytics: async (
    filter?: QualityAnalyticsFilterDto,
  ): Promise<DefectAnalyticsReportDto> => {
    const res = await apiClient.get<ApiResponse<DefectAnalyticsReportDto>>(
      "/production-dashboard/defect-analytics",
      { params: buildFilterParams(filter) },
    );
    return res.data.data;
  },

  /** Thống kê tần suất phá khóa ngoại lệ Overdrive tại các Hold Point */
  getOverdriveAnalytics: async (
    filter?: QualityAnalyticsFilterDto,
  ): Promise<OverdriveAnalyticsReportDto> => {
    const res = await apiClient.get<ApiResponse<OverdriveAnalyticsReportDto>>(
      "/production-dashboard/overdrive-analytics",
      { params: buildFilterParams(filter) },
    );
    return res.data.data;
  },

  /** Tiến độ chi tiết toàn bộ đơn hàng sản xuất */
  getOrdersProgress: async (): Promise<OrderProductionProgressDto[]> => {
    const res = await apiClient.get<ApiResponse<OrderProductionProgressDto[]>>(
      "/finished-goods/orders/progress",
    );
    return res.data.data;
  },

  /** Tải tệp báo cáo Excel (.xlsx) từ backend */
  exportExcel: async (
    endpoint: ExcelReportEndpoint,
    filter?: QualityAnalyticsFilterDto,
  ): Promise<string> => {
    const response = await apiClient.get<Blob>(
      `/production-dashboard/export/${endpoint}`,
      {
        params: buildFilterParams(filter),
        responseType: "blob",
      },
    );
    const fallbackName = `${endpoint}.xlsx`;
    const fileName = extractDownloadFileName(
      response.headers["content-disposition"],
      fallbackName,
    );
    const blobUrl = window.URL.createObjectURL(new Blob([response.data]));
    const link = document.createElement("a");
    link.href = blobUrl;
    link.setAttribute("download", fileName);
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(blobUrl);
    return fileName;
  },

  /** Xem trước đối chiếu nhu cầu làm lại phế phẩm với định mức hao hụt ban đầu & tồn kho */
  getScrapReplenishmentPreview: async (
    orderItemId: number,
    scrappedQty?: number,
    priorReplenishedQty?: number,
  ): Promise<ApiResponse<ScrapReplenishmentPreviewDataDto>> => {
    const params: Record<string, number> = {};
    if (scrappedQty && scrappedQty > 0) {
      params.scrappedQty = scrappedQty;
    }
    if (priorReplenishedQty !== undefined && priorReplenishedQty >= 0) {
      params.priorReplenishedQty = priorReplenishedQty;
    }
    const res = await apiClient.get(
      `/mrp/order-items/${orderItemId}/scrap-replenishment-preview`,
      {
        params: Object.keys(params).length > 0 ? params : undefined,
      },
    );
    return res.data;
  },

  /** Gửi đơn đối chiếu cấp bù phế phẩm từ QC/Quản đốc tới Chủ xưởng duyệt */
  requestScrapReplenishment: dashboardApi_scrapHelpers.requestScrapReplenishment,

  /** Chủ xưởng phê duyệt cấp bù vật tư phế phẩm (giữ chỗ kho nếu còn hoặc tự động gom PR mua bù nếu thiếu) */
  approveScrapReplenishment: async (
    orderItemId: number,
    payload: {
      scrappedQty?: number;
      approvalNote?: string;
      autoCreatePrIfShortage?: boolean;
    },
  ): Promise<
    ApiResponse<{
      orderItemId: number;
      scrappedQty: number;
      isFullyCoveredByStock: boolean;
      isCoveredByInitialScrapAllowance?: boolean;
      totalCoveredByInitialScrap?: number;
      totalAllocatedFromStock: number;
      totalShortageQty: number;
      createdPurchaseRequestId?: number | null;
      purchaseRequestCode?: string | null;
      message: string;
    }>
  > => {
    const res = await apiClient.post(
      `/mrp/scrap-replenishment-requests/${orderItemId}/approve`,
      payload,
    );
    return res.data;
  },

  /** Lấy lịch sử các đợt phê duyệt cấp bù phế phẩm kèm bảng đối chiếu vật tư đã lưu cố định (snapshot) */
  getScrapReplenishmentHistory: async (
    orderItemId: number,
  ): Promise<ApiResponse<ScrapReplenishmentHistoryItemDto[]>> => {
    const res = await apiClient.get(
      `/mrp/scrap-replenishment-history/${orderItemId}`,
    );
    return res.data;
  },

  /** Phê duyệt phát hành Lệnh sản xuất bù phôi hủy / phế phẩm (SCR-PRD-05) */
  issueReplenishLot: async (
    payload: IssueReplenishLotRequestDto,
  ): Promise<ApiResponse<IssuedReplenishBatchDto>> => {
    const res = await apiClient.post<ApiResponse<IssuedReplenishBatchDto>>(
      "/production-orders/batches/issue-replenish-lot",
      payload,
    );
    return res.data;
  },
};
