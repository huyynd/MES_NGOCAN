// T7: chống race "Yêu cầu NVL" lệnh nvl_strict — TC3.
// Dựng race chắc chắn: test giữ khóa cấp mã phiếu (code:outbound_slips) → 2 request cùng đi tới chỗ chờ khóa,
// đợi thấy cả 2 đang chờ rồi mới nhả. Không có FOR UPDATE trên lệnh thì cả 2 đã tính "phần thiếu" → xuất 2 lần.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const { nvlLoc, mkMaterial, mkNvlOrder, stockOf } = require('./helpers/nvl');
const { raceUnderCodeLock } = require('./helpers/race');
const db = require('../src/core/db');

let srv, requester, loc;
before(async () => {
  await prepareTestDb();
  srv = await startServer();
  loc = await nvlLoc();
  requester = await makeUser({ permissions: { production: { view: 'ALLOW', request: 'ALLOW' } } });
});
after(async () => { await srv?.close(); await db.pool.end(); });

const request = (id) => api(srv.base, requester.token, 'POST', `/api/production-orders/${id}/request-materials`, {});

test('TC3a: bấm đồng thời cùng lệnh → chỉ xuất 1 lần', async () => {
  const m = await mkMaterial(loc, 300);
  const po = await mkNvlOrder({ materials: [{ id: m, qty: 100 }] });
  const rs = await raceUnderCodeLock('outbound_slips', [() => request(po.id), () => request(po.id)], 2);
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 400], JSON.stringify(rs.map((r) => r.body)));
  assert.equal(await stockOf(m, loc), 200);
  assert.equal((await db.query(`SELECT 1 FROM outbound_slips WHERE prod_order_id = $1`, [po.id])).rowCount, 1);
});

test('TC3b: hai lệnh giành tồn cuối → lệnh sau báo thiếu, tồn không âm', async () => {
  const m = await mkMaterial(loc, 100);
  const a = await mkNvlOrder({ materials: [{ id: m, qty: 60 }] });
  const b = await mkNvlOrder({ materials: [{ id: m, qty: 60 }] });
  const rs = await raceUnderCodeLock('outbound_slips', [() => request(a.id), () => request(b.id)], 2);
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 400], JSON.stringify(rs.map((r) => r.body)));
  assert.match(rs.find((r) => r.status === 400).body.message, /thiếu/);
  assert.equal(await stockOf(m, loc), 40);
});
