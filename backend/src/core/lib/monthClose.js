// backend/src/core/lib/monthClose.js
// CHỐT CUỐI THÁNG — NGUỒN DUY NHẤT của khoảng ngày mở chốt và của đợt chốt lệnh.
// Dùng chung: Đội B (đóng lệnh SX) và Đội C (đóng đơn hàng) — đừng viết lại kiểm ngày ở controller.
//
// Quy ước đã chốt với chủ dự án (spec 2026-12-01):
//   • Khoảng ngày = từ "Ngày mở chốt lệnh cuối tháng" (app_settings.month_close_open_day) đến HẾT ngày cuối tháng.
//     Ngày cấu hình > số ngày của tháng → kẹp về ngày cuối tháng (cấu hình 31, tháng 2 → 28). KẸP CHỈ Ở ĐÂY.
//   • Khoảng ngày CHỈ chặn thao tác ĐÓNG (lệnh và đơn). "Hủy hoàn thành" và xem lịch sử đợt chốt
//     KHÔNG gọi assertCloseWindow — chỉ kiểm quyền close_period (quyết định 9).
//   • Ngày lấy theo GIỜ VIỆT NAM trên server, không tin ngày của client.
//   • Mỗi tháng = một đợt chốt (production_closing_periods.period_month = ngày 01 của tháng).
//   • "Chưa xử lý" = KHÔNG CÓ DÒNG trong production_closing_reviews (không có mã riêng).

const { vnToday } = require('./dates');
const { getAppSettings } = require('./settings');
const { userName } = require('../requestContext');

/** Lỗi ngoài khoảng ngày mở chốt → controller trả 400. */
class CloseWindowError extends Error {
  constructor(message) { super(message); this.name = 'CloseWindowError'; this.status = 400; }
}

const dmy = (ymd) => ymd.split('-').reverse().join('/');
const pad2 = (n) => String(n).padStart(2, '0');

/**
 * Khoảng ngày mở chốt của THÁNG chứa `now` (giờ VN). THUẦN — không chạm CSDL.
 * @param {object} settings kết quả getAppSettings(conn) — dùng settings.month_close_open_day
 * @param {Date} now
 * @returns {{ open:boolean, open_day:number, today:string, from:string, to:string, month:string }}
 *   open_day = ngày đã kẹp · today / from / to = 'YYYY-MM-DD' giờ VN · to = ngày cuối tháng
 *   month = 'YYYY-MM-01' (khóa đợt chốt) · open = (today >= from)
 */
function closeWindow(settings, now = new Date()) {
  const today = vnToday(now);
  const [y, m] = today.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate(); // tháng m, ngày 0 = ngày cuối tháng m
  const raw = Number(settings && settings.month_close_open_day);
  const wanted = Number.isFinite(raw) ? Math.trunc(raw) : 25;
  const open_day = Math.min(Math.max(wanted, 1), daysInMonth); // KẸP về ngày cuối tháng — chỉ ở đây
  const from = `${y}-${pad2(m)}-${pad2(open_day)}`;
  const to = `${y}-${pad2(m)}-${pad2(daysInMonth)}`;
  return { open: today >= from, open_day, today, from, to, month: `${y}-${pad2(m)}-01` };
}

/** Bản không ném, chỉ hỏi (cho API danh sách / hiển thị). */
async function closeWindowOpen(conn, now = new Date()) {
  return closeWindow(await getAppSettings(conn), now);
}

/**
 * CỔNG DUY NHẤT cho thao tác ĐÓNG (lệnh và đơn): ngoài khoảng ngày thì ném CloseWindowError (400).
 * Trả về window để controller gắn vào response.
 */
async function assertCloseWindow(conn, now = new Date()) {
  const win = await closeWindowOpen(conn, now);
  if (!win.open) {
    throw new CloseWindowError(
      `Chỉ chốt lệnh / đơn được từ ngày ${dmy(win.from)} đến hết ngày ${dmy(win.to)}. Hôm nay là ${dmy(win.today)}. `
      + 'Cần chốt sớm hơn thì sửa "Ngày mở chốt lệnh cuối tháng" ở Cài đặt hệ thống.');
  }
  return win;
}

/** Gọi trong catch của controller: CloseWindowError → 400, trả true. */
function closeWindowErrorResponse(res, err) {
  if (!(err instanceof CloseWindowError)) return false;
  // code để frontend phân biệt 'ngoài khoảng ngày chốt' với các lỗi 400 khác (cùng lối code: 'RUNNING_TASKS').
  res.status(err.status).json({ code: 'CLOSE_WINDOW', message: err.message });
  return true;
}

// ───────── Đợt chốt lệnh (chỉ Đội B dùng) ─────────

/** 'YYYY-MM-01' của tháng hiện tại theo giờ VN — khóa của đợt chốt. */
function currentPeriodMonth(now = new Date()) {
  return vnToday(now).slice(0, 7) + '-01';
}

/**
 * Lấy (hoặc tạo) đợt chốt của tháng hiện tại. period_month UNIQUE → upsert an toàn khi 2 người bấm cùng lúc.
 * @returns {Promise<{id: string, period_month: string}>}
 */
async function ensurePeriod(client, user, now = new Date()) {
  const month = currentPeriodMonth(now);
  const row = (await client.query(
    `INSERT INTO production_closing_periods (period_month, created_by, created_by_name)
     VALUES ($1::date, $2, $3)
     ON CONFLICT (period_month) DO UPDATE SET updated_at = now()
     RETURNING id, period_month::text AS period_month`,
    [month, user?.id || null, userName(user)])).rows[0];
  return row;
}

