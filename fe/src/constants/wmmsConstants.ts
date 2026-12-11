/**
 * Hằng số cấu hình hệ thống WMMS Frontend (Report 3 & Report 4)
 * Bao gồm: API Endpoints, Role Codes (BR-ADM-01), System Messages (MSG-AUT/ADM/ORD),
 * và dữ liệu khởi tạo fallback để UI hoạt động mượt mà ngay cả khi xem độc lập.
 */

export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:5000/api/v1';

/**
 * 8 Vai trò chuẩn trong hệ thống WMMS (Multi-Role RBAC - BR-ADM-01)
 */
export const ROLE_CONFIG = {
  ADMIN: {
    code: 'ADMIN',
    badgeLabel: 'ADMIN',
    displayName: 'Quản trị hệ thống',
    roleTitle: 'Quản trị hệ thống',
    badgeClass: 'bg-amber-600 text-white',
    pillClass: 'bg-purple-100 text-purple-800 border-purple-200',
    operationalScope: 'Toàn quyền hệ thống, phân quyền đa vai trò (RBAC), nhật ký kiểm toán',
    defaultUser: { fullName: 'Le Van Admin', initials: 'AD', email: 'admin@nguyenkhoa.vn' }
  },
  OWNER: {
    code: 'OWNER',
    badgeLabel: 'OWNER',
    displayName: 'CHỦ XƯỞNG',
    roleTitle: 'Chủ xưởng & Trưởng kỹ thuật',
    badgeClass: 'bg-amber-600 text-white',
    pillClass: 'bg-yellow-100 text-yellow-800 border-yellow-300',
    operationalScope: 'Bóc tách BOM, duyệt mua hàng, duyệt cấp phát',
    defaultUser: { fullName: 'Nguyen Van Khoa', initials: 'NK', email: 'owner@nguyenkhoa.vn' }
  },
  SALES: {
    code: 'SALES',
    badgeLabel: 'SALES',
    displayName: 'NHÂN VIÊN KINH DOANH',
    roleTitle: 'Nhân viên kinh doanh',
    badgeClass: 'bg-blue-600 text-white',
    pillClass: 'bg-blue-100 text-blue-700 border-blue-200',
    operationalScope: 'Nhập PO Excel qua Staging, làm sạch dữ liệu, khởi tạo Order Space',
    defaultUser: { fullName: 'Tran Thi Mai', initials: 'TM', email: 'sales@nguyenkhoa.vn' }
  },
  PLANNER: {
    code: 'PLANNER',
    badgeLabel: 'PLANNER',
    displayName: 'KẾ HOẠCH VẬT TƯ',
    roleTitle: 'Nhân viên kế hoạch vật tư',
    badgeClass: 'bg-indigo-600 text-white',
    pillClass: 'bg-indigo-100 text-indigo-700 border-indigo-200',
    operationalScope: 'Đối chiếu tồn kho, theo dõi vật tư, gom PR theo ngày',
    defaultUser: { fullName: 'Pham Minh Duc', initials: 'MD', email: 'planner@nguyenkhoa.vn' }
  },
  LEADER: {
    code: 'LEADER',
    badgeLabel: 'FLOOR',
    displayName: 'QUẢN ĐỐC SẢN XUẤT',
    roleTitle: 'Quản đốc sản xuất',
    badgeClass: 'bg-orange-700 text-white',
    pillClass: 'bg-orange-100 text-orange-800 border-orange-200',
    operationalScope: 'Điều phối Lô sản xuất & Công đoạn, yêu cầu vượt chốt (Overdriver)',
    defaultUser: { fullName: 'Pham Van Tien', initials: 'PT', email: 'leader@nguyenkhoa.vn' }
  },
  QC: {
    code: 'QC',
    badgeLabel: 'QC',
    displayName: 'NHÂN VIÊN QC',
    roleTitle: 'Kiểm soát viên QC',
    badgeClass: 'bg-emerald-600 text-white',
    pillClass: 'bg-rose-100 text-rose-700 border-rose-200',
    operationalScope: 'Cổng chất lượng tại trạm, ghi nhận lỗi',
    defaultUser: { fullName: 'Hoang Thi Lan', initials: 'HL', email: 'qc@nguyenkhoa.vn' }
  },
  WAREHOUSE: {
    code: 'WAREHOUSE',
    badgeLabel: 'STOCK',
    displayName: 'THỦ KHO',
    roleTitle: 'Thủ kho',
    badgeClass: 'bg-amber-700 text-white',
    pillClass: 'bg-amber-100 text-amber-800 border-amber-200',
    operationalScope: 'Xác nhận nhập kho, xuất kho bàn giao xuống xưởng',
    defaultUser: { fullName: 'Vu Duc Thang', initials: 'VT', email: 'warehouse@nguyenkhoa.vn' }
  },
  PURCHASING: {
    code: 'PURCHASING',
    badgeLabel: 'PURCHASING',
    displayName: 'NHÂN VIÊN MUA HÀNG',
    roleTitle: 'Nhân viên mua hàng',
    badgeClass: 'bg-emerald-600 text-white',
    pillClass: 'bg-teal-100 text-teal-800 border-teal-200',
    operationalScope: 'Tìm nhà cung cấp, lập PO và theo dõi ngày giao (ETA)',
    defaultUser: { fullName: 'Do Quang Huy', initials: 'QH', email: 'purchaser@nguyenkhoa.vn' }
  }
};

