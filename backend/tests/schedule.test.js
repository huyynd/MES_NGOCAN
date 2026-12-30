// Lịch sản xuất theo máy (Gantt) — docs/specs/lich-san-xuat-theo-may.md
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, makeUnit, api, uid } = require('./helpers/fixtures');
const { setupRollWorld, mkOrder, lotQty } = require('./helpers/rolls');
const db = require('../src/core/db');

const WORKER = { planning: { view: 'ALLOW' }, orderstatus: { view: 'ALLOW', edit: 'ALLOW' } };
let srv, w, admin, planner, noPerm, worker, blowLead, cutLead, blowM, cutM, fixM;
const as = (u, m, p, b) => api(srv.base, u?.token, m, `/api${p}`, b);
const one = async (sql, p) => (await db.query(sql, p)).rows[0];
const day = (n) => new Date(Date.now() + 7 * 3600e3 + n * 864e5).toISOString().slice(0, 10); // giờ VN
const row = (id) => one(`SELECT machine_id, planned_date::text s, planned_end_date::text e FROM production_tasks WHERE id = $1`, [id]);
let seq = 0;
async function addTask(po, stage, { status = 'Chờ', machine = null, s = null, e = null } = {}) {
  seq++;
  return (await one(`INSERT INTO production_tasks (production_order_id, task_code, stage, quantity, status, seq, machine_id, planned_date, planned_end_date)
    VALUES ($1,$2,$3,100,$4,$5,$6,$7,$8) RETURNING id`, [po.id, `${po.order_code}-${seq}`, stage, status, seq, machine, s, e])).id;
}
const mk = async (name, factory, status = 'Hoạt động') => (await one(`INSERT INTO machines (machine_code, name, factory, status) VALUES ($1,$2,$3,$4) RETURNING id`, [`M-${uid()}`, name, factory, status])).id;
const view = async (u, from = day(0), to = day(6)) => { const r = await as(u, 'GET', `/planning/schedule?from=${from}&to=${to}`); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const put = (u, id, b) => as(u, 'PUT', `/planning/schedule/${id}`, b);

before(async () => {
  await prepareTestDb(); srv = await startServer(); w = await setupRollWorld();
  const mkUnit = async (stage) => { const id = await makeUnit({ parentId: await makeUnit({ kind: 'XUONG' }) }); await db.query('UPDATE org_units SET stage = $1 WHERE id = $2', [stage, id]); return id; };
  const blow = await mkUnit('Thổi'), cut = await mkUnit('Cắt');
  admin = await makeUser({ isAdmin: true }); noPerm = await makeUser(); planner = await makeUser({ permissions: { planning: { view: 'ALLOW', edit: 'ALLOW' } } });
  blowLead = await makeUser({ permissions: WORKER }); cutLead = await makeUser({ permissions: WORKER }); worker = await makeUser({ permissions: WORKER });
  await db.query('INSERT INTO org_unit_managers (user_id, org_unit_id) VALUES ($1,$2),($3,$4)', [blowLead.id, blow, cutLead.id, cut]);
  await db.query('INSERT INTO employees (employee_code, name, org_unit_id, user_id) VALUES ($1, $1, $2, $3)', [`CN-${uid()}`, blow, worker.id]);
  blowM = await mk('Thổi A', 'Nhà máy thổi'); cutM = await mk('Cắt A', 'Nhà máy cắt'); fixM = await mk('Thổi hỏng', 'Nhà máy thổi', 'Bảo trì');
});
after(async () => { await srv?.close(); await db.pool.end(); });

test('Xem lịch: mỗi đội chỉ thấy máy + việc của mình; admin thấy hết; thiếu quyền → 403', async () => {
  const po = await mkOrder(w);
  const b = await addTask(po, 'Thổi', { machine: blowM, s: day(-2), e: day(1) }), c = await addTask(po, 'Cắt', { machine: cutM, s: day(3), e: day(5) });
  const see = (v) => [v.tasks.some((t) => t.id === b), v.tasks.some((t) => t.id === c), v.machines.some((m) => m.id === blowM), v.machines.some((m) => m.id === cutM)];
  assert.deepEqual(see(await view(blowLead)), [true, false, true, false], 'việc bắt đầu trước khung ngày vẫn hiện');
  assert.deepEqual(see(await view(cutLead)), [false, true, false, true]);
  assert.deepEqual(see(await view(admin)), [true, true, true, true]);
  assert.equal((await view(blowLead)).can_edit, true); assert.equal((await view(worker)).can_edit, false);
  assert.equal((await as(noPerm, 'GET', `/planning/schedule?from=${day(0)}&to=${day(1)}`)).status, 403);
  assert.equal((await as(admin, 'GET', '/planning/schedule?from=x&to=y')).status, 400);
  assert.equal((await as(admin, 'GET', `/planning/schedule?from=${day(0)}&to=${day(400)}`)).status, 400);
  assert.equal((await view(cutLead)).tasks.find((t) => t.id === c).blow_pending, true);
});

test('Cần xếp: thiếu ngày / thiếu máy / trễ; việc xong hoặc lệnh hủy thì không', async () => {
  const po = await mkOrder(w), off = await mkOrder(w);
  await db.query(`UPDATE production_orders SET status = 'Đã hủy' WHERE id = $1`, [off.id]);
  const x = { bare: await addTask(po, 'Thổi'), late: await addTask(po, 'Thổi', { machine: blowM, s: day(-5), e: day(-1) }),
    run: await addTask(po, 'Thổi', { status: 'Đang sản xuất', machine: blowM, s: day(-5), e: day(-1) }), ok: await addTask(po, 'Thổi', { machine: blowM, s: day(0), e: day(0) }),
    done: await addTask(po, 'Thổi', { status: 'Hoàn thành', machine: blowM, s: day(-5), e: day(-1) }), off: await addTask(off, 'Thổi') };
  const p = new Map((await view(blowLead)).pending.map((t) => [t.id, t.reason]));
  assert.deepEqual([x.bare, x.late, x.run, x.ok, x.done, x.off].map((id) => p.get(id)), ['missing', 'late', 'running_late', undefined, undefined, undefined]);
  assert.ok(![...(await view(cutLead)).pending].some((t) => t.id === x.bare));
});

test('Xếp lịch: tổ trưởng xếp máy + khoảng ngày; báo trùng máy nhưng vẫn lưu; bỏ lịch được', async () => {
  const po = await mkOrder(w), po2 = await mkOrder(w);
  await db.query(`UPDATE production_orders SET status = 'Chờ duyệt' WHERE id = $1`, [po.id]);
  const id = await addTask(po, 'Thổi'), m = await mk('Thổi B', 'Nhà máy thổi'), id2 = await addTask(po2, 'Thổi');
  const r = await put(blowLead, id, { machine_id: m, start: day(1), end: day(3) });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.warning, null);
  assert.deepEqual(await row(id), { machine_id: m, s: day(1), e: day(3) });
  assert.equal((await one('SELECT status FROM production_orders WHERE id = $1', [po.id])).status, 'Đã lên kế hoạch');
  const r2 = await put(blowLead, id2, { machine_id: m, start: day(3), end: day(4) });
  assert.equal(r2.status, 200); assert.ok(r2.body.warning.includes(po.order_code), r2.body.warning);
  assert.equal((await put(blowLead, id2, { machine_id: null, start: null, end: null })).status, 200);
  assert.deepEqual(await row(id2), { machine_id: null, s: null, e: null });
});

