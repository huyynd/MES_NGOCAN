// Vòng sửa QA 1 (2026-11-25): NN-3 (spec 10.13 trả NVL ≤ Còn lại), NN-1 (số lượng ngoài khoảng → 400), NN-2 (id không phải UUID → 404).
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const { setupRollWorld } = require('./helpers/rolls');
const { nvlLoc, mkMaterial, mkNvlOrder, stockOf, orderRow } = require('./helpers/nvl');
const db = require('../src/core/db');

let srv, editor, w, loc;
before(async () => {
  await prepareTestDb();
  // Ca TC6 dùng NVL 1.100 kg cho lệnh 1.000 KG (110%) → nới trần NVL đầu vào (mặc định 105%) cho file này
  await db.query(`INSERT INTO app_settings (key, value) VALUES ('nvl_max_input_percent', to_jsonb(110)) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  srv = await startServer();
  w = await setupRollWorld();
  loc = await nvlLoc();
  editor = await makeUser({ permissions: { production: { view: 'ALLOW', edit: 'ALLOW', request: 'ALLOW', create: 'ALLOW' } } });
  await db.query(`DELETE FROM app_settings WHERE key = 'nvl_shortfall_percent'`);
});
after(async () => { await db.query(`DELETE FROM app_settings WHERE key = 'nvl_max_input_percent'`); await srv?.close(); await db.pool.end(); });

const call = (method, path, body) => api(srv.base, editor.token, method, path, body);
const blow = (extra = {}) => ({ stage: 'Thổi', quantity: 1000, machine_id: w.machine, assigned_worker: 'CN test', ...extra });
const linesOf = async (po) => (await call('GET', `/api/production-orders/${po.id}/material-returns`)).body.data.lines;
const ret = (po, trx, quantity) => call('POST', `/api/production-orders/${po.id}/material-returns`, { items: [{ trx_id: trx, quantity }] });

/** Lệnh 1000 KG, xuất 1100 KG NVL, hoàn thành dòng Thổi SL `made` → Còn lại = 1100 − 1,1×made. */
async function issuedAndMade(made) {
  const m = await mkMaterial(loc, 2000);
  const po = await mkNvlOrder({ materials: [{ id: m, qty: 1100 }] });
  const r = await call('POST', `/api/production-orders/${po.id}/request-materials`, {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  if (made > 0) {
    assert.equal((await call('PUT', `/api/production-orders/${po.id}/tasks`, { tasks: [blow()] })).status, 200);
    const t = (await db.query(`SELECT task_code FROM production_tasks WHERE production_order_id = $1`, [po.id])).rows[0];
    const s = await call('PUT', `/api/production-orders/${po.id}/tasks`, { tasks: [blow({ task_code: t.task_code, actual_qty: made })] });
    assert.equal(s.status, 200, JSON.stringify(s.body));
    const c = await call('POST', `/api/production-orders/${po.id}/complete-tasks`, { tasks: [{ task_code: t.task_code }] });
    assert.equal(c.status, 200, JSON.stringify(c.body));
  }
  const trx = (await linesOf(po))[0].trx_id;
  return { m, po, trx };
}

// ---------- NN-3 ----------
test('NN-3: lệnh mới xuất 1100, SX 600 → trả 441 bị 400 (nêu NVL + số còn trả), tồn không đổi', async () => {
  const { m, po, trx } = await issuedAndMade(600);
  const before = await stockOf(m, loc);
  const r = await ret(po, trx, 441);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.message, /Hạt test/);
  assert.match(r.body.message, /440/);
  assert.equal(await stockOf(m, loc), before);
});

test('NN-3: lệnh mới trả đúng 440 (= Còn lại) → 201', async () => {
  const { m, po, trx } = await issuedAndMade(600);
  const before = await stockOf(m, loc);
  const r = await ret(po, trx, 440);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(await stockOf(m, loc), before + 440);
  // trả thêm 0,01 → hết phần còn lại
  assert.equal((await ret(po, trx, 0.01)).status, 400);
});

test('NN-3: gửi đồng thời 2×440 → đúng 1 thành công, tồn cộng 440 một lần', async () => {
  const { m, po, trx } = await issuedAndMade(600);
  const before = await stockOf(m, loc);
  const rs = await Promise.all([ret(po, trx, 440), ret(po, trx, 440)]);
  assert.deepEqual(rs.map((r) => r.status).sort(), [201, 400], JSON.stringify(rs.map((r) => r.body)));
  assert.equal(await stockOf(m, loc), before + 440);
  const n = (await db.query(`SELECT COUNT(*)::int AS n FROM material_returns WHERE production_order_id = $1`, [po.id])).rows[0].n;
  assert.equal(n, 1);
});

test('NN-3: sau khi trả hết Còn lại, /finish → Hoàn thành', async () => {
  const { po, trx } = await issuedAndMade(600);
  assert.equal((await ret(po, trx, 440)).status, 201);
  assert.equal((await orderRow(po.id)).status, 'Đang sản xuất'); // 600 < 98% → không tự Hoàn thành
  const f = await call('POST', `/api/production-orders/${po.id}/finish`, {});
  assert.equal(f.status, 200, JSON.stringify(f.body));
  assert.equal((await orderRow(po.id)).status, 'Hoàn thành');
});

test('NN-3: lệnh cũ giữ giới hạn cũ (đã xuất − đã trả)', async () => {
  const m = await mkMaterial(loc, 200);
  const po = await mkNvlOrder({ strict: false, materials: [{ id: m, qty: 100 }] });
  // lệnh cũ: phiếu Chờ xuất → xuất bằng lõi FIFO chung (như App Kho xác nhận)
  const r = await call('POST', `/api/production-orders/${po.id}/request-materials`, {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const { issueSlipFIFO } = require('../src/core/lib/slipIssue');
  const c = await db.pool.connect();
  try {
    await c.query('BEGIN'); await issueSlipFIFO(c, r.body.slip_id);
    await c.query(`UPDATE outbound_slips SET status = 'Đã xuất', confirmed_at = now() WHERE id = $1`, [r.body.slip_id]);
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
  const trx = (await linesOf(po))[0].trx_id;
  assert.equal((await ret(po, trx, 101)).status, 400);
  assert.equal((await ret(po, trx, 100)).status, 201);
});

// ---------- NN-1 ----------
test('NN-1: create lệnh SL 0,001 / 1e13 / Infinity → 400 câu dễ hiểu', async () => {
  const p = (await db.query(`SELECT product_id FROM production_orders LIMIT 1`)).rows[0].product_id;
  const small = await call('POST', '/api/production-orders', { product_id: p, quantity: 0.001 });
  assert.equal(small.status, 400, JSON.stringify(small.body));
  assert.match(small.body.message, /tối thiểu 0,01/);
  const big = await call('POST', '/api/production-orders', { product_id: p, quantity: 1e13 });
  assert.equal(big.status, 400, JSON.stringify(big.body));
  assert.match(big.body.message, /quá lớn/);
  assert.equal((await call('POST', '/api/production-orders', { product_id: p, quantity: 'Infinity' })).status, 400);
});

test('NN-1: trả NVL SL 0,001 / 1e13 → 400', async () => {
  const { po, trx } = await issuedAndMade(0);
  const a = await ret(po, trx, 0.001);
  assert.equal(a.status, 400, JSON.stringify(a.body));
  assert.match(a.body.message, /tối thiểu 0,01/);
  const b = await ret(po, trx, 1e13);
  assert.equal(b.status, 400, JSON.stringify(b.body));
  assert.match(b.body.message, /quá lớn/);
});

test('NN-1: planned-materials / request-materials lines.qty quá nhỏ / quá lớn → 400', async () => {
  const m = await mkMaterial(loc, 10);
  const po = await mkNvlOrder({ materials: [] });
  for (const path of ['planned-materials', 'request-materials']) {
    for (const qty of [0.001, 1e13, 'abc']) {
      const r = await call('POST', `/api/production-orders/${po.id}/${path}`, { lines: [{ material_id: m, qty, unit: 'KG' }] });
      assert.equal(r.status, 400, `${path} ${qty}: ${JSON.stringify(r.body)}`);
    }
  }
});

test('NN-1: saveTasks actual_qty 1e13 / 0,001 → 400; 0 vẫn được', async () => {
  const { po } = await issuedAndMade(0);
  assert.equal((await call('PUT', `/api/production-orders/${po.id}/tasks`, { tasks: [blow()] })).status, 200);
  const t = (await db.query(`SELECT task_code FROM production_tasks WHERE production_order_id = $1`, [po.id])).rows[0];
  const big = await call('PUT', `/api/production-orders/${po.id}/tasks`, { tasks: [blow({ task_code: t.task_code, actual_qty: 1e13 })] });
  assert.equal(big.status, 400, JSON.stringify(big.body));
  assert.match(big.body.message, /quá lớn/);
  const small = await call('PUT', `/api/production-orders/${po.id}/tasks`, { tasks: [blow({ task_code: t.task_code, actual_qty: 0.001 })] });
  assert.equal(small.status, 400, JSON.stringify(small.body));
  const zero = await call('PUT', `/api/production-orders/${po.id}/tasks`, { tasks: [blow({ task_code: t.task_code, actual_qty: 0 })] });
  assert.equal(zero.status, 200, JSON.stringify(zero.body));
});

// ---------- NN-2 ----------
test('NN-2: id không phải UUID → 404 ở request-materials, material-returns (GET/POST), GET chi tiết', async () => {
  for (const [method, path] of [
    ['POST', '/api/production-orders/abc/request-materials'],
    ['GET', '/api/production-orders/abc/material-returns'],
    ['POST', '/api/production-orders/abc/material-returns'],
    ['GET', '/api/production-orders/abc'],
  ]) {
    const r = await call(method, path, method === 'POST' ? { items: [{ trx_id: 'x', quantity: 1 }] } : undefined);
    assert.equal(r.status, 404, `${method} ${path}: ${r.status} ${JSON.stringify(r.body)}`);
  }
});
