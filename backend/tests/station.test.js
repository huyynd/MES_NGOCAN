// Máy chung của tổ — bấm tên + PIN (docs/specs/may-chung-che-do-cong-nhan.md)
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, makeUnit, api, uid } = require('./helpers/fixtures');
const { setupRollWorld, mkOrder } = require('./helpers/rolls');
const { hashPassword } = require('../src/modules/auth/authController');
const db = require('../src/core/db');

const EDIT = { orderstatus: { view: 'ALLOW', edit: 'ALLOW' }, execution: { view: 'ALLOW', execute: 'ALLOW' } };
const PIN = '482915';
let srv, w, unitId, otherUnit, leader, a, b, noPin, outsider;
const call = (token, m, p, body) => api(srv.base, token, m, `/api${p}`, body);
const one = async (sql, p) => (await db.query(sql, p)).rows[0];
const task = (id) => one('SELECT * FROM production_tasks WHERE id = $1', [id]);

async function unit(stage) {
  const x = await makeUnit({ kind: 'XUONG' });
  const u = await makeUnit({ kind: 'TO', parentId: x.id || x });
  await db.query('UPDATE org_units SET stage = $1 WHERE id = $2', [stage, u.id || u]);
  return u.id || u;
}
const emp = (org, pin = PIN) => { const s = uid(); return one(`INSERT INTO employees (employee_code, name, org_unit_id, pin_hash) VALUES ($1, $2, $3, $4) RETURNING id, name`,
  [`S-${s}`, `CN ${s}`, org, pin && hashPassword(pin)]); };
const lead = async (u, org) => db.query('INSERT INTO org_unit_managers (org_unit_id, user_id) VALUES ($1, $2)', [org, u.id]);
let seq = 0;
async function addTask(po, e, { stage = 'Thổi', byName = false, status = 'Chờ' } = {}) {
  seq++;
  return one(`INSERT INTO production_tasks (production_order_id, task_code, stage, quantity, status, seq, assigned_worker, assigned_worker_id, machine_id)
    VALUES ($1, $2, $3, 500, $4, $5, $6, $7, $8) RETURNING id, task_code`,
  [po.id, `${po.order_code}-${seq}`, stage, status, seq, e.name, byName ? null : e.id, w.machine]);
}
const open = async (u = leader) => (await call(u.token, 'POST', '/station/open')).body.token;
const enter = async (st, e, pin = PIN) => call(st, 'POST', '/station/identify', { employee_id: e.id, pin });

before(async () => {
  await prepareTestDb();
  srv = await startServer();
  w = await setupRollWorld();
  unitId = await unit('Thổi'); otherUnit = await unit('Cắt');
  leader = await makeUser({ permissions: EDIT }); await lead(leader, unitId);
  a = await emp(unitId); b = await emp(unitId); noPin = await emp(unitId, null); outsider = await emp(otherUnit);
});
after(async () => { await srv?.close?.(); });

test('Chỉ tổ trưởng bật được chế độ công nhân; phiên máy không dùng được cho API thường', async () => {
  const plain = await makeUser({ permissions: EDIT });
  assert.equal((await call(plain.token, 'POST', '/station/open')).status, 403);
  assert.equal((await call(null, 'POST', '/station/open')).status, 401);
  const st = await open(); assert.ok(st);
  const roster = await call(st, 'GET', '/station/hr/team/roster');
  assert.equal(roster.status, 200); assert.ok(roster.body.employees.some((e) => e.id === a.id));
  assert.equal(JSON.stringify(roster.body).includes('pin_hash'), false);
  const po = await mkOrder(w); const t = await addTask(po, a);
  for (const [m, p, body] of [['GET', '/auth/me'], ['GET', '/production/execution'], ['GET', '/hr/team/roster'], ['GET', '/customers'],
    ['POST', `/production/tasks/${t.id}/reassign`, { employee_id: b.id }], ['PUT', `/production-orders/${po.id}/tasks`, { tasks: [] }],
    ['GET', '/station/tasks'], ['PUT', `/station/tasks/${t.id}/status`, { status: 'Đang sản xuất' }], ['POST', '/station/open']]) {
    assert.equal((await call(st, m, p, body)).status, 401, `phiên máy: ${m} ${p}`);
  }
});

test('PIN: đúng thì vào, sai / chưa có PIN / người tổ khác thì không', async () => {
  const st = await open();
  assert.equal((await enter(st, a, '000001')).status, 401);
  assert.equal((await enter(st, noPin)).status, 400);
  assert.equal((await enter(st, outsider)).status, 404);
  assert.equal((await enter(leader.token, a)).status, 401, 'phiên tổ trưởng không dùng để kiểm PIN ở đây');
  const ok = await enter(st, a);
  assert.equal(ok.status, 200); assert.equal(ok.body.employee.id, a.id); assert.ok(ok.body.token);
});