test('Xếp lịch: các trường hợp bị chặn', async () => {
  const po = await mkOrder(w); const id = await addTask(po, 'Thổi', { machine: blowM, s: day(2), e: day(2) });
  const ok = { machine_id: blowM, start: day(1), end: day(1) };
  assert.equal((await put(null, id, ok)).status, 401);
  for (const [u, n] of [[cutLead, 'đội khác'], [worker, 'công nhân'], [noPerm, 'không quyền']]) assert.equal((await put(u, id, ok)).status, 403, n);
  const bad = async (b, n) => { const r = await put(blowLead, id, { ...ok, ...b }); assert.equal(r.status, 400, `${n}: ${JSON.stringify(r.body)}`); };
  await bad({ machine_id: cutM }, 'máy của đội khác'); await bad({ machine_id: fixM }, 'máy bảo trì'); await bad({ machine_id: 'abc' }, 'id máy sai');
  await bad({ start: day(3), end: day(1) }, 'ngày ngược'); await bad({ start: day(-1), end: day(1) }, 'ngày đã qua'); await bad({ start: '2026-02-31', end: '2026-02-31' }, 'ngày sai'); await bad({ start: null }, 'thiếu ngày bắt đầu');
  const done = await addTask(po, 'Thổi', { status: 'Hoàn thành', machine: blowM, s: day(0), e: day(0) });
  assert.equal((await put(admin, done, ok)).status, 400);
  assert.equal((await put(admin, '00000000-0000-4000-8000-000000000000', ok)).status, 404);
  assert.deepEqual(await row(id), { machine_id: blowM, s: day(2), e: day(2) }, 'bị chặn thì không đổi gì');
  assert.equal((await put(planner, id, ok)).status, 200, 'người có quyền sửa kế hoạch');
});

