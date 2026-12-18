using System.Globalization;
using System.Text.RegularExpressions;

namespace WMMS.Application.Common.Helpers;

/// <summary>
/// Bộ công cụ chuẩn hóa &amp; quy đổi Đơn vị tính (UOM Conversion Helper) chuyên dụng cho ngành sản xuất nội thất gỗ (MES).
/// Hỗ trợ:
/// 1. Tính thể tích gỗ khối (<c>m³</c> / CBM) từ kích thước phôi hộp chữ nhật (<c>Dài x Rộng x Dày</c>) theo đơn vị <c>cm</c> hoặc <c>mm</c>/<c>li</c>.
/// 2. Tính thể tích phôi gỗ tiện tròn (<c>phi / Ø</c>), phôi vuông (<c>Vuông X</c>) và mặt tròn không ghi cột dài (<c>D x D x T</c>).
/// 3. Tính diện tích ván công nghiệp / màng bọc (<c>m²</c>) từ chiều dài và bản rộng.
/// 4. Chuẩn hóa làm tròn theo đơn vị rời rạc (<c>Cái, Tấm, PCS, Bộ...</c>) và đơn vị liên tục (<c>M3, M2, LITER...</c>).
/// </summary>
public static class UomConversionHelper
{
    private static readonly Regex PhiOrSquareRegex = new(
        @"(?:phi|ø|vuông|vuong|chốt|chot)\s*(?<D>\d+(?:[.,]\d+)?)",
        RegexOptions.Compiled | RegexOptions.IgnoreCase);

    private static readonly Regex DimensionValueRegex = new(
        @"(?<NUM>\d+(?:[.,]\d+)?)\s*(?<UNIT>mm|cm|li|ly|m)?",
        RegexOptions.Compiled | RegexOptions.IgnoreCase);

    /// <summary>
    /// Tính thể tích 1 phôi gỗ hộp chữ nhật (<c>m³</c>) từ kích thước Dài x Rộng x Dày (đơn vị: <c>cm</c>).
    /// Công thức: <c>V (m³) = (L_cm * W_cm * T_cm) / 1,000,000</c>.
    /// </summary>
    public static decimal CalculateWoodVolumeM3FromCm(decimal lengthCm, decimal widthCm, decimal thicknessCm, int piecesPerUnit = 1)
    {
        if (lengthCm <= 0 || widthCm <= 0 || thicknessCm <= 0 || piecesPerUnit <= 0)
        {
            return 0m;
        }

        var volumeSingleM3 = (lengthCm * widthCm * thicknessCm) / 1_000_000m;
        return Math.Round(volumeSingleM3 * piecesPerUnit, 6);
    }

    /// <summary>
    /// Tính thể tích 1 phôi gỗ hộp chữ nhật (<c>m³</c>) từ kích thước Dài x Rộng x Dày (đơn vị: <c>mm</c>).
    /// Công thức: <c>V (m³) = (L_mm * W_mm * T_mm) / 1,000,000,000</c>.
    /// </summary>
    public static decimal CalculateWoodVolumeM3FromMm(decimal lengthMm, decimal widthMm, decimal thicknessMm, int piecesPerUnit = 1)
    {
        if (lengthMm <= 0 || widthMm <= 0 || thicknessMm <= 0 || piecesPerUnit <= 0)
        {
            return 0m;
        }

        var volumeSingleM3 = (lengthMm * widthMm * thicknessMm) / 1_000_000_000m;
        return Math.Round(volumeSingleM3 * piecesPerUnit, 6);
    }

    /// <summary>
    /// Tính thể tích phôi gỗ tiện tròn hoặc phôi vuông (<c>m³</c>, ví dụ chân ghế tiện tròn <c>dài 37cm, phi 3.5cm</c> hoặc cột <c>190cm, Vuông 2.3</c>).
    /// Trong thực tế xưởng mộc, phôi gỗ trước khi tiện tròn được xẻ từ phôi vuông ngoại tiếp (<c>D x D x L</c>),
    /// do đó thể tích tiêu hao gỗ thực tế tính theo phôi vuông <c>(D_cm * D_cm * L_cm) / 1,000,000</c>.
    /// </summary>
    public static decimal CalculateRoundTurnedWoodVolumeM3FromCm(decimal lengthCm, decimal diameterCm, int piecesPerUnit = 1)
    {
        if (lengthCm <= 0 || diameterCm <= 0 || piecesPerUnit <= 0)
        {
            return 0m;
        }

        var blankSquareVolumeM3 = (lengthCm * diameterCm * diameterCm) / 1_000_000m;
        return Math.Round(blankSquareVolumeM3 * piecesPerUnit, 6);
    }

