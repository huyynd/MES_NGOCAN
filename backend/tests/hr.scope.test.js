// [HR-G1] Module Chấm công — 2026-10-22, CHƯA PHÁT HÀNH (file mới)
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb } = require('./helpers/db');
const { makeUnit, makeEmployee, uid } = require('./helpers/fixtures');
const db = require('../src/core/db');
const { hrScope, isEmployeeInScope } = require('../src/core/lib/hrScope');

// Cây đơn vị test: Xưởng Thổi (X1) → Tổ T1a, T1b; Xưởng Cắt (X2) → Tổ T2a
let X1, T1a, T1b, X2, T2a, empT1a, empT1b, empT2a;
let leaderThoi, leaderToT1a, hrStaff, nobody;

const ALLOW = { view: 'ALLOW' };
const fakeReq = (id, permissions = {}, isAdmin = false) => ({ user: { id, is_admin: isAdmin, permissions } });

async function insertUser() {
  const { rows: [u] } = await db.query(
    `INSERT INTO users (username, password_hash) VALUES ($1, 'x:x') RETURNING id`, [`scope_${uid()}`]);
  return u.id;
}
const setScopeMode = (on) => db.query(
  `INSERT INTO app_settings (key, value) VALUES ('hr_scope_by_unit', $1)
   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [on ? '1' : '0']);

/** Danh sách id nhân viên (trong bộ test) mà req nhìn thấy qua hrScope. */
async function visible(req) {
  const ids = [empT1a, empT1b, empT2a];
  const sc = await hrScope(req, { col: 'e.org_unit_id', startIndex: 2 });
  const { rows } = await db.query(
    `SELECT e.id FROM employees e WHERE e.id = ANY($1) AND ${sc.sql}`, [ids, ...sc.params]);
  return rows.map((r) => r.id).sort();
}

before(async () => {
  await prepareTestDb();
  X1 = await makeUnit({ kind: 'XUONG' }); T1a = await makeUnit({ parentId: X1 }); T1b = await makeUnit({ parentId: X1 });
  X2 = await makeUnit({ kind: 'XUONG' }); T2a = await makeUnit({ parentId: X2 });
  empT1a = await makeEmployee({ orgUnitId: T1a });
  empT1b = await makeEmployee({ orgUnitId: T1b });
  empT2a = await makeEmployee({ orgUnitId: T2a });
  leaderThoi = await insertUser(); leaderToT1a = await insertUser(); hrStaff = await insertUser(); nobody = await insertUser();
  await db.query(`INSERT INTO org_unit_managers (user_id, org_unit_id) VALUES ($1, $2), ($3, $4)`,
    [leaderThoi, X1, leaderToT1a, T1a]);
});
after(async () => { await setScopeMode(false); await db.pool.end(); });
beforeEach(() => setScopeMode(true));

test('bật lọc theo tổ: trưởng xưởng Thổi thấy mọi tổ con của Thổi, KHÔNG thấy xưởng Cắt', async () => {
  const seen = await visible(fakeReq(leaderThoi, { hr_attendance: ALLOW }));
  assert.deepEqual(seen, [empT1a, empT1b].sort());
  assert.ok(!seen.includes(empT2a));
});

test('bật lọc theo tổ: trưởng tổ chỉ thấy tổ mình', async () => {
  assert.deepEqual(await visible(fakeReq(leaderToT1a, { hr_attendance: ALLOW })), [empT1a]);
});

test('bật lọc theo tổ: không quản lý tổ nào → không thấy ai', async () => {
  assert.deepEqual(await visible(fakeReq(nobody, { hr_attendance: ALLOW })), []);
});

test('quyền hr_all_units (nhân sự) và admin thấy tất cả dù đang bật lọc', async () => {
  const all = [empT1a, empT1b, empT2a].sort();
  assert.deepEqual(await visible(fakeReq(hrStaff, { hr_all_units: ALLOW })), all);
  assert.deepEqual(await visible(fakeReq(nobody, {}, true)), all);
});

test('tắt lọc theo tổ (mặc định hiện tại): trưởng tổ thấy tất cả', async () => {
  await setScopeMode(false);
  assert.deepEqual(await visible(fakeReq(leaderToT1a, { hr_attendance: ALLOW })), [empT1a, empT1b, empT2a].sort());
});

test('không đăng nhập → không thấy gì', async () => {
  await setScopeMode(false);
  assert.deepEqual(await visible({}), []);
});

test('isEmployeeInScope: trưởng xưởng Thổi truy cập nhân viên xưởng Cắt → false', async () => {
  const req = fakeReq(leaderThoi, { hr_attendance: ALLOW });
  assert.equal(await isEmployeeInScope(db, req, empT2a), false);
  assert.equal(await isEmployeeInScope(db, req, empT1b), true);
});

test('isEmployeeInScope: id không hợp lệ hoặc không tồn tại → false (không ném lỗi)', async () => {
  const req = fakeReq(leaderThoi, {}, true);
  assert.equal(await isEmployeeInScope(db, req, 'khong-phai-uuid'), false);
  assert.equal(await isEmployeeInScope(db, req, '00000000-0000-0000-0000-000000000000'), false);
});
