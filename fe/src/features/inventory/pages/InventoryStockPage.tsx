import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useSession } from "../../auth/store/SessionContext";
import { ROLES } from "../../../constants/roles";
import StockBalanceTable from "../components/StockBalanceTable";
import StockDetailModal from "../components/StockDetailModal";
import StockLedgerTable from "../components/StockLedgerTable";
import {
  useFinishedGoodsInventory,
  useInventoryLedger,
  useInventoryStocks,
} from "../hooks/useInventory";
import type {
  InventoryLedgerFilterDto,
  InventoryStockDto,
  InventoryStockFilterDto,
} from "../types";

export default function InventoryStockPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { currentUser } = useSession();
  // Chỉ Thủ kho thực hiện thao tác nhập/xuất kho (khớp SRS 4.4 Permission Matrix)
  const canOperateWarehouse = currentUser?.activeRole === ROLES.WAREHOUSE;

  const initialTabParam = searchParams.get("tab");
  // Tab điều hướng chính: "balance" | "ledger" | "finished"
  const [activeTab, setActiveTab] = useState<"balance" | "ledger" | "finished">(
    initialTabParam === "finished"
      ? "finished"
      : initialTabParam === "ledger"
        ? "ledger"
        : "balance",
  );
  const [finishedSearchInput, setFinishedSearchInput] = useState("");
  const [finishedSearch, setFinishedSearch] = useState("");

  // Bộ lọc Tab 1: GET /api/v1/inventory/stocks (mặc định 10 dòng/trang giống UserManagementPage)
  const [stockFilter, setStockFilter] = useState<InventoryStockFilterDto>({
    page: 1,
    pageSize: 10,
  });

  // Bộ lọc Tab 2: GET /api/v1/inventory/ledger (mặc định 10 dòng/trang giống UserManagementPage)
  const [ledgerFilter, setLedgerFilter] = useState<InventoryLedgerFilterDto>({
    page: 1,
    pageSize: 10,
  });

  // Modal chi tiết giữ chỗ & sổ kho của 1 vật tư (khi bấm nút Ledger trên dòng)
  const [inspectingStock, setInspectingStock] = useState<InventoryStockDto | null>(null);

  // Gọi API GET /api/v1/inventory/stocks & GET /api/v1/inventory/ledger
  const {
    data: stocksResult,
    isLoading: isLoadingStocks,
    isFetching: isFetchingStocks,
    refetch: refetchStocks,
  } = useInventoryStocks(stockFilter);

  // Lấy danh mục tổng từ Backend (pageSize=100) để hiển thị chính xác 3 thẻ KPI tổng & dropdown lọc vật tư dù đang ở trang 1/2
  const { data: allStocksResult, refetch: refetchAllStocks } = useInventoryStocks({
    page: 1,
    pageSize: 100,
  });

  const {
    data: ledgerResult,
    isLoading: isLoadingLedger,
    isFetching: isFetchingLedger,
    refetch: refetchLedger,
  } = useInventoryLedger(ledgerFilter);

  const {
    data: finishedGoodsData,
    isLoading: isLoadingFinished,
    refetch: refetchFinishedGoods,
  } = useFinishedGoodsInventory(finishedSearch);

  const stocks = stocksResult?.items || [];
  const totalStocksCount = stocksResult?.totalCount ?? stocks.length;
  const totalStockPages = stocksResult?.totalPages;

  const ledgerTransactions = ledgerResult?.items || [];
  const totalLedgerCount = ledgerResult?.totalCount ?? ledgerTransactions.length;
  const totalLedgerPages = ledgerResult?.totalPages;

  // Tính toán các chỉ số KPI trên thẻ Header dựa trên dữ liệu thực tế từ Backend (không dùng fallback dữ liệu giả)
  const referenceAllStocks = allStocksResult?.items ?? [];

  const totalSkuCount = allStocksResult?.totalCount ?? referenceAllStocks.length;
  const allocatedItemsCount = referenceAllStocks.filter((s) => s.allocatedQty > 0).length;
  const belowSafetyCount = referenceAllStocks.filter(
    (s) => s.isBelowSafetyStock || s.availableQty < s.safetyStockQty || s.availableQty <= 0,
  ).length;

  // Chuyển từ Modal chi tiết vật tư sang Tab 2 (Sổ kho điện tử) lọc sẵn theo vật tư đó
  const handleJumpToFullLedger = (materialId: number) => {
    setLedgerFilter({
      materialId,
      page: 1,
      pageSize: ledgerFilter.pageSize || 10,
    });
    setActiveTab("ledger");
  };

  // Xuất dữ liệu ra CSV phục vụ báo cáo / Demo
  const handleExportCsv = () => {
    if (activeTab === "balance") {
      const headers = [
        "MaterialCode",
        "MaterialName",
        "MaterialGroup",
        "UoM",
        "PhysicalQty",
        "AllocatedQty",
        "AvailableQty",
        "SafetyStockQty",
      ];
      const rowsCsv = stocks.map((s) =>
        [
          s.materialCode,
          `"${s.materialName.replace(/"/g, '""')}"`,
          s.materialGroup,
          s.unitOfMeasure,
          s.physicalQty,
          s.allocatedQty,
          s.availableQty,
          s.safetyStockQty,
        ].join(","),
      );
      const csvContent = "\uFEFF" + [headers.join(","), ...rowsCsv].join("\n");
      const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `WMMS_3Tier_Inventory_Balance_${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } else {
      const headers = [
        "TransactionId",
        "CreatedAt",
        "TxType",
        "ReferenceCode",
        "MaterialCode",
        "MaterialName",
        "Quantity",
        "UoM",
      ];
      const rowsCsv = ledgerTransactions.map((tx) =>
        [
          tx.transactionId,
          tx.createdAt,
          tx.txType,
          tx.referenceCode || "",
          tx.materialCode,
          `"${tx.materialName.replace(/"/g, '""')}"`,
          tx.quantity,
          tx.unitOfMeasure,
        ].join(","),
      );
      const csvContent = "\uFEFF" + [headers.join(","), ...rowsCsv].join("\n");
      const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `WMMS_Stock_Ledger_${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    }
  };

  return (
    <>
      <div className="max-w-[1400px] mx-auto space-y-6">
        {/* Page Title & Action Buttons */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h1 className="text-xl md:text-2xl font-extrabold text-slate-900 tracking-tight">
              Kho vật tư
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                refetchStocks();
                refetchAllStocks();
                refetchLedger();
                refetchFinishedGoods();
              }}
              className="px-3.5 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 rounded-lg text-sm font-semibold transition shadow-2xs"
            >
              Làm mới dữ liệu
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              className="px-3.5 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 rounded-lg text-sm font-semibold transition shadow-2xs inline-flex items-center gap-1.5"
            >
              <svg className="w-4 h-4 text-slate-500" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
              Xuất CSV
            </button>

            {canOperateWarehouse && (
              <>
                <button
                  type="button"
                  onClick={() => navigate("/warehouse/receipts")}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg shadow-xs transition inline-flex items-center gap-2"
                >
                  <svg className="w-4 h-4 stroke-[2.5]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <line x1="12" y1="5" x2="12" y2="19" />
                    <line x1="5" y1="12" x2="19" y2="12" />
                  </svg>
                  <span>Nhập kho (Xác nhận)</span>
                </button>

                <button
                  type="button"
                  onClick={() => navigate("/warehouse/issues")}
                  className="px-4 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-sm font-semibold rounded-lg shadow-2xs transition"
                >
                  Xuất kho xuống xưởng
                </button>
              </>
            )}
          </div>
        </div>

        {/* 3 KPI Summary Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {/* Card 1: TOTAL PHYSICAL STOCK ITEMS */}
          <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
            <div className="flex items-center justify-between">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                TỔNG SỐ MÃ VẬT TƯ
              </div>
              <span className="p-2 rounded-lg bg-blue-50 text-blue-600">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
                </svg>
              </span>
            </div>
            <div className="text-2xl font-extrabold text-slate-900 mt-2">
              {totalSkuCount}
            </div>
            <div className="text-xs text-slate-500 mt-1">
              Hàng thực tế trên kệ kho
            </div>
          </div>

          {/* Card 2: TOTAL ALLOCATED STOCK */}
          <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
            <div className="flex items-center justify-between">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                SỐ MÃ VẬT TƯ ĐÃ PHÂN BỔ
              </div>
              <span className="p-2 rounded-lg bg-amber-50 text-amber-600">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                  <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                </svg>
              </span>
            </div>
            <div className="text-2xl font-extrabold text-amber-600 mt-2">
              {allocatedItemsCount} mã đang giữ chỗ
            </div>
            <div className="text-xs text-slate-500 mt-1">
              Giữ chỗ cho các đơn đang thực hiện
            </div>
          </div>

          {/* Card 3: BELOW SAFETY BUFFER */}
          <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs">
            <div className="flex items-center justify-between">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                DƯỚI MỨC AN TOÀN
              </div>
              <span className="p-2 rounded-lg bg-rose-50 text-rose-600">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                  <line x1="12" y1="9" x2="12" y2="13" />
                  <line x1="12" y1="17" x2="12.01" y2="17" />
                </svg>
              </span>
            </div>
            <div className="text-2xl font-extrabold text-rose-600 mt-2">
              {belowSafetyCount} mã vật tư
            </div>
          </div>
        </div>

        {/* Thanh chuyển đổi 2 Tabs chính */}
        <div className="flex border-b border-slate-200 gap-2 bg-white px-5 pt-2 rounded-xl border shadow-xs">
          <button
            type="button"
            onClick={() => setActiveTab("balance")}
            className={`px-4 py-3 text-sm font-bold border-b-2 -mb-px transition flex items-center gap-2 ${
              activeTab === "balance"
                ? "border-blue-600 text-blue-700 bg-blue-50/40 rounded-t-lg"
                : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            <span>Bảng cân đối tồn kho 3 cấp ({totalStocksCount})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("ledger")}
            className={`px-4 py-3 text-sm font-bold border-b-2 -mb-px transition flex items-center gap-2 ${
              activeTab === "ledger"
                ? "border-blue-600 text-blue-700 bg-blue-50/40 rounded-t-lg"
                : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            <span>Sổ kho điện tử ({totalLedgerCount})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("finished")}
            className={`px-4 py-3 text-sm font-bold border-b-2 -mb-px transition flex items-center gap-2 ${
              activeTab === "finished"
                ? "border-emerald-600 text-emerald-700 bg-emerald-50/50 rounded-t-lg"
                : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            <span>Kho thành phẩm ({finishedGoodsData?.totalFinishedQty ?? 0} SP)</span>
          </button>
        </div>

        {/* Nội dung Tab đang chọn */}
        {activeTab === "balance" ? (
          <StockBalanceTable
            stocks={stocks}
            totalCount={totalStocksCount}
            totalPages={totalStockPages}
            isLoading={isLoadingStocks}
            isFetching={isFetchingStocks}
            filter={stockFilter}
            onChangeFilter={setStockFilter}
            onInspectStockLedger={(item) => setInspectingStock(item)}
          />
        ) : activeTab === "ledger" ? (
          <StockLedgerTable
            transactions={ledgerTransactions}
            allMaterials={referenceAllStocks}
            totalCount={totalLedgerCount}
            totalPages={totalLedgerPages}
            isLoading={isLoadingLedger}
            isFetching={isFetchingLedger}
            filter={ledgerFilter}
            onChangeFilter={setLedgerFilter}
            onResetFilter={() =>
              setLedgerFilter({
                page: 1,
                pageSize: ledgerFilter.pageSize || 10,
              })
            }
          />
        ) : (
          <div className="space-y-6">
            <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-xs flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-6">
                <div>
                  <div className="text-xs font-bold uppercase tracking-wider text-slate-500">Tổng thành phẩm nhập kho</div>
                  <div className="text-2xl font-extrabold text-emerald-700 mt-1">
                    {(finishedGoodsData?.totalFinishedQty ?? 0).toLocaleString("vi-VN")} SP
                  </div>
                </div>
                <div>
                  <div className="text-xs font-bold uppercase tracking-wider text-slate-500">Số mã sản phẩm (SKU)</div>
                  <div className="text-2xl font-extrabold text-slate-900 mt-1">
                    {finishedGoodsData?.totalSkuCount ?? 0}
                  </div>
                </div>
                <div>
                  <div className="text-xs font-bold uppercase tracking-wider text-slate-500">Số lô đã nhập kho</div>
                  <div className="text-2xl font-extrabold text-slate-900 mt-1">
                    {finishedGoodsData?.totalCompletedBatchesCount ?? 0}
                  </div>
                </div>
              </div>

              <div className="flex gap-2 w-full sm:w-auto">
                <input
                  type="text"
                  value={finishedSearchInput}
                  onChange={(e) => setFinishedSearchInput(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && setFinishedSearch(finishedSearchInput.trim())}
                  placeholder="Tìm mã lô, PO, SKU thành phẩm..."
                  className="flex-1 sm:w-64 px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
                <button
                  type="button"
                  onClick={() => setFinishedSearch(finishedSearchInput.trim())}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold rounded-lg transition cursor-pointer"
                >
                  Tìm
                </button>
              </div>
            </div>

            {/* Tổng hợp tồn kho thành phẩm theo SKU */}
            <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200 bg-emerald-50/40">
                <h2 className="text-base font-bold text-slate-900">Tồn kho thành phẩm theo mã sản phẩm (SKU)</h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                      <th className="py-3 px-6">Mã SKU</th>
                      <th className="py-3 px-4">Tên sản phẩm</th>
                      <th className="py-3 px-4">Vị trí lưu trữ</th>
                      <th className="py-3 px-4 text-center">Số lô</th>
                      <th className="py-3 px-4">Nhập gần nhất</th>
                      <th className="py-3 px-6 text-right">Tổng tồn thành phẩm</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {isLoadingFinished ? (
                      <tr>
                        <td colSpan={6} className="py-8 text-center text-slate-400">Đang tải dữ liệu kho thành phẩm...</td>
                      </tr>
                    ) : (finishedGoodsData?.skuSummaries.length ?? 0) === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-8 text-center text-slate-500">Chưa có thành phẩm nào được nhập kho.</td>
                      </tr>
                    ) : (
                      finishedGoodsData?.skuSummaries.map((sku) => (
                        <tr key={sku.productCode} className="hover:bg-slate-50">
                          <td className="py-3.5 px-6 font-mono font-bold text-slate-900">{sku.productCode}</td>
                          <td className="py-3.5 px-4 font-semibold text-slate-800">{sku.productName}</td>
                          <td className="py-3.5 px-4">
                            <div className="flex flex-wrap gap-1">
                              {sku.warehouseLocations.map((loc) => (
                                <span key={loc} className="px-2 py-0.5 text-xs font-mono font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 rounded">
                                  {loc}
                                </span>
                              ))}
                            </div>
                          </td>
                          <td className="py-3.5 px-4 text-center font-semibold text-slate-700">{sku.batchCount}</td>
                          <td className="py-3.5 px-4 text-slate-600">
                            {new Date(sku.latestReceivedAt).toLocaleString("vi-VN")}
                          </td>
                          <td className="py-3.5 px-6 text-right font-extrabold text-emerald-700">
                            +{sku.totalQty.toLocaleString("vi-VN")} SP
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Chi tiết các lô thành phẩm đã nhập kho */}
            <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200 bg-slate-50">
                <h2 className="text-base font-bold text-slate-900">Chi tiết các lô thành phẩm đã nhập kho</h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                      <th className="py-3 px-6">Ngày nhập kho</th>
                      <th className="py-3 px-4">Mã lô</th>
                      <th className="py-3 px-4">Đơn hàng (PO)</th>
                      <th className="py-3 px-4">Sản phẩm</th>
                      <th className="py-3 px-4">Vị trí kho</th>
                      <th className="py-3 px-4">Ghi chú bàn giao</th>
                      <th className="py-3 px-6 text-right">Số lượng</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {isLoadingFinished ? (
                      <tr>
                        <td colSpan={7} className="py-8 text-center text-slate-400">Đang tải chi tiết lô thành phẩm...</td>
                      </tr>
                    ) : (finishedGoodsData?.receipts.length ?? 0) === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-8 text-center text-slate-500">Chưa có lô thành phẩm nào nhập kho.</td>
                      </tr>
                    ) : (
                      finishedGoodsData?.receipts.map((item) => (
                        <tr key={item.batchId} className="hover:bg-slate-50">
                          <td className="py-3 px-6 text-slate-600 whitespace-nowrap">
                            {new Date(item.receivedAt).toLocaleString("vi-VN")}
                          </td>
                          <td className="py-3 px-4 font-mono font-bold text-slate-900 whitespace-nowrap">
                            {item.batchCode}
                          </td>
                          <td className="py-3 px-4 whitespace-nowrap">
                            <span className="font-mono font-semibold text-blue-700">{item.poNumber}</span>
                            {item.orderStatus === "COMPLETED" && (
                              <span className="ml-2 px-1.5 py-0.5 text-[10px] font-bold bg-emerald-100 text-emerald-800 rounded">
                                ✓ Hoàn thành
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            <div className="font-semibold text-slate-900">{item.productName}</div>
                            <div className="font-mono text-xs text-slate-500">{item.productCode}</div>
                          </td>
                          <td className="py-3 px-4">
                            <span className="px-2 py-0.5 text-xs font-mono font-semibold bg-slate-100 text-slate-800 border border-slate-200 rounded">
                              {item.warehouseLocation}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-xs text-slate-600 max-w-xs truncate" title={item.handoverNote || ""}>
                            {item.handoverNote || "—"}
                          </td>
                          <td className="py-3 px-6 text-right font-bold text-emerald-700 whitespace-nowrap">
                            +{item.quantity.toLocaleString("vi-VN")} SP
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Modal Xem chi tiết đơn hàng giữ chỗ & lịch sử Sổ kho của 1 vật tư */}
      <StockDetailModal
        isOpen={Boolean(inspectingStock)}
        stockItem={inspectingStock}
        onClose={() => setInspectingStock(null)}
        onOpenFullLedgerForMaterial={(materialId) => handleJumpToFullLedger(materialId)}
      />
    </>
  );
}

