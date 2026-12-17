// S1-23 (docs/specs/01-execution-roadmap.md) — CHẠY ĐỒNG THỜI khi SỬA / XÓA lệnh sản xuất.
// Kế hoạch: docs/ai/plans/2026-12-02-s1-23-khoa-sua-xoa-lsx.md
//
// `PUT /production-orders/:id` và `DELETE /production-orders/:id` kiểm điều kiện bằng các câu đọc
// RỜI, KHÔNG KHÓA, rồi mới ghi. Giữa lúc đọc và lúc ghi, người khác kịp xuất NVL / nhập kho cho
// lệnh đó → chốt chặn đã đọc xong nên không bắt được:
//   • xóa được lệnh vừa xuất NVL / vừa nhập kho  → tồn kho, NVL MỒ CÔI
//   • đổi được sản phẩm của lệnh vừa nhập kho    → LỆCH TỒN (phần đã nhập nằm ở sản phẩm cũ)
//   • lùi được trạng thái lệnh vừa nhập kho      → lệnh "chưa sản xuất" mà đã có tồn
//
// Race dựng CHẮC CHẮN bằng raceUnderRowLock (tests/helpers/race.js): test tự giữ FOR UPDATE trên
// dòng lệnh. Bên có khóa dòng sẽ CHỜ; bên thiếu khóa chạy thẳng tới cùng — nên thiếu khóa lộ ra ngay.
// Thứ tự bắn request: bên "đúng" (có khóa) đi TRƯỚC, nên sau khi nhả khóa nó thắng; bên sửa/xóa
// phải thấy tình trạng MỚI và bị chặn.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const { setupRollWorld } = require('./helpers/rolls');
const { nvlLoc, mkMaterial, mkNvlOrder, stockOf, orderRow } = require('./helpers/nvl');
const { raceUnderRowLock } = require('./helpers/race');
const db = require('../src/core/db');

let srv, user, w, loc;

before(async () => {
  await prepareTestDb();
  srv = await startServer();
  w = await setupRollWorld();
  loc = await nvlLoc();
  user = await makeUser({
    permissions: { production: { view: 'ALLOW', edit: 'ALLOW', request: 'ALLOW', delete: 'ALLOW' } },
  });
});
after(async () => { await srv?.close(); await db.pool.end(); });

const call = (method, path, body) => api(srv.base, user.token, method, path, body);
const del = (po) => () => call('DELETE', `/api/production-orders/${po.id}`);
const put = (po, body) => () => call('PUT', `/api/production-orders/${po.id}`, body);
const requestNvl = (po) => () => call('POST', `/api/production-orders/${po.id}/request-materials`, {});
const completeFirstTask = (po, taskCode) => () =>
  call('POST', `/api/production-orders/${po.id}/complete-tasks`, { tasks: [{ task_code: taskCode }] });

const isDeleted = async (poId) => (await db.query(
  `SELECT is_deleted FROM production_orders WHERE id = $1`, [poId])).rows[0].is_deleted;
const postedQty = async (poId) => Number((await db.query(
  `SELECT COALESCE(SUM(posted_qty), 0) AS s FROM production_tasks WHERE production_order_id = $1`, [poId])).rows[0].s);

/** Lệnh CÁCH CŨ (nvl_strict = FALSE), trạng thái "Chờ duyệt" (xóa được), có 1 dòng Thổi SL thực `made`
 *  đã sẵn sàng để "Hoàn thành" → nhập kho. Chưa hoàn thành, nên chưa có tồn. */
async function readyToPost(made = 500) {
  const po = await mkNvlOrder({ strict: false });
  const blow = { stage: 'Thổi', quantity: 1000, machine_id: w.machine, assigned_worker: 'CN test' };
  assert.equal((await call('PUT', `/api/production-orders/${po.id}/tasks`, { tasks: [blow] })).status, 200);
  const t = (await db.query(
    `SELECT task_code FROM production_tasks WHERE production_order_id = $1 ORDER BY seq`, [po.id])).rows[0];
  assert.equal((await call('PUT', `/api/production-orders/${po.id}/tasks`,
    { tasks: [{ ...blow, task_code: t.task_code, actual_qty: made }] })).status, 200);
  assert.equal(await postedQty(po.id), 0, 'dựng dữ liệu: chưa được có tồn trước khi race');
  assert.equal((await orderRow(po.id)).status, 'Chờ duyệt');
  return { po, taskCode: t.task_code };
}

/** Không được có lỗi hệ thống / deadlock. */
function assertNoDeadlock(rs) {
  for (const r of rs) {
    assert.ok([200, 201, 400, 404].includes(r.status), `status lạ ${r.status}: ${JSON.stringify(r.body)}`);
    assert.doesNotMatch(String(r.body?.message || ''), /deadlock/i, JSON.stringify(r.body));
  }
}

