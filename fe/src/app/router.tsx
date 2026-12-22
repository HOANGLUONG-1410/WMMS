import { useEffect } from "react";
import {
  createBrowserRouter,
  Link,
  Navigate,
  Outlet,
  useNavigate,
} from "react-router-dom";
import { setNavigate } from "../lib/navigation";
import { ProtectedRoute } from "./ProtectedRoute";
import { ROLES } from "../constants/roles";
import { useSession } from "../features/auth/store/SessionContext";
import WmmsAppShell, { getDefaultRouteForRole } from "../components/layout/WmmsAppShell";

// Built Pages
import LoginPage from "../features/auth/pages/LoginPage";
import ResetPasswordPage from "../features/auth/pages/ResetPasswordPage";
import UserManagementPage from "../features/users/pages/UserManagementPage";
import SystemAuditLogPage from "../features/audit-logs/pages/SystemAuditLogPage";
import SalesOrderListPage from "../features/orders/pages/SalesOrderListPage";
import StagingGridPage from "../features/staging/pages/StagingGridPage";
import OrderSpaceDetailPage from "../features/orders/pages/OrderSpaceDetailPage";
import OrderChangeHistoryPage from "../features/orders/pages/OrderChangeHistoryPage";
import CatalogPage from "../features/catalog/pages/CatalogPage";
import BomBuilderPage from "../features/bom/pages/BomBuilderPage";
import PurchaseOrderManagementPage from "../features/purchasing/pages/PurchaseOrderManagementPage";
import PurchaseRequestPage from "../features/purchasing/pages/PurchaseRequestPage";
import GoodsReceiptPage from "../features/warehouse/pages/GoodsReceiptPage";
import WarehouseHistoryPage from "../features/warehouse/pages/WarehouseHistoryPage";
import FinishedGoodsWarehousePage from "../features/warehouse/pages/FinishedGoodsWarehousePage";
import GoodsIssuePage from "../features/warehouse/pages/GoodsIssuePage";
import GoodsIssueDetailPage from "../features/warehouse/pages/GoodsIssueDetailPage";
import InventoryStockPage from "../features/inventory/pages/InventoryStockPage";
import InventoryReconciliationPage from "../features/inventory/pages/InventoryReconciliationPage";
import ProductionProcessPage from "../features/production/pages/ProductionProcessPage";
import ExecutiveDashboardPage from "../features/dashboard/pages/ExecutiveDashboardPage";
import AnalyticsReportsPage from "../features/analytics/pages/AnalyticsReportsPage";
import ReplacementApprovalPage from "../features/production/pages/ReplacementApprovalPage";
import DefectOrdersHistoryPage from "../features/production/pages/DefectOrdersHistoryPage";

function RootLayout() {
  const navigate = useNavigate();

  useEffect(() => {
    setNavigate((to: string) => navigate(to));
  }, [navigate]);

  return <Outlet />;
}

/** Điều hướng thông minh tại trang gốc "/" theo vai trò đang kích hoạt của người dùng */
function RootRedirect() {
  const { currentUser, isInitializing } = useSession();

  if (isInitializing) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex flex-col items-center justify-center">
        <div className="w-10 h-10 border-4 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
      </div>
    );
  }

  if (!currentUser) {
    return <Navigate to="/login" replace />;
  }

  return <Navigate to={getDefaultRouteForRole(currentUser.activeRole)} replace />;
}

function ForbiddenPage() {
  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-800 flex flex-col items-center justify-center p-6 text-center select-none">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-8 max-w-md w-full flex flex-col items-center">
        <div className="w-16 h-16 rounded-2xl bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-600 mb-4">
          <svg className="w-8 h-8" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636" />
          </svg>
        </div>
        <h1 className="text-xl font-extrabold tracking-tight text-slate-900 mb-2">
          Quyền truy cập bị giới hạn
        </h1>
        <p className="text-slate-600 text-sm mb-6 leading-relaxed">
          Vai trò đang kích hoạt của bạn không có quyền truy cập vào màn hình chức năng này.
        </p>
        <Link
          to="/"
          className="px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold text-sm shadow-xs transition"
        >
          Về trang chủ hoạt động
        </Link>
      </div>
    </div>
  );
}

