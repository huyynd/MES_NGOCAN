// Ba màn Lệnh theo trạng thái / Kế hoạch / Báo cáo lọc theo công đoạn (docs/specs/phan-quyen-cong-doan.md, mục 7)
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, makeUnit, api, uid } = require('./helpers/fixtures');
const { setupRollWorld, mkOrder } = require('./helpers/rolls');
const db = require('../src/core/db');

const VIEW = Object.fromEntries(['orderstatus', 'planning', 'reports', 'rep_employee', 'production'].map((k) => [k, { view: 'ALLOW', edit: 'ALLOW' }]));
let srv, w, admin, none, blowLead, cutLead, blow, cut, cutMachine, both, blowOnly, bare, bEmp, cEmp;
const as = (u, m, p, b) => api(srv.base, u?.token, m, `/api${p}`, b);
const get = async (u, p) => { const r = await as(u, 'GET', p); assert.equal(r.status, 200, `${p}: ${JSON.stringify(r.body)}`); return r.body; };
const one = async (sql, p) => (await db.query(sql, p)).rows[0];
let seq = 0;
async function addTask(po, stage, e, x = {}) {
  seq++;
  return one(`INSERT INTO production_tasks (production_order_id, task_code, stage, quantity, actual_qty, scrap_qty, status, seq, assigned_worker, assigned_worker_id, machine_id, planned_date)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
  [po.id, `${po.order_code}-${seq}`, stage, 1000, x.actual ?? null, x.scrap ?? 0, x.status || 'Chờ', seq, e?.name || null, e?.id || null, x.machine || null, x.date || null]);
}
async function unit(stage) {
  const x = await makeUnit({ kind: 'XUONG' }); const u = await makeUnit({ kind: 'TO', parentId: x.id || x });
  await db.query('UPDATE org_units SET stage = $1 WHERE id = $2', [stage, u.id || u]); return u.id || u;
}
const emp = (unitId) => { const s = uid(); return one('INSERT INTO employees (employee_code, name, org_unit_id) VALUES ($1,$2,$3) RETURNING id, name', [`T-${s}`, `CN ${s}`, unitId]); };
const inGroups = async (u) => (await get(u, '/planning/groups?status=' + encodeURIComponent('Đang sản xuất'))).groups.flatMap((g) => g.orders);

before(async () => {
  await prepareTestDb(); srv = await startServer(); w = await setupRollWorld();
  blow = await unit('Thổi'); cut = await unit('Cắt');
  admin = await makeUser({ isAdmin: true }); none = await makeUser({ permissions: VIEW });
  blowLead = await makeUser({ permissions: VIEW }); cutLead = await makeUser({ permissions: VIEW });
  await db.query('INSERT INTO org_unit_managers (user_id, org_unit_id) VALUES ($1,$2),($3,$4)', [blowLead.id, blow, cutLead.id, cut]);
  cutMachine = (await one(`INSERT INTO machines (machine_code, name, factory) VALUES ($1, 'Máy cắt test', 'Nhà máy cắt') RETURNING id`, [`C${uid()}`])).id;
  bEmp = await emp(blow); cEmp = await emp(cut);
  both = await mkOrder(w); blowOnly = await mkOrder(w); bare = await mkOrder(w);
  await db.query(`UPDATE production_orders SET status = 'Đang sản xuất' WHERE id = ANY($1::uuid[])`, [[both.id, blowOnly.id, bare.id]]);
  await addTask(both, 'Thổi', bEmp, { status: 'Hoàn thành', actual: 700, scrap: 7, machine: w.machine, date: '2026-12-01' });
  await addTask(both, 'Cắt', cEmp, { status: 'Hoàn thành', actual: 200, scrap: 2, machine: cutMachine, date: '2026-12-05' });
  await addTask(blowOnly, 'Thổi', bEmp, { machine: w.machine, date: '2026-12-02' });
});
after(async () => { await srv?.close(); await db.pool.end(); });

test('Lệnh theo trạng thái: chỉ lệnh có việc của đội; máy / ngày / tiến độ của đội', async () => {
  const b = await inGroups(blowLead), c = await inGroups(cutLead), a = await inGroups(admin);
  const f = (rows, po) => rows.find((r) => r.id === po.id);
  assert.ok(f(b, blowOnly)); assert.ok(!f(c, blowOnly), 'Cắt không thấy lệnh chỉ có Thổi');
  assert.ok(f(b, bare) && f(c, bare), 'lệnh chưa chia công đoạn vẫn hiện');
  assert.equal(f(b, both).machine_name_display, 'Máy test'); assert.equal(Number(f(b, both).produced_qty), 700);
  assert.equal(f(c, both).machine_name_display, 'Máy cắt test'); assert.equal(Number(f(c, both).produced_qty), 200);
  assert.equal(String(f(c, both).planned_date_display).slice(0, 10), '2026-12-05');
  assert.match(f(a, both).machine_name_display, /Máy cắt test, Máy test/); assert.equal(Number(f(a, both).produced_qty), 200);
  assert.equal((await as(null, 'GET', '/planning/groups')).status, 401);
});

test('Lịch kế hoạch: lọc lệnh; người không gắn tổ vẫn thấy hết', async () => {
  const see = async (u, po) => (await get(u, `/production-orders?q=${po.order_code}`)).data[0];
  assert.equal(await see(cutLead, blowOnly), undefined);
  assert.ok(await see(none, blowOnly));
  assert.equal(String((await see(blowLead, both)).start_date).slice(0, 10), '2026-12-01');
  assert.equal(String((await see(cutLead, both)).start_date).slice(0, 10), '2026-12-05');
});

test('Phân công trong lệnh: dòng của đội khác được đánh dấu để màn hình ẩn', async () => {
  const rows = (await get(blowLead, `/production-orders/${both.id}/tasks`)).data;
  assert.deepEqual(rows.map((r) => [r.stage, r.other_stage]), [['Thổi', false], ['Cắt', true]]);
  assert.ok((await get(admin, `/production-orders/${both.id}/tasks`)).data.every((r) => !r.other_stage));
});

test('Kéo lịch: tổ trưởng chỉ dời ngày của đội mình; lệnh không có việc của đội → 403', async () => {
  const po = await mkOrder(w);
  await addTask(po, 'Thổi', bEmp, { date: '2026-12-01' }); await addTask(po, 'Cắt', cEmp, { date: '2026-12-05' });
  const dates = async () => (await db.query('SELECT planned_date::text d FROM production_tasks WHERE production_order_id = $1 ORDER BY seq', [po.id])).rows.map((r) => r.d);
  assert.equal((await as(cutLead, 'PUT', `/production-orders/${po.id}/reschedule`, { date: '2026-12-08' })).status, 200);
  assert.deepEqual(await dates(), ['2026-12-01', '2026-12-08']);
  assert.equal((await as(blowLead, 'PUT', `/production-orders/${po.id}/reschedule`, { date: '' })).status, 200);
  assert.deepEqual(await dates(), [null, '2026-12-08']);
  assert.equal((await as(cutLead, 'PUT', `/production-orders/${blowOnly.id}/reschedule`, { date: '2026-12-08' })).status, 403);
  assert.equal((await as(admin, 'PUT', `/production-orders/${po.id}/reschedule`, { date: '2026-12-10' })).status, 200);
  assert.deepEqual(await dates(), ['2026-12-10', '2026-12-10']);
});

test('Đơn hàng cần SX: đội Cắt không thấy hàng chỉ cần thổi', async () => {
  const cu = await one(`INSERT INTO customers (customer_code, name) VALUES ($1, 'KH test') RETURNING id`, [`K${uid()}`]);
  const so = await one(`INSERT INTO sales_orders (order_code, status, customer_id) VALUES ($1, 'Mới', $2) RETURNING id`, [`SO${uid()}`, cu.id]);
  await db.query(`INSERT INTO sales_order_items (sales_order_id, product_id, quantity, unit) VALUES ($1,$2,10,'KG'),($1,$3,10,'KG')`, [so.id, w.roll, w.bag]);
  const see = async (u) => (await get(u, '/planning/from-orders')).batches.map((b) => b.product_id);
  const c = await see(cutLead), b = await see(blowLead);
  assert.ok(c.includes(w.bag) && !c.includes(w.roll)); assert.ok(b.includes(w.bag) && b.includes(w.roll));
});

test('Nhu cầu NVL: chỉ tính lệnh có việc của đội', async () => {
  const n = async (u) => (await get(u, '/planning/material-requirements')).missing_bom.map((x) => x.order_code);
  assert.ok((await n(blowLead)).includes(blowOnly.order_code)); assert.ok(!(await n(cutLead)).includes(blowOnly.order_code));
});

test('Báo cáo KPI / chi tiết / máy theo đội', async () => {
  const q = async (u) => (await get(u, '/reports/kpi')).charts.quality;
  const [a0, b0, c0] = [await q(admin), await q(blowLead), await q(cutLead)];
  await addTask(both, 'Cắt', cEmp, { status: 'Hoàn thành', actual: 50, scrap: 1 });
  const [a1, b1, c1] = [await q(admin), await q(blowLead), await q(cutLead)];
  assert.equal(a1.passed - a0.passed, 50); assert.equal(b1.passed - b0.passed, 0); assert.equal(c1.passed - c0.passed, 50);
  const d = async (u, po) => get(u, `/reports/detailed?orderCode=${po.order_code}`);
  assert.equal(Number((await d(blowLead, both)).data[0].actual_qty), 700); assert.equal(Number((await d(cutLead, both)).data[0].actual_qty), 250);
  assert.equal(Number((await d(blowLead, both)).summary.total_done_qty), 700);
  const hid = await d(cutLead, blowOnly);
  assert.equal(hid.data.length, 0); assert.equal(hid.summary.total_orders, 0); assert.ok(!hid.orderCodes.some((x) => x.order_code === blowOnly.order_code));
  const m = async (u) => (await get(u, '/reports/machines')).machine_stats.map((x) => x.id);
  assert.ok((await m(blowLead)).includes(w.machine)); assert.ok(!(await m(blowLead)).includes(cutMachine));
  assert.ok((await m(admin)).includes(cutMachine));
});

test('Hiệu suất nhân viên: chỉ người của đội; việc đã làm ở công đoạn cũ vẫn tính cho người đó', async () => {
  const moved = await emp(cut); // trước làm Thổi, nay ở tổ Cắt
  await addTask(both, 'Thổi', moved, { status: 'Hoàn thành', actual: 30 });
  await addTask(both, 'Cắt', moved, { status: 'Hoàn thành', actual: 5 });
  const list = async (u) => new Map((await get(u, '/reports/employees')).data.map((r) => [r.employee_id, Number(r.actual_qty)]));
  const b = await list(blowLead), c = await list(cutLead), a = await list(admin);
  assert.ok(b.has(bEmp.id) && !b.has(cEmp.id)); assert.ok(c.has(cEmp.id) && !c.has(bEmp.id));
  assert.deepEqual([b.get(moved.id), c.get(moved.id), a.get(moved.id)], [30, 5, 35]);
  const t = (u, e) => as(u, 'GET', `/reports/employees/${encodeURIComponent(e.name)}/tasks`);
  assert.equal((await t(blowLead, cEmp)).status, 403);
  assert.deepEqual((await t(blowLead, moved)).body.stages.map((s) => s.stage), ['Thổi']);
  // công nhân tự xem mình: đủ cả hai công đoạn
  const me = await makeUser({ permissions: VIEW });
  await db.query('UPDATE employees SET user_id = $1 WHERE id = $2', [me.id, moved.id]);
  await db.query('UPDATE users SET linked_worker = $1 WHERE id = $2', [moved.name, me.id]);
  assert.equal((await list(me)).get(moved.id), 35);
  assert.equal((await t(me, moved)).body.stages.length, 2);
});