/** Ghi / ghi đè kết quả duyệt của một lệnh trong đợt (lưu nháp: reason cho NULL). */
async function upsertReview(client, { periodId, productionOrderId, decision, reason = null, snapshot = {}, user = null }) {
  return (await client.query(
    `INSERT INTO production_closing_reviews
       (period_id, production_order_id, decision, reason, snapshot, decided_by, decided_by_name)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7)
     ON CONFLICT (period_id, production_order_id) DO UPDATE
       SET decision = EXCLUDED.decision, reason = EXCLUDED.reason, snapshot = EXCLUDED.snapshot,
           decided_by = EXCLUDED.decided_by, decided_by_name = EXCLUDED.decided_by_name, decided_at = now()
     RETURNING id, decision, reason, decided_by_name, decided_at`,
    [periodId, productionOrderId, decision, reason, JSON.stringify(snapshot || {}),
      user?.id || null, userName(user)])).rows[0];
}

/**
 * Xoá kết quả duyệt của lệnh trong đợt THÁNG HIỆN TẠI (→ về "chưa xử lý", tính lại vào N).
 * Đợt các tháng cũ giữ nguyên làm lịch sử.
 * Q3/S1-22: trả về CẢ dòng đã xoá để `reopen` chụp vào nhật ký TRƯỚC khi nó mất hẳn.
 * @returns {Promise<{count: number, rows: object[]}>}
 */
async function deleteReviewCurrentMonth(client, productionOrderId, now = new Date()) {
  const r = await client.query(
    `DELETE FROM production_closing_reviews r USING production_closing_periods p
      WHERE r.period_id = p.id AND p.period_month = $1::date AND r.production_order_id = $2
      RETURNING r.id, r.period_id, r.decision, r.reason, r.snapshot,
                r.decided_by, r.decided_by_name, r.decided_at`,
    [currentPeriodMonth(now), productionOrderId]);
  return { count: r.rowCount, rows: r.rows };
}

/**
 * Q3 / S1-22 — Ghi 1 dòng NHẬT KÝ đóng / hủy đóng lệnh. CHỈ GHI THÊM: không UPDATE, không DELETE.
 *
 * Vì sao cần: hủy đóng đưa 5 cột cờ trên `production_orders` về NULL và xoá dòng duyệt, nên lệnh
 * bị đóng rồi hủy KHÔNG còn dấu vết nào — mà việc đó làm ĐỔI SỐ báo cáo sản lượng tháng đã chốt.
 *
 * Luôn gọi bằng CHÍNH `client` của transaction đóng/hủy: việc thành công thì chắc chắn có vết,
 * rollback thì không để lại vết rác. Một định nghĩa cho một quy tắc (luật 10) — mọi chỗ ghi nhật
 * ký đóng lệnh đi qua hàm này.
 *
 * @param {'dong'|'huy_dong'} action
 */
async function logClosing(client, {
  productionOrderId, orderCode = null, action, closeReason = null, closeNote = null,
  statusBefore = null, statusAfter = null, closedAtBefore = null, closedByNameBefore = null,
  affectedMonth = null, reviewSnapshot = {}, user = null,
}) {
  return (await client.query(
    `INSERT INTO production_closing_logs
       (production_order_id, order_code, action, close_reason, close_note, status_before, status_after,
        closed_at_before, closed_by_name_before, affected_month, review_snapshot,
        created_by, created_by_name)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13)
     RETURNING id, created_at`,
    [productionOrderId, orderCode, action, closeReason, closeNote, statusBefore, statusAfter,
      closedAtBefore, closedByNameBefore, affectedMonth, JSON.stringify(reviewSnapshot || {}),
      user?.id || null, userName(user)])).rows[0];
}

/**
 * Ghi 1 dòng nhật ký đóng / "hủy hoàn thành" ĐƠN HÀNG vào sales_order_close_log.
 * Chốt 2026-12-05 (D9). Đặt cạnh logClosing() vì CÙNG một quy tắc ghi (luật 10): chỉ-ghi-thêm,
 * ghi bằng CHÍNH client của transaction đóng/hủy → việc thành công thì chắc có vết, rollback thì
 * không để lại vết rác. Hai bảng vẫn riêng (xem plan §2: đơn hàng có unshipped_snapshot, lệnh sản
 * xuất có review_snapshot; bảng đơn đã có dữ liệu thật trên PRD, gộp là chuyển dữ liệu vô ích).
 * closedAtBefore / closedByNameBefore: chỉ dòng 'reopen' có — chụp TRƯỚC khi UPDATE đưa 2 cột đó
 * trên sales_orders về NULL. Không có affected_month: hủy hoàn thành đơn không đổi số báo cáo nào.
 */
async function logSalesOrderClosing(client, {
  salesOrderId, action, closeReason = null, note = null,
  statusBefore = null, statusAfter = null, closedAtBefore = null, closedByNameBefore = null,
  unshippedSnapshot = [], user = null,
}) {
  return (await client.query(
    `INSERT INTO sales_order_close_log
       (sales_order_id, action, close_reason, note, status_before, status_after,
        closed_at_before, closed_by_name_before, unshipped_snapshot, acted_by, acted_by_name)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11)
     RETURNING id, acted_at`,
    [salesOrderId, action, closeReason, note, statusBefore, statusAfter,
      closedAtBefore, closedByNameBefore, JSON.stringify(unshippedSnapshot || []),
      user?.id || null, userName(user)])).rows[0];
}

module.exports = {
  closeWindow, closeWindowOpen, assertCloseWindow, closeWindowErrorResponse, CloseWindowError,
  currentPeriodMonth, ensurePeriod, upsertReview, deleteReviewCurrentMonth, logClosing, logSalesOrderClosing,
  // Bí danh cho Đội C (brief của C đặt tên hàm hỏi-không-ném là isCloseWindowOpen) — CÙNG một hàm.
  isCloseWindowOpen: closeWindowOpen,
};
