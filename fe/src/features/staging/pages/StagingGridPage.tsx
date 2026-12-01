import { useState, useRef, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { TransformWrapper, TransformComponent } from 'react-zoom-pan-pinch';
import { HeaderTopLeft } from '../../../components/layout/WmmsAppShell';
import DateInputDdMmYyyy from '../../../components/ui/DateInputDdMmYyyy';
import { useWmms } from '../../auth/hooks/WmmsContext';
import { orderIntakeApi } from '../../../services/wmmsApi';
import { hasCellError, validateStagingRowClient } from '../utils/stagingValidator';

const createEmptyStagingRow = (rowNumber = 1) => ({
  rowNumber,
  productSku: '',
  productDescription: '',
  dimensionsMm: '',
  finishColor: '',
  orderQty: '',
  targetEtd: '',
  fscRequired: false,
  technicalDrawingName: '',
  productImageUrl: null,
  technicalDrawingUrl: null,
  cellErrors: [] as Array<{ fieldName: string; errorMessage: string }>,
  isRowValid: false,
});

interface CustomerOption {
  customerId: number;
  customerCode: string;
  companyName: string;
  country?: string;
}

/** Nhận diện URL ảnh hợp lệ (Base64 data URI, URL tĩnh hoặc đuôi ảnh chuẩn) */
const getRowImageUrl = (row: any): string | null => {
  const url = row?.productImageUrl || row?.technicalDrawingUrl;
  if (typeof url === 'string' && url.trim().length > 0) {
    const trimmed = url.trim();
    if (
      trimmed.startsWith('data:image/') ||
      trimmed.startsWith('http://') ||
      trimmed.startsWith('https://') ||
      trimmed.startsWith('/uploads/') ||
      trimmed.startsWith('blob:') ||
      /\.(png|jpe?g|webp|gif|svg)$/i.test(trimmed)
    ) {
      return trimmed;
    }
  }
  return null;
};

export default function StagingGridPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { setOrderSpaces, setCurrentSpaceKey, appendAuditLog } = useWmms();

  // Quản lý ảnh bản vẽ từng dòng
  const rowImageInputRef = useRef<HTMLInputElement>(null);
  const activeImageRowIdxRef = useRef<number | null>(null);

  const [hoverPreview, setHoverPreview] = useState<{
    visible: boolean;
    x: number;
    y: number;
    placement: 'top' | 'bottom';
    imageUrl: string;
    title: string;
  } | null>(null);

  const [modalPreview, setModalPreview] = useState<{
    isOpen: boolean;
    rowIndex: number;
    imageUrl: string;
    title: string;
    sku: string;
    desc: string;
  } | null>(null);

  // Mức độ thu phóng ảnh bản vẽ hiện tại (1 = 100%)
  const [zoomScale, setZoomScale] = useState<number>(1);

  // Kéo thả (Drag & Drop) file từ máy tính
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [isHoveringDropzone, setIsHoveringDropzone] = useState(false);

  // Thông tin đơn hàng (PO Header)
  const [poNumber, setPoNumber] = useState('');
  const [selectedCustomerId, setSelectedCustomerId] = useState<number | ''>('');
  const [customerName, setCustomerName] = useState('');
  const [customerCountry, setCustomerCountry] = useState('');
  const [isCustomerDropdownOpen, setIsCustomerDropdownOpen] = useState(false);
  const customerDropdownRef = useRef<HTMLDivElement>(null);
  const [uploadedFileName, setUploadedFileName] = useState('');
  const [sheetName, setSheetName] = useState('');

  // Danh sách dòng dữ liệu trên bảng Staging (mặc định 1 dòng trống)
  const [rows, setRows] = useState<any[]>(() => [createEmptyStagingRow(1)]);

  const [bannerAlert, setBannerAlert] = useState<{
    type: 'error' | 'success' | 'info';
    text: string;
  } | null>(null);

  const [isValidating, setIsValidating] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isUploading, setIsUploading] = useState(false);

  // Lấy danh sách khách hàng B2B thực tế từ Backend
  const { data: customersRes } = useQuery({
    queryKey: ['customers'],
    queryFn: () => orderIntakeApi.getCustomers(),
    retry: false,
  });

  const customerList: CustomerOption[] = (customersRes?.data as CustomerOption[]) || [];

  // Nếu người dùng đã nhập tên khách hàng trùng khít với danh sách vừa tải về thì tự gắn ID
  useEffect(() => {
    const trimmed = customerName.trim().toLowerCase();
    if (!trimmed || customerList.length === 0) return;
    const exact = customerList.find(
      (c) => c.companyName.trim().toLowerCase() === trimmed,
    );
    if (exact && selectedCustomerId !== exact.customerId) {
      setSelectedCustomerId(exact.customerId);
      if (!customerCountry.trim() && exact.country) {
        setCustomerCountry(exact.country);
      }
    }
  }, [customerList, customerName, selectedCustomerId, customerCountry]);

  // Đóng dropdown gợi ý khách hàng khi click ra ngoài
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        customerDropdownRef.current &&
        !customerDropdownRef.current.contains(e.target as Node)
      ) {
        setIsCustomerDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Lắng nghe sự kiện kéo file trên toàn cửa sổ (Window Drag & Drop)
  useEffect(() => {
    const handleWindowDragEnter = (e: DragEvent) => {
      if (e.dataTransfer?.types?.includes('Files')) {
        setIsDraggingFile(true);
      }
    };

    const handleWindowDragLeave = (e: DragEvent) => {
      if (
        !e.relatedTarget ||
        e.clientX <= 0 ||
        e.clientY <= 0 ||
        e.clientX >= window.innerWidth ||
        e.clientY >= window.innerHeight
      ) {
        setIsDraggingFile(false);
        setIsHoveringDropzone(false);
      }
    };

    const handleWindowDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types?.includes('Files')) {
        e.preventDefault();
        setIsDraggingFile(true);
      }
    };

    const handleWindowDrop = (e: DragEvent) => {
      e.preventDefault();
      setIsDraggingFile(false);
      setIsHoveringDropzone(false);
    };

    window.addEventListener('dragenter', handleWindowDragEnter);
    window.addEventListener('dragleave', handleWindowDragLeave);
    window.addEventListener('dragover', handleWindowDragOver);
    window.addEventListener('drop', handleWindowDrop);

    return () => {
      window.removeEventListener('dragenter', handleWindowDragEnter);
      window.removeEventListener('dragleave', handleWindowDragLeave);
      window.removeEventListener('dragover', handleWindowDragOver);
      window.removeEventListener('drop', handleWindowDrop);
    };
  }, []);

  const filteredCustomers = useMemo(() => {
    const kw = customerName.trim().toLowerCase();
    if (!kw) return customerList;
    return customerList.filter(
      (c) =>
        c.companyName.toLowerCase().includes(kw) ||
        c.customerCode.toLowerCase().includes(kw) ||
        (c.country || '').toLowerCase().includes(kw),
    );
  }, [customerList, customerName]);

  const isNewCustomer = Boolean(customerName.trim()) && selectedCustomerId === '';

  const handleCustomerInputChange = (val: string) => {
    setCustomerName(val);
    setIsCustomerDropdownOpen(true);

    const trimmed = val.trim().toLowerCase();
    if (!trimmed) {
      setSelectedCustomerId('');
      return;
    }

    const exactMatch = customerList.find(
      (c) =>
        c.companyName.trim().toLowerCase() === trimmed ||
        c.customerCode.trim().toLowerCase() === trimmed,
    );
    if (exactMatch) {
      setSelectedCustomerId(exactMatch.customerId);
      if (exactMatch.country) {
        setCustomerCountry(exactMatch.country);
      }
    } else {
      setSelectedCustomerId('');
    }
  };

  const handleSelectCustomerOption = (c: CustomerOption) => {
    setCustomerName(c.companyName);
    setSelectedCustomerId(c.customerId);
    setCustomerCountry(c.country || '');
    setIsCustomerDropdownOpen(false);
  };

  // Tính tổng số ô lỗi đỏ trên toàn bộ lưới (BR-ORD-02)
  const totalErrorCells = rows.reduce(
    (sum, r) => sum + (r.cellErrors?.length || 0),
    0
  );
  const canConfirmOrder =
    rows.length > 0 && totalErrorCells === 0 && rows.every((r) => Boolean(r.isRowValid));

  /** Cập nhật giá trị ô khi người dùng gõ sửa inline */
  const handleCellChange = (rowIndex: number, field: string, value: any) => {
    setRows((prev) =>
      prev.map((row, idx) => {
        if (idx !== rowIndex) return row;
        const updatedRow = { ...row, [field]: value };
        return validateStagingRowClient(updatedRow);
      })
    );
  };

  /** Thêm một dòng trống mới vào bảng */
  const handleAddRow = () => {
    setRows((prev) => [...prev, createEmptyStagingRow(prev.length + 1)]);
  };

  /** Xóa một dòng cụ thể theo index */
  const handleDeleteRowAt = (indexToRemove: number) => {
    if (rows.length <= 1) {
      setBannerAlert({
        type: 'error',
        text: 'Lưới Staging phải giữ lại ít nhất 1 dòng sản phẩm.',
      });
      return;
    }
    setRows((prev) =>
      prev
        .filter((_, idx) => idx !== indexToRemove)
        .map((r, i) => validateStagingRowClient({ ...r, rowNumber: i + 1 }))
    );
  };

  /** Kích hoạt chọn file ảnh bản vẽ cho một dòng cụ thể */
  const handleTriggerAddRowImage = (idx: number) => {
    activeImageRowIdxRef.current = idx;
    if (rowImageInputRef.current) {
      rowImageInputRef.current.value = '';
      rowImageInputRef.current.click();
    }
  };

  /** Xử lý khi người dùng chọn xong file ảnh cho một dòng */
  const handleRowImageSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetIdx = activeImageRowIdxRef.current;
    if (!file || targetIdx === null || targetIdx < 0) return;

    if (!file.type.startsWith('image/')) {
      toast.error('Vui lòng chọn tệp hình ảnh (PNG, JPG, WEBP, GIF)!');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result as string;
      setRows((prev) =>
        prev.map((row, i) => {
          if (i !== targetIdx) return row;
          return {
            ...row,
            productImageUrl: dataUrl,
            technicalDrawingUrl: dataUrl,
            technicalDrawingName: file.name,
          };
        })
      );
      toast.success(`Đã thêm ảnh bản vẽ cho dòng #${targetIdx + 1}!`);
    };
    reader.readAsDataURL(file);
  };

  /** Xóa ảnh bản vẽ của một dòng cụ thể */
  const handleRemoveRowImage = (idx: number) => {
    setHoverPreview(null);
    setRows((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        return {
          ...row,
          productImageUrl: null,
          technicalDrawingUrl: null,
          technicalDrawingName: '',
        };
      })
    );
    toast.info(`Đã gỡ ảnh bản vẽ dòng #${idx + 1}.`);
  };

  /** Xử lý file Excel được tải lên (từ nút bấm hoặc kéo thả) */
  const processExcelFile = async (file: File) => {
    if (!file) return;

    const lowerName = file.name.toLowerCase();
    if (!lowerName.endsWith('.xlsx') && !lowerName.endsWith('.xls')) {
      toast.error('Chỉ chấp nhận file Excel có định dạng .xlsx hoặc .xls!');
      return;
    }

    setUploadedFileName(file.name);
    setIsUploading(true);

    try {
      const apiRes = await orderIntakeApi.uploadExcelPoToStaging(
        file,
        poNumber.trim() || null,
        selectedCustomerId || null
      );

      const data = apiRes?.data;
      if (data && Array.isArray(data.rows)) {
        setRows(data.rows.map((r: any) => validateStagingRowClient(r)));
        setSheetName(data.sheetName || 'Trang tính');
        if (data.poNumber) setPoNumber(data.poNumber);
        if (data.customerId || data.customerName) {
          const detectedName = String(data.customerName || '').trim();
          const matchedCustomer = customerList.find(
            (c) =>
              (data.customerId && c.customerId === Number(data.customerId)) ||
              (detectedName &&
                c.companyName.trim().toLowerCase() === detectedName.toLowerCase()),
          );
          if (matchedCustomer) {
            setSelectedCustomerId(matchedCustomer.customerId);
            setCustomerName(matchedCustomer.companyName);
            if (matchedCustomer.country) {
              setCustomerCountry(matchedCustomer.country);
            }
          } else if (detectedName) {
            setSelectedCustomerId('');
            setCustomerName(detectedName);
          }
        }

        setBannerAlert({
          type: data.canConfirm ? 'success' : 'error',
          text: data.summaryMessage || `Đã phân tích ${data.totalRows} dòng từ file ${file.name}.`,
        });
        toast.success(`Upload file "${file.name}" thành công!`);
        return;
      }
    } catch (err: any) {
      console.warn('Lỗi phân tích từ máy chủ:', err);
      const isNetworkError = !err?.status || err?.status === 0;
      const errorMsg =
        err?.response?.data?.message ||
        err?.message ||
        (isNetworkError
          ? 'Không thể kết nối Backend để bóc tách file Excel. Đã nạp dữ liệu vào lưới cục bộ.'
          : 'Có lỗi xảy ra khi bóc tách file Excel từ máy chủ.');

      setBannerAlert({
        type: 'error',
        text: isNetworkError
          ? 'Không thể kết nối Backend để bóc tách file Excel. Đã nạp dữ liệu vào lưới cục bộ.'
          : errorMsg,
      });
      toast.error(errorMsg);
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  /** Upload file Excel PO qua input file */
  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      processExcelFile(file);
    }
  };

  /** Nút "Kiểm tra lại lưới": Gửi lên Backend hoặc kiểm tra client */
  const handleValidateGridAgain = async () => {
    setIsValidating(true);
    const revalidated = rows.map((r, i) =>
      validateStagingRowClient({ ...r, rowNumber: i + 1 })
    );
    setRows(revalidated);

    try {
      const apiRes = await orderIntakeApi.validateStagingGrid({
        fileName: uploadedFileName || 'Manual_Staging_Grid.xlsx',
        poNumber: poNumber.trim() || 'PO-NEW',
        customerId: selectedCustomerId || null,
        customerName: customerName.trim(),
        rows: revalidated,
      });

      if (apiRes?.data?.rows) {
        setRows(
          apiRes.data.rows.map((r: any, i: number) => {
            const prev = revalidated[i];
            return validateStagingRowClient({
              ...r,
              productImageUrl: prev?.productImageUrl ?? r.productImageUrl,
              technicalDrawingUrl: prev?.technicalDrawingUrl ?? r.technicalDrawingUrl,
              technicalDrawingName: prev?.technicalDrawingName ?? r.technicalDrawingName,
            });
          })
        );
      }

      const errCount = apiRes?.data?.errorCellCount ?? 0;
      if (errCount === 0) {
        setBannerAlert({
          type: 'success',
          text: `Toàn bộ ${revalidated.length} dòng sản phẩm đều chuẩn xác cú pháp! Đã sẵn sàng bấm "Confirm & Create Order Space".`,
        });
        toast.success('Kiểm tra dữ liệu thành công!');
      } else {
        setBannerAlert({
          type: 'error',
          text: `Phát hiện ${errCount} lỗi định dạng (bôi đỏ). Vui lòng sửa trực tiếp trên ô trước khi xác nhận đơn.`,
        });
        toast.error(`Còn ${errCount} ô lỗi định dạng cần sửa.`);
      }
    } catch (err: any) {
      const isNetworkError = !err?.status || err?.status === 0;
      if (!isNetworkError) {
        const errorMsg =
          err?.response?.data?.message ||
          err?.message ||
          'Kiểm tra dữ liệu thất bại từ máy chủ.';
        setBannerAlert({
          type: 'error',
          text: errorMsg,
        });
        toast.error(errorMsg);
      } else {
        // Client-side fallback check khi mất kết nối mạng
        const remainingErrors = revalidated.reduce(
          (sum, r) => sum + (r.cellErrors?.length || 0),
          0
        );
        if (remainingErrors === 0) {
          setBannerAlert({
            type: 'success',
            text: `Toàn bộ ${revalidated.length} dòng sản phẩm đã sạch lỗi (Client-side validation).`,
          });
        } else {
          setBannerAlert({
            type: 'error',
            text: `Còn ${remainingErrors} ô lỗi định dạng cần chỉnh sửa trực tiếp.`,
          });
        }
      }
    } finally {
      setIsValidating(false);
    }
  };

  /** Nút "Confirm & Create Order Space": Xác nhận đơn và tạo Order Space */
  const handleConfirmAndCreateOrderSpace = async () => {
    if (!canConfirmOrder) return;

    if (!customerName.trim()) {
      toast.error('Vui lòng nhập hoặc chọn Khách hàng!');
      return;
    }

    if (!poNumber.trim()) {
      toast.error('Vui lòng nhập Mã PO (Purchase Order Number)!');
      return;
    }

    setIsSubmitting(true);
    const finalRows = rows.map((r, i) =>
      validateStagingRowClient({ ...r, rowNumber: i + 1 })
    );

    try {
      const apiRes = await orderIntakeApi.confirmSalesOrder({
        poNumber: poNumber.trim(),
        customerId: selectedCustomerId ? Number(selectedCustomerId) : null,
        customerName: customerName.trim(),
        customerCountry: customerCountry.trim() || 'USA',
        targetEtd: finalRows[0]?.targetEtd || new Date().toISOString(),
        rows: finalRows,
      });

      const createdSpace = apiRes?.data;
      const spaceKey = createdSpace?.spaceKey || `SPACE-${poNumber.trim().toUpperCase()}`;

      // Thêm vào context orderSpaces để thanh Dropdown Header cập nhật ngay
      const totalUnits = finalRows.reduce(
        (sum, r) => sum + Number(r.orderQty || 0),
        0
      );

      const newSpaceItem = {
        spaceKey,
        spaceLabel: `${spaceKey} (${customerName})`,
        customerName,
        poNumber: poNumber.trim(),
        orderDate: new Date().toISOString().split('T')[0],
        etdDate: finalRows[0]?.targetEtd || '2026-11-30',
        daysRemaining: 30,
        isUrgentEtd: false,
        totalOrderedUnits: totalUnits,
        lineItemsVolumeSummary: `${totalUnits} cái (${finalRows.length} SKU)`,
        lifecycleStatusBadge: 'NEWLY_RECEIVED',
        overallProgressPct: 0,
        customRows: finalRows,
      };

      setOrderSpaces((prev) => {
        const exists = prev.some((s) => s.spaceKey === spaceKey);
        if (exists) {
          return prev.map((s) => (s.spaceKey === spaceKey ? newSpaceItem : s));
        }
        return [newSpaceItem, ...prev];
      });

      appendAuditLog(
        'CONFIRM_PO_STAGING',
        `Order Space #${spaceKey}`,
        'STAGING_RAW → NEWLY_RECEIVED',
        `Đã tạo Space cho PO ${poNumber.trim()} gồm ${totalUnits} sản phẩm trên ${finalRows.length} dòng hàng.`
      );

      setCurrentSpaceKey(spaceKey);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['sales-orders'] }),
        queryClient.invalidateQueries({ queryKey: ['customers'] }),
      ]);
      toast.success(`Khởi tạo Không gian đơn hàng ${spaceKey} thành công!`);
      navigate(`/orders/spaces/${spaceKey}`);
    } catch (err: any) {
      const msg =
        err?.response?.data?.message ||
        err?.message ||
        'Không thể khởi tạo Không gian đơn hàng. Vui lòng kiểm tra lại thông tin đơn.';
      setBannerAlert({ type: 'error', text: msg });
      toast.error(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <>
      <HeaderTopLeft>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => navigate('/orders')}
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 transition shadow-2xs cursor-pointer"
          >
            <svg className="w-4 h-4 text-slate-500" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M10 19l-7-7m0 0l7-7m-7 7h18" />
            </svg>
            <span>Danh sách đơn hàng</span>
          </button>
        </div>
      </HeaderTopLeft>
      <div className="max-w-[1400px] mx-auto space-y-6">
        {/* Page Heading + Action Buttons */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h1 className="text-xl md:text-2xl font-extrabold text-slate-900 tracking-tight">
              Đơn hàng mới
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={isValidating}
              onClick={handleValidateGridAgain}
              className="px-4 py-2.5 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-sm font-semibold rounded-lg shadow-xs transition flex items-center gap-2 cursor-pointer"
            >
              <svg className="w-4 h-4 text-slate-500" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
              <span>{isValidating ? 'Đang kiểm tra...' : 'Kiểm tra lại dữ liệu'}</span>
            </button>

            <button
              type="button"
              disabled={!canConfirmOrder || isSubmitting}
              onClick={handleConfirmAndCreateOrderSpace}
              className={`px-4 py-2.5 text-sm font-semibold rounded-lg shadow-xs transition flex items-center gap-2 ${
                canConfirmOrder
                  ? 'bg-blue-600 hover:bg-blue-700 text-white cursor-pointer'
                  : 'bg-slate-200 text-slate-500 cursor-not-allowed'
              }`}
            >
              <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              </svg>
              <span>
                {isSubmitting
                  ? 'Đang khởi tạo Order Space...'
                  : canConfirmOrder
                  ? 'Xác nhận & Tạo Order Space'
                  : totalErrorCells > 0
                  ? `Còn ${totalErrorCells} lỗi định dạng cần sửa`
                  : 'Nhập dữ liệu hoặc tải file Excel'}
              </span>
            </button>
          </div>
        </div>

        {/* Customer & PO Metadata Card */}
        <div className="bg-white rounded-xl border border-slate-200 p-6 shadow-xs">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-5">
            <div ref={customerDropdownRef} className="relative">
              <div className="flex items-center justify-between h-5 mb-1.5">
                <label className="block text-sm font-medium text-slate-700">
                  Khách hàng <span className="text-rose-500">*</span>
                </label>
                {isNewCustomer && (
                  <span className="px-2 py-0.5 text-[11px] leading-none font-bold rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                    Khách mới
                  </span>
                )}
              </div>
              <div className="relative flex items-center">
                <input
                  type="text"
                  value={customerName}
                  onFocus={() => setIsCustomerDropdownOpen(true)}
                  onChange={(e) => handleCustomerInputChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setIsCustomerDropdownOpen(false);
                  }}
                  placeholder="Chọn hoặc nhập tên khách hàng mới..."
                  className="w-full pl-3.5 pr-9 py-2 text-sm rounded-lg border border-slate-300 bg-white text-slate-800 font-medium focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setIsCustomerDropdownOpen((prev) => !prev)}
                  aria-label="Mở danh sách khách hàng gợi ý"
                  className="absolute inset-y-0 right-1 my-1 w-7 flex items-center justify-center rounded-md text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
                >
                  <svg
                    className="w-3.5 h-3.5 block shrink-0 transition-transform duration-150"
                    style={{
                      transform: isCustomerDropdownOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                    }}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    viewBox="0 0 24 24"
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M6 9l6 6 6-6" />
                  </svg>
                </button>
              </div>

              {isCustomerDropdownOpen && (
                <div className="absolute z-30 mt-1 w-full max-h-60 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg divide-y divide-slate-100">
                  {filteredCustomers.length > 0 ? (
                    filteredCustomers.map((c) => {
                      const isSelected = selectedCustomerId === c.customerId;
                      return (
                        <button
                          key={c.customerId}
                          type="button"
                          onClick={() => handleSelectCustomerOption(c)}
                          className={`w-full px-3.5 py-2.5 text-left text-sm flex items-center justify-between gap-2 transition cursor-pointer ${
                            isSelected
                              ? 'bg-blue-50 text-blue-700 font-semibold'
                              : 'hover:bg-slate-50 text-slate-800'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="truncate">{c.companyName}</div>
                            <div className="text-[11px] text-slate-400 font-mono truncate">
                              {c.customerCode}
                            </div>
                          </div>
                          <span className="text-xs text-slate-500 shrink-0">
                            {c.country || 'N/A'}
                          </span>
                        </button>
                      );
                    })
                  ) : !customerName.trim() ? (
                    <div className="px-3.5 py-3 text-xs text-slate-500">
                      Chưa có khách hàng trong danh mục. Hãy nhập tên để tạo mới.
                    </div>
                  ) : null}

                  {isNewCustomer && (
                    <div className="px-3.5 py-2.5 bg-emerald-50/60 text-xs text-emerald-800 flex items-start gap-2">
                      <span className="font-bold shrink-0">+</span>
                      <span>
                        Khách hàng mới <strong>&ldquo;{customerName.trim()}&rdquo;</strong> sẽ được tự động tạo khi xác nhận đơn hàng.
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">
                Mã đơn hàng (PO Number) <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                value={poNumber}
                onChange={(e) => setPoNumber(e.target.value)}
                placeholder="VD: PO-2026-OCT-880515"
                className="w-full px-3.5 py-2 text-sm rounded-lg border border-slate-300 bg-white text-slate-800 font-mono font-semibold focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">
                Quốc gia xuất khẩu
              </label>
              <input
                type="text"
                value={customerCountry}
                onChange={(e) => setCustomerCountry(e.target.value)}
                placeholder="Mỹ / EU / Việt Nam"
                className="w-full px-3.5 py-2 text-sm rounded-lg border border-slate-300 bg-white text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">
                Nhập file Excel
              </label>
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls"
                onChange={handleFileUpload}
                className="hidden"
              />
              <button
                type="button"
                disabled={isUploading}
                onClick={() => fileInputRef.current?.click()}
                className="w-full py-2 px-4 text-sm font-semibold bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 text-white rounded-lg shadow-xs transition cursor-pointer flex items-center justify-center gap-2"
              >
                <svg className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                </svg>
                <span>{isUploading ? 'Đang đọc file...' : 'Tải file Excel'}</span>
              </button>
              {uploadedFileName && (
                <p className="text-xs text-slate-500 mt-1 truncate" title={uploadedFileName}>
                  Đã tải: <span className="font-semibold text-slate-700">{uploadedFileName}</span>{' '}
                  {sheetName ? `(${sheetName})` : ''}
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Alert Banner */}
        {bannerAlert && (
          <div
            className={`px-4 py-3 rounded-lg text-sm font-medium flex items-center justify-between shadow-xs ${
              bannerAlert.type === 'error'
                ? 'bg-rose-50 text-rose-700 border border-rose-200'
                : bannerAlert.type === 'info'
                ? 'bg-blue-50 text-blue-700 border border-blue-200'
                : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
            }`}
          >
            <span>{bannerAlert.text}</span>
            <button
              type="button"
              onClick={() => setBannerAlert(null)}
              className="font-bold ml-4 text-base leading-none hover:opacity-75 cursor-pointer"
            >
              ×
            </button>
          </div>
        )}

        {/* Excel Upload Dropzone (chỉ hiện khi người dùng kéo file từ máy tính vào) */}
        {isDraggingFile && (
          <div
            onDragEnter={(e) => {
              e.preventDefault();
              setIsHoveringDropzone(true);
            }}
            onDragOver={(e) => {
              e.preventDefault();
              if (!isHoveringDropzone) {
                setIsHoveringDropzone(true);
              }
            }}
            onDragLeave={(e) => {
              e.preventDefault();
              if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                setIsHoveringDropzone(false);
              }
            }}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setIsDraggingFile(false);
              setIsHoveringDropzone(false);
              const file = e.dataTransfer?.files?.[0];
              if (file) {
                processExcelFile(file);
              }
            }}
            className={`border-2 border-dashed rounded-xl p-8 text-center transition-colors ${
              isHoveringDropzone
                ? 'border-emerald-500 bg-emerald-50/90 shadow-md'
                : 'border-blue-400 bg-blue-50/40 shadow-xs'
            }`}
          >
            <div className="pointer-events-none">
              <div
                className={`w-12 h-12 rounded-xl flex items-center justify-center mx-auto mb-2.5 transition-colors ${
                  isHoveringDropzone
                    ? 'bg-emerald-100 text-emerald-600'
                    : 'bg-blue-100 text-blue-600'
                }`}
              >
                <svg className="w-6 h-6" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" />
                </svg>
              </div>
              <div
                className={`text-base font-bold transition-colors ${
                  isHoveringDropzone ? 'text-emerald-800' : 'text-slate-900'
                }`}
              >
                {isHoveringDropzone
                  ? 'Thả file Excel vào đây để tải lên ngay'
                  : 'Kéo và thả file Excel PO (.xlsx / .xls) vào khung này để nhập'}
              </div>
              <p
                className={`text-xs mt-1 max-w-xl mx-auto transition-colors ${
                  isHoveringDropzone ? 'text-emerald-600' : 'text-slate-500'
                }`}
              >
                Hệ thống tự động loại bỏ các cột thương mại nhạy cảm{' '}
                <span className={`font-semibold ${isHoveringDropzone ? 'text-emerald-800' : 'text-slate-700'}`}>
                  (Số container, Cảng xuất, Hóa đơn chiếu lệ PI, Đơn giá CBD)
                </span>{' '}
                để bảo mật dữ liệu khi chuyển xuống xưởng.
              </p>
            </div>
          </div>
        )}

        {/* Staging Grid Table Card */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-white">
            <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600">
              <span className="flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-xs bg-rose-50 border border-rose-500 inline-block" />
                <span>Viền đỏ = Ô lỗi định dạng</span>
              </span>
              <span className="flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-xs bg-white border border-slate-300 inline-block" />
                <span>Ô trắng = Dữ liệu hợp lệ</span>
              </span>
              <span className="text-slate-300">|</span>
              <span className="font-semibold text-slate-800">
                Tổng cộng: {rows.length} dòng sản phẩm
              </span>
            </div>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={handleAddRow}
                className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 flex items-center gap-1.5 cursor-pointer"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
                </svg>
                <span>Thêm dòng</span>
              </button>
            </div>
          </div>

          <div className="overflow-x-auto bg-white">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-bold uppercase tracking-wider text-slate-500 bg-[#F8FAFC]">
                  <th className="py-3.5 px-3 w-10 text-center">#</th>
                  <th className="py-3.5 px-3 w-44">Mã SKU <span className="text-rose-500">*</span></th>
                  <th className="py-3.5 px-3 min-w-[200px]">Mô tả sản phẩm <span className="text-rose-500">*</span></th>
                  <th className="py-3.5 px-3 w-48">Kích thước (mm) <span className="text-rose-500">*</span></th>
                  <th className="py-3.5 px-3 w-40">Quy cách hoàn thiện <span className="text-rose-500">*</span></th>
                  <th className="py-3.5 px-3 w-32">Số lượng <span className="text-rose-500">*</span></th>
                  <th className="py-3.5 px-3 w-40">ETD mục tiêu <span className="text-rose-500">*</span></th>
                  <th className="py-3.5 px-3 w-32">FSC</th>
                  <th className="py-3.5 px-4 min-w-[160px]">Minh họa</th>
                  <th className="py-3.5 px-3 w-14 text-center">Xóa</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm bg-white">
                {rows.map((row, idx) => (
                  <tr key={idx} className="hover:bg-slate-50/80">
                    <td className="py-3 px-3 text-slate-500 font-semibold text-center">
                      {idx + 1}
                    </td>

                    <td className="py-2.5 px-3">
                      <input
                        type="text"
                        value={row.productSku || ''}
                        placeholder="Mã SKU"
                        onChange={(e) => handleCellChange(idx, 'productSku', e.target.value)}
                        className={`w-full px-3 py-1.5 text-sm rounded-lg border focus:outline-none focus:ring-2 focus:ring-blue-600 ${
                          hasCellError(row, 'productSku')
                            ? 'bg-rose-50 border-rose-500 text-rose-800 font-semibold'
                            : 'bg-white border-slate-300 text-slate-800'
                        }`}
                      />
                    </td>

                    <td className="py-2.5 px-3">
                      <input
                        type="text"
                        value={row.productDescription || ''}
                        placeholder="Tên / Mô tả sản phẩm"
                        onChange={(e) =>
                          handleCellChange(idx, 'productDescription', e.target.value)
                        }
                        className={`w-full px-3 py-1.5 text-sm rounded-lg border focus:outline-none focus:ring-2 focus:ring-blue-600 ${
                          hasCellError(row, 'productDescription')
                            ? 'bg-rose-50 border-rose-500 text-rose-800 font-semibold'
                            : 'bg-white border-slate-300 text-slate-800'
                        }`}
                      />
                    </td>

                    <td className="py-2.5 px-3">
                      <input
                        type="text"
                        value={row.dimensionsMm || ''}
                        placeholder="1600 x 450 x 800"
                        title="Định dạng Dài x Rộng x Cao (ví dụ: 1600 x 450 x 800)"
                        onChange={(e) => handleCellChange(idx, 'dimensionsMm', e.target.value)}
                        className={`w-full px-3 py-1.5 text-sm rounded-lg border focus:outline-none focus:ring-2 focus:ring-blue-600 ${
                          hasCellError(row, 'dimensionsMm')
                            ? 'bg-rose-50 border-rose-500 text-rose-800 font-semibold'
                            : 'bg-white border-slate-300 text-slate-800'
                        }`}
                      />
                    </td>

                    <td className="py-2.5 px-3">
                      <input
                        type="text"
                        value={row.finishColor || ''}
                        placeholder="Màu sơn / Hoàn thiện"
                        onChange={(e) => handleCellChange(idx, 'finishColor', e.target.value)}
                        className={`w-full px-3 py-1.5 text-sm rounded-lg border focus:outline-none focus:ring-2 focus:ring-blue-600 ${
                          hasCellError(row, 'finishColor')
                            ? 'bg-rose-50 border-rose-500 text-rose-800 font-semibold'
                            : 'bg-white border-slate-300 text-slate-800'
                        }`}
                      />
                    </td>

                    <td className="py-2.5 px-3">
                      <input
                        type="number"
                        min="1"
                        value={row.orderQty ?? ''}
                        onChange={(e) => handleCellChange(idx, 'orderQty', e.target.value)}
                        className={`w-full px-3 py-1.5 text-sm rounded-lg border focus:outline-none focus:ring-2 focus:ring-blue-600 ${
                          hasCellError(row, 'orderQty')
                            ? 'bg-rose-50 border-rose-500 text-rose-800 font-semibold'
                            : 'bg-white border-slate-300 text-slate-800 font-semibold'
                        }`}
                      />
                    </td>

                    <td className="py-2.5 px-3">
                      <DateInputDdMmYyyy
                        allowRawInvalid
                        value={row.targetEtd ? String(row.targetEtd).split('T')[0] : ''}
                        onChange={(val) => handleCellChange(idx, 'targetEtd', val)}
                        className={`w-full px-3 py-1.5 text-sm rounded-lg border focus:outline-none focus:ring-2 focus:ring-blue-600 ${
                          hasCellError(row, 'targetEtd')
                            ? 'bg-rose-50 border-rose-500 text-rose-800 font-semibold'
                            : 'bg-white border-slate-300 text-slate-800'
                        }`}
                      />
                    </td>

                    <td className="py-2.5 px-3">
                      <select
                        value={row.fscRequired ? 'true' : 'false'}
                        onChange={(e) =>
                          handleCellChange(idx, 'fscRequired', e.target.value === 'true')
                        }
                        className="w-full px-2.5 py-1.5 text-sm rounded-lg border border-slate-300 bg-white font-medium focus:outline-none focus:ring-2 focus:ring-blue-600"
                      >
                        <option value="true">FSC 100%</option>
                        <option value="false">Không</option>
                      </select>
                    </td>

                    <td className="py-2.5 px-3 min-w-[200px]">
                        {(() => {
                          const imgUrl = getRowImageUrl(row);
                          const drawingTitle = row.technicalDrawingName || 'Ảnh bản vẽ';
                          if (imgUrl) {
                            return (
                              <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 hover:border-blue-400 rounded-lg p-1 transition group">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setZoomScale(1);
                                    setModalPreview({
                                      isOpen: true,
                                      rowIndex: idx,
                                      imageUrl: imgUrl,
                                      title: drawingTitle,
                                      sku: row.productSku || `Dòng ${idx + 1}`,
                                      desc: row.productDescription || '',
                                    });
                                  }}
                                  onMouseEnter={(e) => {
                                    const rect = e.currentTarget.getBoundingClientRect();
                                    const isTop = rect.top > 240;
                                    setHoverPreview({
                                      visible: true,
                                      x: Math.max(10, Math.min(rect.left, window.innerWidth - 240)),
                                      y: isTop ? rect.top - 8 : rect.bottom + 8,
                                      placement: isTop ? 'top' : 'bottom',
                                      imageUrl: imgUrl,
                                      title: drawingTitle,
                                    });
                                  }}
                                  onMouseLeave={() => setHoverPreview(null)}
                                  className="flex items-center gap-2 flex-1 min-w-0 text-left cursor-pointer"
                                  title="Nhấn để phóng to ảnh bản vẽ"
                                >
                                  <img
                                    src={imgUrl}
                                    alt={drawingTitle}
                                    className="w-7 h-7 rounded object-cover border border-slate-200 shrink-0 bg-white"
                                  />
                                  <span className="text-xs font-mono font-medium text-slate-700 truncate block max-w-[110px]">
                                    {drawingTitle}
                                  </span>
                                </button>

                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleRemoveRowImage(idx);
                                  }}
                                  className="w-5 h-5 rounded hover:bg-rose-100 hover:text-rose-600 text-slate-400 flex items-center justify-center text-xs transition cursor-pointer shrink-0"
                                  title="Xóa ảnh bản vẽ này"
                                >
                                  ✕
                                </button>
                              </div>
                            );
                          }

                          return (
                            <button
                              type="button"
                              onClick={() => handleTriggerAddRowImage(idx)}
                              className="w-full py-1.5 px-2.5 rounded-lg border border-dashed border-blue-300 hover:border-blue-500 bg-blue-50/50 hover:bg-blue-50 text-blue-600 text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer"
                            >
                              <svg className="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v16m8-8H4" />
                              </svg>
                              <span>Thêm ảnh</span>
                            </button>
                          );
                        })()}
                      </td>

                    <td className="py-2.5 px-3 text-center">
                      <button
                        type="button"
                        onClick={() => handleDeleteRowAt(idx)}
                        title="Xóa dòng này"
                        className="text-slate-400 hover:text-rose-600 transition p-1.5 cursor-pointer"
                      >
                        <svg className="w-4 h-4 mx-auto" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                        </svg>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Hidden file input để chọn ảnh bản vẽ cho từng dòng */}
      <input
        ref={rowImageInputRef}
        type="file"
        accept="image/*"
        onChange={handleRowImageSelected}
        className="hidden"
      />

      {/* Hover preview tooltip */}
      {hoverPreview?.visible && (
        <div
          style={{
            position: 'fixed',
            left: `${hoverPreview.x}px`,
            top: hoverPreview.placement === 'bottom' ? `${hoverPreview.y}px` : undefined,
            bottom: hoverPreview.placement === 'top' ? `${window.innerHeight - hoverPreview.y}px` : undefined,
          }}
          className="z-50 pointer-events-none w-56 bg-white rounded-xl shadow-2xl border border-slate-200 p-2 text-center"
        >
          <div className="w-full h-44 rounded-lg overflow-hidden bg-slate-100 border border-slate-100 flex items-center justify-center">
            <img
              src={hoverPreview.imageUrl}
              alt={hoverPreview.title}
              className="max-w-full max-h-full object-contain"
            />
          </div>
          <div className="mt-1.5 px-1 flex items-center justify-between text-[11px] text-slate-500">
            <span className="truncate max-w-[130px] font-mono text-slate-700 font-semibold">{hoverPreview.title}</span>
            <span className="text-blue-600 font-medium">Click xem lớn</span>
          </div>
        </div>
      )}

      {/* Modal xem lớn ảnh bản vẽ kỹ thuật có hỗ trợ thu phóng và xoay/kéo */}
      {modalPreview?.isOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-[2px]"
          onClick={() => setModalPreview(null)}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-[96vw] max-w-6xl h-[88vh] overflow-hidden flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <TransformWrapper
              initialScale={1}
              minScale={0.5}
              maxScale={4}
              centerOnInit={true}
              wheel={{ step: 0.001 }}
              doubleClick={{ step: 0.25 }}
              onTransform={(_ref, state) => setZoomScale(state.scale)}
            >
              {({ zoomIn, zoomOut, resetTransform }) => (
                <>
                  <div className="px-6 py-3 border-b border-slate-200 flex items-center justify-between bg-slate-50 shrink-0">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                        <span>Bản vẽ kỹ thuật:</span>
                        <span className="font-mono text-blue-600 font-semibold">{modalPreview.title}</span>
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Mã SKU: <span className="font-semibold text-slate-700">{modalPreview.sku}</span>
                        {modalPreview.desc ? ` — ${modalPreview.desc}` : ''}
                      </p>
                    </div>

                    {/* Bộ công cụ thu phóng ảnh tối giản */}
                    <div className="flex items-center gap-2">
                      <div className="flex items-center bg-white border border-slate-300 rounded-lg shadow-xs overflow-hidden text-xs">
                        <button
                          type="button"
                          onClick={() => zoomOut(0.15)}
                          title="Thu nhỏ"
                          className="w-8 h-8 flex items-center justify-center font-bold text-slate-700 hover:bg-slate-100 transition cursor-pointer select-none text-base"
                        >
                          −
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            resetTransform();
                            setZoomScale(1);
                          }}
                          title="Bấm để đặt lại 100%"
                          className="px-2.5 h-8 flex items-center justify-center font-mono font-semibold text-slate-700 hover:bg-slate-100 border-x border-slate-200 transition cursor-pointer select-none"
                        >
                          {Math.round(zoomScale * 100)}%
                        </button>
                        <button
                          type="button"
                          onClick={() => zoomIn(0.15)}
                          title="Phóng to"
                          className="w-8 h-8 flex items-center justify-center font-bold text-slate-700 hover:bg-slate-100 transition cursor-pointer select-none text-base"
                        >
                          +
                        </button>
                      </div>

                      <div className="h-6 w-px bg-slate-300 mx-1" />

                      <button
                        type="button"
                        onClick={() => setModalPreview(null)}
                        className="w-8 h-8 flex items-center justify-center text-slate-400 hover:text-slate-700 hover:bg-slate-200 rounded-lg transition cursor-pointer text-sm font-semibold"
                        title="Đóng"
                      >
                        ✕
                      </button>
                    </div>
                  </div>

                  {/* Vùng xem ảnh có hỗ trợ pan/zoom */}
                  <div className="relative flex-1 bg-zinc-200 overflow-hidden flex items-center justify-center select-none">
                    <TransformComponent
                      wrapperClass="!w-full !h-full flex items-center justify-center cursor-grab active:cursor-grabbing"
                      contentClass="!w-full !h-full flex items-center justify-center"
                    >
                      <img
                        src={modalPreview.imageUrl}
                        alt={modalPreview.title}
                        className="max-w-[85vw] max-h-[70vh] object-contain rounded shadow-lg bg-white"
                        draggable={false}
                      />
                    </TransformComponent>
                  </div>
                </>
              )}
            </TransformWrapper>

            <div className="px-6 py-3.5 border-t border-slate-200 flex items-center justify-between bg-white shrink-0">
              <button
                type="button"
                onClick={() => {
                  const rowIdx = modalPreview.rowIndex;
                  setModalPreview(null);
                  handleRemoveRowImage(rowIdx);
                }}
                className="px-3.5 py-2 text-xs font-semibold text-rose-600 hover:bg-rose-50 border border-rose-200 rounded-lg transition cursor-pointer"
              >
                Xóa ảnh này
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const rowIdx = modalPreview.rowIndex;
                    setModalPreview(null);
                    handleTriggerAddRowImage(rowIdx);
                  }}
                  className="px-3.5 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition cursor-pointer"
                >
                  Đổi ảnh khác
                </button>
                <button
                  type="button"
                  onClick={() => setModalPreview(null)}
                  className="px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition cursor-pointer"
                >
                  Đóng
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