test('Công nhân chỉ thấy và chỉ ghi được việc của mình; ghi cuộn đứng tên mình', async () => {
  const po = await mkOrder(w, { product: w.roll });
  const mine = await addTask(po, a); const byName = await addTask(po, a, { byName: true }); const other = await addTask(po, b);
  const tk = (await enter(await open(), a)).body.token;
  const list = await call(tk, 'GET', '/station/tasks');
  assert.equal(list.status, 200);
  const ids = list.body.data.map((x) => x.id);
  assert.ok(ids.includes(mine.id) && ids.includes(byName.id) && !ids.includes(other.id));
  assert.equal('customer_phone' in list.body.data[0], false);

  assert.equal((await call(tk, 'PUT', `/station/tasks/${mine.id}/status`, { status: 'Đang sản xuất' })).status, 200);
  assert.equal((await task(mine.id)).status, 'Đang sản xuất');
  assert.equal((await call(tk, 'PUT', `/station/tasks/${mine.id}/status`, { status: 'Dừng sản xuất' })).status, 200);
  for (const status of ['Hoàn thành', 'Đã hủy', undefined]) {
    assert.equal((await call(tk, 'PUT', `/station/tasks/${mine.id}/status`, { status, scrap_qty: 9 })).status, 400, String(status));
  }
  assert.equal(Number((await task(mine.id)).scrap_qty || 0), 0);

  const r = await call(tk, 'POST', `/station/tasks/${mine.id}/rolls`, { weights: [25], finish: true });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.finished, false, 'finish bị bỏ qua');
  assert.ok(await task(mine.id), 'dòng việc còn nguyên');
  const roll = await one('SELECT assigned_worker_id, actual_qty, status FROM production_tasks WHERE task_code = $1', [r.body.rolls[0].task_code]);
  assert.equal(roll.assigned_worker_id, a.id); assert.equal(Number(roll.actual_qty), 25);
  const who = await one(`SELECT created_by_name FROM inventory_transactions WHERE created_by_name LIKE $1 ORDER BY created_at DESC LIMIT 1`, [`${a.name}%`]);
  assert.ok(who, 'sổ kho ghi tên công nhân');
  assert.equal((await call(tk, 'GET', `/station/tasks/${mine.id}/rolls`)).body.data.length, 1);

  assert.equal((await call(tk, 'PUT', `/station/tasks/${other.id}/status`, { status: 'Đang sản xuất' })).status, 403);
  assert.equal((await call(tk, 'POST', `/station/tasks/${other.id}/rolls`, { weights: [5] })).status, 403);
  assert.equal((await call(tk, 'GET', `/station/tasks/${other.id}/rolls`)).status, 403);
  assert.equal((await task(other.id)).status, 'Chờ');
  assert.equal((await call(tk, 'GET', '/station/tasks/khong-phai-ma/rolls')).status, 404);
});

test('Phiên công nhân không đổi được người / máy / hoàn thành, không vào API thường', async () => {
  const po = await mkOrder(w); const t = await addTask(po, a);
  const tk = (await enter(await open(), a)).body.token;
  for (const [m, p, body] of [['GET', '/auth/me'], ['GET', '/production/execution'], ['POST', `/production/tasks/${t.id}/reassign`, { employee_id: b.id }],
    ['POST', `/production/tasks/${t.id}/change-machine`, {}], ['PUT', `/production/tasks/${t.id}`, { status: 'Đang sản xuất' }],
    ['PUT', `/production-orders/${po.id}/tasks`, { tasks: [] }], ['POST', `/production-orders/${po.id}/complete-tasks`, { tasks: [{ task_code: t.task_code }] }],
    ['POST', '/station/identify', { employee_id: b.id, pin: PIN }], ['GET', '/station/hr/team/roster']]) {
    assert.equal((await call(tk, m, p, body)).status, 401, `${m} ${p}`);
  }
  assert.equal((await task(t.id)).assigned_worker_id, a.id);
});

