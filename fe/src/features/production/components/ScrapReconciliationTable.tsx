import type { ScrapReplenishmentPreviewDataDto } from "../../dashboard/api/dashboardApi";

interface ScrapReconciliationTableProps {
  preview: ScrapReplenishmentPreviewDataDto;
}

const fmt = (v?: number | null) => {
  if (v === undefined || v === null || Number.isNaN(v)) return "0";
  return Number(v.toFixed(4)).toString();
};

/**
 * Bảng thống kê đối chiếu nhu cầu cấp bù phế phẩm theo định mức Tịnh, hao hụt BOM ban đầu và tồn kho.
 */
export default function ScrapReconciliationTable({
  preview,
}: ScrapReconciliationTableProps) {
  const scrapRate = preview.scrapRatePercent ?? 0;
  const rows = preview.materialRequirements || [];

  return (
    <div className="space-y-3">
      {/* Bảng thống kê đối chiếu chi tiết */}
      {rows.length > 0 && (
        <div className="overflow-x-auto border border-slate-200 rounded-xl">
          <table className="w-full text-[11px] text-left">
            <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
              <tr>
                <th className="py-2 px-2.5">Vật tư</th>
                <th className="py-2 px-2 text-right">Định mức / SP</th>
                <th className="py-2 px-2 text-right">SL sản phẩm lỗi</th>
                <th className="py-2 px-2 text-right">Nguyên liệu cho SP lỗi</th>
                <th className="py-2 px-2 text-right">
                  Hao hụt ({scrapRate}%)
                </th>
                <th className="py-2 px-2 text-right">
                  Số lượng nguyên liệu cần
                </th>
                <th className="py-2 px-2 text-right">
                  Số lượng lấy được trong kho
                </th>
                <th className="py-2 px-2.5 text-right">Thiếu cần mua</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((m) => (
                <tr key={m.materialId} className="hover:bg-slate-50/60">
                  <td className="py-2 px-2.5 font-semibold text-slate-800">
                    <div>{m.materialName}</div>
                    <div className="text-[10px] text-slate-400 font-mono">
                      {m.materialCode} • {m.unitOfMeasure}
                    </div>
                  </td>
                  <td className="py-2 px-2 text-right font-mono text-slate-700">
                    {fmt(m.netQtyPerUnit)}
                  </td>
                  <td className="py-2 px-2 text-right font-mono font-bold text-rose-600">
                    {preview.scrappedQty}
                  </td>
                  <td className="py-2 px-2 text-right font-mono font-bold text-slate-900">
                    {fmt(m.remakeNetQty ?? m.grossRequiredQty)}
                  </td>
                  <td className="py-2 px-2 text-right font-mono text-teal-700 font-semibold">
                    {fmt(m.initialScrapAllowanceQty ?? 0)}
                  </td>
                  <td className="py-2 px-2 text-right font-mono text-amber-700 font-bold">
                    {fmt(
                      m.netAdditionalRequiredQty ??
                        m.netAdditionalBeforeRoundingQty ??
                        0,
                    )}
                  </td>
                  <td className="py-2 px-2 text-right font-mono text-blue-700 font-semibold">
                    {fmt(m.allocatedFromStockQty)}
                  </td>
                  <td
                    className={`py-2 px-2.5 text-right font-mono font-extrabold ${
                      m.shortageQty > 0 ? "text-rose-600" : "text-slate-400"
                    }`}
                  >
                    {fmt(m.shortageQty)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
