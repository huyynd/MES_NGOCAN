// T11: trả NVL không vượt (đã xuất − đã trả) — TC8; requested_initial không đổi khi trả.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const { nvlLoc, mkMaterial, mkNvlOrder, stockOf } = require('./helpers/nvl');
const db = require('../src/core/db');

let srv, editor, loc;
before(async () => {
  await prepareTestDb();
  srv = await startServer();
  loc = await nvlLoc();
  editor = await makeUser({ permissions: { production: { view: 'ALLOW', edit: 'ALLOW', request: 'ALLOW' } } });
});
after(async () => { await srv?.close(); await db.pool.end(); });

const call = (method, path, body) => api(srv.base, editor.token, method, path, body);
const ret = (po, items) => call('POST', `/api/production-orders/${po.id}/material-returns`, { items });
const reqInit = async (po) => (await db.query(`SELECT requested_initial FROM production_order_materials WHERE production_order_id = $1`, [po.id])).rows.map((r) => Number(r.requested_initial));

async function issued() {
  const m = await mkMaterial(loc, 100);
  const po = await mkNvlOrder({ materials: [{ id: m, qty: 10 }] });
  assert.equal((await call('POST', `/api/production-orders/${po.id}/request-materials`, {})).status, 200);
  const lines = (await call('GET', `/api/production-orders/${po.id}/material-returns`)).body.data.lines;
  return { m, po, trx: lines[0].trx_id };
}

test('TC8: trả vượt phần đã xuất → 400, tồn không đổi', async () => {
  const { m, po, trx } = await issued();
  const r = await ret(po, [{ trx_id: trx, quantity: 11 }]);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(await stockOf(m, loc), 90);
});

test('TC8: tách cùng 1 dòng nguồn thành nhiều mục để lách giới hạn → 400, tồn không đổi', async () => {
  const { m, po, trx } = await issued();
  const r = await ret(po, [{ trx_id: trx, quantity: 6 }, { trx_id: trx, quantity: 6 }]);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(await stockOf(m, loc), 90);
});

test('TC8: trả lần 2 vượt phần còn lại (đã xuất − đã trả) → 400', async () => {
  const { m, po, trx } = await issued();
  assert.equal((await ret(po, [{ trx_id: trx, quantity: 4 }])).status, 201);
  const r = await ret(po, [{ trx_id: trx, quantity: 7 }]);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(await stockOf(m, loc), 94);
  assert.equal((await ret(po, [{ trx_id: trx, quantity: 6 }])).status, 201);
  assert.equal(await stockOf(m, loc), 100);
});

test('Trả NVL: requested_initial giữ nguyên', async () => {
  const { po, trx } = await issued();
  assert.deepEqual(await reqInit(po), [10]);
  assert.equal((await ret(po, [{ trx_id: trx, quantity: 4 }])).status, 201);
  assert.deepEqual(await reqInit(po), [10]);
});

test('Số lượng trả là chữ / âm → 400 (không 500)', async () => {
  const { po, trx } = await issued();
  assert.equal((await ret(po, [{ trx_id: trx, quantity: 'abc' }])).status, 400);
  assert.equal((await ret(po, [{ trx_id: trx, quantity: -3 }])).status, 400);
});
