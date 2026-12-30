// Khóa sửa lệnh sản xuất kiểu SAP (docs/specs/khoa-sua-lenh-san-xuat.md)
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_lock';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, makeUnit, api, uid } = require('./helpers/fixtures');
const { setupRollWorld, mkOrder } = require('./helpers/rolls');
const db = require('../src/core/db');

const EDIT = { production: { view: 'ALLOW', edit: 'ALLOW', delete: 'ALLOW' }, planning: { view: 'ALLOW', edit: 'ALLOW' } };
let srv, w, admin, lan, hung, viewer, blow, seq = 0;
const as = (u, m, p, b, token) => api(srv.base, u.token, m, `/api${p}`, b, token ? { 'X-Edit-Lock': token } : {});
const enter = (u, po, stamp, token) => as(u, 'POST', `/production-orders/${po.id}/edit-lock`, { stamp }, token);
const leave = (u, po, token) => as(u, 'DELETE', `/production-orders/${po.id}/edit-lock`, undefined, token);
const save = (u, po, tasks, token) => as(u, 'PUT', `/production-orders/${po.id}/tasks`, { tasks }, token);
const snap = async (po) => (await as(admin, 'GET', `/production-orders/${po.id}/tasks`)).body.data;
const rows = async (po) => (await db.query('SELECT * FROM production_tasks WHERE production_order_id = $1 ORDER BY seq', [po.id])).rows;
const roll = (po, t, weights, extra = {}) => as(admin, 'POST', `/production-orders/${po.id}/record-rolls`, { task_code: t.task_code, weights, ...extra });
const age = (po, col, mins) => db.query(`UPDATE edit_locks SET ${col} = now() - make_interval(mins => $2) WHERE record_id = $1::text`, [po.id, mins]);
async function emp() {
  const s = uid();
  return (await db.query('INSERT INTO employees (employee_code, name, org_unit_id) VALUES ($1, $2, $3) RETURNING id, name', [`T-${s}`, `CN ${s}`, blow])).rows[0];
}
async function order({ status = 'Chờ', actual = null } = {}) {
  const po = await mkOrder(w); const a = await emp(); const b = await emp(); seq++;
  const t = (await db.query(
    `INSERT INTO production_tasks (production_order_id, task_code, stage, quantity, actual_qty, status, seq, assigned_worker, assigned_worker_id, machine_id)
     VALUES ($1, $2, 'Thổi', 500, $3, $4, 1, $5, $6, $7) RETURNING id, task_code`,
    [po.id, `${po.order_code}-${seq}`, actual, status, a.name, a.id, w.machine])).rows[0];
  return { po, a, b, t };
}

before(async () => {
  await prepareTestDb(); srv = await startServer(); w = await setupRollWorld();
  const x = await makeUnit({ kind: 'XUONG' }); blow = await makeUnit({ kind: 'TO', parentId: x });
  await db.query(`UPDATE org_units SET stage = 'Thổi' WHERE id = $1`, [blow]);
  admin = await makeUser({ isAdmin: true });
  lan = await makeUser({ permissions: EDIT }); hung = await makeUser({ permissions: EDIT });
  viewer = await makeUser({ permissions: { production: { view: 'ALLOW' } } });
});
after(async () => { await srv?.close(); await db.pool.end(); });

test('Một người sửa, người khác chỉ xem; thoát ra thì người khác vào được', async () => {
  const { po } = await order();
  const l = await enter(lan, po); assert.equal(l.status, 200, JSON.stringify(l.body));
  const h = await enter(hung, po); assert.equal(h.status, 409); assert.match(h.body.message, /đang sửa lệnh này từ \d\d:\d\d/);
  const again = await enter(lan, po); assert.equal(again.status, 409); assert.match(again.body.message, /cửa sổ khác/);
  const s = await as(hung, 'GET', `/production-orders/${po.id}/edit-lock`);
  assert.equal(s.body.lock.mine, false); assert.equal(s.body.lock.token, undefined, 'không lộ mã khóa');
  await leave(hung, po, l.body.token.replace(/^./, (c) => (c === '0' ? '1' : '0'))); // mã sai: không nhả được khóa của người khác
  assert.equal((await enter(hung, po)).status, 409);
  assert.equal((await leave(lan, po, l.body.token)).status, 200);
  assert.equal((await enter(hung, po)).status, 200);
});

test('Hai người bấm Sửa cùng lúc: chỉ một người được', async () => {
  const { po } = await order();
  const r = await Promise.all([lan, hung, admin, lan, hung].map((u) => enter(u, po)));
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 409, 409, 409, 409]);
});

