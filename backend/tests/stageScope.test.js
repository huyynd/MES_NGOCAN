// Phân quyền theo công đoạn + giao lại việc + chặn chuyển tổ (docs/specs/phan-quyen-cong-doan.md)
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, makeUnit, api, uid, saveTasksLocked } = require('./helpers/fixtures');
const { setupRollWorld, mkOrder, lotQty } = require('./helpers/rolls');
const db = require('../src/core/db');

const EDIT = { orderstatus: { view: 'ALLOW', edit: 'ALLOW' }, execution: { view: 'ALLOW', execute: 'ALLOW' } };
let srv, w, admin, viewer, planner, blow, cut, blowLead, cutLead;
const as = (u, m, p, b) => api(srv.base, u.token, m, `/api${p}`, b);
// Lưu tổ phải đang giữ khóa sửa (docs/specs/khoa-sua-dung-chung.md): giữ → gọi → nhả
const saveUnit = async (u, id, path, b) => {
  const base = `/hr/org-units/${id}`; const t = (await as(u, 'POST', `${base}/edit-lock`, {})).body.token;
  const call = (m, p, body) => api(srv.base, u.token, m, `/api${p}`, body, { 'X-Edit-Lock': t });
  const r = await call('PUT', base + path, b); await call('DELETE', `${base}/edit-lock`); return r;
};
const one = async (sql, p) => (await db.query(sql, p)).rows[0];
const task = (id) => one('SELECT * FROM production_tasks WHERE id = $1', [id]);

async function unit(stage) {
  const x = await makeUnit({ kind: 'XUONG' });
  const u = await makeUnit({ kind: 'TO', parentId: x.id || x });
  const id = u.id || u;
  await db.query('UPDATE org_units SET stage = $1 WHERE id = $2', [stage, id]);
  return id;
}
async function emp(unitId, factory = null) {
  const s = uid();
  return one(`INSERT INTO employees (employee_code, name, factory, org_unit_id) VALUES ($1, $2, $3, $4) RETURNING id, name`,
    [`T-${s}`, `CN ${s}`, factory, unitId]);
}
let seq = 0;
async function addTask(po, stage, e, { status = 'Đang sản xuất', qty = 500, actual = null } = {}) {
  seq++;
  return one(`INSERT INTO production_tasks (production_order_id, task_code, stage, quantity, actual_qty, status, seq, assigned_worker, assigned_worker_id, machine_id)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id, task_code`,
  [po.id, `${po.order_code}-${seq}`, stage, qty, actual, status, seq, e?.name || null, e?.id || null, w.machine]);
}

before(async () => {
  await prepareTestDb();
  srv = await startServer();
  w = await setupRollWorld();
  blow = await unit('Thổi'); cut = await unit('Cắt');
  admin = await makeUser({ isAdmin: true });
  viewer = await makeUser({ permissions: { execution: { view: 'ALLOW' } } });
  planner = await makeUser({ permissions: { ...EDIT, production: { view: 'ALLOW' } } }); // không gắn đội: thấy hết là nhờ quyền xem Lệnh sản xuất
  blowLead = await makeUser({ permissions: EDIT });
  cutLead = await makeUser({ permissions: EDIT });
  await db.query('INSERT INTO org_unit_managers (user_id, org_unit_id) VALUES ($1, $2), ($3, $4)', [blowLead.id, blow, cutLead.id, cut]);
});
after(async () => { await srv?.close(); await db.pool.end(); });