// ── T2. Xóa lệnh + Yêu cầu NVL cùng lúc ──────────────────────────────────────

test('Xóa lệnh + Yêu cầu NVL cùng lúc: không xóa được lệnh vừa xuất NVL (NVL không mồ côi)', async () => {
  const m = await mkMaterial(loc, 1000);
  const po = await mkNvlOrder({ materials: [{ id: m, qty: 100 }] });   // nvl_strict, "Chờ duyệt" → xóa được
  const [nvl, rm] = await raceUnderRowLock('production_orders', po.id, [requestNvl(po), del(po)]);
  assertNoDeadlock([nvl, rm]);

  assert.equal(nvl.status, 200, `Yêu cầu NVL phải xong: ${JSON.stringify(nvl.body)}`);
  assert.equal(rm.status, 400, `xóa được lệnh vừa xuất NVL: ${JSON.stringify(rm.body)}`);
  assert.match(rm.body.message, /đã yêu cầu \/ xuất NVL/);
  assert.equal(await isDeleted(po.id), false, 'lệnh bị xóa dù NVL đã xuất → phiếu NVL mồ côi');
  assert.equal(await stockOf(m, loc), 900, 'NVL phải trừ đúng 1 lần');
  assert.equal((await db.query(
    `SELECT COUNT(*)::int n FROM outbound_slips WHERE prod_order_id = $1`, [po.id])).rows[0].n, 1);
});

// ── T3. Xóa lệnh + Hoàn thành dòng phân công (nhập kho) cùng lúc ─────────────

test('Xóa lệnh + nhập kho cùng lúc: không xóa được lệnh vừa có sản lượng nhập kho', async () => {
  const { po, taskCode } = await readyToPost();
  const [done, rm] = await raceUnderRowLock('production_orders', po.id,
    [completeFirstTask(po, taskCode), del(po)]);
  assertNoDeadlock([done, rm]);

  assert.equal(done.status, 200, `nhập kho phải xong: ${JSON.stringify(done.body)}`);
  assert.ok(await postedQty(po.id) > 0, 'dữ liệu: phải có sản lượng nhập kho');
  assert.equal(rm.status, 400, `xóa được lệnh đã nhập kho: ${JSON.stringify(rm.body)}`);
  assert.match(rm.body.message, /đã có sản lượng nhập kho/);
  assert.equal(await isDeleted(po.id), false, 'lệnh bị xóa dù đã nhập kho → tồn mồ côi');
});

// ── T4. Sửa sản phẩm của lệnh + nhập kho cùng lúc ────────────────────────────

test('Đổi sản phẩm + nhập kho cùng lúc: không đổi được sản phẩm của lệnh vừa nhập kho', async () => {
  const { po, taskCode } = await readyToPost();
  const before = (await orderRow(po.id)).product_id;
  const [done, upd] = await raceUnderRowLock('production_orders', po.id,
    [completeFirstTask(po, taskCode), put(po, { product_id: w.bag })]);
  assertNoDeadlock([done, upd]);

  assert.equal(done.status, 200, `nhập kho phải xong: ${JSON.stringify(done.body)}`);
  assert.equal(upd.status, 400, `đổi được sản phẩm sau khi đã nhập kho: ${JSON.stringify(upd.body)}`);
  assert.match(upd.body.message, /đã có sản lượng nhập kho/);
  assert.equal((await orderRow(po.id)).product_id, before, 'sản phẩm bị đổi → phần đã nhập kho nằm ở SP cũ, lệch tồn');
});

// ── T5. Lùi trạng thái lệnh + nhập kho cùng lúc ──────────────────────────────

test('Lùi trạng thái + nhập kho cùng lúc: không lùi được lệnh vừa có sản lượng nhập kho', async () => {
  const { po, taskCode } = await readyToPost();
  const [done, upd] = await raceUnderRowLock('production_orders', po.id,
    [completeFirstTask(po, taskCode), put(po, { status: 'Đã lên kế hoạch' })]);
  assertNoDeadlock([done, upd]);

  assert.equal(done.status, 200, `nhập kho phải xong: ${JSON.stringify(done.body)}`);
  assert.equal(upd.status, 400, `lùi được trạng thái sau khi đã nhập kho: ${JSON.stringify(upd.body)}`);
  assert.match(upd.body.message, /đã có sản lượng nhập kho/);
  assert.notEqual((await orderRow(po.id)).status, 'Đã lên kế hoạch',
    'lệnh có tồn mà trạng thái về "chưa sản xuất"');
});