test('Quyền: chỉ có quyền xem → 403; không đăng nhập → 401', async () => {
  const { po } = await order();
  assert.equal((await enter(viewer, po)).status, 403);
  assert.equal((await as(viewer, 'PUT', `/production-orders/${po.id}/edit-lock`, {})).status, 403);
  assert.equal((await as(viewer, 'GET', `/production-orders/${po.id}/edit-lock`)).status, 200);
  assert.equal((await enter({ token: null }, po)).status, 401);
});

test('Không giữ khóa thì mọi cửa lưu đều bị từ chối (màn web cũ)', async () => {
  const { po } = await order(); const s = await snap(po);
  for (const token of [undefined, 'linh-tinh']) {
    for (const r of [await save(hung, po, s, token), await as(hung, 'PUT', `/production-orders/${po.id}`, { note: 'x' }, token),
      await as(hung, 'POST', `/production-orders/${po.id}/planned-materials`, { lines: [] }, token)]) {
      assert.equal(r.status, 409); assert.match(r.body.message, /bấm Sửa/);
    }
  }
  const l = await enter(lan, po);
  assert.match((await save(hung, po, s)).body.message, /đang sửa lệnh này/);
  assert.equal((await as(lan, 'PUT', `/production-orders/${po.id}`, { note: 'ok' }, l.body.token)).status, 200);
  assert.equal((await save(lan, po, s, l.body.token)).status, 200);
  assert.equal((await as(lan, 'POST', `/production-orders/${po.id}/planned-materials`, { lines: [] }, l.body.token)).status, 200);
});

test('Đang khóa: đổi người / máy / lịch / trạng thái / hoàn thành / kết thúc / xóa đều 409 và không đổi gì', async () => {
  const { po, b, t } = await order({ status: 'Đang sản xuất', actual: 300 });
  const done = await order({ actual: 5 }); // dòng đã hoàn thành để thử hủy hoàn thành
  assert.equal((await as(admin, 'POST', `/production-orders/${done.po.id}/complete-tasks`, { tasks: [{ task_code: done.t.task_code }] })).status, 200);
  const l = await enter(lan, po); await enter(lan, done.po);
  const before = await rows(po);
  const calls = {
    'đổi người': ['POST', `/production/tasks/${t.id}/reassign`, { employee_id: b.id }],
    'đổi máy': ['POST', `/production/tasks/${t.id}/change-machine`, { machine_id: w.machine }],
    'xếp lịch': ['PUT', `/planning/schedule/${t.id}`, { machine_id: w.machine }],
    'xếp lịch lệnh': ['PUT', `/production-orders/${po.id}/schedule`, { shift: 'Ca 1' }],
    'dời lịch': ['PUT', `/production-orders/${po.id}/reschedule`, { date: '2027-01-05' }],
    'trạng thái': ['PUT', `/production/tasks/${t.id}`, { status: 'Dừng sản xuất' }],
    'hoàn thành': ['POST', `/production-orders/${po.id}/complete-tasks`, { tasks: [{ task_code: t.task_code }] }],
    'kết thúc việc': ['POST', `/production-orders/${po.id}/record-rolls`, { task_code: t.task_code, weights: [], finish: true }],
    'kết thúc lệnh': ['POST', `/production-orders/${po.id}/finish`, {}],
    'yêu cầu NVL': ['POST', `/production-orders/${po.id}/request-materials`, {}],
    'xóa lệnh': ['DELETE', `/production-orders/${po.id}`],
    'hủy hoàn thành': ['POST', `/production/tasks/${done.t.id}/reopen`, {}],
  };
  for (const [name, [m, p, body]] of Object.entries(calls)) {
    const r = await as(admin, m, p, body);
    assert.equal(r.status, 409, `${name}: ${r.status} ${JSON.stringify(r.body)}`);
    assert.match(r.body.message, /đang sửa lệnh này/, name);
  }
  assert.deepEqual(await rows(po), before);
  // chính người đang giữ khóa thì làm được
  assert.equal((await as(lan, 'POST', `/production-orders/${po.id}/complete-tasks`, { tasks: [{ task_code: t.task_code }] }, l.body.token)).status, 200);
});

