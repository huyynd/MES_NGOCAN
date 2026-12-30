// Gộp nhánh chấm công vào nhánh chính (2026-12-29): chỗ hai bên gặp nhau.
//  1. Đóng / hủy đóng lệnh và đơn khi có người đang sửa bản ghi đó → chặn riêng bản ghi đó, nêu tên; Admin mở khóa được (chủ dự án chốt).
//  2. Mã dòng phân công chỉ tăng — cả khi ghi cuộn trên app và khi giao lại việc.
//  3. Lệnh đã đóng: không giao lại, đổi máy, xếp lịch, ghi cuộn.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_lock';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, makeUnit, makeEmployee, api, uid } = require('./helpers/fixtures');
const { setupRollWorld, mkOrder } = require('./helpers/rolls');
const db = require('../src/core/db');

let srv, w, admin, lan, closer, blow;
const as = (u, m, p, b, token) => api(srv.base, u.token, m, `/api${p}`, b, token ? { 'X-Edit-Lock': token } : {});
const one = async (sql, p = []) => (await db.query(sql, p)).rows[0];
const ok = (r) => { assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`); return r.body; };
const row = (table, id) => one(`SELECT status, close_reason FROM ${table} WHERE id = $1`, [id]);

let seq = 0;
async function addTask(po, { actual = null, status = 'Đang sản xuất', worker } = {}) {
  seq++;
  const e = worker || await makeEmployee({ orgUnitId: blow });
  const { name } = await one('SELECT name FROM employees WHERE id = $1', [e]);
  return one(`INSERT INTO production_tasks (production_order_id, task_code, stage, quantity, actual_qty, status, seq, assigned_worker, assigned_worker_id, machine_id)
    VALUES ($1, $2, 'Thổi', 500, $3, $4, 1, $5, $6, $7) RETURNING id, task_code`,
  [po.id, `${po.order_code}-1`, actual, status, name, e, w.machine]);
}
async function salesOrder() {
  const cu = await one(`INSERT INTO customers (customer_code, name) VALUES ($1, 'Khách thử') RETURNING id`, [`K-${uid()}`]);
  const so = await one(`INSERT INTO sales_orders (order_code, status, customer_id) VALUES ($1, 'Mới', $2) RETURNING id, order_code`, [`SO-${uid()}`, cu.id]);
  await db.query(`INSERT INTO sales_order_items (sales_order_id, product_id, quantity, unit, unit_price) VALUES ($1, $2, 10, 'KG', 100)`, [so.id, w.bag]);
  return so;
}

before(async () => {
  await prepareTestDb();
  srv = await startServer();
  w = await setupRollWorld();
  blow = await makeUnit({ kind: 'TO', parentId: await makeUnit({ kind: 'XUONG' }) });
  await db.query(`UPDATE org_units SET stage = 'Thổi' WHERE id = $1`, [blow]);
  admin = await makeUser({ isAdmin: true });
  const edit = { view: 'ALLOW', edit: 'ALLOW' };
  lan = await makeUser({ permissions: { production: edit, orders: edit } });
  closer = await makeUser({ permissions: { production: { view: 'ALLOW', edit: 'ALLOW', close_period: 'ALLOW', approve_material_loss: 'ALLOW' } } });
  await db.query(`INSERT INTO app_settings (key, value) VALUES ('month_close_open_day', to_jsonb(1::int)) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
});
after(async () => { await srv?.close(); await db.pool.end(); });

