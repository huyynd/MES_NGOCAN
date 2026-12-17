// [HR-G5] Chốt công — 2026-10-26, CHƯA PHÁT HÀNH (file mới)
// Thử ràng buộc trong transaction + ROLLBACK (bài học G2/G3: không để rác trong DB test).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb } = require('./helpers/db');
const { makeUser } = require('./helpers/fixtures');
const db = require('../src/core/db');

before(prepareTestDb);
after(() => db.pool.end());

async function inRollback(fn) {
  const c = await db.pool.connect();
  try { await c.query('BEGIN'); await fn(c); } finally { await c.query('ROLLBACK'); c.release(); }
}
const rejects = async (c, sql, params) => {
  await c.query('SAVEPOINT s');
  await assert.rejects(c.query(sql, params));
  await c.query('ROLLBACK TO SAVEPOINT s');
};

test('attendance_periods: định dạng tháng, Đã chốt phải có người + thời điểm chốt', async () => {
  const u = await makeUser();
  await inRollback(async (c) => {
    await rejects(c, `INSERT INTO attendance_periods (year_month) VALUES ('2026-13')`);
    await rejects(c, `INSERT INTO attendance_periods (year_month) VALUES ('26-01')`);
    await rejects(c, `INSERT INTO attendance_periods (year_month, status) VALUES ('2001-01', 'Đã chốt')`);
    await rejects(c, `INSERT INTO attendance_periods (year_month, status) VALUES ('2001-02', 'Khác')`);
    await c.query(`INSERT INTO attendance_periods (year_month) VALUES ('2001-03')`);
    await c.query(`UPDATE attendance_periods SET status = 'Đã chốt', closed_by = $1, closed_at = now() WHERE year_month = '2001-03'`, [u.id]);
  });
});

test('period_unlocks: lý do bắt buộc (≥ 5 ký tự), tháng phải tồn tại', async () => {
  const u = await makeUser();
  await inRollback(async (c) => {
    await c.query(`INSERT INTO attendance_periods (year_month) VALUES ('2001-04')`);
    await rejects(c, `INSERT INTO period_unlocks (year_month, reason, unlocked_by) VALUES ('2001-04', 'abc', $1)`, [u.id]);
    await rejects(c, `INSERT INTO period_unlocks (year_month, reason, unlocked_by) VALUES ('2001-05', 'Sửa công bổ sung', $1)`, [u.id]);
    await c.query(`INSERT INTO period_unlocks (year_month, reason, unlocked_by) VALUES ('2001-04', 'Sửa công bổ sung', $1)`, [u.id]);
  });
});
