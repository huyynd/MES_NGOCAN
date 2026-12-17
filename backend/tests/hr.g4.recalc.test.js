// [HR-G4] Đơn nghỉ → ngày công — 2026-10-26, CHƯA PHÁT HÀNH (file mới)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb } = require('./helpers/db');
const { makeEmployee, makeUser, makeUnit, uid } = require('./helpers/fixtures');
const db = require('../src/core/db');
const { recalcRange } = require('../src/modules/hr/hrRecalc');
const { slotRange } = require('../src/core/lib/leaveRules');

let unit, creator, approver, annual, unpaid;
before(async () => {
  await prepareTestDb();
  unit = await makeUnit({ kind: 'XUONG' });
  creator = (await makeUser()).id; approver = (await makeUser()).id;
  ({ rows: [{ id: annual }] } = await db.query(`SELECT id FROM leave_types WHERE code = 'PHEP_NAM'`));
  ({ rows: [{ id: unpaid }] } = await db.query(`SELECT id FROM leave_types WHERE code = 'KHONG_LUONG'`));
});
after(() => db.pool.end());

async function leave(e, from, to, fromPart, toPart, status = 'Đã duyệt', type = annual) {
  const r = { from_date: from, to_date: to, from_part: fromPart, to_part: toPart };
  const [lo, hi] = slotRange(r);
  const { rows: [x] } = await db.query(
    `INSERT INTO leave_requests (employee_id, leave_type_id, from_date, to_date, from_part, to_part, days, slots, reason, status, created_by, approved_by, approved_at)
     VALUES ($1, $2, $3, $4, $5, $6, 1, int4range($7, $8), 'test', $9, $10, $11, now()) RETURNING id`,
    [e, type, from, to, fromPart, toPart, lo, hi, status, creator, status === 'Đã duyệt' ? approver : null]);
  return x.id;
}
async function punch(e, iso) {
  await db.query(`INSERT INTO attendance_punches (employee_id, punched_at, direction, work_date, source, idempotency_key, pin_verified)
                  VALUES ($1, $2, 'IN', ($2::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 'online', $3, true)`, [e, iso, `g4-${uid()}${uid()}`]);
}
const day = async (e, d) => (await db.query('SELECT status, worked_min, leave_request_id, leave_part FROM attendance_days WHERE employee_id = $1 AND work_date = $2', [e, d])).rows[0];

test('đơn đã duyệt thứ 6 → thứ 2: T6, T7, T2 Nghỉ có phép (gắn đơn), Chủ nhật vẫn Nghỉ', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  const id = await leave(e, '2026-09-18', '2026-09-21', 'FULL', 'FULL');
  await recalcRange(db, e, '2026-09-18', '2026-09-21');
  for (const d of ['2026-09-18', '2026-09-19', '2026-09-21']) {
    const x = await day(e, d);
    assert.equal(x.status, 'Nghỉ có phép', d); assert.equal(x.leave_request_id, id); assert.equal(x.leave_part, 'FULL');
  }
  const sun = await day(e, '2026-09-20');
  assert.equal(sun.status, 'Nghỉ'); assert.equal(sun.leave_request_id, null);
});

test('nghỉ sáng + chấm chiều → Nghỉ nửa ngày, 240 phút, leave_part AM', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  await leave(e, '2026-09-22', '2026-09-22', 'AM', 'AM');
  await punch(e, '2026-09-22T12:58:00+07:00'); await punch(e, '2026-09-22T17:02:00+07:00');
  await recalcRange(db, e, '2026-09-22', '2026-09-22');
  const x = await day(e, '2026-09-22');
  assert.equal(x.status, 'Nghỉ nửa ngày'); assert.equal(x.worked_min, 240); assert.equal(x.leave_part, 'AM');
});

test('đơn chưa duyệt / bị hủy KHÔNG vào ngày công', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  await leave(e, '2026-09-23', '2026-09-23', 'FULL', 'FULL', 'Chờ trưởng đơn vị');
  await recalcRange(db, e, '2026-09-23', '2026-09-23');
  assert.equal((await day(e, '2026-09-23')).status, 'Vắng không phép');
});

test('nghỉ không lương → Nghỉ không lương', async () => {
  const e = await makeEmployee({ orgUnitId: unit });
  await leave(e, '2026-09-24', '2026-09-24', 'FULL', 'FULL', 'Đã duyệt', unpaid);
  await recalcRange(db, e, '2026-09-24', '2026-09-24');
  assert.equal((await day(e, '2026-09-24')).status, 'Nghỉ không lương');
});
