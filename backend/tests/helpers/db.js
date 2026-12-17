// [HR-G1] Module Chấm công — 2026-10-22, CHƯA PHÁT HÀNH (file mới)
// tests/helpers/db.js — dựng DB test riêng (mes_test_hr) và server tạm cho test tích hợp.
// PHẢI được require trước mọi module dùng src/core/db.js (dotenv không ghi đè biến đã đặt).
const path = require('path');
const { execFileSync } = require('child_process');

process.env.PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_hr';
delete process.env.DATABASE_URL;
require('dotenv').config({ path: path.join(__dirname, '../../.env') });

const { Client } = require('pg');

const TEST_DB = process.env.PGDATABASE;
if (!/^mes_test_[a-z0-9_]+$/.test(TEST_DB)) throw new Error(`Tên DB test không hợp lệ: ${TEST_DB}`);

// Đã gặp 3 lần: cả file test đỏ với đúng hai chữ 'test failed' trong khi MỌI test bên trong đều đạt
// → tiến trình thoát mã khác 0 sau khi chạy xong, lỗi bị ẩn. db.js được mọi file test nạp, nên bẫy ở
// đây là chỗ duy nhất cần đặt để lần sau thấy nguyên nhân.
// Chữ ký đã xác định: node:test báo lỗi CẤP FILE ('test failed', không kèm gì) đúng khi tiến trình
// con thoát với mã khác 0 mà chưa báo kết quả test nào. Bộ ghi này in mã thoát → phân biệt
// "thoát có mã khác 0" (handler chạy) với "chết cứng / bị kill" (handler KHÔNG chạy).
process.on('exit', (code) => {
  if (code) console.error(`[TEST] tiến trình thoát mã ${code} — DB ${process.env.PGDATABASE}`);
});
process.on('unhandledRejection', (e) => {
  console.error('[TEST] unhandledRejection:', e && e.stack ? e.stack : e);
});
process.on('uncaughtException', (e) => {
  console.error('[TEST] uncaughtException:', e && e.stack ? e.stack : e);
});

let prepared = false;

/** Tạo DB test nếu chưa có rồi chạy migrate (idempotent). Chỉ chạy 1 lần mỗi tiến trình. */
async function prepareTestDb() {
  if (prepared) return;
  const admin = new Client({
    host: process.env.PGHOST, port: process.env.PGPORT, user: process.env.PGUSER,
    password: process.env.PGPASSWORD, database: 'postgres',
  });
  // Nghi can chính của lỗi "cả file đỏ, không thấy thông báo": connect tới DB 'postgres' thất bại
  // (vd 'too many clients already' khi kết nối của file test trước chưa được DB thu hồi).
  try {
    await admin.connect();
  } catch (e) {
    throw new Error(`[TEST] Không kết nối được DB 'postgres' để dựng DB test: ${e.message}`);
  }
  try {
    const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [TEST_DB]);
    if (!rowCount) await admin.query(`CREATE DATABASE "${TEST_DB}"`); // tên đã kiểm regex ở trên
  } finally {
    await admin.end();
  }
  // stdio 'pipe' để migrate không làm rối output test — nhưng khi migrate LỖI thì phải in ra,
  // không thì cả file test đỏ với đúng hai chữ 'test failed' và không ai biết vì sao (đã gặp 2 lần).
  try {
    execFileSync(process.execPath, [path.join(__dirname, '../../scripts/migrate.js')], {
      env: process.env, stdio: 'pipe',
    });
  } catch (e) {
    const out = [e.stdout, e.stderr].map((x) => (x ? x.toString() : '')).join('\n').trim();
    throw new Error(`migrate.js lỗi khi dựng DB test ${TEST_DB} (mã thoát ${e.status}):\n${out || e.message}`);
  }
  prepared = true;
}

/** Khởi động app trên cổng ngẫu nhiên. Trả về { base, close }. */
async function startServer() {
  const app = require('../../app');
  const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((r) => server.close(r)) };
}

module.exports = { prepareTestDb, startServer, TEST_DB };
