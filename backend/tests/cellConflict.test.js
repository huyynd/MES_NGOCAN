// Bảng nhiều ô: hai người sửa trùng ô → không ghi đè, báo ô nào, ai đổi (docs/specs/khoa-sua-dung-chung.md, nhóm 3)
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_lock';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, makeUnit, makeEmployee, api, uid } = require('./helpers/fixtures');
const db = require('../src/core/db');

let srv, admin, lan, viewer, s1, s2, s3, unit;
const as = (u, m, p, b) => api(srv.base, u.token, m, `/api${p}`, b);
const day = (n) => { const d = new Date(Date.now() + n * 864e5); return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }); };
const shift = async (n) => (await db.query(`INSERT INTO shifts (name, start_time, end_time) VALUES ($1, '06:00', '14:00') RETURNING id, name`, [`${n} ${uid()}`])).rows[0];

before(async () => {
  await prepareTestDb(); srv = await startServer();
  admin = await makeUser({ isAdmin: true }); lan = await makeUser({ isAdmin: true }); viewer = await makeUser({ permissions: { orders: { view: 'ALLOW' } } });
  await db.query(`UPDATE users SET full_name = 'Lan' WHERE id = $1`, [lan.id]);
  [s1, s2, s3] = [await shift('Ca A'), await shift('Ca B'), await shift('Ca C')]; unit = await makeUnit();
});
after(async () => { await srv.close?.(); await db.pool.end(); });

for (const [ten, put, table] of [
  ['Lịch làm việc', (u, items) => as(u, 'PUT', '/work-schedules/bulk', items), 'work_schedules'],
  ['Phân ca', (u, items) => as(u, 'PUT', '/hr/shift-assignments', { items }), 'shift_assignments'],
]) {
  const now = async (e, d) => (await db.query(`SELECT shift_id FROM ${table} WHERE employee_id = $1 AND work_date = $2`, [e, d])).rows[0]?.shift_id || null;
  const cell = (employee_id, n, shift_id, seen) => ({ employee_id, work_date: day(n), shift_id, ...(seen !== undefined ? { seen } : {}) });

  test(`${ten}: ô vừa bị người khác đổi thì giữ nguyên và được báo, ô khác vẫn lưu`, async () => {
    const e = await makeEmployee({ orgUnitId: unit, name: 'Nguyễn Thử' });
    assert.equal((await put(admin, [cell(e, 1, s1.id, null), cell(e, 2, s1.id, null)])).status, 200);
    assert.equal((await put(lan, [cell(e, 1, s2.id, s1.id)])).status, 200);
    const r = await put(admin, [cell(e, 1, s3.id, s1.id), cell(e, 2, s3.id, s1.id)]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.conflicts.length, 1);
    const c = r.body.conflicts[0];
    assert.equal(c.work_date, day(1)); assert.equal(c.employee_id, e); assert.equal(c.employee_name, 'Nguyễn Thử');
    assert.equal(c.shift_name, s2.name); assert.equal(c.by, 'Lan');
    assert.equal(await now(e, day(1)), s2.id, 'không ghi đè'); assert.equal(await now(e, day(2)), s3.id, 'ô khác vẫn lưu');
  });

  test(`${ten}: người khác vừa xóa ca hoặc vừa thêm vào ô trống cũng được báo`, async () => {
    const e = await makeEmployee({ orgUnitId: unit });
    await put(admin, [cell(e, 1, s1.id, null)]);
    await put(lan, [cell(e, 1, null, s1.id), cell(e, 2, s2.id, null)]);
    const r = await put(admin, [cell(e, 1, s3.id, s1.id), cell(e, 2, s1.id, null)]);
    assert.deepEqual(r.body.conflicts.map((c) => [c.work_date, c.shift_name]), [[day(1), null], [day(2), s2.name]]);
    assert.equal(await now(e, day(1)), null); assert.equal(await now(e, day(2)), s2.id);
  });

  test(`${ten}: hai người đổi cùng một ô thành cùng một ca, hoặc không gửi giá trị đã thấy → không báo`, async () => {
    const e = await makeEmployee({ orgUnitId: unit });
    await put(lan, [cell(e, 1, s2.id, null)]);
    assert.deepEqual((await put(admin, [cell(e, 1, s2.id, null)])).body.conflicts, []);
    assert.deepEqual((await put(admin, [cell(e, 1, s3.id)])).body.conflicts, []);
    assert.equal(await now(e, day(1)), s3.id);
  });

  test(`${ten}: hai người bấm Lưu cùng lúc vào ô trống → đúng một người được, người kia được báo`, async () => {
    const e = await makeEmployee({ orgUnitId: unit });
    const rs = await Promise.all([put(admin, [cell(e, 3, s1.id, null)]), put(lan, [cell(e, 3, s2.id, null)])]);
    assert.deepEqual(rs.map((r) => r.status), [200, 200]);
    assert.equal(rs.reduce((n, r) => n + r.body.conflicts.length, 0), 1);
  });

  test(`${ten}: không có quyền → 403`, async () => { assert.equal((await put(viewer, [])).status, 403); });
}

test('Cài đặt chung: mục vừa bị người khác đổi thì giữ nguyên và được báo, mục khác vẫn lưu', async () => {
  const list = async () => Object.fromEntries((await as(admin, 'GET', '/app-settings')).body.data.map((x) => [x.key, x]));
  const a = 'edit_lock_idle_min', b = 'vat_percent';
  const v = await list(); const A = v[a].value, B = v[b].value;
  try {
    assert.equal((await as(lan, 'PUT', '/app-settings', { values: { [a]: A + 1 }, seen: { [a]: A } })).status, 200);
    const r = await as(admin, 'PUT', '/app-settings', { values: { [a]: A + 2, [b]: B + 1 }, seen: { [a]: A, [b]: B } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.conflicts, [{ key: a, label: v[a].label, value: A + 1, by: 'Lan' }]);
    const n = await list(); assert.equal(n[a].value, A + 1); assert.equal(n[b].value, B + 1);
    assert.equal((await as(viewer, 'PUT', '/app-settings', { values: { [a]: A } })).status, 403);
  } finally { await as(admin, 'PUT', '/app-settings', { values: { [a]: A, [b]: B } }); }
});
