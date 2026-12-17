// Phiếu xuất kho (2026-11-09): cột ghi chú dòng + cập nhật có điều kiện thông tin công ty (M1, M3).
// Thử trong BEGIN … ROLLBACK, không để rác.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { prepareTestDb } = require('./helpers/db');
const db = require('../src/core/db');

before(prepareTestDb);
after(() => db.pool.end());


/** Lấy đúng đoạn M3 trong file migration (giữa 2 dấu mốc) để chạy lại trong transaction. */
function m3Sql() {
  const sql = fs.readFileSync(path.join(__dirname, '../migrations/schema_consolidated.sql'), 'utf8');
  const a = sql.indexOf('-- [M3-BEGIN]');
  const b = sql.indexOf('-- [M3-END]');
  assert.ok(a !== -1 && b > a, 'không tìm thấy khối M3 trong schema_consolidated.sql');
  return sql.slice(a, b);
}

async function inRollback(fn) {
  const c = await db.pool.connect();
  try { await c.query('BEGIN'); await fn(c); } finally { await c.query('ROLLBACK'); c.release(); }
}
const setVal = (c, key, v) => c.query(
  `INSERT INTO app_settings (key, value) VALUES ($1, to_jsonb($2::text))
   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, v]);
const getVal = async (c, key) => (await c.query(`SELECT value #>> '{}' AS v FROM app_settings WHERE key = $1`, [key])).rows[0]?.v;

test('delivery_note_items.note: kiểu text, cho phép null', async () => {
  const { rows } = await db.query(
    `SELECT data_type, is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'delivery_note_items' AND column_name = 'note'`);
  assert.equal(rows.length, 1, 'chưa có cột note');
  assert.equal(rows[0].data_type, 'text');
  assert.equal(rows[0].is_nullable, 'YES');
});

// ĐÃ BỎ test 'M3: giá trị cũ → đổi sang giá trị mới' (2026-12-02).
// Lý do: khối M3 trong schema_consolidated.sql đã được CỐ Ý làm trống ngày 2026-11-23 — nó chạy lại
// mỗi lần deploy nên ghi đè tên/địa chỉ công ty mà người dùng tự sửa ở màn Cài đặt. Thông tin công ty
// nay chỉ sửa ở Cài đặt; migrate chỉ INSERT ... ON CONFLICT DO NOTHING. Test dưới vẫn khóa điều đó.

test('M3: giá trị đã chỉnh tay → giữ nguyên', async () => {
  await inRollback(async (c) => {
    await setVal(c, 'company_name', 'Tên tự sửa');
    await setVal(c, 'company_address', 'Địa chỉ tự sửa');
    await c.query(m3Sql());
    assert.equal(await getVal(c, 'company_name'), 'Tên tự sửa');
    assert.equal(await getVal(c, 'company_address'), 'Địa chỉ tự sửa');
  });
});
