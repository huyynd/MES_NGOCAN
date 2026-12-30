// KỲ BÁO CÁO — kiểm ngày và quy kỳ của Báo cáo giám đốc (2026-12-21: thêm khoảng ngày tùy chọn).
const isYmd = (v) => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v; // chặn 2026-02-30
};

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * Kỳ của /reports/director. Có from/to → 'custom' (phải đủ hai đầu, đúng ngày, from <= to);
 * không có → period = week | month tới hôm nay, như app/web bản cũ. Sai → { error }.
 */
function directorPeriod({ period, from, to } = {}, now = new Date()) {
  if (from !== undefined || to !== undefined) {
    if (!isYmd(from) || !isYmd(to) || from > to) return { error: 'Khoảng ngày không hợp lệ' };
    return { period: 'custom', from, to };
  }
  const start = period === 'week'
    ? new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7))
    : new Date(now.getFullYear(), now.getMonth(), 1);
  return { period: period === 'week' ? 'week' : 'month', from: ymd(start), to: ymd(now) };
}

module.exports = { isYmd, directorPeriod };
