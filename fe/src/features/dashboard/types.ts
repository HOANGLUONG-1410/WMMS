export interface BatchStageProgressDto {
  batchId: number;
  batchCode: string;
  batchType: string;
  batchTypeLabel: string;
  batchStatus: string;
  batchStatusLabel: string;
  initialQty: number;
  currentQty: number;
  currentStageCode: string;
  passedStepsCount: number;
  totalStepsCount: number;
  stageProgressPercent: number;
}

export interface OrderItemProgressDto {
  orderItemId: number;
  productId: number;
  productCode: string;
  productName: string;
  orderedQty: number;
  completedQty: number;
  inProgressQty: number;
  blockedQty: number;
  remainingQty: number;
  completionPercent: number;
  itemStatus: string;
  itemStatusLabel: string;
  totalBatches: number;
  doneBatches: number;
  blockedBatches: number;
  batches: BatchStageProgressDto[];
}

export interface OrderProductionProgressDto {
  orderId: number;
  poNumber: string;
  customerName: string;
  spaceId: number | null;
  orderStatus: string;
  orderStatusLabel: string;
  orderDate: string;
  etdDate: string;
  daysUntilEtd: number;
  etdRiskLevel: "ON_TRACK" | "WARNING" | "OVERDUE" | "COMPLETED" | string;
  etdRiskLevelLabel: string;
  totalOrderedUnits: number;
  totalCompletedUnits: number;
  totalInProgressUnits: number;
  overallCompletionPercent: number;
  totalOrderItems: number;
  completedOrderItems: number;
  items: OrderItemProgressDto[];
}

export interface StageWipSummaryDto {
  stageCode: string;
  activeBatchesCount: number;
  blockedBatchesCount: number;
  totalUnitsInStage: number;
}

export interface ProductionOverviewDashboardDto {
  totalActiveOrders: number;
  totalCompletedOrders: number;
  totalInProductionOrders: number;
  overdueOrdersCount: number;
  etdWarningOrdersCount: number;
  totalBatches: number;
  activeBatchesCount: number;
  doneBatchesCount: number;
  holdPointBlockedBatchesCount: number;
  reworkAndReplenishBatchesCount: number;
  overallYieldRatePercent: number;
  overallDefectRatePercent: number;
  workInProgressByStage: StageWipSummaryDto[];
  priorityOrders: OrderProductionProgressDto[];
}

export interface OrderItemScrapVarianceDto {
  orderItemId: number;
  orderId: number;
  poNumber: string;
  productCode: string;
  productName: string;
  orderedQty: number;
  totalInitialBatchQty: number;
  totalGoodCompletedQty: number;
  totalDefectQty: number;
  totalReworkQty: number;
  totalScrappedQty: number;
  totalReplenishedQty?: number;
  remainingToReplenishQty?: number;
  canIssueReplenishLot?: boolean;
  hasSubmittedReplenishRequest?: boolean;
  pendingSubmittedReplenishQty?: number;
  plannedBomScrapRatePercent: number;
  actualDefectRatePercent: number;
  actualIrrecoverableScrapRatePercent: number;
  scrapVariancePercent: number;
  isExceedingPlannedScrap: boolean;
  varianceEvaluation: string;
}

export interface ScrapVarianceReportDto {
  generatedAt: string;
  totalAnalyzedOrderItems: number;
  averagePlannedBomScrapRatePercent: number;
  averageActualDefectScrapRatePercent: number;
  overallScrapVariancePercent: number;
  exceededThresholdItemsCount: number;
  items: OrderItemScrapVarianceDto[];
}

export interface QualityAnalyticsFilterDto {
  orderId?: number;
  fromDate?: string;
  toDate?: string;
  woodType?: string;
  stageSequence?: number;
  topN?: number;
}

export interface StationDefectCodeBreakdownDto {
  defectCode: string;
  defectName: string;
  occurrencesCount: number;
  defectQty: number;
  shareInStationPercent: number;
}

