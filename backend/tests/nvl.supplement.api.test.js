// T8: lệnh nvl_strict — sửa danh sách NVL không tạo phiếu Chờ xuất, giữ requested_initial; yêu cầu bổ sung CỘNG requested_initial.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const { nvlLoc, mkMaterial, mkNvlOrder, stockOf } = require('./helpers/nvl');
const db = require('../src/core/db');

let srv, user, loc;
before(async () => {
  await prepareTestDb();
  srv = await startServer();
  loc = await nvlLoc();
  user = await makeUser({ permissions: { production: { view: 'ALLOW', edit: 'ALLOW', request: 'ALLOW' } } });
});
after(async () => { await srv?.close(); await db.pool.end(); });

const call = (path, body) => api(srv.base, user.token, 'POST', path, body);
const initialOf = async (po, m) => (await db.query(
  `SELECT qty, requested_initial FROM production_order_materials WHERE production_order_id = $1 AND material_id = $2`, [po, m])).rows
  .map((r) => [Number(r.qty), r.requested_initial == null ? null : Number(r.requested_initial)]);

test('Sửa danh sách sau khi xuất: không phiếu Chờ xuất, không trừ tồn, giữ requested_initial', async () => {
  const m = await mkMaterial(loc, 500);
  const po = await mkNvlOrder({ materials: [{ id: m, qty: 100 }] });
  assert.equal((await call(`/api/production-orders/${po.id}/request-materials`, {})).status, 200);
  const r = await call(`/api/production-orders/${po.id}/planned-materials`, { lines: [{ material_id: m, qty: 150, unit: 'KG' }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(await initialOf(po.id, m), [[150, 100]]);
  assert.equal((await db.query(`SELECT 1 FROM outbound_slips WHERE prod_order_id = $1 AND status = 'Chờ xuất'`, [po.id])).rowCount, 0);
  assert.equal(await stockOf(m, loc), 400);
});

test('Yêu cầu bổ sung: xuất ngay phần thiếu, requested_initial cộng dồn', async () => {
  const m = await mkMaterial(loc, 500);
  const po = await mkNvlOrder({ materials: [{ id: m, qty: 100 }] });
  assert.equal((await call(`/api/production-orders/${po.id}/request-materials`, {})).status, 200);
  const r = await call(`/api/production-orders/${po.id}/request-materials`, { lines: [{ material_id: m, qty: 130, unit: 'KG' }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const slips = (await db.query(`SELECT s.status, SUM(l.quantity) AS q FROM outbound_slips s JOIN outbound_slip_lines l ON l.slip_id = s.id
    WHERE s.prod_order_id = $1 GROUP BY s.id ORDER BY s.created_at`, [po.id])).rows.map((x) => [x.status, Number(x.q)]);
  assert.deepEqual(slips, [['Đã xuất', 100], ['Đã xuất', 30]]);
  assert.deepEqual(await initialOf(po.id, m), [[130, 130]]);
  assert.equal(await stockOf(m, loc), 370);
});

test('Lệnh cũ: sửa danh sách vẫn đồng bộ phiếu Chờ xuất như trước', async () => {
  const m = await mkMaterial(loc, 500);
  const po = await mkNvlOrder({ strict: false, materials: [{ id: m, qty: 100 }] });
  assert.equal((await call(`/api/production-orders/${po.id}/request-materials`, {})).status, 200);
  assert.equal((await call(`/api/production-orders/${po.id}/planned-materials`, { lines: [{ material_id: m, qty: 120, unit: 'KG' }] })).status, 200);
  const q = (await db.query(`SELECT SUM(l.quantity) AS q FROM outbound_slips s JOIN outbound_slip_lines l ON l.slip_id = s.id
    WHERE s.prod_order_id = $1 AND s.status = 'Chờ xuất'`, [po.id])).rows[0].q;
  assert.equal(Number(q), 120);
  assert.deepEqual(await initialOf(po.id, m), [[120, null]]);
});