test('Việc đang làm: chỉ đổi được ngày xong; máy và ngày bắt đầu bị khóa', async () => {
  const po = await mkOrder(w); const id = await addTask(po, 'Thổi', { status: 'Đang sản xuất', machine: blowM, s: day(-3), e: day(-1) });
  const other = await mk('Thổi C', 'Nhà máy thổi');
  assert.equal((await put(blowLead, id, { machine_id: other, start: day(-3), end: day(2) })).status, 400);
  assert.equal((await put(blowLead, id, { machine_id: blowM, start: day(0), end: day(2) })).status, 400);
  assert.equal((await put(blowLead, id, { machine_id: blowM, start: day(-3), end: day(2) })).status, 200);
  assert.deepEqual(await row(id), { machine_id: blowM, s: day(-3), e: day(2) });
});

test('Chỉ đổi máy (màn chi tiết việc trên mobile): giữ nguyên ngày; danh sách máy đúng công đoạn', async () => {
  const po = await mkOrder(w), po2 = await mkOrder(w);
  await db.query(`UPDATE production_orders SET status = 'Chờ duyệt' WHERE id = $1`, [po.id]);
  const id = await addTask(po, 'Thổi', { s: day(-4), e: day(-3) }), m = await mk('Thổi D', 'Nhà máy thổi');
  const list = await as(blowLead, 'GET', `/planning/schedule/${id}/machines`);
  assert.equal(list.status, 200, JSON.stringify(list.body)); assert.equal(list.body.running, false);
  const ids = list.body.machines.map((x) => x.id);
  assert.deepEqual([ids.includes(m), ids.includes(blowM), ids.includes(cutM)], [true, true, false]);
  for (const [u, n] of [[cutLead, 'đội khác'], [worker, 'công nhân'], [noPerm, 'không quyền']]) {
    assert.equal((await as(u, 'GET', `/planning/schedule/${id}/machines`)).status, 403, n);
    assert.equal((await put(u, id, { machine_id: m })).status, 403, n);
  }
  const r = await put(blowLead, id, { machine_id: m });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.match(r.body.message, /Thổi D/);
  assert.deepEqual(await row(id), { machine_id: m, s: day(-4), e: day(-3) }, 'ngày cũ dù đã qua vẫn giữ');
  assert.equal((await one('SELECT status FROM production_orders WHERE id = $1', [po.id])).status, 'Chờ duyệt', 'chỉ đổi máy thì không đổi trạng thái lệnh');
  for (const b of [{}, { machine_id: null }, { machine_id: cutM }, { machine_id: fixM }]) assert.equal((await put(blowLead, id, b)).status, 400, JSON.stringify(b));
  // Việc chưa có ngày vẫn chọn máy được; việc đang làm: chưa có máy thì điền được, có rồi thì khóa
  const bare = await addTask(po2, 'Thổi');
  assert.equal((await put(blowLead, bare, { machine_id: m })).status, 200); assert.deepEqual(await row(bare), { machine_id: m, s: null, e: null });
  const run = await addTask(po2, 'Thổi', { status: 'Đang sản xuất', s: day(-1), e: day(-1) });
  const before = (await as(blowLead, 'GET', `/planning/schedule/${run}/machines`)).body;
  assert.equal(before.running, true);
  assert.equal((await put(blowLead, run, { machine_id: m })).status, 200);
  assert.equal((await put(blowLead, run, { machine_id: blowM })).status, 400);
});

const change = (u, id, machine_id) => as(u, 'POST', `/production/tasks/${id}/change-machine`, { machine_id });
async function running(po, { actual = null, machine = blowM, status = 'Đang sản xuất' } = {}) {
  const id = await addTask(po, 'Thổi', { status, machine, s: day(0), e: day(1) });
  await db.query('UPDATE production_tasks SET actual_qty = $2, assigned_worker = $3, quantity = 500 WHERE id = $1', [id, actual, 'Nguyễn A']);
  return id;
}