test('Tổ trưởng chỉ thấy công đoạn của mình; admin / người lập kế hoạch thấy hết', async () => {
  const po = await mkOrder(w); const e = await emp(blow);
  await addTask(po, 'Thổi', e); await addTask(po, 'Cắt', e);
  const see = async (u) => {
    const r = await as(u, 'GET', `/production/execution?q=${po.order_code}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.data.map((x) => x.stage).sort();
  };
  assert.deepEqual(await see(blowLead), ['Thổi']);
  assert.deepEqual(await see(cutLead), ['Cắt']);
  assert.deepEqual(await see(admin), ['Cắt', 'Thổi']);
  assert.deepEqual(await see(planner), ['Cắt', 'Thổi']);
  const r = await as(cutLead, 'GET', `/production/execution?q=${po.order_code}`);
  assert.equal(r.body.data[0].needs_worker, true, 'việc Cắt giao người Thổi phải báo cần giao lại');
});

test('Chỉ có quyền Thực thi: thấy việc của đội mình, không mở thêm Lệnh sản xuất', async () => {
  const both = await mkOrder(w); const cutOnly = await mkOrder(w); const b = await emp(blow); const c = await emp(cut);
  const t = await addTask(both, 'Thổi', b); const k = await addTask(both, 'Cắt', c); await addTask(cutOnly, 'Cắt', c);
  const list = async (u, po) => (await as(u, 'GET', `/production/execution?q=${po.order_code}`)).body.data.map((x) => x.stage);
  assert.deepEqual(await list(blowLead, both), ['Thổi']); assert.deepEqual(await list(blowLead, cutOnly), []);
  assert.equal((await as(blowLead, 'GET', `/production/task-by-code/${t.task_code}`)).status, 200);
  assert.equal((await as(blowLead, 'GET', `/production-orders/${both.id}/tasks`)).status, 200);
  assert.equal((await as(blowLead, 'GET', `/production-orders/${cutOnly.id}/tasks`)).status, 404, 'lệnh không có việc của đội');
  // ghi phế: chỉ thấy lệnh có việc của người trong đội mình
  const wos = async (u, e) => (await as(u, 'GET', `/scrap/daily-wos?worker_name=${encodeURIComponent(e.name)}`)).body;
  const scrapLead = await makeUser({ permissions: { ...EDIT, scrap: { view: 'ALLOW', create: 'ALLOW' } } });
  await db.query('INSERT INTO org_unit_managers (user_id, org_unit_id) VALUES ($1, $2)', [scrapLead.id, blow]);
  assert.deepEqual((await wos(scrapLead, b)).map((x) => x.order_code), [both.order_code]);
  assert.deepEqual(await wos(scrapLead, c), []);
  // không mở thêm: chi tiết lệnh, danh sách lệnh, Gantt
  assert.equal((await as(blowLead, 'GET', `/production-orders/${both.id}`)).status, 404);
  assert.equal((await as(blowLead, 'GET', '/production-orders')).body.data.length, 0);
  assert.equal((await as(blowLead, 'GET', '/production/gantt')).body.data.length, 0);
  // không gắn đội, hoặc có đội mà không có quyền Thực thi → không thấy
  assert.deepEqual(await list(viewer, both), []);
  assert.equal((await as(viewer, 'GET', `/production/task-by-code/${t.task_code}`)).status, 404);
  const noExec = await makeUser({ permissions: { scrap: { view: 'ALLOW' } } });
  await db.query('INSERT INTO org_unit_managers (user_id, org_unit_id) VALUES ($1, $2)', [noExec.id, blow]);
  assert.deepEqual(await list(noExec, both), []);
  assert.equal((await as(noExec, 'GET', `/production-orders/${both.id}/tasks`)).status, 404);
  assert.ok(k.id);
});

test('Ghi việc khác công đoạn → 403 ở mọi cửa', async () => {
  const po = await mkOrder(w); const e = await emp(cut);
  const t = await addTask(po, 'Cắt', e, { actual: 5 });
  assert.equal((await as(blowLead, 'PUT', `/production/tasks/${t.id}`, { status: 'Dừng sản xuất' })).status, 403);
  assert.equal((await as(blowLead, 'POST', `/production-orders/${po.id}/record-rolls`, { task_code: t.task_code, weights: [5] })).status, 403);
  assert.equal((await as(blowLead, 'POST', `/production-orders/${po.id}/complete-tasks`, { tasks: [{ task_code: t.task_code }] })).status, 403);
  assert.equal((await as(blowLead, 'GET', `/production/task-by-code/${t.task_code}`)).status, 404); // như mã không tồn tại (S1-21)
  const rows = (await as(admin, 'GET', `/production-orders/${po.id}/tasks`)).body.data;
  assert.equal((await saveTasksLocked(srv.base, blowLead.token, po.id, rows.map((r) => ({ ...r, actual_qty: 9 })))).status, 403);
  assert.equal((await saveTasksLocked(srv.base, blowLead.token, po.id, [])).status, 403);
  assert.equal(Number((await task(t.id)).actual_qty), 5);
});

test('Tổ trưởng lưu phân công chỉ sửa dòng của mình thì được', async () => {
  const po = await mkOrder(w); const b = await emp(blow); const c = await emp(cut);
  const t = await addTask(po, 'Thổi', b); await addTask(po, 'Cắt', c, { status: 'Chờ' });
  const rows = (await as(blowLead, 'GET', `/production-orders/${po.id}/tasks`)).body.data;
  const r = await saveTasksLocked(srv.base, blowLead.token, po.id, rows.map((x) => (x.id === t.id ? { ...x, actual_qty: 20 } : x)));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(Number((await task(t.id)).actual_qty), 20);
});

test('Giao việc sai công đoạn → 400; dòng cũ giao chéo không đổi thì vẫn lưu', async () => {
  const po = await mkOrder(w); const b = await emp(blow); const b2 = await emp(blow);
  await addTask(po, 'Cắt', b, { status: 'Chờ' });
  const rows = (await as(admin, 'GET', `/production-orders/${po.id}/tasks`)).body.data;
  assert.equal((await saveTasksLocked(srv.base, admin.token, po.id, rows)).status, 200);
  const r = await saveTasksLocked(srv.base, admin.token, po.id, rows.map((x) => ({ ...x, assigned_worker_id: b2.id, assigned_worker: b2.name })));
  assert.equal(r.status, 400); assert.match(r.body.message, /Cắt/);
});

test('Giao lại: A đã làm 300/500 → A Hoàn thành 300 + nhập kho, B nhận 200', async () => {
  const po = await mkOrder(w); const a = await emp(blow); const b = await emp(blow);
  const t = await addTask(po, 'Thổi', a, { actual: 300 });
  const g = await as(blowLead, 'GET', `/production/tasks/${t.id}/reassign`);
  assert.equal(g.status, 200, JSON.stringify(g.body));
  assert.equal(g.body.done, 300); assert.equal(g.body.remaining, 200);
  assert.ok(g.body.employees.some((x) => x.id === b.id)); assert.ok(!g.body.employees.some((x) => x.id === a.id));
  const r = await as(blowLead, 'POST', `/production/tasks/${t.id}/reassign`, { employee_id: b.id });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const old = await task(t.id);
  assert.equal(old.status, 'Hoàn thành'); assert.equal(old.assigned_worker_id, a.id);
  assert.equal(Number(old.quantity), 300); assert.equal(Number(old.actual_qty), 300);
  const nw = await one(`SELECT * FROM production_tasks WHERE production_order_id = $1 AND assigned_worker_id = $2`, [po.id, b.id]);
  assert.equal(Number(nw.quantity), 200); assert.equal(nw.actual_qty, null); assert.equal(nw.status, 'Chờ'); assert.ok(nw.roll_code);
  assert.equal(await lotQty({ product_id: w.bag, location_id: w.btpLoc, spec_key: w.specKey, lot_code: po.order_code }), 300);
  const log = await one('SELECT * FROM production_task_transfers WHERE production_order_id = $1', [po.id]);
  assert.equal(log.from_worker_id, a.id); assert.equal(log.to_worker_id, b.id);
  assert.equal(Number(log.kept_qty), 300); assert.equal(Number(log.moved_qty), 200); assert.equal(log.created_by, blowLead.id);
});

test('Giao lại: A ghi theo cuộn → cuộn vẫn của A, B bắt đầu từ 0 với phần còn lại', async () => {
  const po = await mkOrder(w); const a = await emp(blow); const b = await emp(blow);
  const t = await addTask(po, 'Thổi', a);
  assert.equal((await as(blowLead, 'POST', `/production-orders/${po.id}/record-rolls`, { task_code: t.task_code, weights: [100, 20] })).status, 200);
  assert.equal((await as(blowLead, 'POST', `/production/tasks/${t.id}/reassign`, { employee_id: b.id })).status, 200);
  const row = (await as(blowLead, 'GET', `/production/execution?q=${po.order_code}`)).body.data.find((x) => x.assigned_worker_id === b.id);
  assert.equal(Number(row.quantity), 380); assert.equal(Number(row.roll_qty), 0);
  const kept = await one(`SELECT SUM(actual_qty) s FROM production_tasks WHERE production_order_id = $1 AND assigned_worker_id = $2 AND status = 'Hoàn thành'`, [po.id, a.id]);
  assert.equal(Number(kept.s), 120);
});

test('Giao lại: chưa làm gì → chỉ đổi người, vẫn 1 dòng', async () => {
  const po = await mkOrder(w); const a = await emp(blow); const b = await emp(blow);
  const t = await addTask(po, 'Thổi', a, { status: 'Chờ' });
  assert.equal((await as(planner, 'POST', `/production/tasks/${t.id}/reassign`, { employee_id: b.id })).status, 200);
  const { rows } = await db.query('SELECT * FROM production_tasks WHERE production_order_id = $1', [po.id]);
  assert.equal(rows.length, 1); assert.equal(rows[0].assigned_worker_id, b.id); assert.equal(Number(rows[0].quantity), 500);
});

test('Giao lại: các trường hợp bị chặn', async () => {
  const po = await mkOrder(w); const a = await emp(blow); const b = await emp(blow); const c = await emp(cut); const other = await emp(await unit('Thổi'));
  const t = await addTask(po, 'Thổi', a, { actual: 10 });
  const go = (u, id, e) => as(u, 'POST', `/production/tasks/${id}/reassign`, { employee_id: e });
  assert.equal((await go(viewer, t.id, b.id)).status, 403, 'không có quyền');
  assert.equal((await go(cutLead, t.id, c.id)).status, 403, 'tổ trưởng công đoạn khác');
  assert.equal((await go(blowLead, t.id, other.id)).status, 403, 'người ngoài tổ của tổ trưởng');
  assert.equal((await go(admin, t.id, c.id)).status, 400, 'người khác công đoạn');
  assert.equal((await go(admin, t.id, a.id)).status, 400, 'giao cho chính người đó');
  assert.equal((await go(admin, t.id, 'abc')).status, 400, 'id sai');
  const full = await addTask(po, 'Thổi', a, { qty: 100, actual: 100 });
  const r = await go(admin, full.id, b.id);
  assert.equal(r.status, 400); assert.match(r.body.message, /đã làm đủ/i);
  const done = await addTask(po, 'Thổi', a, { status: 'Hoàn thành', actual: 1 });
  assert.equal((await go(admin, done.id, b.id)).status, 400);
  assert.equal((await task(t.id)).status, 'Đang sản xuất', 'bị chặn thì không đổi gì');
});

test('Hai người cùng giao lại 1 việc: chỉ 1 lần tạo phần còn lại', async () => {
  const po = await mkOrder(w); const a = await emp(blow); const b = await emp(blow); const c = await emp(blow);
  const t = await addTask(po, 'Thổi', a, { actual: 300 });
  const rs = await Promise.all([b, c].map((e) => as(admin, 'POST', `/production/tasks/${t.id}/reassign`, { employee_id: e.id })));
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 400]);
  assert.equal((await one('SELECT count(*)::int n FROM production_tasks WHERE production_order_id = $1', [po.id])).n, 2);
});

test('Kết thúc việc có SL ghi từ web → dòng Hoàn thành + nhập kho', async () => {
  const po = await mkOrder(w); const a = await emp(blow);
  const t = await addTask(po, 'Thổi', a, { actual: 400 });
  const r = await as(blowLead, 'POST', `/production-orders/${po.id}/record-rolls`, { task_code: t.task_code, weights: [], finish: true });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.finished, true);
  assert.equal((await task(t.id)).status, 'Hoàn thành');
  assert.equal(await lotQty({ product_id: w.bag, location_id: w.btpLoc, spec_key: w.specKey, lot_code: po.order_code }), 400);
});

test('Chuyển tổ khác công đoạn: còn việc (kể cả Chờ) → chặn ở cả 3 cửa; hết việc → được, nhà máy đổi theo', async () => {
  const po = await mkOrder(w); const a = await emp(blow, 'NM-T'); const mate = await emp(cut, 'NM-C');
  const u = await makeUser(); await db.query('UPDATE employees SET user_id = $1 WHERE id = $2', [u.id, a.id]);
  const t = await addTask(po, 'Thổi', a, { status: 'Chờ' });
  const members = async (id) => (await db.query('SELECT id FROM employees WHERE org_unit_id = $1 AND is_deleted = FALSE', [id])).rows.map((x) => x.id);
  const cutIds = await members(cut); const blowIds = await members(blow);
  const r = await saveUnit(admin, cut, '/members', { employee_ids: [...cutIds, a.id] });
  assert.equal(r.status, 400); assert.ok(r.body.message.includes(po.order_code), r.body.message);
  assert.equal((await saveUnit(admin, blow, '/members', { employee_ids: blowIds.filter((x) => x !== a.id) })).status, 400, 'bỏ khỏi tổ');
  const lead = (await db.query('SELECT user_id FROM org_unit_managers WHERE org_unit_id = $1', [cut])).rows[0].user_id;
  assert.equal((await saveUnit(admin, cut, '/managers', { user_ids: [u.id] })).status, 400, 'đặt làm tổ trưởng');
  assert.equal((await db.query('SELECT user_id FROM org_unit_managers WHERE org_unit_id = $1', [cut])).rows[0].user_id, lead);
  await db.query(`UPDATE production_tasks SET status = 'Hoàn thành' WHERE id = $1`, [t.id]);
  const ok = await saveUnit(admin, cut, '/members', { employee_ids: [...cutIds, a.id] });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const e = await one('SELECT org_unit_id, factory FROM employees WHERE id = $1', [a.id]);
  assert.equal(e.org_unit_id, cut); assert.equal(e.factory, 'NM-C'); assert.ok(mate);
});

test('Chuyển giữa 2 tổ cùng công đoạn, hoặc việc thuộc lệnh đã hủy → không chặn', async () => {
  const po = await mkOrder(w); const a = await emp(blow); await addTask(po, 'Thổi', a);
  const blow2 = await unit('Thổi');
  assert.equal((await saveUnit(admin, blow2, '/members', { employee_ids: [a.id] })).status, 200);
  await db.query(`UPDATE production_orders SET status = 'Đã hủy' WHERE id = $1`, [po.id]);
  const cut2 = await unit('Cắt');
  assert.equal((await saveUnit(admin, cut2, '/members', { employee_ids: [a.id] })).status, 200);
});

test('Đổi công đoạn của tổ: chỉ nhận Thổi / Cắt / trống; người trong tổ còn việc → chặn', async () => {
  const u = await unit('Thổi'); const po = await mkOrder(w); await addTask(po, 'Thổi', await emp(u));
  assert.equal((await saveUnit(admin, u, '', { stage: 'In' })).status, 400);
  assert.equal((await saveUnit(admin, u, '', { stage: 'Cắt' })).status, 400);
  const u2 = await unit(null);
  const r = await saveUnit(admin, u2, '', { stage: 'Cắt' });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.stage, 'Cắt');
});

test('Chỉ tổ trưởng mới đổi người / máy / phân công / dời lịch; công nhân trong đội → 403 ở mọi cửa', async () => {
  const po = await mkOrder(w); const a = await emp(blow); const b = await emp(blow);
  const cn = await makeUser({ permissions: EDIT });
  await db.query('INSERT INTO employees (employee_code, name, org_unit_id, user_id) VALUES ($1, $1, $2, $3)', [`CN-${uid()}`, blow, cn.id]);
  const t = await addTask(po, 'Thổi', a);
  assert.equal((await as(cn, 'GET', `/production/tasks/${t.id}/reassign`)).status, 403, 'xem danh sách người nhận');
  assert.equal((await as(cn, 'POST', `/production/tasks/${t.id}/reassign`, { employee_id: b.id })).status, 403, 'giao lại');
  assert.equal((await as(cn, 'PUT', `/production-orders/${po.id}/reschedule`, { date: '2030-01-05' })).status, 403, 'dời lịch');
  assert.equal((await as(cn, 'PUT', `/production-orders/${po.id}/schedule`, { machine_id: null })).status, 403, 'xếp lịch cả lệnh');
  const rows = (await as(cn, 'GET', `/production-orders/${po.id}/tasks`)).body.data;
  const save = (u, tasks) => saveTasksLocked(srv.base, u.token, po.id, tasks);
  const set = (x) => rows.map((r) => ({ ...r, ...x }));
  const extra = { stage: 'Thổi', quantity: 10, status: 'Chờ', machine_id: w.machine, assigned_worker: b.name, assigned_worker_id: b.id };
  for (const [x, n] of [[set({ assigned_worker: b.name, assigned_worker_id: b.id }), 'đổi người'], [set({ machine_id: null }), 'đổi máy'],
    [set({ planned_date: '2030-01-05' }), 'đổi ngày'], [set({ quantity: 400 }), 'đổi số lượng'], [[...rows, extra], 'thêm dòng'], [[], 'xóa dòng']]) {
    assert.equal((await save(cn, x)).status, 403, n);
  }
  const r = await save(cn, set({ actual_qty: 20 }));
  assert.equal(r.status, 200, `công nhân vẫn ghi được sản lượng: ${JSON.stringify(r.body)}`);
  assert.equal(Number((await task(t.id)).actual_qty), 20); assert.equal((await task(t.id)).assigned_worker_id, a.id);
  const watcher = await makeUser({ permissions: { execution: { view: 'ALLOW' }, production: { view: 'ALLOW' } } }); // chỉ xem
  const q = async (u) => (await as(u, 'GET', `/production/execution?q=${po.order_code}`)).body.data[0]?.can_reassign;
  assert.deepEqual([await q(cn), await q(blowLead), await q(admin), await q(planner), await q(watcher)], [false, true, true, true, false]);
});
