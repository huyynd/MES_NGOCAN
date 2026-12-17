// T6: getIssuedState + "Yêu cầu NVL" xuất ngay cho lệnh nvl_strict — TC1, TC2, TC10, TC11.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const { nvlLoc, mkMaterial, mkNvlOrder, stockOf, orderRow } = require('./helpers/nvl');
const db = require('../src/core/db');
const { getIssuedState } = require('../src/modules/production/materialGate');

let srv, requester, viewer, loc;
before(async () => {
  await prepareTestDb();
  srv = await startServer();
  loc = await nvlLoc();
  requester = await makeUser({ permissions: { production: { view: 'ALLOW', request: 'ALLOW' } } });
  viewer = await makeUser({ permissions: { production: { view: 'ALLOW', edit: 'ALLOW' } } });
});
after(async () => { await srv?.close(); await db.pool.end(); });

const request = (who, id, body = {}) => api(srv.base, who.token, 'POST', `/api/production-orders/${id}/request-materials`, body);

test('getIssuedState: lệnh chưa có phiếu → issued false, perMaterial theo danh sách', async () => {
  const m = await mkMaterial(loc, 0);
  const po = await mkNvlOrder({ materials: [{ id: m, qty: 50 }] });
  const st = await getIssuedState(db, po.id);
  assert.equal(st.issued, false);
  assert.deepEqual(st.perMaterial.map((x) => [x.product_id, x.issued, x.returned]), [[m, 0, 0]]);
});

test('TC1: đủ tồn → PXK Đã xuất, tồn giảm, sổ cái Xuất delta âm, lệnh Đang sản xuất, requested_initial', async () => {
  const m1 = await mkMaterial(loc, 500);
  const m2 = await mkMaterial(loc, 300);
  const po = await mkNvlOrder({ materials: [{ id: m1, qty: 400 }, { id: m2, qty: 100 }] });
  const r = await request(requester, po.id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const slip = (await db.query(`SELECT slip_code, status FROM outbound_slips WHERE prod_order_id = $1`, [po.id])).rows;
  assert.equal(slip.length, 1);
  assert.equal(slip[0].status, 'Đã xuất');
  assert.equal(r.body.slip_code, slip[0].slip_code);
  assert.equal(await stockOf(m1, loc), 100);
  assert.equal(await stockOf(m2, loc), 200);
  const trx = (await db.query(`SELECT product_id, delta FROM inventory_transactions WHERE ref_code = $1 AND trx_type = 'Xuất' ORDER BY delta`, [slip[0].slip_code])).rows;
  assert.deepEqual(trx.map((t) => [t.product_id, Number(t.delta)]), [[m1, -400], [m2, -100]]);
  assert.equal((await orderRow(po.id)).status, 'Đang sản xuất');
  const st = await getIssuedState(db, po.id);
  assert.equal(st.issued, true);
  const byId = new Map(st.perMaterial.map((x) => [x.product_id, x]));
  assert.deepEqual([byId.get(m1).issued, byId.get(m1).requested_initial], [400, 400]);
  assert.deepEqual([byId.get(m2).issued, byId.get(m2).requested_initial], [100, 100]);
});

test('TC2: một NVL thiếu → 400 kèm danh sách thiếu, không phiếu, không trừ, lệnh giữ trạng thái', async () => {
  const m1 = await mkMaterial(loc, 500);
  const m2 = await mkMaterial(loc, 30);
  const po = await mkNvlOrder({ status: 'Đã lên kế hoạch', materials: [{ id: m1, qty: 400 }, { id: m2, qty: 100 }] });
  const r = await request(requester, po.id);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.message, /khả dụng 30 KG, cần 100 KG → thiếu 70 KG/);
  assert.equal(r.body.shortages.length, 1);
  assert.equal((await db.query(`SELECT 1 FROM outbound_slips WHERE prod_order_id = $1`, [po.id])).rowCount, 0);
  assert.equal(await stockOf(m1, loc), 500);
  assert.equal(await stockOf(m2, loc), 30);
  const o = await orderRow(po.id);
  assert.equal(o.status, 'Đã lên kế hoạch');
  assert.equal(o.materials_issued, false);
});

test('TC10: vai trò không có production:request → 403, tồn không đổi', async () => {
  const m = await mkMaterial(loc, 100);
  const po = await mkNvlOrder({ materials: [{ id: m, qty: 10 }] });
  const r = await request(viewer, po.id);
  assert.equal(r.status, 403);
  assert.equal(await stockOf(m, loc), 100);
});

for (const status of ['Đã hủy', 'Hoàn thành']) {
  test(`TC11: lệnh ${status} → Yêu cầu NVL bị chặn, không trừ tồn`, async () => {
    const m = await mkMaterial(loc, 100);
    const po = await mkNvlOrder({ status, materials: [{ id: m, qty: 10 }] });
    const r = await request(requester, po.id);
    assert.equal(r.status, 400);
    assert.equal(await stockOf(m, loc), 100);
  });
}

test('Lệnh cũ (nvl_strict FALSE) → vẫn tạo phiếu Chờ xuất, chưa trừ tồn', async () => {
  const m = await mkMaterial(loc, 100);
  const po = await mkNvlOrder({ strict: false, materials: [{ id: m, qty: 10 }] });
  const r = await request(requester, po.id);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await db.query(`SELECT status FROM outbound_slips WHERE prod_order_id = $1`, [po.id])).rows[0].status, 'Chờ xuất');
  assert.equal(await stockOf(m, loc), 100);
  assert.equal((await orderRow(po.id)).status, 'Chờ duyệt');
});

test('Lỗi CSDL không lộ chi tiết ra client', async () => {
  const po = await mkNvlOrder();
  const r = await request(requester, po.id, { lines: [{ material_id: '00000000-0000-0000-0000-000000000000', qty: 5, unit: 'KG' }] });
  // Vòng sửa lỗi THẤP: NVL không tồn tại nay bị chặn 400 ở biên (nonMaterialError) trước khi chạm CSDL;
  // ca lỗi CSDL thật → câu chung có ở nvl.low.api.test.js (L4).
  assert.equal(r.status, 400);
  assert.doesNotMatch(r.body.message, /Key|constraint|violates|material_id/i);
});