test('Đang khóa vẫn ghi cuộn được; web lưu bản tải trước đó thì cuộn còn nguyên', async () => {
  const { po, t } = await order();
  const l = await enter(lan, po); const s = await snap(po);
  assert.equal((await roll(po, t, [25, 30])).status, 200);
  const r = await save(lan, po, s.map((x) => ({ ...x, quantity: 400 })), l.body.token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const after1 = await rows(po);
  const main = after1.find((x) => x.task_code === t.task_code);
  assert.equal(Number(main.quantity), 400); assert.equal(main.status, 'Đang sản xuất', 'không kéo ngược về Chờ');
  assert.deepEqual(after1.filter((x) => x.status === 'Hoàn thành').map((x) => Number(x.actual_qty)), [25, 30]);
  assert.ok(after1.filter((x) => x.status === 'Hoàn thành').every((x) => Number(x.posted_qty) > 0 && x.roll_code));
  // dòng Hoàn thành không phải cuộn app: vẫn không cho xóa như cũ
  const d = await order({ actual: 5 });
  await as(admin, 'POST', `/production-orders/${d.po.id}/complete-tasks`, { tasks: [{ task_code: d.t.task_code }] });
  const k = await enter(lan, d.po);
  assert.equal((await save(lan, d.po, [], k.body.token)).status, 400);
});

test('10 phút không thao tác → tự nhả; giữ tín hiệu không tính là thao tác', async () => {
  const { po } = await order();
  const l = await enter(lan, po); const s = await snap(po);
  await age(po, 'active_at', 9);
  assert.equal((await as(lan, 'PUT', `/production-orders/${po.id}/edit-lock`, { active: false }, l.body.token)).status, 200);
  await age(po, 'active_at', 11);
  assert.equal((await as(lan, 'PUT', `/production-orders/${po.id}/edit-lock`, { active: true }, l.body.token)).status, 409);
  assert.equal((await save(lan, po, s, l.body.token)).status, 409);
  assert.equal((await enter(hung, po)).status, 200);
});

test('Có thao tác thì gia hạn; mất tín hiệu quá 2 phút thì nhả', async () => {
  const { po } = await order();
  const l = await enter(lan, po);
  await age(po, 'active_at', 9);
  assert.equal((await as(lan, 'PUT', `/production-orders/${po.id}/edit-lock`, { active: true }, l.body.token)).status, 200);
  await age(po, 'seen_at', 1);
  assert.equal((await enter(hung, po)).status, 409);
  await age(po, 'seen_at', 3);
  assert.equal((await enter(hung, po)).status, 200);
});

test('Sửa tiếp: lệnh chưa ai đổi → giữ bản đang sửa; đã bị đổi → báo changed', async () => {
  const { po, b, t } = await order();
  const l = await enter(lan, po);
  await age(po, 'seen_at', 5); await roll(po, t, [10]); // chỉ có cuộn mới + dòng việc tự bắt đầu
  await db.query(`UPDATE production_tasks SET status = 'Chờ' WHERE id = $1`, [t.id]);
  const same = await enter(lan, po, l.body.stamp);
  assert.equal(same.body.changed, false);
  await age(po, 'seen_at', 5);
  const h = await enter(hung, po);
  assert.equal((await save(hung, po, (await snap(po)).map((x) => (x.id === t.id ? { ...x, assigned_worker_id: b.id, assigned_worker: b.name } : x)), h.body.token)).status, 200);
  await leave(hung, po, h.body.token);
  assert.equal((await enter(lan, po, same.body.stamp)).body.changed, true);
});

test('Admin mở khóa giúp: có ghi lại, người cũ không lưu được; không phải Admin → 403', async () => {
  const { po } = await order(); const s = await snap(po);
  const l = await enter(lan, po); const p = `/production-orders/${po.id}/edit-lock/force-release`;
  assert.equal((await as(hung, 'POST', p)).status, 403);
  assert.equal((await as(admin, 'POST', p)).status, 200);
  const { rows: log } = await db.query('SELECT * FROM edit_unlock_log WHERE record_id = $1::text', [po.id]);
  assert.equal(log.length, 1); assert.equal(log[0].locked_user_id, lan.id); assert.equal(log[0].unlocked_by, admin.id);
  assert.equal((await save(lan, po, s, l.body.token)).status, 409);
  assert.equal((await as(admin, 'POST', p)).status, 404);
});

test('Vào Sửa phải chờ thao tác đang ghi dở xong (không đọc bản cũ)', async () => {
  const { po, t } = await order();
  const c = await db.pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SELECT 1 FROM production_orders WHERE id = $1 FOR UPDATE', [po.id]);
    let done = false; const p = enter(lan, po).then((r) => { done = true; return r; });
    await new Promise((r) => setTimeout(r, 300)); assert.equal(done, false);
    await c.query(`UPDATE production_tasks SET quantity = 111 WHERE id = $1`, [t.id]);
    await c.query('COMMIT');
    assert.equal((await p).status, 200);
    assert.equal(Number((await snap(po))[0].quantity), 111);
  } finally { c.release(); }
});
