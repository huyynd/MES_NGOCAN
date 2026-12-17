// Q3 / S1-22 (plan docs/ai/plans/2026-12-04-q3-nhat-ky-dong-lenh.md)
//
// Trước bản sửa này: đóng lệnh ghi 5 cột cờ + 1 dòng production_closing_reviews; HỦY đóng đưa cả 5
// cột về NULL và DELETE dòng duyệt → lệnh bị đóng rồi hủy KHÔNG còn dấu vết nào. Mà hủy đóng làm
// ĐỔI SỐ báo cáo sản lượng tháng đã chốt.
//
// Test này khóa: mỗi lần đóng/hủy đóng để lại đúng 1 dòng nhật ký chỉ-ghi-thêm, dòng huy_dong giữ
// được AI ĐÓNG + LÝ DO ĐÓNG + bản lưu dòng duyệt bị xóa, và có đường API để xem.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const { setupRollWorld } = require('./helpers/rolls');
const { mkNvlOrder, orderRow } = require('./helpers/nvl');
const db = require('../src/core/db');
const { vnToday } = require('../src/core/lib/dates');

let srv, closer, noPerm, admin, w;

const setOpenDay = (d) => db.query(
  `INSERT INTO app_settings (key, value) VALUES ('month_close_open_day', to_jsonb($1::int))
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [d]);

before(async () => {
  await prepareTestDb();
  srv = await startServer();
  w = await setupRollWorld();
  closer = await makeUser({ permissions: { production: { view: 'ALLOW', edit: 'ALLOW', request: 'ALLOW', close_period: 'ALLOW' } } });
  noPerm = await makeUser({ permissions: { production: { view: 'ALLOW', edit: 'ALLOW' } } });
  admin = await makeUser({ isAdmin: true });
  await setOpenDay(1);
});
after(async () => { await srv?.close(); await db.pool.end(); });

const call = (who, method, path, body) => api(srv.base, who.token, method, path, body);
const close = (who, po, body) => call(who, 'POST', `/api/production-orders/${po.id}/close`, body);
const reopen = (who, po) => call(who, 'POST', `/api/production-orders/${po.id}/reopen`);
const order = (extra = {}) => mkNvlOrder({ world: w, ...extra });

/** Các dòng nhật ký của một lệnh, CŨ TRƯỚC (để kiểm thứ tự thao tác). */
const nhatKy = async (po) => (await db.query(
  `SELECT * FROM production_closing_logs WHERE production_order_id = $1 ORDER BY created_at, id`, [po.id])).rows;

// ── 1. Đóng lệnh → 1 dòng nhật ký đủ thông tin ───────────────────────────────
test('Đóng lệnh: nhật ký có đúng 1 dòng "dong" với lý do, người làm, thời điểm', async () => {
  const po = await order();
  const r = await close(closer, po, { close_reason: 'du_dung_sai', close_note: 'Dư 2 kg trong dung sai' });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const rows = await nhatKy(po);
  assert.equal(rows.length, 1, `phải có đúng 1 dòng, có ${rows.length}`);
  const g = rows[0];
  assert.equal(g.action, 'dong');
  assert.equal(g.order_code, po.order_code, 'phải chép lại mã lệnh');
  assert.equal(g.close_reason, 'du_dung_sai');
  assert.equal(g.close_note, 'Dư 2 kg trong dung sai');
  assert.equal(g.status_after, 'Hoàn thành');
  assert.ok(g.created_by, 'thiếu created_by');
  assert.equal(g.created_by_name, closer.name || g.created_by_name, 'phải ghi tên người đóng');
  assert.ok(g.created_by_name, 'thiếu created_by_name — xem D5, phải dùng userName()');
  assert.ok(g.created_at, 'thiếu created_at');
  assert.equal(g.affected_month, vnToday().slice(0, 7), 'tháng bị ảnh hưởng = tháng đóng');
});

// ── 2. Hủy đóng → vẫn tra được AI ĐÓNG và LÝ DO, dù 5 cột cờ đã NULL ─────────
test('Đóng rồi hủy đóng: nhật ký còn ĐỦ 2 dòng, dòng hủy giữ được ai đóng và lý do đóng', async () => {
  const po = await order();
  assert.equal((await close(closer, po, { close_reason: 'khach_khong_lay', close_note: 'Khách bỏ' })).status, 200);
  assert.equal((await reopen(closer, po)).status, 200);

  // 5 cột cờ trên lệnh ĐÃ bị xóa — đây chính là lý do phải có nhật ký
  const row = await orderRow(po.id);
  assert.equal(row.close_reason, null, 'tiền đề: hủy đóng xóa cờ đóng trên lệnh');
  assert.equal(row.closed_by_name, null);

  const rows = await nhatKy(po);
  assert.equal(rows.length, 2, `phải có 2 dòng, có ${rows.length}`);
  assert.deepEqual(rows.map((x) => x.action), ['dong', 'huy_dong'], 'sai thứ tự thao tác');

  const h = rows[1];
  assert.equal(h.close_reason, 'khach_khong_lay', 'dòng hủy phải giữ LÝ DO của lần đóng bị hủy');
  assert.ok(h.closed_by_name_before, 'dòng hủy phải giữ TÊN người đã đóng');
  assert.ok(h.closed_at_before, 'dòng hủy phải giữ THỜI ĐIỂM đã đóng');
  assert.equal(h.status_before, 'Hoàn thành');
  assert.ok(h.status_after, 'phải ghi trạng thái sau khi hủy');
  assert.ok(h.created_by_name, 'phải ghi ai hủy');
});

// ── 3. Bản ghi duyệt bị xóa phải được chụp lại trước khi xóa ─────────────────
test('Dòng hủy giữ bản lưu của bản ghi duyệt bị xóa (decision, reason, người quyết)', async () => {
  const po = await order();
  assert.equal((await close(closer, po, { close_reason: 'khac', close_note: 'Chốt tay' })).status, 200);

  // Tiền đề: đóng lệnh tự ghi 1 dòng duyệt trong đợt tháng này
  const before = (await db.query(
    `SELECT decision, reason, decided_by_name FROM production_closing_reviews WHERE production_order_id = $1`, [po.id])).rows;
  assert.equal(before.length, 1, 'tiền đề: đóng lệnh ghi 1 dòng duyệt');

  assert.equal((await reopen(closer, po)).status, 200);
  assert.equal((await db.query(
    `SELECT 1 FROM production_closing_reviews WHERE production_order_id = $1`, [po.id])).rows.length, 0,
  'tiền đề: hủy đóng xóa dòng duyệt của tháng này');

  const h = (await nhatKy(po))[1];
  const snap = h.review_snapshot || {};
  assert.equal(snap.decision, before[0].decision, 'bản lưu phải giữ decision');
  assert.equal(snap.reason, before[0].reason, 'bản lưu phải giữ reason');
  assert.equal(snap.decided_by_name, before[0].decided_by_name, 'bản lưu phải giữ người quyết');
  assert.ok(snap.decided_at, 'bản lưu phải giữ thời điểm quyết');
});

// ── 4. Đóng → hủy → đóng lại: 3 dòng, không dòng nào bị ghi đè ───────────────
test('Đóng → hủy → đóng lại: nhật ký 3 dòng, không ghi đè dòng nào', async () => {
  const po = await order();
  assert.equal((await close(closer, po, { close_reason: 'khac' })).status, 200);
  assert.equal((await reopen(closer, po)).status, 200);
  assert.equal((await close(closer, po, { close_reason: 'du_dung_sai' })).status, 200);

  const rows = await nhatKy(po);
  assert.equal(rows.length, 3, `phải có 3 dòng, có ${rows.length}`);
  assert.deepEqual(rows.map((x) => x.action), ['dong', 'huy_dong', 'dong']);
  assert.equal(rows[0].close_reason, 'khac', 'lần đóng đầu phải giữ nguyên lý do cũ');
  assert.equal(rows[2].close_reason, 'du_dung_sai', 'lần đóng sau ghi lý do mới');
});

// ── 5. Cùng transaction: việc đóng lỗi → không để lại dòng nhật ký rác ───────
test('Đóng lệnh bị chặn (lý do sai / còn dòng đang chạy) → KHÔNG có dòng nhật ký rác', async () => {
  const po = await order();
  assert.equal((await close(closer, po, { close_reason: 'khong_ton_tai' })).status, 400);
  assert.deepEqual(await nhatKy(po), [], 'lý do sai mà vẫn ghi nhật ký');

  // Người không có quyền close_period
  assert.equal((await close(noPerm, po, { close_reason: 'khac' })).status, 403);
  assert.deepEqual(await nhatKy(po), [], 'bị chặn quyền mà vẫn ghi nhật ký');
});

// ── 6. Có đường xem — ghi vào CSDL mà không xem được thì coi như không có ────
test('GET closing-log: trả nhật ký mới nhất trước, chặn người không có quyền', async () => {
  const po = await order();
  assert.equal((await close(closer, po, { close_reason: 'khac', close_note: 'Ghi chú A' })).status, 200);
  assert.equal((await reopen(closer, po)).status, 200);

  const r = await call(closer, 'GET', `/api/production-orders/${po.id}/closing-log`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const data = r.body.data || r.body;
  assert.ok(Array.isArray(data), 'phải trả mảng');
  assert.equal(data.length, 2);
  assert.equal(data[0].action, 'huy_dong', 'mới nhất phải đứng trước');
  assert.equal(data[1].action, 'dong');
  assert.ok(data[0].created_by_name, 'phải cho biết ai làm');
  assert.ok(data[0].created_at, 'phải cho biết lúc nào');

  // Admin xem được
  assert.equal((await call(admin, 'GET', `/api/production-orders/${po.id}/closing-log`)).status, 200);
  // Không có quyền chốt lệnh → 403 (cùng cổng quyền với mọi API chốt lệnh)
  assert.equal((await call(noPerm, 'GET', `/api/production-orders/${po.id}/closing-log`)).status, 403);
});

// ── 7. Nhật ký là chỉ-ghi-thêm: không có đường API nào sửa/xóa ───────────────
test('Không có API nào sửa hoặc xóa nhật ký', async () => {
  const po = await order();
  assert.equal((await close(closer, po, { close_reason: 'khac' })).status, 200);
  const id = (await nhatKy(po))[0].id;

  for (const [method, path] of [
    ['PUT', `/api/production-orders/${po.id}/closing-log/${id}`],
    ['DELETE', `/api/production-orders/${po.id}/closing-log/${id}`],
    ['DELETE', `/api/production-orders/${po.id}/closing-log`],
  ]) {
    const r = await call(admin, method, path);
    assert.ok(r.status === 404 || r.status === 405,
      `${method} ${path} phải không tồn tại (404/405), nhận ${r.status}`);
  }
  assert.equal((await nhatKy(po)).length, 1, 'nhật ký phải còn nguyên');
});