test('Việc vừa giao cho người khác, công nhân chuyển tổ, tổ trưởng thoát chế độ hoặc thôi quản lý → phiên cũ hết quyền', async () => {
  const po = await mkOrder(w, { product: w.roll }); const t = await addTask(po, a);
  const st = await open(); const tk = (await enter(st, a)).body.token;
  await db.query('UPDATE production_tasks SET assigned_worker = $2, assigned_worker_id = $3 WHERE id = $1', [t.id, b.name, b.id]);
  assert.equal((await call(tk, 'POST', `/station/tasks/${t.id}/rolls`, { weights: [5] })).status, 403);
  await db.query('UPDATE employees SET org_unit_id = $2 WHERE id = $1', [a.id, otherUnit]);
  assert.equal((await call(tk, 'GET', '/station/tasks')).status, 401, 'chuyển tổ');
  await db.query('UPDATE employees SET org_unit_id = $2 WHERE id = $1', [a.id, unitId]);
  assert.equal((await call(tk, 'GET', '/station/tasks')).status, 200);
  assert.equal((await call(st, 'POST', '/station/close')).status, 200);
  assert.equal((await call(tk, 'GET', '/station/tasks')).status, 401, 'đã thoát chế độ');
  assert.equal((await call(st, 'GET', '/station/hr/team/roster')).status, 401);
  assert.equal((await call(leader.token, 'GET', '/auth/me')).status, 200, 'phiên thường của tổ trưởng không bị ảnh hưởng');
  const l2 = await makeUser({ permissions: EDIT }); await lead(l2, unitId);
  const st2 = await open(l2); assert.equal((await call(st2, 'GET', '/station/hr/team/roster')).status, 200);
  await db.query('DELETE FROM org_unit_managers WHERE user_id = $1', [l2.id]);
  assert.equal((await call(st2, 'GET', '/station/hr/team/roster')).status, 401, 'thôi quản lý');
});

test('Tài khoản công nhân riêng: ghi cuộn được nhưng không Hoàn thành / Kết thúc việc; tổ trưởng thì được', async () => {
  const cn = await makeUser({ permissions: EDIT });
  await db.query('UPDATE employees SET user_id = $2 WHERE id = $1', [b.id, cn.id]);
  const po = await mkOrder(w, { product: w.roll }); const t = await addTask(po, b, { status: 'Đang sản xuất' });
  const rec = (u, body) => call(u.token, 'POST', `/production-orders/${po.id}/record-rolls`, { task_code: t.task_code, ...body });
  assert.equal((await rec(cn, { weights: [10] })).status, 200);
  assert.equal((await rec(cn, { weights: [10], finish: true })).status, 403);
  await db.query('UPDATE production_tasks SET actual_qty = 30 WHERE id = $1', [t.id]);
  assert.equal((await call(cn.token, 'POST', `/production-orders/${po.id}/complete-tasks`, { tasks: [{ task_code: t.task_code }] })).status, 403);
  assert.equal((await task(t.id)).status, 'Đang sản xuất');
  assert.equal((await rec(leader, { weights: [], finish: true })).status, 200);
  assert.equal((await task(t.id)).status, 'Hoàn thành');
});

test('Người thực thi thấy khách, đơn hàng, thông số, lưu ý — không thấy số điện thoại và giá', async () => {
  const s = uid();
  const cus = await one('INSERT INTO customers (customer_code, name, phone) VALUES ($1, $2, $3) RETURNING id', [`KH-${s}`, `Khách ${s}`, '0900000001']);
  const so = await one('INSERT INTO sales_orders (order_code, customer_id) VALUES ($1, $2) RETURNING id', [`DH-${s}`, cus.id]);
  const po = await mkOrder(w, { product: w.roll }); const t = await addTask(po, a);
  const specs = { 'Số lớp': '2', 'Chiều ngang (Rộng)': '200 Cm', 'Chiều dài': '165 Cm', 'Độ dày': '3 dem', 'Màu sắc': 'trong' };
  await db.query(`UPDATE production_orders SET customer_id = $1, sales_order_id = $2, specs = $3::jsonb, material_type = 'zin', note = $4, due_date = '2026-10-07' WHERE id = $5`,
    [cus.id, so.id, JSON.stringify(specs), 'đục 2 lỗ\ngiá có vat', po.id]);
  const tk = (await enter(await open(), a)).body.token;
  for (const [who, path, token] of [['công nhân', '/station/tasks', tk], ['tổ trưởng', '/production/execution', leader.token]]) {
    const row = (await call(token, 'GET', path)).body.data.find((x) => x.id === t.id);
    assert.ok(row, who);
    assert.equal(row.customer_name, `Khách ${s}`, who); assert.equal(row.sales_order_code, `DH-${s}`, who);
    assert.deepEqual(row.specs, specs, who); assert.equal(row.material_type, 'zin', who);
    assert.equal(String(row.due_date), '2026-10-07', who); assert.equal(row.work_note, 'đục 2 lỗ', who);
    if (who === 'công nhân') for (const k of ['customer_phone', 'order_note', 'sales_order_note', 'mix_ratio']) assert.equal(k in row, false, k);
  }
  assert.equal(JSON.stringify((await call(tk, 'GET', '/station/tasks')).body).includes('vat'), false);
});