    /// <summary>
    /// Tính diện tích bề mặt màng bọc / ván (<c>m²</c>) từ kích thước Dài x Rộng (đơn vị: <c>cm</c>).
    /// Công thức: <c>S (m²) = (L_cm * W_cm) / 10,000</c>.
    /// </summary>
    public static decimal CalculateSheetAreaM2FromCm(decimal lengthCm, decimal widthCm, int piecesPerUnit = 1)
    {
        if (lengthCm <= 0 || widthCm <= 0 || piecesPerUnit <= 0)
        {
            return 0m;
        }

        var areaSingleM2 = (lengthCm * widthCm) / 10_000m;
        return Math.Round(areaSingleM2 * piecesPerUnit, 4);
    }

    /// <summary>
    /// Phân tích chuỗi kích thước hỗn hợp trong sổ kỹ thuật xưởng mộc sang đơn vị chuẩn <c>cm</c>.
    /// Hỗ trợ hậu tố tường minh (<c>9mm</c>, <c>9li</c>, <c>5mm</c>, <c>0.1mm</c>, <c>2.1cm</c>) lẫn tiền tố (<c>H9.7</c>, <c>cao 13</c>, <c>dài55</c>).
    /// Nếu không ghi hậu tố, áp dụng đơn vị mặc định (<c>cm</c> hoặc <c>mm</c>).
    /// </summary>
    public static bool TryParseDimensionToCm(string? rawText, string defaultUnit, out decimal valueCm)
    {
        valueCm = 0m;
        if (string.IsNullOrWhiteSpace(rawText))
        {
            return false;
        }

        var text = rawText.Trim();
        // Bỏ qua các giá trị lỗi công thức Excel hoặc định dạng quy cách ốc vít dạng "8x30", "6x50"
        if (text.StartsWith('#') || Regex.IsMatch(text, @"^\d+(?:[.,]\d+)?\s*[xX*]\s*\d+"))
        {
            return false;
        }

        var match = DimensionValueRegex.Match(text);
        if (!match.Success)
        {
            return false;
        }

        var numStr = match.Groups["NUM"].Value.Replace(',', '.');
        if (!decimal.TryParse(numStr, NumberStyles.Any, CultureInfo.InvariantCulture, out var parsed) || parsed <= 0)
        {
            return false;
        }

        var unit = match.Groups["UNIT"].Value.ToLowerInvariant();
        if (unit is "mm" or "li" or "ly")
        {
            valueCm = parsed / 10m;
            return true;
        }

        if (unit == "cm")
        {
            valueCm = parsed;
            return true;
        }

        if (unit == "m")
        {
            valueCm = parsed * 100m;
            return true;
        }

        var isDefaultMm = string.Equals(defaultUnit?.Trim(), "mm", StringComparison.OrdinalIgnoreCase);
        valueCm = isDefaultMm ? parsed / 10m : parsed;
        return true;
    }

    /// <summary>
    /// Phân tích giá trị cột "Bản rộng" trong bảng BOM thực tế của xưởng (hỗ trợ số thuần <c>40.0</c>, đường kính <c>phi 3.5</c>, phôi vuông <c>Vuông 2.3</c>).
    /// </summary>
    public static bool TryParseWidthOrDiameterCm(string? rawWidthText, out decimal valueCm, out bool isRoundPhi)
    {
        return TryParseWidthOrDiameterCm(rawWidthText, "cm", out valueCm, out isRoundPhi);
    }

