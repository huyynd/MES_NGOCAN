// Q4 / S1-24 (docs/specs/01-execution-roadmap.md · plan docs/ai/plans/2026-12-03-q4-ngoai-le-cat-thieu-cuon.md)
//
// Công đoạn Cắt bị "TẠM BỎ CHẶN" từ trước: kho BTP chỉ có 300 kg cuộn mà nhập 500 kg bao bì thì hệ
// thống VẪN nhập đủ 500 kg và chỉ trừ 300 kg — 200 kg thành phẩm sinh ra từ không khí. Vết duy nhất
// là console.warn, MẤT khi khởi động lại máy chủ.
//
// Chủ dự án chốt 2026-12-03: **CHO PHÉP cắt, nhưng phải GHI NGOẠI LỆ** để tra được chỗ nào lệch.
// Test này khoá cả hai mặt: hành vi cắt KHÔNG đổi, và ngoại lệ được ghi đúng số.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const { setupRollWorld, mkOrder, lotQty } = require('./helpers/rolls');
const db = require('../src/core/db');
const { applyStock } = require('../src/core/lib/stock');

let srv, admin, w;
before(async () => {
  await prepareTestDb();
  srv = await startServer();
  admin = await makeUser({ isAdmin: true });
  w = await setupRollWorld();
});
after(async () => { await srv?.close(); await db.pool.end(); });

const line = (stage, qty, extra = {}) => ({
  stage, quantity: qty, actual_qty: qty, machine_id: w.machine, assigned_worker: 'CN test', ...extra,
});
const getTasks = async (po) => (await api(srv.base, admin.token, 'GET', `/api/production-orders/${po.id}/tasks`)).body.data;
const save = async (po, tasks) => {
  const r = await api(srv.base, admin.token, 'PUT', `/api/production-orders/${po.id}/tasks`, { tasks });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return getTasks(po);
};
const complete = (po, items) =>
  api(srv.base, admin.token, 'POST', `/api/production-orders/${po.id}/complete-tasks`, { tasks: items });

const tpLot = (po) => ({ product_id: w.bag, location_id: w.tpLoc, spec_key: w.specKey, lot_code: po.order_code });