export interface StationDefectAnalyticsDto {
  stageSequence: number;
  stationName: string;
  totalDefectEventsCount: number;
  totalDefectQty: number;
  reworkQty: number;
  scrapReplenishQty: number;
  shareOfTotalDefectsPercent: number;
  topDefectCode: string;
  topDefectName: string;
  rootCauseSummary: string;
  recommendedAction: string;
  defectBreakdown: StationDefectCodeBreakdownDto[];
}

export interface WoodTypeDefectAnalyticsDto {
  woodType: string;
  totalDefectEventsCount: number;
  totalDefectQty: number;
  reworkQty: number;
  scrapReplenishQty: number;
  shareOfTotalDefectsPercent: number;
  affectedProductsCount: number;
  mostCommonDefectCode: string;
  mostCommonDefectName: string;
  mostProblematicStationName: string;
}

export interface DefectCatalogSummaryDto {
  defectCode: string;
  defectName: string;
  standardStage: string;
  rootCause: string;
  recommendedAction: string;
  occurrencesCount: number;
  totalDefectQty: number;
  shareOfTotalDefectsPercent: number;
}

export interface DefectAnalyticsReportDto {
  generatedAt: string;
  totalDefectEventsCount: number;
  totalDefectUnits: number;
  totalReworkUnits: number;
  totalScrapReplenishUnits: number;
  reworkSharePercent: number;
  scrapSharePercent: number;
  topDefectStationName: string;
  topDefectStationQty: number;
  topDefectStationSharePercent: number;
  topDefectWoodType: string;
  topDefectWoodQty: number;
  summaryAssessment: string;
  defectsByStation: StationDefectAnalyticsDto[];
  defectsByWoodType: WoodTypeDefectAnalyticsDto[];
  defectsByCatalogCode: DefectCatalogSummaryDto[];
}

export interface OverdriveByApproverDto {
  approverUserId: number;
  approverUsername: string;
  approverFullName: string;
  totalApprovalsCount: number;
  distinctBatchesCount: number;
  sharePercent: number;
  lastApprovedAt: string | null;
}

export interface OverdriveByRequesterDto {
  requesterUserId: number;
  requesterUsername: string;
  requesterFullName: string;
  totalRequestsApprovedCount: number;
  distinctBatchesCount: number;
  sharePercent: number;
}

export interface OverdriveByHoldPointStageDto {
  holdPointStageSeq: number;
  stageName: string;
  overdriveCount: number;
  distinctBatchesCount: number;
  sharePercent: number;
  sampleJustifications: string[];
}

export interface OverdriveEventItemDto {
  overdriveId: number;
  batchId: number;
  batchCode: string;
  orderId: number;
  poNumber: string;
  productCode: string;
  productName: string;
  holdPointStageSeq: number;
  stageName: string;
  requestedBy: number;
  requesterName: string;
  approvedBy: number;
  approverName: string;
  justification: string;
  approvedAt: string;
}

export interface OverdriveAnalyticsReportDto {
  generatedAt: string;
  totalOverdriveApprovalsCount: number;
  totalOverdrivenBatchesCount: number;
  totalSystemBatchesCount: number;
  overdrivenBatchRatePercent: number;
  affectedOrdersCount: number;
  mostOverdrivenHoldPointSeq: number | null;
  mostOverdrivenHoldPointName: string;
  mostOverdrivenStageCount: number;
  governanceEvaluation: string;
  byApprover: OverdriveByApproverDto[];
  byRequester: OverdriveByRequesterDto[];
  byHoldPointStage: OverdriveByHoldPointStageDto[];
  recentOverdriveLogs: OverdriveEventItemDto[];
}

export interface IssueReplenishLotRequestDto {
  orderItemId: number;
  replenishQty: number;
  reason?: string;
}

export interface IssuedReplenishBatchDto {
  batchId: number;
  batchCode: string;
  batchQty: number;
  batchStatus?: string;
}