    /// <summary>
    /// Phân tích giá trị cột "Bản rộng" kèm đơn vị mặc định (<c>cm</c> hoặc <c>mm</c>), hỗ trợ <c>phi X</c>, <c>Vuông X</c>, <c>9mm</c>/<c>9li</c>.
    /// </summary>
    public static bool TryParseWidthOrDiameterCm(string? rawWidthText, string defaultUnit, out decimal valueCm, out bool isSquareOrRound)
    {
        valueCm = 0m;
        isSquareOrRound = false;

        if (string.IsNullOrWhiteSpace(rawWidthText))
        {
            return false;
        }

        var text = rawWidthText.Trim();
        var match = PhiOrSquareRegex.Match(text);
        if (match.Success)
        {
            isSquareOrRound = true;
            var numStr = match.Groups["D"].Value.Replace(',', '.');
            if (!decimal.TryParse(numStr, NumberStyles.Any, CultureInfo.InvariantCulture, out var parsed) || parsed <= 0)
            {
                return false;
            }

            // Quy ước "Chốt 15" / "Chốt 8" là đường kính mm -> quy đổi cm; còn lại theo đơn vị mặc định (hoặc hậu tố mm/li)
            var lower = text.ToLowerInvariant();
            if (lower.Contains("chốt") || lower.Contains("chot") || lower.Contains("mm") || lower.Contains("li"))
            {
                valueCm = parsed / 10m;
            }
            else
            {
                var isDefaultMm = string.Equals(defaultUnit?.Trim(), "mm", StringComparison.OrdinalIgnoreCase);
                valueCm = isDefaultMm ? parsed / 10m : parsed;
            }

            return valueCm > 0;
        }

        return TryParseDimensionToCm(text, defaultUnit, out valueCm);
    }

    /// <summary>
    /// Quy đổi định mức từ thông số chi tiết phôi (<c>Dài, Bản, Dầy, Số thanh/1 SP</c> trong sổ bóc tách xưởng)
    /// sang đơn vị tính chuẩn của danh mục vật tư (<c>M3</c>, <c>M2</c>, <c>SHEET</c>, <c>Tấm</c>, <c>Cái</c>, <c>PCS</c>).
    /// Lưu ý: Các chi tiết thành phẩm/phụ kiện mua rời theo <c>Cái</c> / <c>Tấm</c> / <c>PCS</c> (như Gương, Giấy Dán, Kính, Khung sắt...)
    /// giữ nguyên số lượng chi tiết trên 1 sản phẩm (<paramref name="piecesPerUnit"/>), không quy đổi diện tích hay chia khổ ván.
    /// </summary>
    public static decimal ConvertComponentSpecToMaterialUom(
        string targetUom,
        decimal? lengthCm,
        string? widthOrPhiText,
        decimal? thicknessCm,
        decimal piecesPerUnit,
        string defaultDimensionUnit = "cm")
    {
        if (piecesPerUnit <= 0)
        {
            return 0m;
        }

        var uom = (targetUom ?? string.Empty).Trim().ToLowerInvariant();
        var hasLength = lengthCm is > 0;
        var hasWidth = TryParseWidthOrDiameterCm(widthOrPhiText, defaultDimensionUnit, out var widthCm, out var isSquareOrRound);
        var hasThickness = thicknessCm is > 0;

        // 1. Vật tư quản lý theo thể tích gỗ nguyên liệu (M3)
        if (uom is "m3" or "m³" or "cbm")
        {
            // Phôi tiện tròn (phi X) hoặc phôi vuông (Vuông X) có chiều dài L
            if (hasLength && hasWidth && isSquareOrRound)
            {
                var volSquareOrRound = CalculateRoundTurnedWoodVolumeM3FromCm(lengthCm!.Value, widthCm, 1) * piecesPerUnit;
                return Math.Max(0.0001m, Math.Round(volSquareOrRound, 4));
            }

            // Mặt bàn tròn (cột Dài để trống, cột Bản ghi "phi 40", cột Dày ghi "2") -> phôi vuông ngoại tiếp D x D x T
            if (!hasLength && hasWidth && isSquareOrRound && hasThickness)
            {
                var volRoundTop = CalculateWoodVolumeM3FromCm(widthCm, widthCm, thicknessCm!.Value, 1) * piecesPerUnit;
                return Math.Max(0.0001m, Math.Round(volRoundTop, 4));
            }

            // Phôi hộp chữ nhật tiêu chuẩn L x W x T
            if (hasLength && hasWidth && hasThickness)
            {
                var volBox = CalculateWoodVolumeM3FromCm(lengthCm!.Value, widthCm, thicknessCm!.Value, 1) * piecesPerUnit;
                return Math.Max(0.0001m, Math.Round(volBox, 4));
            }
        }

        // 2. Vật tư nguyên liệu dạng cuộn/màng quản lý theo diện tích (M2, ví dụ màng xốp PE Foam)
        if (uom is "m2" or "m²")
        {
            if (hasLength && hasWidth)
            {
                var area = CalculateSheetAreaM2FromCm(lengthCm!.Value, widthCm, 1) * piecesPerUnit;
                return Math.Max(0.0001m, Math.Round(area, 4));
            }

            if (!hasLength && hasWidth && isSquareOrRound)
            {
                var areaSquare = CalculateSheetAreaM2FromCm(widthCm, widthCm, 1) * piecesPerUnit;
                return Math.Max(0.0001m, Math.Round(areaSquare, 4));
            }
        }

        // 3. Ván gỗ công nghiệp khổ lớn chuẩn 1220x2440mm (mã ĐVT "SHEET" trong Master Data)
        if (uom is "sheet")
        {
            if (hasLength && hasWidth)
            {
                const decimal standardBoardAreaM2 = 2.9768m; // Khổ ván tiêu chuẩn 1220 x 2440 mm
                var area = CalculateSheetAreaM2FromCm(lengthCm!.Value, widthCm, 1) * piecesPerUnit;
                return Math.Max(0.01m, Math.Round(area / standardBoardAreaM2, 4));
            }
        }

        // 4. Các đơn vị đếm rời rạc (Cái, Tấm, PCS, Bộ, Cặp...) -> lấy đúng số lượng chi tiết trên 1 SP
        return Math.Round(piecesPerUnit, 4);
    }