const CASES = {
  'lệnh sản xuất': { base: '/production-orders', table: 'production_orders', body: { close_reason: 'khac', return_items: [] },
    make: async () => { const po = await mkOrder(w); await db.query(`UPDATE production_orders SET status = 'Đang sản xuất' WHERE id = $1`, [po.id]); return po; } },
  'đơn hàng': { base: '/sales-orders', table: 'sales_orders', body: { close_reason: 'khac' }, make: salesOrder },
};
for (const [name, c] of Object.entries(CASES)) {
  test(`${name}: đang có người sửa → không đóng / hủy đóng được, bản ghi khác vẫn đóng, Admin mở khóa thì đóng được`, async () => {
    const a = await c.make(), b = await c.make();
    const { full_name: who } = await one('SELECT full_name FROM users WHERE id = $1', [lan.id]);
    ok(await as(lan, 'POST', `${c.base}/${a.id}/edit-lock`));

    const r = await as(closer, 'POST', `${c.base}/${a.id}/close`, c.body);
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.ok(r.body.message.includes(who) && /đang sửa/.test(r.body.message), r.body.message);
    assert.equal((await row(c.table, a.id)).close_reason, null, 'bị chặn thì chưa được đóng');
    ok(await as(closer, 'POST', `${c.base}/${b.id}/close`, c.body)); // bản ghi khác không bị ảnh hưởng

    ok(await as(admin, 'POST', `${c.base}/${a.id}/edit-lock/force-release`));
    ok(await as(closer, 'POST', `${c.base}/${a.id}/close`, c.body));
    assert.equal((await row(c.table, a.id)).close_reason, 'khac');

    ok(await as(lan, 'POST', `${c.base}/${a.id}/edit-lock`));
    assert.equal((await as(closer, 'POST', `${c.base}/${a.id}/reopen`, {})).status, 409);
    assert.equal((await row(c.table, a.id)).close_reason, 'khac');
    ok(await as(closer, 'POST', `${c.base}/${b.id}/reopen`, {}));
  });

  test(`${name}: không có quyền chốt → 403 kể cả khi đang có người sửa (không lộ tên người sửa)`, async () => {
    const a = await c.make();
    ok(await as(lan, 'POST', `${c.base}/${a.id}/edit-lock`));
    for (const act of ['close', 'reopen']) {
      const r = await as(await makeUser(), 'POST', `${c.base}/${a.id}/${act}`, c.body);
      assert.equal(r.status, 403); assert.ok(!/đang sửa/.test(r.body.message));
    }
  });
}

test('Mã dòng chỉ tăng: ghi cuộn trên app và giao lại việc không dùng lại số đã xóa', async () => {
  const po = await mkOrder(w); const t = await addTask(po);
  await db.query('UPDATE production_orders SET last_task_no = 7 WHERE id = $1', [po.id]); // dòng 2…7 từng có, đã xóa
  const r = ok(await as(admin, 'POST', `/production-orders/${po.id}/record-rolls`, { task_code: t.task_code, weights: [10, 20] }));
  assert.deepEqual(r.rolls.map((x) => x.task_code), [`${po.order_code}-8`, `${po.order_code}-9`]);
  ok(await as(admin, 'POST', `/production/tasks/${t.id}/reassign`, { employee_id: await makeEmployee({ orgUnitId: blow }) }));
  assert.equal((await one('SELECT task_code FROM production_tasks WHERE id = $1', [t.id])).task_code, `${po.order_code}-10`);
  assert.equal((await one('SELECT last_task_no n FROM production_orders WHERE id = $1', [po.id])).n, 10);
});

test('Lệnh đã đóng: không giao lại, đổi máy, xếp lịch, dời lịch, đổi trạng thái việc, ghi cuộn', async () => {
  const po = await mkOrder(w); const t = await addTask(po, { status: 'Chờ' });
  ok(await as(closer, 'POST', `/production-orders/${po.id}/close`, { close_reason: 'khac', return_items: [] }));
  const e = await makeEmployee({ orgUnitId: blow });
  const machine = (await one(`INSERT INTO machines (machine_code, name, factory) VALUES ($1, 'Máy khác', 'Nhà máy thổi') RETURNING id`, [`M-${uid()}`])).id;
  const calls = {
    'giao lại': ['POST', `/production/tasks/${t.id}/reassign`, { employee_id: e }],
    'đổi máy': ['POST', `/production/tasks/${t.id}/change-machine`, { machine_id: machine }],
    'xếp lịch': ['PUT', `/planning/schedule/${t.id}`, { machine_id: machine }],
    'dời lịch': ['PUT', `/production-orders/${po.id}/reschedule`, { date: '2030-01-05' }],
    'bắt đầu việc': ['PUT', `/production/tasks/${t.id}`, { status: 'Đang sản xuất' }],
    'ghi cuộn': ['POST', `/production-orders/${po.id}/record-rolls`, { task_code: t.task_code, weights: [10] }],
  };
  const sai = [];
  for (const [n, [m, p, b]] of Object.entries(calls)) { const r = await as(admin, m, p, b); if (r.status !== 400) sai.push(`${n}: ${r.status} ${JSON.stringify(r.body)}`); }
  assert.deepEqual(sai, []);
  assert.deepEqual(await row('production_orders', po.id), { status: 'Hoàn thành', close_reason: 'khac' });
});
