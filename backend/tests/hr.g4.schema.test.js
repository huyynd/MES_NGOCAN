// [HR-G4] Đơn nghỉ — 2026-10-26, CHƯA PHÁT HÀNH (file mới)
// Thử ràng buộc trong transaction + ROLLBACK: bước RED (chưa có ràng buộc) cũng không để lại rác trong DB test.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb } = require('./helpers/db');
const { makeEmployee, makeUser } = require('./helpers/fixtures');
const db = require('../src/core/db');
const { slotRange } = require('../src/core/lib/leaveRules');

before(prepareTestDb);
after(() => db.pool.end());

const cols = async (t) => (await db.query(
  `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`, [t])).rows.map((r) => r.column_name);

async function inRollback(fn) {
  const c = await db.pool.connect();
  try { await c.query('BEGIN'); await fn(c); } finally { await c.query('ROLLBACK'); c.release(); }
}

test('bảng G4 có đủ cột; attendance_days có cột đơn nghỉ', async () => {
  const need = {
    leave_requests: ['id', 'employee_id', 'leave_type_id', 'from_date', 'to_date', 'from_part', 'to_part', 'days', 'slots', 'reason', 'status',
      'created_by', 'created_on_behalf', 'approved_by', 'approved_at', 'hr_approved_by', 'hr_approved_at', 'rejected_by', 'reject_reason',
      'cancelled_by', 'cancelled_at', 'created_at'],
    leave_attachments: ['id', 'request_id', 'storage_key', 'mime', 'bytes', 'uploaded_by', 'created_at'],
    leave_balances: ['employee_id', 'year', 'leave_type_id', 'entitled', 'adjusted', 'adjust_reason'],
    notifications: ['id', 'user_id', 'type', 'title', 'body', 'ref_type', 'ref_id', 'read_at', 'channel', 'created_at'],
  };
  for (const [t, cs] of Object.entries(need)) {
    const have = await cols(t);
    for (const c of cs) assert.ok(have.includes(c), `${t} thiếu ${c}`);
  }
  const ad = await cols('attendance_days');
  assert.ok(ad.includes('leave_request_id') && ad.includes('leave_part'));
});

let approver;
async function setup(c) {
  const e = await makeEmployee(); const u = await makeUser();
  approver = (await makeUser()).id;
  const { rows: [t] } = await c.query(`SELECT id FROM leave_types WHERE code = 'PHEP_NAM'`);
  // slots tính đúng theo ngày / buổi (CHECK leave_requests_slots_ck)
  const ins = (date, part = 'FULL', status = 'Chờ trưởng đơn vị', extra = {}) => {
    const [lo, hi] = slotRange({ from_date: date, to_date: date, from_part: part, to_part: part });
    return c.query(
      `INSERT INTO leave_requests (employee_id, leave_type_id, from_date, to_date, from_part, to_part, days, slots, reason, status, created_by,
                                   approved_by, rejected_by, reject_reason)
       VALUES ($1, $2, $3, $3, $4, $4, $5, int4range($6, $7), 'x', $8, $9, $10, $11, $12)`,
      [e, t.id, date, part, part === 'FULL' ? 1 : 0.5, lo, hi, status, u.id, extra.approved_by ?? null,
        status === 'Từ chối' ? extra.rejected_by ?? approver : null, status === 'Từ chối' ? 'Không đủ người' : null]);
  };
  return { e, u, ins };
}

test('chồng lấn khung nửa ngày bị chặn; sáng + chiều cùng ngày thì được; đơn đã hủy / từ chối không chặn', async () => {
  await inRollback(async (c) => {
    const { ins } = await setup(c);
    await ins('2026-10-27', 'AM'); // sáng
    await ins('2026-10-27', 'PM'); // chiều — không chồng
    await c.query('SAVEPOINT s');
    await assert.rejects(ins('2026-10-27', 'FULL')); // cả ngày — chồng
    await c.query('ROLLBACK TO SAVEPOINT s');
    await ins('2026-10-28', 'FULL', 'Đã hủy');
    await ins('2026-10-28', 'FULL', 'Từ chối');
    await ins('2026-10-28'); // vẫn tạo được vì 2 đơn trước đã hủy / từ chối
  });
});

test('người duyệt phải khác người tạo; days > 0; đến ngày ≥ từ ngày', async () => {
  await inRollback(async (c) => {
    const { e, u, ins } = await setup(c);
    await c.query('SAVEPOINT a');
    await assert.rejects(ins('2026-10-29', 'FULL', 'Đã duyệt', { approved_by: u.id }));
    await c.query('ROLLBACK TO SAVEPOINT a');
    const { rows: [t] } = await c.query(`SELECT id FROM leave_types WHERE code = 'PHEP_NAM'`);
    await assert.rejects(c.query(
      `INSERT INTO leave_requests (employee_id, leave_type_id, from_date, to_date, days, slots, reason, created_by)
       VALUES ($1, $2, '2026-10-28', '2026-10-27', 1, '[400,402)', 'x', $3)`, [e, t.id, u.id]));
  });
});

test('notifications có index theo người nhận; cài đặt G4 có mặc định', async () => {
  const { rows } = await db.query(`SELECT indexname FROM pg_indexes WHERE tablename = 'notifications'`);
  assert.ok(rows.some((r) => r.indexname === 'notifications_user_unread_idx'));
  const { rows: s } = await db.query(`SELECT key FROM app_settings WHERE key = 'hr_leave_attachment_max_mb'`);
  assert.equal(s.length, 1);
});
