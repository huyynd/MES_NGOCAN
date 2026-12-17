// backend/src/core/lib/dates.js — ngày theo GIỜ VIỆT NAM (đồng bộ với todayYmd ở src/ui.js của FE).
// G2: new Date().toISOString().slice(0,10) là ngày UTC → trước 7h sáng giờ VN bị lùi 1 ngày.
const VN_TZ = 'Asia/Ho_Chi_Minh';
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: VN_TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

// 'YYYY-MM-DD' của hôm nay (hoặc của mốc d) theo giờ VN
const vnToday = (d = new Date()) => fmt.format(d);

/**
 * P2-03 — Mốc ngày theo GIỜ VN để lọc cột `timestamptz` DẠNG KHOẢNG (dùng được index).
 * Trả ra ĐOẠN SQL nhận một tham số ('$1', '$2'…) chứa ngày 'YYYY-MM-DD':
 *   cột >= vnDayStart('$1')   → từ 00:00 giờ VN của ngày đó
 *   cột <  vnDayEnd('$2')     → đến TRƯỚC 00:00 giờ VN của ngày SAU (tức tính trọn ngày '$2')
 * KHÔNG viết `(cột AT TIME ZONE 'Asia/Ho_Chi_Minh')::date >= $1` — ép kiểu CỘT làm Postgres không
 * dùng được index, phải quét toàn bảng.
 * `::timestamp AT TIME ZONE` biến "00:00 không kèm múi giờ" thành đúng thời điểm 00:00 ở VN.
 * Chỉ ghép tham số ($n) và hằng VN_TZ — không bao giờ ghép giá trị người dùng vào chuỗi.
 */
const vnDayStart = (param) => `((${param})::date::timestamp AT TIME ZONE '${VN_TZ}')`;
const vnDayEnd = (param) => `(((${param})::date + 1)::timestamp AT TIME ZONE '${VN_TZ}')`;

module.exports = { VN_TZ, vnToday, vnDayStart, vnDayEnd };