    private static readonly HashSet<string> DiscreteUnits = new(StringComparer.OrdinalIgnoreCase)
    {
        "PCS", "PC", "PIECE", "PIECES",
        "CÁI", "CAI", "CHIẾC", "CHIEC",
        "CẶP", "CAP", "PAIR", "PAIRS",
        "BỘ", "BO", "SET", "SETS",
        "THÙNG", "THUNG", "BOX", "CARTON",
        "TẤM", "TAM", "SHEET", "SHEETS",
        "THANH", "BAR", "UNIT", "UNITS",
        "EA", "EACH", "CHAI", "CAN", "LON",
        "CUỘN", "CUON", "ROLL"
    };

    /// <summary>
    /// Xác định đơn vị tính đếm rời rạc (cái, tấm, chiếc, cặp, bộ, PCS...) bắt buộc làm tròn lên số nguyên.
    /// Các đơn vị đo lường liên tục (m³, lít, m², kg, m...) giữ 4 chữ số thập phân.
    /// </summary>
    public static bool IsDiscreteUnit(string? unitOfMeasure)
    {
        if (string.IsNullOrWhiteSpace(unitOfMeasure))
        {
            return false;
        }

        return DiscreteUnits.Contains(unitOfMeasure.Trim());
    }

    /// <summary>
    /// Chuẩn hóa làm tròn số lượng vật tư theo Đơn vị tính (UOM):
    /// - Đơn vị đếm rời rạc (PCS, Cái, Tấm, chiếc, cặp, bộ...): làm tròn lên số nguyên (<c>Math.Ceiling</c>, ví dụ 124.1 -&gt; 125).
    /// - Đơn vị thể tích/diện tích/khối lượng (M3, LITER, M2, KG...): làm tròn 4 chữ số thập phân.
    /// </summary>
    public static decimal RoundQuantityByUom(decimal quantity, string? unitOfMeasure)
    {
        if (quantity <= 0m)
        {
            return 0m;
        }

        if (IsDiscreteUnit(unitOfMeasure))
        {
            return Math.Ceiling(Math.Round(quantity, 6));
        }

        return Math.Round(quantity, 4);
    }
}