test('Đổi máy khi đang làm: máy cũ giữ phần đã làm + nhập kho, máy mới nhận phần còn lại, cùng người', async () => {
  const po = await mkOrder(w), id = await running(po, { actual: 300 }), m = await mk('Thổi E', 'Nhà máy thổi');
  const info = (await as(blowLead, 'GET', `/planning/schedule/${id}/machines`)).body;
  assert.deepEqual([info.running, info.done, info.remaining], [true, 300, 200]);
  const r = await change(blowLead, id, m);
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.match(r.body.message, /Thổi A giữ 300, Thổi E nhận 200/);
  const { rows } = await db.query('SELECT * FROM production_tasks WHERE production_order_id = $1 ORDER BY seq', [po.id]);
  assert.deepEqual(rows.map((x) => [x.machine_id, Number(x.quantity), x.status, x.assigned_worker]), [[blowM, 300, 'Hoàn thành', 'Nguyễn A'], [m, 200, 'Chờ', 'Nguyễn A']]);
  assert.equal(await lotQty({ product_id: w.bag, location_id: w.btpLoc, spec_key: w.specKey, lot_code: po.order_code }), 300);
  const log = await one('SELECT * FROM production_task_transfers WHERE production_order_id = $1', [po.id]);
  assert.deepEqual([log.from_machine_id, log.to_machine_id, Number(log.kept_qty), Number(log.moved_qty), log.created_by], [blowM, m, 300, 200, blowLead.id]);
});

test('Đổi máy: đã ghi cuộn → cuộn ở lại máy cũ; chưa làm gì → chỉ đổi máy, vẫn đang làm', async () => {
  const po = await mkOrder(w), id = await running(po), m = await mk('Thổi F', 'Nhà máy thổi');
  const code = (await one('SELECT task_code FROM production_tasks WHERE id = $1', [id])).task_code;
  const rec = await as(blowLead, 'POST', `/production-orders/${po.id}/record-rolls`, { task_code: code, weights: [100, 20] });
  assert.equal(rec.status, 200, JSON.stringify(rec.body));
  assert.equal((await change(blowLead, id, m)).status, 200);
  const by = async (x) => Number((await one('SELECT COALESCE(SUM(quantity),0) q FROM production_tasks WHERE production_order_id = $1 AND machine_id = $2', [po.id, x])).q);
  assert.deepEqual([await by(blowM), await by(m)], [120, 380]);
  const po2 = await mkOrder(w), id2 = await running(po2);
  assert.equal((await change(blowLead, id2, m)).status, 200);
  const t = await db.query('SELECT machine_id, status, quantity FROM production_tasks WHERE production_order_id = $1', [po2.id]);
  assert.equal(t.rows.length, 1); assert.deepEqual([t.rows[0].machine_id, t.rows[0].status, Number(t.rows[0].quantity)], [m, 'Đang sản xuất', 500]);
});

test('Đổi máy: các trường hợp bị chặn, không đổi gì', async () => {
  const po = await mkOrder(w), id = await running(po, { actual: 10 }), full = await running(po, { actual: 500 }), done = await running(po, { status: 'Hoàn thành', actual: 5 });
  const m = await mk('Thổi G', 'Nhà máy thổi');
  for (const [u, n] of [[cutLead, 'đội khác'], [worker, 'công nhân'], [noPerm, 'không quyền']]) assert.equal((await change(u, id, m)).status, 403, n);
  for (const [t, x, n] of [[id, cutM, 'máy công đoạn khác'], [id, fixM, 'bảo trì'], [id, blowM, 'chính máy đó'], [id, 'abc', 'id sai'], [full, m, 'đã đủ'], [done, m, 'đã xong']]) assert.equal((await change(blowLead, t, x)).status, 400, n);
  assert.equal((await one('SELECT COUNT(*)::int n FROM production_tasks WHERE production_order_id = $1', [po.id])).n, 3);
  const two = await Promise.all([change(blowLead, id, m), change(admin, id, m)]);
  assert.deepEqual(two.map((r) => r.status).sort(), [200, 400], 'hai người cùng đổi: chỉ 1 lần');
});