export const router = createBrowserRouter([
  {
    element: <RootLayout />,
    children: [
      // Trang điều hướng thông minh theo vai trò
      { path: "/", element: <RootRedirect /> },

      // Public Routes
      { path: "/login", element: <LoginPage /> },
      { path: "/reset-password", element: <ResetPasswordPage /> },
      { path: "/forbidden", element: <ForbiddenPage /> },

      // Authenticated Routes with Persistent Sidebar/Header Layout
      {
        element: <ProtectedRoute />,
        children: [
          {
            element: <WmmsAppShell />,
            children: [
              // ==========================================
              // 1. Phân hệ Quản trị hệ thống & RBAC (ADMIN)
              // ==========================================
              {
                element: <ProtectedRoute allowedRoles={[ROLES.ADMIN]} />,
        children: [
          { path: "/admin/users", element: <UserManagementPage /> },
        ],
      },
      {
        element: <ProtectedRoute allowedRoles={[ROLES.ADMIN, ROLES.OWNER]} />,
        children: [
          { path: "/admin/audit-logs", element: <SystemAuditLogPage /> },
        ],
      },

      // ==========================================
      // 2. Phân hệ Đơn hàng, Khách hàng & Staging (Mọi vai trò sản xuất/kế hoạch/kinh doanh đều xem được đơn hàng & Space, trừ Purchasing & Admin)
      // ==========================================
      {
        element: (
          <ProtectedRoute
            allowedRoles={[
              ROLES.OWNER,
              ROLES.SALES,
              ROLES.PLANNER,
              ROLES.LEADER,
              ROLES.QC,
              ROLES.WAREHOUSE,
            ]}
          />
        ),
        children: [
          { path: "/orders", element: <SalesOrderListPage /> },
        ],
      },
      {
        element: <ProtectedRoute allowedRoles={[ROLES.SALES, ROLES.OWNER]} />,
        children: [
          { path: "/orders/staging", element: <StagingGridPage /> },
        ],
      },
      {
        element: <ProtectedRoute allowedRoles={[ROLES.SALES, ROLES.OWNER, ROLES.PLANNER]} />,
        children: [
          { path: "/orders/history", element: <OrderChangeHistoryPage /> },
        ],
      },
      {
        element: (
          <ProtectedRoute
            allowedRoles={[
              ROLES.OWNER,
              ROLES.SALES,
              ROLES.PLANNER,
              ROLES.LEADER,
              ROLES.QC,
              ROLES.WAREHOUSE,
            ]}
          />
        ),
        children: [
          { path: "/orders/spaces/:spaceKey", element: <OrderSpaceDetailPage /> },
        ],
      },

      // ==========================================
      // 3. Phân hệ Kỹ thuật, BOM & Định tuyến động (OWNER, PLANNER)
      // ==========================================
      {
        element: <ProtectedRoute allowedRoles={[ROLES.OWNER, ROLES.PLANNER]} />,
        children: [
          { path: "/bom", element: <BomBuilderPage /> },
        ],
      },
      {
        element: (
          <ProtectedRoute
            allowedRoles={[
              ROLES.OWNER,
              ROLES.PURCHASING,
              ROLES.WAREHOUSE,
              ROLES.PLANNER,
            ]}
          />
        ),
        children: [
          { path: "/catalog", element: <CatalogPage /> },
        ],
      },

      // ==========================================
      // 4. Phân hệ Tồn kho & Đối soát (WAREHOUSE, PURCHASING, OWNER, PLANNER)
      // ==========================================
      {
        element: (
          <ProtectedRoute
            allowedRoles={[
              ROLES.WAREHOUSE,
              ROLES.PURCHASING,
              ROLES.OWNER,
              ROLES.PLANNER,
            ]}
          />
        ),
        children: [
          { path: "/inventory/stock", element: <InventoryStockPage /> },
          { path: "/inventory/stocks", element: <InventoryStockPage /> },
          { path: "/inventory", element: <InventoryStockPage /> },
          { path: "/warehouse/stocks", element: <InventoryStockPage /> },
        ],
      },
      {
        element: (
          <ProtectedRoute
            allowedRoles={[
              ROLES.OWNER,
              ROLES.PLANNER,
              ROLES.PURCHASING,
              ROLES.WAREHOUSE,
            ]}
          />
        ),
        children: [
          {
            path: "/inventory/reconciliation",
            element: <InventoryReconciliationPage />,
          },
        ],
      },

      // ==========================================
      // 5. Phân hệ Thu mua PO & PR (PURCHASING, OWNER, WAREHOUSE, PLANNER)
      // ==========================================
      {
        element: (
          <ProtectedRoute
            allowedRoles={[
              ROLES.PURCHASING,
              ROLES.OWNER,
              ROLES.WAREHOUSE,
              ROLES.PLANNER,
            ]}
          />
        ),
        children: [
          {
            path: "/purchasing/orders",
            element: <PurchaseOrderManagementPage />,
          },
        ],
      },
      {
        element: (
          <ProtectedRoute
            allowedRoles={[
              ROLES.PURCHASING,
              ROLES.OWNER,
              ROLES.PLANNER,
            ]}
          />
        ),
        children: [
          {
            path: "/purchasing/requisitions",
            element: <PurchaseRequestPage />,
          },
        ],
      },

      // ==========================================
      // 6. Phân hệ Thủ kho (WAREHOUSE) & Kho thành phẩm (WAREHOUSE, OWNER)
      // ==========================================
      {
        element: <ProtectedRoute allowedRoles={[ROLES.WAREHOUSE, ROLES.OWNER]} />,
        children: [
          {
            path: "/warehouse/finished-goods",
            element: <FinishedGoodsWarehousePage />,
          },
        ],
      },
      {
        element: <ProtectedRoute allowedRoles={[ROLES.WAREHOUSE]} />,
        children: [
          {
            path: "/warehouse/receipts",
            element: <GoodsReceiptPage />,
          },
          {
            path: "/warehouse/history",
            element: <WarehouseHistoryPage />,
          },
          {
            path: "/warehouse/issues",
            element: <GoodsIssuePage />,
          },
          {
            path: "/warehouse/issues/:orderId",
            element: <GoodsIssueDetailPage />,
          },
        ],
      },

      // ==========================================
      // 7. Phân hệ Điều hành & Sản xuất xưởng (OWNER, LEADER, QC, WAREHOUSE)
      // ==========================================
      {
        element: (
          <ProtectedRoute allowedRoles={[ROLES.OWNER, ROLES.LEADER]} />
        ),
        children: [
          {
            path: "/dashboard",
            element: <ExecutiveDashboardPage />,
          },
          {
            path: "/analytics/reports",
            element: <AnalyticsReportsPage />,
          },
        ],
      },
      {
        element: (
          <ProtectedRoute
            allowedRoles={[
              ROLES.LEADER,
              ROLES.QC,
              ROLES.OWNER,
              ROLES.WAREHOUSE,
              ROLES.PLANNER,
            ]}
          />
        ),
        children: [
          {
            path: "/production/progress",
            element: <ProductionProcessPage />,
          },
        ],
      },
      {
        element: <ProtectedRoute allowedRoles={[ROLES.OWNER]} />,
        children: [
          {
            path: "/production/replacement-approvals",
            element: <ReplacementApprovalPage />,
          },
        ],
      },
      {
        element: (
          <ProtectedRoute
            allowedRoles={[ROLES.LEADER, ROLES.QC, ROLES.ADMIN]}
          />
        ),
        children: [
          {
            path: "/production/defect-history",
            element: <DefectOrdersHistoryPage />,
          },
        ],
      },
            ],
          },
        ],
      },

      // Fallback
      { path: "*", element: <Navigate to="/" replace /> },
    ],
  },
]);