/**
 * Kiểu dữ liệu Không gian Đơn hàng (Order Spaces) đồng bộ từ Backend API
 */
export interface OrderSpaceSummary {
  spaceKey: string;
  spaceLabel: string;
  customerName: string;
  poNumber: string;
  orderDate: string;
  etdDate: string;
  daysRemaining: number;
  isUrgentEtd: boolean;
  totalOrderedUnits: number;
  lineItemsVolumeSummary: string;
  lifecycleStatusBadge: string;
  lifecycleStatusLabel?: string;
  overallProgressPct: number;
}

/**
 * Danh sách Không gian Đơn hàng khởi tạo rỗng (sẽ được tải động từ Backend API /api/v1/orders)
 */
export const DEFAULT_ORDER_SPACES: OrderSpaceSummary[] = [];

/**
 * Dữ liệu mặc định cho bảng Employee User Directory (SCR-ADM-01 - Section III.3.1)
 */
export const INITIAL_USERS_DIRECTORY: Array<{
  userId: number;
  fullName: string;
  email: string;
  primaryRole: string;
  primaryRoleLabel: string;
  operationalScope: string;
  status: string;
}> = [];

/**
 * Ma trận cấu hình phân quyền theo vai trò (Role Permission Configuration Matrix MOD-ADM-02 - Section III.3.3)
 */
export const ROLE_PERMISSION_MATRIX_ROWS = [
  {
    functionalDomain: 'Bóc tách BOM',
    actionScope: 'Cấu hình quy trình & % hao hụt',
    workshopOwner: { label: 'FULL', type: 'full' },
    productionLeader: { label: 'NO', type: 'no' },
    qcStaff: { label: 'NO', type: 'no' },
    warehouse: { label: 'NO', type: 'no' }
  },
  {
    functionalDomain: 'Duyệt PR',
    actionScope: 'Duyệt PR gộp theo ngày',
    workshopOwner: { label: 'FULL', type: 'full' },
    productionLeader: { label: 'NO', type: 'no' },
    qcStaff: { label: 'NO', type: 'no' },
    warehouse: { label: 'NO', type: 'no' }
  },
  {
    functionalDomain: 'Điều phối Sản xuất',
    actionScope: 'Chuyển lô giữa các trạm',
    workshopOwner: { label: 'MONITOR', type: 'monitor' },
    productionLeader: { label: 'ĐẦY ĐỦ (KIỂM ĐỊNH TOÀN BỘ)', type: 'full' },
    qcStaff: { label: 'NO', type: 'no' },
    warehouse: { label: 'NO', type: 'no' }
  },
  {
    functionalDomain: 'Cổng chất lượng',
    actionScope: 'Ghi nhận Đạt / Làm lại / Phế phẩm',
    workshopOwner: { label: 'NO', type: 'no' },
    productionLeader: { label: 'NO', type: 'no' },
    qcStaff: { label: 'FULL', type: 'full' },
    warehouse: { label: 'NO', type: 'no' }
  },
  {
    functionalDomain: 'Vượt chốt (Overdriver)',
    actionScope: 'Cho phép bỏ qua Hold Point',
    workshopOwner: { label: 'DUYỆT ĐỘC QUYỀN', type: 'full' },
    productionLeader: { label: 'CHỈ ĐƯỢC YÊU CẦU', type: 'request' },
    qcStaff: { label: 'NO', type: 'no' },
    warehouse: { label: 'NO', type: 'no' }
  }
];

/**
 * Dữ liệu mặc định cho màn hình Immutable System Audit Logs (SCR-ADM-02 - Section III.3.4)
 */
export const INITIAL_AUDIT_LOGS: Array<{
  logId: number;
  timestamp: string;
  actorName: string;
  actorRole: string;
  actionType: string;
  targetEntity: string;
  stateDelta: string;
  reason: string;
}> = [];

export const INITIAL_STAGING_GRID_ROWS: Array<{
  rowNumber: number;
  productSku: string;
  productDescription: string;
  dimensionsMm: string;
  finishColor: string;
  orderQty: number;
  targetEtd: string;
  fscRequired: boolean;
  technicalDrawingName: string;
  isRowValid: boolean;
  cellErrors: Array<{ fieldName: string; errorMessage: string }>;
}> = [];
