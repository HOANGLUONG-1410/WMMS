import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useWmms } from '../../auth/hooks/WmmsContext';
import { getErrorMessage, useSession } from '../../auth/store/SessionContext';
import { ROLES } from '../../../constants/roles';
import { formatDateDdMmYyyy } from '../../../lib/dateFormat';
import { lifecycleStatusLabel } from '../../../lib/statusLabels';
import { useSalesOrders } from '../hooks/useSalesOrders';

export default function SalesOrderListPage() {
  const navigate = useNavigate();
  const { setOrderSpaces, setCurrentSpaceKey } = useWmms();
  const { currentUser } = useSession();

  const activeRole = currentUser?.activeRole || ROLES.OWNER;
  const canViewCustomer = ([ROLES.SALES, ROLES.OWNER, ROLES.ADMIN] as string[]).includes(activeRole);
  const canAccessStaging = ([ROLES.SALES, ROLES.OWNER, ROLES.ADMIN] as string[]).includes(activeRole);

  const formatVolumeSummary = (summary: string): string => {
    if (!summary) return '';
    // Nếu là dạng "630 bộ (...)" thì rút gọn chỉ lấy "630 bộ"
    const setMatch = summary.match(/^(\d+[\d.,]*\s*bộ)\s*\(/i);
    if (setMatch) return setMatch[1];
    // Nếu là "300 chiếc Tủ sideboard gỗ tần bì..." thì rút gọn phần mô tả gỗ phía sau
    const woodIdx = summary.toLowerCase().indexOf(' gỗ ');
    if (woodIdx > 0) return summary.slice(0, woodIdx).trim();
    return summary;
  };

  // Bộ lọc & phân trang server-side
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [searchKeyword, setSearchKeyword] = useState('');
  const [debouncedKeyword, setDebouncedKeyword] = useState('');
  const [pageNumber, setPageNumber] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(10);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedKeyword(searchKeyword.trim());
      setPageNumber(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchKeyword]);

  const handleStatusChange = (val: string) => {
    setStatusFilter(val);
    setPageNumber(1);
  };

  const handlePageSizeChange = (val: number) => {
    setPageSize(val);
    setPageNumber(1);
  };

  const queryParams = useMemo(
    () => ({
      status: statusFilter !== 'ALL' ? statusFilter : undefined,
      searchKeyword: debouncedKeyword || undefined,
      pageNumber,
      pageSize,
    }),
    [statusFilter, debouncedKeyword, pageNumber, pageSize],
  );

  const { data: orderSummary, isLoading, isFetching, isError, error } = useSalesOrders(queryParams);
  const ordersList = orderSummary?.items ?? [];

  // Đồng bộ danh sách hiện tại vào WmmsContext để các trang chi tiết dùng fallbackSpace nếu cần
  useEffect(() => {
    if (!orderSummary?.items) return;
    const mappedSpaces = orderSummary.items.map((o) => ({
      spaceKey: o.orderSpaceKey || `SPACE-${o.poNumber}`,
      spaceLabel:
        o.spaceName || `${o.orderSpaceKey || `SPACE-${o.poNumber}`} (${o.customerName || ''})`,
      customerName: o.customerName || '',
      poNumber: o.poNumber || '',
      orderDate: o.orderDate ? String(o.orderDate).slice(0, 10) : '',
      etdDate: o.etdDate ? String(o.etdDate).slice(0, 10) : '',
      daysRemaining: Number(o.daysRemaining ?? 0),
      isUrgentEtd: Boolean(o.isUrgentEtd),
      totalOrderedUnits: Number(o.totalOrderedUnits ?? 0),
      lineItemsVolumeSummary: o.lineItemsVolumeSummary || '',
      lifecycleStatusBadge: o.lifecycleStatusBadge || o.orderStatus || 'CONFIRMED',
      lifecycleStatusLabel: o.lifecycleStatusLabel,
      overallProgressPct: Number(o.overallProgressPct ?? 0),
    }));
    setOrderSpaces(mappedSpaces);
  }, [orderSummary, setOrderSpaces]);

  const totalCount = orderSummary?.totalCount ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const hasPreviousPage = pageNumber > 1;
  const hasNextPage = pageNumber < totalPages;
  const startRecord = totalCount === 0 ? 0 : (pageNumber - 1) * pageSize + 1;
  const endRecord = Math.min(pageNumber * pageSize, totalCount);

  const activeCount = orderSummary?.activeOrdersCount ?? 0;
  const urgentCount = orderSummary?.urgentEtdCount ?? 0;
  const totalUnits = orderSummary?.totalUnitsOnFloor ?? 0;
  const loadError = isError ? getErrorMessage(error) : null;

  const getVisiblePages = () => {
    const delta = 2;
    const range: (number | string)[] = [];
    const left = Math.max(2, pageNumber - delta);
    const right = Math.min(totalPages - 1, pageNumber + delta);

    range.push(1);
    if (left > 2) range.push('...');
    for (let i = left; i <= right; i++) {
      range.push(i);
    }
    if (right < totalPages - 1) range.push('...');
    if (totalPages > 1) range.push(totalPages);

    return range;
  };

  const getLifecycleBadgeClass = (badge: string) => {
    if (badge === 'IN_PRODUCTION')
      return 'bg-blue-50 text-blue-700 border-blue-200';
    if (badge === 'BOM_SETTING')
      return 'bg-amber-50 text-amber-800 border-amber-200';
    if (badge === 'NEWLY_RECEIVED')
      return 'bg-slate-100 text-slate-700 border-slate-200';
    if (badge === 'CANCELLED')
      return 'bg-rose-50 text-rose-700 border-rose-200';
    return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  };

  const getLifecycleDotClass = (badge: string) => {
    if (badge === 'IN_PRODUCTION') return 'bg-blue-600';
    if (badge === 'BOM_SETTING') return 'bg-amber-500';
    if (badge === 'NEWLY_RECEIVED') return 'bg-slate-500';
    if (badge === 'CANCELLED') return 'bg-rose-500';
    return 'bg-emerald-500';
  };

  const getEtdBadgeClass = (days: number, isUrgent?: boolean) => {
    if (days < 0 || isUrgent || days <= 10)
      return 'bg-rose-50 text-rose-700 border-rose-200';
    if (days <= 16)
      return 'bg-amber-50 text-amber-800 border-amber-200';
    return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  };

  const handleOpenSpace = (spaceKey: string) => {
    setCurrentSpaceKey(spaceKey);
    navigate(`/orders/spaces/${spaceKey}`);
  };

  return (
      <div className="max-w-[1400px] mx-auto space-y-6">
        {/* Page Heading + Primary CTA */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-xl md:text-2xl font-extrabold text-slate-900 tracking-tight">
              Danh sách đơn hàng
            </h1>
          </div>

          {canAccessStaging && (
            <button
              type="button"
              onClick={() => navigate('/orders/staging')}
              className="px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-lg shadow-xs transition self-start sm:self-auto flex items-center gap-2 cursor-pointer"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
              </svg>
              <span>Nhập đơn hàng Excel</span>
            </button>
          )}
        </div>

        {loadError && (
          <div className="px-4 py-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-sm font-medium">
            {loadError}
          </div>
        )}

        {/* 3 KPI Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="bg-white rounded-xl border border-slate-200 p-6 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                ĐƠN ĐANG THỰC HIỆN
              </span>
              <span className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M16 11V7a4 4 0 00-8 0v4M5 9h14l1 12H4L5 9z" />
                </svg>
              </span>
            </div>
            <div className="text-2xl font-extrabold text-slate-900 mt-2">
              {activeCount}
            </div>
            <div className="text-xs text-slate-500 mt-1">
              Số đơn hàng đang triển khai sản xuất
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 p-6 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Số đơn hàng cần ưu tiên
              </span>
              <span className="w-8 h-8 rounded-lg bg-rose-50 text-rose-600 flex items-center justify-center">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              </span>
            </div>
            <div className="text-2xl font-extrabold text-rose-600 mt-2">{urgentCount}</div>
            <div className="text-xs text-slate-500 mt-1">
              Số đơn hàng cần được ưu tiên sản suất (ETD &lt; 10 NGÀY)
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 p-6 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                TỔNG SỐ SẢN PHẨM
              </span>
              <span className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
                </svg>
              </span>
            </div>
            <div className="text-2xl font-extrabold text-slate-900 mt-2">
              {totalUnits.toLocaleString('vi-VN')}
            </div>
            <div className="text-xs text-slate-500 mt-1">
              Tổng số lượng sản phẩm
            </div>
          </div>
        </div>

        {/* Orders Directory Card */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white">
            <h2 className="text-base font-bold text-slate-900">
              Không gian sản xuất
            </h2>

            <div className="flex flex-wrap items-center gap-3">
              <select
                value={statusFilter}
                onChange={(e) => handleStatusChange(e.target.value)}
                aria-label="Lọc trạng thái đơn hàng"
                className="px-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="ALL">Tất cả trạng thái</option>
                <option value="IN_PRODUCTION">Đang sản xuất</option>
                <option value="BOM_SETTING">Đang lập BOM</option>
                <option value="NEWLY_RECEIVED">Mới nhận</option>
                <option value="COMPLETED">Đã hoàn thành</option>
                <option value="CANCELLED">Đã hủy</option>
              </select>

              <div className="relative w-full sm:w-64">
                <svg
                  className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={2}
                  viewBox="0 0 24 24"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>
                <input
                  type="text"
                  value={searchKeyword}
                  onChange={(e) => setSearchKeyword(e.target.value)}
                  placeholder={canViewCustomer ? 'Tìm khách hàng, số PO...' : 'Tìm mã Space, số PO...'}
                  className="w-full pl-9 pr-3.5 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>
          </div>

          <div className="overflow-x-auto bg-white">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                  <th className="py-3.5 px-6 min-w-[170px]">Mã đơn hàng</th>
                  {canViewCustomer && (
                    <th className="py-3.5 px-4 min-w-[220px]">Khách hàng</th>
                  )}
                  <th className="py-3.5 px-4 min-w-[160px]">Mã PO</th>
                  <th className="py-3.5 px-4 min-w-[180px]">ETD mục tiêu</th>
                  <th className="py-3.5 px-4 min-w-[180px]">Số lượng</th>
                  <th className="py-3.5 px-6 min-w-[160px]">Trạng thái</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm bg-white">
                {isLoading ? (
                  <tr>
                    <td colSpan={canViewCustomer ? 6 : 5} className="py-10 px-6 text-center text-slate-500">
                      Đang tải danh sách đơn hàng...
                    </td>
                  </tr>
                ) : ordersList.length === 0 ? (
                  <tr>
                    <td colSpan={canViewCustomer ? 6 : 5} className="py-10 px-6 text-center text-rose-600 font-medium">
                      Không tìm thấy đơn hàng hoặc Không gian đơn hàng nào phù hợp.
                    </td>
                  </tr>
                ) : (
                  ordersList.map((ord) => {
                    const spaceKey = ord.orderSpaceKey || `SPACE-${ord.poNumber}`;
                    const etdText = formatDateDdMmYyyy(ord.etdDate);
                    const isCompleted =
                      (ord.lifecycleStatusBadge || '').toUpperCase() === 'COMPLETED';
                    return (
                      <tr
                        key={spaceKey}
                        onClick={() => handleOpenSpace(spaceKey)}
                        className={`transition-colors cursor-pointer ${
                          isCompleted
                            ? 'bg-emerald-50/55 hover:bg-emerald-50 border-l-4 border-l-emerald-500'
                            : 'hover:bg-slate-50/90'
                        }`}
                      >
                        <td className="py-4 px-6 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenSpace(spaceKey);
                            }}
                            className={`font-bold hover:underline cursor-pointer inline-flex items-center gap-1.5 ${
                              isCompleted
                                ? 'text-emerald-700 hover:text-emerald-800'
                                : 'text-blue-600 hover:text-blue-700'
                            }`}
                          >
                            {isCompleted && (
                              <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-emerald-600 text-white text-[10px] font-bold">
                                ✓
                              </span>
                            )}
                            <span>{spaceKey}</span>
                          </button>
                        </td>
                        {canViewCustomer && (
                          <td className="py-4 px-4 font-semibold text-slate-900 whitespace-nowrap">
                            {ord.customerName}
                          </td>
                        )}
                        <td className="py-4 px-4 font-mono text-sm text-slate-700 whitespace-nowrap">
                          {ord.poNumber}
                        </td>
                        <td className="py-4 px-4 whitespace-nowrap">
                          <span
                            className={`inline-block px-2.5 py-0.5 text-xs font-bold uppercase rounded border whitespace-nowrap ${getEtdBadgeClass(
                              ord.daysRemaining,
                              ord.isUrgentEtd,
                            )}`}
                          >
                            {etdText} ({ord.daysRemaining} NGÀY)
                          </span>
                        </td>
                        <td className="py-4 px-4 text-slate-700 whitespace-nowrap">
                          {formatVolumeSummary(ord.lineItemsVolumeSummary)}
                        </td>
                        <td className="py-4 px-6 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-bold uppercase rounded-full border whitespace-nowrap ${getLifecycleBadgeClass(
                              ord.lifecycleStatusBadge,
                            )}`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full shrink-0 ${getLifecycleDotClass(
                                ord.lifecycleStatusBadge,
                              )}`}
                            />
                            {ord.lifecycleStatusLabel || lifecycleStatusLabel(ord.lifecycleStatusBadge)}
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination Footer */}
          <div className="px-6 py-4 border-t border-slate-200 bg-[#F8FAFC] flex flex-col md:flex-row items-center justify-between gap-4 text-sm text-slate-600">
            <div className="flex flex-wrap items-center gap-4">
              <div>
                Hiển thị <span className="font-bold text-slate-900">{startRecord}</span> đến{' '}
                <span className="font-bold text-slate-900">{endRecord}</span> trong tổng số{' '}
                <span className="font-bold text-slate-900">{totalCount}</span> đơn hàng
              </div>

              <div className="flex items-center gap-2">
                <label htmlFor="salesOrderPageSizeSelect" className="text-slate-500 text-xs">
                  Số dòng:
                </label>
                <select
                  id="salesOrderPageSizeSelect"
                  value={pageSize}
                  onChange={(e) => handlePageSizeChange(Number(e.target.value))}
                  className="px-2.5 py-1 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 font-semibold text-slate-700 cursor-pointer"
                >
                  <option value={10}>10</option>
                  <option value={20}>20</option>
                  <option value={50}>50</option>
                </select>
              </div>

              {isFetching && !isLoading && (
                <span className="inline-flex items-center gap-1.5 text-blue-600 text-xs font-medium">
                  <span className="w-2.5 h-2.5 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
                  Đang cập nhật...
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPageNumber(1)}
                disabled={pageNumber <= 1 || isLoading}
                className="px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition text-slate-700 cursor-pointer"
                title="Trang đầu"
              >
                «
              </button>
              <button
                type="button"
                onClick={() => setPageNumber((p) => Math.max(1, p - 1))}
                disabled={!hasPreviousPage || pageNumber <= 1 || isLoading}
                className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition text-slate-700 cursor-pointer"
              >
                Trước
              </button>

              <div className="flex items-center gap-1 px-1">
                {getVisiblePages().map((item, idx) =>
                  item === '...' ? (
                    <span key={`dots-${idx}`} className="px-1.5 py-1 text-slate-400 font-medium text-xs">
                      ...
                    </span>
                  ) : (
                    <button
                      key={`page-${item}`}
                      type="button"
                      onClick={() => setPageNumber(Number(item))}
                      disabled={isLoading}
                      className={`w-8 h-8 text-xs font-bold rounded-lg transition cursor-pointer ${
                        item === pageNumber
                          ? 'bg-blue-600 text-white shadow-xs'
                          : 'border border-slate-300 bg-white hover:bg-slate-50 text-slate-700'
                      }`}
                    >
                      {item}
                    </button>
                  ),
                )}
              </div>

              <button
                type="button"
                onClick={() => setPageNumber((p) => Math.min(totalPages, p + 1))}
                disabled={!hasNextPage || pageNumber >= totalPages || isLoading}
                className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition text-slate-700 cursor-pointer"
              >
                Sau
              </button>
              <button
                type="button"
                onClick={() => setPageNumber(totalPages)}
                disabled={pageNumber >= totalPages || isLoading}
                className="px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition text-slate-700 cursor-pointer"
                title="Trang cuối"
              >
                »
              </button>
            </div>
          </div>
        </div>
      </div>
  );
}
