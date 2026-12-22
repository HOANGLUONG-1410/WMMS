export interface RoutingStageDto {
  stageId: number;
  stageSequence: number;
  stageName: string;
  isHoldPoint: boolean;
  workstationCode?: string;
}

export interface BomDetailDto {
  bomDetailId: number;
  bomId?: number;
  materialId: number;
  materialCode: string;
  materialName: string;
  materialGroup: string;
  unitOfMeasure: string;
  dimensionSpec?: string | null;
  fscCertified?: boolean;
  netQtyPerUnit: number;
  grossTotalDemand: number;
  physicalStock?: number;
  allocatedStock?: number;
  availableStock?: number;
  netDemand?: number;
  isShortage?: boolean;
  subAssemblyName?: string | null;
  componentDimensionSpec?: string | null;
  notes?: string | null;
  /** Cờ nhận diện nguyên liệu mới áp dụng từ file Excel nhưng chưa lưu vào danh mục Master Data */
  isNewMaterial?: boolean;
}

export interface BomDto {
  bomId: number;
  orderItemId: number;
  productId: number;
  productSku: string;
  productName: string;
  categoryName: string;
  dimensionsCm: string;
  orderedQty: number;
  scrapRatePercent: number;
  bomStatus: number | string;
  bomStatusText: string;
  createdBy?: number;
  creatorName?: string | null;
  createdAt?: string;
  updatedAt?: string | null;
  hasMaterialShortage?: boolean;
  shortageMaterialsCount?: number;
  hasActivePurchaseRequest?: boolean;
  bomDetails: BomDetailDto[];
  routingStages: RoutingStageDto[];
}

export interface InheritedBomDto {
  hasExistingBom: boolean;
  sourceBomId?: number | null;
  scrapRatePercent: number;
  details: BomDetailDto[];
  routingStages: RoutingStageDto[];
}

export interface VisualCatalogProductDto {
  productId: number;
  productSku: string;
  productName: string;
  categoryName: string;
  dimensionsCm: string;
  woodSpecies?: string | null;
  finishColor?: string | null;
  imageUrl?: string | null;
  cadDrawingUrl?: string | null;
  hasActiveBom: boolean;
  defaultRoutingStages: RoutingStageDto[];
}

export interface CalculateDemandItemDto {
  materialId: number;
  netQtyPerUnit: number;
}

export interface CalculateDemandRequestDto {
  orderedQty: number;
  scrapRatePercent: number;
  items: CalculateDemandItemDto[];
}

export interface CalculateDemandItemResultDto {
  materialId: number;
  materialCode: string;
  materialName: string;
  materialGroup?: string;
  unitOfMeasure: string;
  netQtyPerUnit: number;
  grossTotalDemand: number;
  physicalStock?: number;
  allocatedStock?: number;
  availableStock?: number;
  netDemand?: number;
  isShortage?: boolean;
  stockCoverageStatus?: string;
}

export interface CalculateDemandResponseDto {
  orderedQty: number;
  scrapRatePercent: number;
  hasAnyShortage?: boolean;
  shortageItemsCount?: number;
  recommendedBomState?: string;
  calculatedItems: CalculateDemandItemResultDto[];
}

export interface BomDetailItemInputDto {
  materialId: number;
  netQtyPerUnit: number;
  subAssemblyName?: string | null;
  componentDimensionSpec?: string | null;
  notes?: string | null;
  /** Cờ nhận diện nguyên liệu mới áp dụng từ file Excel nhưng chưa lưu vào danh mục Master Data */
  isNewMaterial?: boolean;
}

export interface CreatedMasterMaterialInfoDto {
  materialCode: string;
  materialName: string;
  materialGroup?: string | null;
  unitOfMeasure?: string | null;
  dimensionSpec?: string | null;
}

