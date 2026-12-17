// Tồn kho theo cuộn — TC14: hai lệnh Cắt cùng lúc cùng lô cuộn: lệnh sau CHỜ khóa, không trừ trùng (T9).
// Điều khiển 2 transaction bằng tay: A ghi xong chưa COMMIT → B bắt đầu → B phải đứng chờ → A COMMIT → B chạy trên số mới.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const { setupRollWorld, mkOrder, rollMap, lotQty } = require('./helpers/rolls');
const db = require('../src/core/db');
const { applyStock } = require('../src/core/lib/stock');
const rolls = require('../src/core/lib/rolls');
const { _postTaskStock } = require('../src/modules/production/productionController');

let srv, admin, w;
before(async () => { await prepareTestDb(); srv = await startServer(); admin = await makeUser({ isAdmin: true }); w = await setupRollWorld(); });
after(async () => { await srv?.close(); await db.pool.end(); });

async function cutOrder(qty) {
  const po = await mkOrder(w);
  const r = await api(srv.base, admin.token, 'PUT', `/api/production-orders/${po.id}/tasks`,
    { tasks: [{ stage: 'Cắt', quantity: qty, actual_qty: qty, machine_id: w.machine, assigned_worker: 'CN' }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const full = (await db.query(`SELECT po.id, po.order_code, po.product_id, po.unit, po.specs, p.product_type, p.product_code
    FROM production_orders po JOIN products p ON p.id = po.product_id WHERE po.id = $1`, [po.id])).rows[0];
  const task = (await db.query(`SELECT * FROM production_tasks WHERE production_order_id = $1`, [po.id])).rows[0];
  return { po: full, task };
}

test('T9/TC14: 2 lệnh Cắt 130 cùng lúc trên lô cuộn 100+80 → lệnh sau chờ, chỉ trừ 50 còn lại', async () => {
  // Lô cuộn của một lệnh Thổi khác: 180 kg = cuộn 001 (100) + 002 (80)
  const src = await mkOrder(w);
  const lot = { product_id: w.roll, location_id: w.btpLoc, spec_key: w.specKey, lot_code: src.order_code };
  const c0 = await db.pool.connect();
  try {
    await c0.query('BEGIN');
    await applyStock(c0, { ...lot, specs: w.specs, delta: 180, unit: 'kg', trx_type: 'Nhập' });
    await rolls.addRoll(c0, lot, { roll_code: `${src.order_code}_1_001`, stage: 1, qty: 100 });
    await rolls.addRoll(c0, lot, { roll_code: `${src.order_code}_1_002`, stage: 1, qty: 80 });
    await c0.query('COMMIT');
  } finally { c0.release(); }

  const A = await cutOrder(130), B = await cutOrder(130);
  const cA = await db.pool.connect(), cB = await db.pool.connect();
  let bDone = false;
  try {
    await cA.query('BEGIN'); await cB.query('BEGIN');
    await _postTaskStock(cA, A.po, A.task);
    const pB = _postTaskStock(cB, B.po, B.task).then(() => { bDone = true; }, (e) => { bDone = true; throw e; });
    await new Promise((r) => setTimeout(r, 400));
    const waited = !bDone;
    await cA.query('COMMIT');
    await pB;
    await cB.query('COMMIT');
    assert.ok(waited, 'Lệnh Cắt thứ hai phải chờ khóa lô của lệnh thứ nhất');
  } catch (e) {
    await cA.query('ROLLBACK').catch(() => {}); await cB.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { cA.release(); cB.release(); }

  assert.equal(await lotQty(lot), 0);
  assert.deepEqual(await rollMap(lot), { [`${src.order_code}_1_001`]: [0, 'Hết'], [`${src.order_code}_1_002`]: [0, 'Hết'] });
  const used = async (o) => Number((await db.query(`SELECT COALESCE(SUM(qty_used),0) AS s FROM production_roll_usage WHERE production_order_id = $1`, [o.po.id])).rows[0].s);
  assert.equal(await used(A), 130);
  assert.equal(await used(B), 50);
});

// Cổng B câu 1 (review TB): Hủy hoàn thành Thổi ‖ một lệnh trừ cùng lô (Cắt / xuất / giao — đều đi qua applyStock: khóa
// lô rồi cuộn). Bản cũ xóa cuộn TRƯỚC rồi mới khóa lô → ngược thứ tự → deadlock, hoặc kiểm "cuộn còn nguyên" trên số cũ.
// Dựng: B khóa lô trước (như applyStock), A gọi Hủy hoàn thành, chờ A đứng chờ, B trừ lô (chạm cuộn A) rồi COMMIT.
// Đúng: A chờ khóa lô, thấy cuộn đã bị trừ → 400 "không còn nguyên"; B không lỗi.
test('Hủy hoàn thành Thổi ‖ trừ cùng lô: không deadlock, Hủy thấy số mới và bị chặn', async () => {
  const po = await mkOrder(w);
  const line = (stage, qty, extra = {}) => ({ stage, quantity: qty, actual_qty: qty, machine_id: w.machine, assigned_worker: 'CN', ...extra });
  const s = await api(srv.base, admin.token, 'PUT', `/api/production-orders/${po.id}/tasks`,
    { tasks: [line('Thổi', 100), line('Thổi', 80), line('Thổi', 50), line('Cắt', 50, { actual_qty: null })] });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  const tasks = (await db.query(`SELECT * FROM production_tasks WHERE production_order_id = $1 ORDER BY seq`, [po.id])).rows;
  const blows = tasks.filter((t) => t.stage === 'Thổi');
  const done = await api(srv.base, admin.token, 'POST', `/api/production-orders/${po.id}/complete-tasks`, { tasks: blows.map((t) => ({ task_code: t.task_code })) });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const lot = { product_id: w.roll, location_id: w.btpLoc, spec_key: w.specKey, lot_code: po.order_code };

  const cB = await db.pool.connect();
  let bErr = null;
  try {
    await cB.query('BEGIN');
    await cB.query(`SELECT 1 FROM inventory_stock WHERE product_id = $1 AND location_id = $2 AND spec_key = $3 AND lot_code = $4 FOR UPDATE`,
      [lot.product_id, lot.location_id, lot.spec_key, lot.lot_code]);
    const pA = api(srv.base, admin.token, 'POST', `/api/production/tasks/${blows[1].id}/reopen`); // cuộn _1_002 đang nguyên
    await new Promise((r) => setTimeout(r, 400));
    try {
      await applyStock(cB, { ...lot, specs: w.specs, delta: -120, unit: 'kg', trx_type: 'Xuất', note: 'test race' }); // 001 hết, 002 còn 60
      await cB.query('COMMIT');
    } catch (e) { bErr = e; await cB.query('ROLLBACK').catch(() => {}); }
    const rA = await pA;
    assert.equal(bErr, null, `lệnh trừ lô bị lỗi: ${bErr && bErr.message}`);
    assert.equal(rA.status, 400, JSON.stringify(rA.body));
    assert.match(rA.body.message, /không còn nguyên/);
  } finally { cB.release(); }
  const c = po.order_code;
  assert.equal(await lotQty(lot), 110);
  assert.deepEqual(await rollMap(lot), { [`${c}_1_001`]: [0, 'Hết'], [`${c}_1_002`]: [60, 'Đang cắt dở'], [`${c}_1_003`]: [50, 'Còn'] });
});