/** Nạp sẵn `qty` kg cuộn vào kho BTP cho lệnh này (đi qua applyStock như luồng thật). */
async function napCuon(po, qty) {
  const c = await db.pool.connect();
  try {
    await c.query('BEGIN');
    await applyStock(c, {
      product_id: w.roll, location_id: w.btpLoc, delta: qty, unit: 'KG',
      specs: w.specs, spec_key: w.specKey, lot_code: po.order_code, trx_type: 'Nhập',
    });
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
}

/** Các dòng ngoại lệ của một lệnh. */
const ngoaiLe = async (po) => (await db.query(
  `SELECT * FROM production_cut_exceptions WHERE production_order_id = $1 ORDER BY created_at`, [po.id])).rows;

const n = (x) => Math.round(Number(x || 0) * 100) / 100;

// ── 1. Đủ cuộn → KHÔNG ghi ngoại lệ ──────────────────────────────────────────
test('Cắt khi ĐỦ cuộn: không ghi ngoại lệ nào', async () => {
  const po = await mkOrder(w);
  const rows = await save(po, [line('Cắt', 100)]);
  await napCuon(po, 100);

  const r = await complete(po, [{ task_code: rows[0].task_code }]);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(await ngoaiLe(po), [], 'đủ cuộn mà vẫn ghi ngoại lệ');
  assert.equal(n(await lotQty(tpLot(po))), 100, 'phải nhập đủ 100 kg bao bì');
});

// ── 2. Thiếu cuộn → vẫn cắt như cũ, VÀ ghi đúng 1 dòng ngoại lệ ──────────────
test('Cắt khi THIẾU cuộn: vẫn nhập đủ bao bì (hành vi cũ không đổi) và ghi ngoại lệ đúng số', async () => {
  const po = await mkOrder(w);
  const rows = await save(po, [line('Cắt', 500)]);
  await napCuon(po, 300); // chỉ có 300, cắt 500 → thiếu 200

  const r = await complete(po, [{ task_code: rows[0].task_code }]);
  assert.equal(r.status, 200, JSON.stringify(r.body));

  // Hành vi nghiệp vụ KHÔNG đổi: vẫn nhập đủ bao bì
  assert.equal(n(await lotQty(tpLot(po))), 500, 'vẫn phải nhập đủ 500 kg bao bì như trước');

  const ex = await ngoaiLe(po);
  assert.equal(ex.length, 1, `phải ghi đúng 1 dòng ngoại lệ, có ${ex.length}`);
  const e = ex[0];
  assert.equal(n(e.required_qty), 500, 'số cần cắt');
  assert.equal(n(e.available_qty), 300, 'số cuộn thực có ở BTP');
  assert.equal(n(e.shortage_qty), 200, 'số thiếu = cần − có');
  assert.equal(e.roll_product_id, w.roll, 'phải ghi đúng sản phẩm cuộn');
  assert.equal(e.task_id, rows[0].id, 'phải ghi đúng dòng công đoạn');
  assert.equal(e.spec_key, w.specKey, 'phải ghi đúng thông số đang cắt');
  assert.equal(e.unit, 'KG');
});

test('Thiếu toàn bộ (kho BTP không có cuộn nào): ghi thiếu đúng bằng số cần cắt', async () => {
  const po = await mkOrder(w);
  const rows = await save(po, [line('Cắt', 80)]);
  // không nạp cuộn nào
  const r = await complete(po, [{ task_code: rows[0].task_code }]);
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const ex = await ngoaiLe(po);
  assert.equal(ex.length, 1);
  assert.equal(n(ex[0].required_qty), 80);
  assert.equal(n(ex[0].available_qty), 0);
  assert.equal(n(ex[0].shortage_qty), 80);
});

// ── 3. Ghi được người thao tác (lỗi D5 đã gặp: req.user.name không tồn tại) ───
test('Ngoại lệ ghi đủ TÊN người thao tác, không để NULL', async () => {
  const po = await mkOrder(w);
  const rows = await save(po, [line('Cắt', 50)]);
  await complete(po, [{ task_code: rows[0].task_code }]);

  const ex = await ngoaiLe(po);
  assert.equal(ex.length, 1);
  assert.ok(ex[0].created_by, 'thiếu created_by');
  assert.ok(ex[0].created_by_name, 'thiếu created_by_name — xem quyết định D5, phải dùng userName() của requestContext');
});

// ── 4. Cùng transaction với lần nhập kho ─────────────────────────────────────
test('Lần nhập kho bị lỗi: KHÔNG để lại dòng ngoại lệ rác', async () => {
  const po = await mkOrder(w);
  const rows = await save(po, [line('Cắt', 100)]);
  // Chặn NHẬP ở kho TP → applyStock nhập bao bì sẽ lỗi, SAU khi đoạn xét thiếu cuộn đã chạy.
  // Cả hai nằm trong cùng transaction nên ngoại lệ phải bị rollback theo.
  const doiCoNhap = (ok) => db.query(
    `UPDATE warehouses SET allow_inbound = $2
      WHERE id = (SELECT warehouse_id FROM locations WHERE id = $1)`, [w.tpLoc, ok]);

  await doiCoNhap(false);
  try {
    const r = await complete(po, [{ task_code: rows[0].task_code }]);
    assert.notEqual(r.status, 200, 'lẽ ra phải lỗi vì kho TP không cho nhập');
    assert.deepEqual(await ngoaiLe(po), [],
      'nhập kho lỗi và rollback thì không được để lại dòng ngoại lệ nào');
  } finally {
    await doiCoNhap(true);
  }
});

// ── 5. Nhiều lần cắt thiếu trên cùng một lệnh → nhiều dòng, tra được từng lần ─
test('Cắt thiếu hai lần trên cùng lệnh: ghi 2 dòng, cộng lại đúng tổng thiếu', async () => {
  const po = await mkOrder(w);
  const rows = await save(po, [line('Cắt', 100), line('Cắt', 100)]);

  await complete(po, [{ task_code: rows[0].task_code }]); // thiếu 100
  await complete(po, [{ task_code: rows[1].task_code }]); // thiếu 100

  const ex = await ngoaiLe(po);
  assert.equal(ex.length, 2, `phải có 2 dòng, có ${ex.length}`);
  assert.equal(n(ex.reduce((s, e) => s + Number(e.shortage_qty), 0)), 200, 'tổng thiếu phải là 200');
});

// ── 6. Ngoại lệ phải HIỆN LÊN Báo cáo giám đốc, không chỉ nằm trong CSDL ──────
test('Báo cáo giám đốc hiện số lần và tổng kg cắt thiếu cuộn trong kỳ', async () => {
  const r = await api(srv.base, admin.token, 'GET', '/api/reports/director?period=month');
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  const cs = r.body.production?.cut_shortage;
  assert.ok(cs, 'thiếu khối cut_shortage trong Báo cáo giám đốc');

  // Các test trên đã tạo ngoại lệ trong hôm nay → phải đếm được
  assert.ok(cs.count > 0, `phải đếm được ngoại lệ, count = ${cs.count}`);
  assert.ok(cs.total_shortage > 0, 'tổng kg thiếu phải lớn hơn 0');
  assert.ok(Array.isArray(cs.recent) && cs.recent.length > 0, 'phải có danh sách lần gần nhất');

  const d = cs.recent[0];
  assert.ok(d.order_code, 'mỗi dòng phải cho biết lệnh nào');
  assert.equal(n(d.required - d.available), n(d.shortage), 'cần − có phải bằng thiếu');
  assert.ok(d.by, 'mỗi dòng phải cho biết ai làm');
});