export interface BomChangeContextDto {
  changeAction?:
    | "EXCEL_APPLIED"
    | "ITEM_ADDED"
    | "ITEM_UPDATED"
    | "ITEM_REMOVED"
    | "MASTER_MATERIAL_SAVED"
    | "SCRAP_RATE_UPDATED"
    | "CATALOG_INHERITED";
  sourceFileName?: string | null;
  sourceSheetName?: string | null;
  subAssemblyName?: string | null;
  previousMaterialCode?: string | null;
  previousMaterialName?: string | null;
  previousNetQtyPerUnit?: number | null;
  previousUnitOfMeasure?: string | null;
  targetMaterialCode?: string | null;
  targetMaterialName?: string | null;
  targetNetQtyPerUnit?: number | null;
  targetUnitOfMeasure?: string | null;
  previousScrapRatePercent?: number | null;
  targetScrapRatePercent?: number | null;
  appliedRowsCount?: number | null;
  createdMasterMaterials?: CreatedMasterMaterialInfoDto[];
  pendingNewMaterialCodes?: string[];
}

export interface RecordBomChangeEventRequestDto {
  orderItemId: number;
  bomId?: number | null;
  changeContext: BomChangeContextDto;
}

export interface CreateBomRequestDto {
  orderItemId: number;
  productId: number;
  scrapRatePercent: number;
  details: BomDetailItemInputDto[];
  customRoutingStages?: RoutingStageDto[];
  changeContext?: BomChangeContextDto;
}

export interface UpdateBomRequestDto {
  scrapRatePercent: number;
  details: BomDetailItemInputDto[];
  customRoutingStages?: RoutingStageDto[];
  changeContext?: BomChangeContextDto;
}

export interface BomStagingRowDto {
  rowIndex: number;
  rowNumber?: number;
  materialCode: string;
  materialName: string;
  materialGroup: string;
  unitOfMeasure: string;
  netQtyPerUnit: number;
  subAssemblyName?: string | null;
  componentPartName?: string | null;
  componentDimensionSpec?: string | null;
  dimensionSpec?: string | null;
  rawPiecesPerUnit?: number | null;
  availableStock?: number;
  notes?: string | null;
  resolvedMaterialId?: number | null;
  isNewMaterial?: boolean;
  isValid: boolean;
  errors: string[];
}

export interface ExcelDetectedColumnDto {
  colIndex: number;
  columnLetter: string;
  headerText: string;
  sampleValue: string;
}

export interface BomExcelColumnMappingDto {
  sheetName?: string | null;
  parseMode?: "AUTO" | "STANDARD" | "WORKSHOP_DIMENSIONS" | string | null;
  headerRowIndex?: number | null;
  dimensionUnit?: "cm" | "mm" | string | null;
  colMaterialCode?: number | null;
  colMaterialName?: number | null;
  colMaterialGroup?: number | null;
  colUnitOfMeasure?: number | null;
  colNetQtyPerUnit?: number | null;
  colNotes?: number | null;
  colStt?: number | null;
  colPartName?: number | null;
  colLength?: number | null;
  colWidth?: number | null;
  colThickness?: number | null;
  colPiecesPerUnit?: number | null;
}

export interface BomStagingPreviewDto {
  fileName: string;
  sheetName: string;
  availableSheets?: string[];
  detectedParseMode?: "STANDARD" | "WORKSHOP_DIMENSIONS" | string;
  detectedHeaderRowIndex?: number;
  detectedColumns?: ExcelDetectedColumnDto[];
  appliedMapping?: BomExcelColumnMappingDto;
  rawPreviewRows?: string[][];
  detectedProductSku?: string | null;
  detectedProductDimensions?: string | null;
  totalRows: number;
  validRows: number;
  errorRows: number;
  newMaterialsCount?: number;
  hasErrors: boolean;
  rows: BomStagingRowDto[];
}

export interface OrderSpaceLineItemForBom {
  orderItemId: number;
  productId: number;
  productSku: string;
  productName: string;
  dimensionsSpec?: string | null;
  woodSpecies?: string | null;
  finishSpec?: string | null;
  orderedQty: number;
  fscCertifiedReq: boolean;
  productImageUrl?: string | null;
  attachedCadFileName?: string | null;
  attachedCadUrl?: string | null;
  bomId?: number | null;
  scrapRatePct?: number | null;
  itemStatus: string;
  bomLifecycleBadge: string;
  producibleNowQty?: number;
  hasFullGrossMaterials?: boolean;
  isMaterialIssuedToShop?: boolean;
}
