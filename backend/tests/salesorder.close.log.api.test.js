// Nhật ký đóng / "Hủy hoàn thành" ĐƠN HÀNG — chủ dự án chốt 2026-12-05.
// Plan: docs/ai/plans/2026-12-05-nhat-ky-dong-don-hang.md · Quyết định: D9.
//
// Hiện trạng trước bản này: bảng sales_order_close_log ĐÃ ghi mỗi lần close/reopen (cùng
// transaction), nhưng (a) KHÔNG có API nào đọc → ghi vào mà app không tra được, (b) KHÔNG test nào
// chạm → xoá 2 câu INSERT đi cả bộ test vẫn xanh, (c) dòng 'reopen' không giữ AI ĐÓNG + ĐÓNG LÚC
// NÀO, dù reopen đưa closed_by_name/closed_at trên sales_orders về NULL → mất hẳn.
//
// Test này khoá cả ba.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_so_closelog';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api, uid, testCode } = require('./helpers/fixtures');
const db = require('../src/core/db');

let srv, closer, noPerm;

const setOpenDay = (d) => db.query(
  `INSERT INTO app_settings (key, value) VALUES ('month_close_open_day', to_jsonb($1::int))
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [d]);

before(async () => {
  await prepareTestDb();
  srv = await startServer();
  closer = await makeUser({ permissions: { production: { view: 'ALLOW', edit: 'ALLOW', request: 'ALLOW', close_period: 'ALLOW' } } });
  noPerm = await makeUser({ permissions: { production: { view: 'ALLOW', edit: 'ALLOW' } } });
  await setOpenDay(1);
});
after(async () => { await srv?.close(); await db.pool.end(); });

const call = (who, method, path, body) => api(srv.base, who.token, method, path, body);
const closeSo = (who, so, body) => call(who, 'POST', `/api/sales-orders/${so.id}/close`, body || { close_reason: 'khac' });
const reopenSo = (who, so, body) => call(who, 'POST', `/api/sales-orders/${so.id}/reopen`, body);
const logApi = (who, so) => call(who, 'GET', `/api/sales-orders/${so.id}/close-log`);

/** Đơn hàng rỗng (customer_id NOT NULL nên phải có khách). */
async function mkSalesOrder() {
  const s = uid();
  const cust = (await db.query(`INSERT INTO customers (customer_code, name) VALUES ($1, $2) RETURNING id`,
    [testCode('KC'), `KH nhật ký ${s}`])).rows[0].id;
  return (await db.query(
    `INSERT INTO sales_orders (customer_id) VALUES ($1) RETURNING id, order_code, status`, [cust])).rows[0];
}

/** Các dòng nhật ký của một đơn, CŨ TRƯỚC (để kiểm đúng thứ tự thao tác). */
const nhatKy = async (so) => (await db.query(
  `SELECT * FROM sales_order_close_log WHERE sales_order_id = $1 ORDER BY acted_at, id`, [so.id])).rows;

const soRow = async (id) => (await db.query(
  `SELECT status, close_reason, closed_at, closed_by_name FROM sales_orders WHERE id = $1`, [id])).rows[0];

// ── 1. Đóng đơn → 1 dòng nhật ký đủ thông tin ────────────────────────────────
test('Đóng đơn: nhật ký có đúng 1 dòng "close" với lý do, người làm, trạng thái trước→sau', async () => {
  const so = await mkSalesOrder();
  const truoc = (await soRow(so.id)).status;
  const r = await closeSo(closer, so, { close_reason: 'khach_khong_lay', close_note: 'Khách bỏ 20 kg cuối' });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const rows = await nhatKy(so);
  assert.equal(rows.length, 1, `phải có đúng 1 dòng, có ${rows.length}`);
  const g = rows[0];
  assert.equal(g.action, 'close');
  assert.equal(g.close_reason, 'khach_khong_lay');
  assert.equal(g.note, 'Khách bỏ 20 kg cuối');
  assert.equal(g.status_before, truoc, 'phải ghi trạng thái TRƯỚC khi đóng');
  assert.equal(g.status_after, 'Hoàn thành');
  assert.ok(g.acted_by, 'thiếu acted_by');
  assert.ok(g.acted_by_name, 'phải ghi TÊN người đóng (lưới chặn D5)');
  assert.ok(g.acted_at, 'thiếu acted_at');
});

// ── 2. Dòng reopen giữ được AI ĐÓNG + ĐÓNG LÚC NÀO ──────────────────────────
test('Hủy hoàn thành: dòng "reopen" giữ AI ĐÓNG + ĐÓNG LÚC NÀO dù 5 cột cờ đã NULL', async () => {
  const so = await mkSalesOrder();
  assert.equal((await closeSo(closer, so, { close_reason: 'khac', close_note: 'đóng lần 1' })).status, 200);
  const daDong = await soRow(so.id);
  assert.ok(daDong.closed_at && daDong.closed_by_name, 'tiền đề: đóng xong phải có closed_at + closed_by_name');

  assert.equal((await reopenSo(closer, so, { note: 'khách gọi lại' })).status, 200);

  // Sau reopen, trên sales_orders 2 thông tin này đã mất
  const sau = await soRow(so.id);
  assert.equal(sau.closed_at, null);
  assert.equal(sau.closed_by_name, null);

  const rows = await nhatKy(so);
  assert.equal(rows.length, 2, `phải có 2 dòng (close + reopen), có ${rows.length}`);
  const g = rows[1];
  assert.equal(g.action, 'reopen');
  assert.equal(g.close_reason, 'khac', 'phải giữ lý do của lần đóng bị hủy');
  assert.equal(g.note, 'khách gọi lại');
  assert.equal(g.closed_by_name_before, daDong.closed_by_name, 'MẤT thông tin AI ĐÓNG — đúng lỗi đang chữa');
  assert.ok(g.closed_at_before, 'MẤT thông tin ĐÓNG LÚC NÀO');
  assert.equal(new Date(g.closed_at_before).getTime(), new Date(daDong.closed_at).getTime(),
    'closed_at_before phải đúng bằng closed_at của lần đóng bị hủy');
  assert.equal(g.status_before, 'Hoàn thành', 'trước khi hủy, đơn đang Hoàn thành');
  assert.ok(g.status_after, 'phải ghi trạng thái tính lại sau khi hủy');
  assert.notEqual(g.status_after, 'Hoàn thành', 'hủy hoàn thành thì không còn Hoàn thành nữa');
});

// ── 3. Chỉ ghi thêm: đóng → hủy → đóng lại = 3 dòng, không ghi đè ───────────
test('Đóng → hủy → đóng lại = đúng 3 dòng, không ghi đè dòng nào', async () => {
  const so = await mkSalesOrder();
  assert.equal((await closeSo(closer, so, { close_reason: 'khac', close_note: 'lần 1' })).status, 200);
  assert.equal((await reopenSo(closer, so, { note: 'mở lại' })).status, 200);
  assert.equal((await closeSo(closer, so, { close_reason: 'du_dung_sai', close_note: 'lần 2' })).status, 200);

  const rows = await nhatKy(so);
  assert.equal(rows.length, 3, `phải có 3 dòng, có ${rows.length}`);
  assert.deepEqual(rows.map((r) => r.action), ['close', 'reopen', 'close']);
  assert.equal(rows[0].note, 'lần 1');
  assert.equal(rows[2].note, 'lần 2');
  assert.equal(rows[2].close_reason, 'du_dung_sai');
  assert.equal(new Set(rows.map((r) => r.id)).size, 3, '3 dòng phải là 3 bản ghi khác nhau');
});

// ── 4. Việc bị chặn thì KHÔNG để lại vết rác ────────────────────────────────
test('Đơn đã đóng, đóng lại bị chặn (400) → không thêm dòng nhật ký nào', async () => {
  const so = await mkSalesOrder();
  assert.equal((await closeSo(closer, so, { close_reason: 'khac' })).status, 200);
  const r = await closeSo(closer, so, { close_reason: 'khac' });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal((await nhatKy(so)).length, 1, 'việc bị chặn mà vẫn ghi nhật ký = vết rác');
});

test('Đơn chưa đóng thủ công, hủy hoàn thành bị chặn (400) → không thêm dòng nào', async () => {
  const so = await mkSalesOrder();
  const r = await reopenSo(closer, so, { note: 'thử' });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal((await nhatKy(so)).length, 0, 'việc bị chặn mà vẫn ghi nhật ký = vết rác');
});

// ── 5. API đọc ───────────────────────────────────────────────────────────────
test('GET close-log: trả nhật ký MỚI NHẤT TRƯỚC, đủ 3 dòng', async () => {
  const so = await mkSalesOrder();
  assert.equal((await closeSo(closer, so, { close_reason: 'khac', close_note: 'lần 1' })).status, 200);
  assert.equal((await reopenSo(closer, so, { note: 'mở lại' })).status, 200);
  assert.equal((await closeSo(closer, so, { close_reason: 'khac', close_note: 'lần 2' })).status, 200);

  const r = await logApi(closer, so);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const data = r.body.data;
  assert.equal(data.length, 3, `API phải trả 3 dòng, trả ${data.length}`);
  assert.deepEqual(data.map((d) => d.action), ['close', 'reopen', 'close'], 'mới nhất trước');
  assert.equal(data[0].note, 'lần 2');
  assert.ok(data[0].reason_label, 'phải có nhãn lý do đọc được cho người dùng');
  assert.ok(data[1].closed_by_name_before, 'dòng reopen qua API phải thấy AI ĐÓNG');
});

test('GET close-log: đơn chưa đóng lần nào → trả mảng rỗng, không lỗi', async () => {
  const so = await mkSalesOrder();
  const r = await logApi(closer, so);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.data, []);
});

test('GET close-log: thiếu quyền close_period → 403', async () => {
  const so = await mkSalesOrder();
  assert.equal((await logApi(noPerm, so)).status, 403);
});

test('GET close-log: id không phải UUID → 404, không lộ lỗi CSDL', async () => {
  const r = await call(closer, 'GET', '/api/sales-orders/khong-phai-uuid/close-log');
  assert.equal(r.status, 404, JSON.stringify(r.body));
});

// ── 6. Nhật ký không có đường sửa / xóa ─────────────────────────────────────
test('Không có API nào sửa hoặc xóa nhật ký đóng đơn', async () => {
  const so = await mkSalesOrder();
  assert.equal((await closeSo(closer, so, { close_reason: 'khac' })).status, 200);
  const id = (await nhatKy(so))[0].id;
  for (const [method, path] of [
    ['PUT', `/api/sales-orders/${so.id}/close-log/${id}`],
    ['PATCH', `/api/sales-orders/${so.id}/close-log/${id}`],
    ['DELETE', `/api/sales-orders/${so.id}/close-log/${id}`],
    ['DELETE', `/api/sales-orders/${so.id}/close-log`],
  ]) {
    const r = await call(closer, method, path, {});
    assert.ok(r.status === 404 || r.status === 405, `${method} ${path} → ${r.status}: nhật ký phải KHÔNG sửa/xóa được`);
  }
  assert.equal((await nhatKy(so)).length, 1, 'nhật ký phải còn nguyên');
});
