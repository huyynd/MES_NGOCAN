// T10b: không cho đảo phiếu xuất NVL (DPX) của lệnh nvl_strict — muốn bớt NVL dùng phiếu trả NVL. Lệnh cũ đảo như cũ.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const { nvlLoc, mkMaterial, mkNvlOrder, stockOf, orderRow } = require('./helpers/nvl');
const db = require('../src/core/db');

let srv, editor, admin, loc;
before(async () => {
  await prepareTestDb();
  srv = await startServer();
  loc = await nvlLoc();
  editor = await makeUser({ permissions: { production: { view: 'ALLOW', edit: 'ALLOW', request: 'ALLOW' }, inv_outbound: { view: 'ALLOW', confirm: 'ALLOW' } } });
  admin = await makeUser({ isAdmin: true });
});
after(async () => { await srv?.close(); await db.pool.end(); });

const call = (who, method, path, body) => api(srv.base, who.token, method, path, body);
const slipOf = async (po) => (await db.query(`SELECT id, slip_code, status FROM outbound_slips WHERE prod_order_id = $1`, [po.id])).rows[0];

test('Lệnh mới: đảo phiếu NVL → 400 hướng dẫn lập phiếu trả NVL, phiếu và tồn giữ nguyên', async () => {
  const m = await mkMaterial(loc, 100);
  const po = await mkNvlOrder({ materials: [{ id: m, qty: 10 }] });
  assert.equal((await call(editor, 'POST', `/api/production-orders/${po.id}/request-materials`, {})).status, 200);
  const slip = await slipOf(po);
  const r = await call(admin, 'POST', '/api/outbound-slips/reverse', { slip_code: slip.slip_code });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.message, /phiếu trả NVL/);
  assert.match(r.body.message, new RegExp(po.order_code));
  assert.equal((await slipOf(po)).status, 'Đã xuất');
  assert.equal(await stockOf(m, loc), 90);
  assert.equal((await orderRow(po.id)).status, 'Đang sản xuất');
});

test('Lệnh cũ: đảo phiếu NVL đã xác nhận như trước', async () => {
  const m = await mkMaterial(loc, 100);
  const po = await mkNvlOrder({ strict: false, materials: [{ id: m, qty: 10 }] });
  assert.equal((await call(editor, 'POST', `/api/production-orders/${po.id}/request-materials`, {})).status, 200);
  const slip = await slipOf(po);
  assert.equal(slip.status, 'Chờ xuất');
  const c = await call(editor, 'POST', `/api/outbound-slips/${slip.id}/confirm`, {});
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal(await stockOf(m, loc), 90);
  const r = await call(admin, 'POST', '/api/outbound-slips/reverse', { slip_code: slip.slip_code });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await slipOf(po)).status, 'Đã đảo');
  assert.equal(await stockOf(m, loc), 100);
});
