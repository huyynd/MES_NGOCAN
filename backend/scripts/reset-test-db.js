// scripts/reset-test-db.js — dựng lại DB test SẠCH trước mỗi lần chạy bộ test.
// Chạy MỘT LẦN cho cả bộ (npm test gọi trước node --test), vì mỗi file test là một tiến trình riêng.
// Lý do: DB test dùng lại giữa các lần chạy làm test phụ thuộc dữ liệu cũ (trùng mã đơn / mã khách).
//
// An toàn: chỉ nhận DB tên dạng mes_test_*. Mọi tên khác (nhất là 'mes' của máy, hay PRD) đều bị chặn.
const path = require('path');
const { execFileSync } = require('child_process');

// Bộ test dùng NHIỀU DB: file nào đặt `process.env.TEST_PGDATABASE` thì theo tên đó,
// còn lại theo mặc định của tests/helpers/db.js. Phải dựng lại HẾT, nếu không DB bị bỏ sót
// vẫn mang dữ liệu lần chạy trước (đã từng gây lỗi trùng mã đơn / mã khách).
//
// 2026-12-08: danh sách trước đây GÕ CỨNG ['mes_test_hr', 'mes_test_rolls'] và phải nhớ cập nhật
// tay. Đã bị sót 3 DB (mes_test_so_closelog, mes_test_report_perm, mes_test_schema_idx) — chúng
// KHÔNG BAO GIỜ được dựng lại sạch, mang dữ liệu/cấu trúc từ lượt trước. Nay TỰ QUÉT tests/*.test.js
// để lấy tên, nên thêm file test dùng DB riêng là tự được dựng lại, không ai phải nhớ.
const fs = require('fs');
const DEFAULT_DB = 'mes_test_hr';   // mặc định của tests/helpers/db.js khi file test không tự đặt tên
const TESTS_DIR = path.join(__dirname, '../tests');
const TEST_DBS = [...new Set([
  DEFAULT_DB,
  ...fs.readdirSync(TESTS_DIR).filter((f) => f.endsWith('.test.js')).flatMap((f) => {
    const m = fs.readFileSync(path.join(TESTS_DIR, f), 'utf8')
      .match(/TEST_PGDATABASE\s*=\s*process\.env\.TEST_PGDATABASE\s*\|\|\s*'([a-z0-9_]+)'/);
    return m ? [m[1]] : [];
  }),
])].sort();

delete process.env.DATABASE_URL;
delete process.env.PGDATABASE; // tránh .env trỏ vào DB thật
require('dotenv').config({ path: path.join(__dirname, '../.env') });

const { Client } = require('pg');

// Cho phép chỉ dựng lại 1 DB: node scripts/reset-test-db.js mes_test_rolls
const targets = process.argv.length > 2 ? process.argv.slice(2) : TEST_DBS;
for (const name of targets) {
  if (!/^mes_test_[a-z0-9_]+$/.test(name)) {
    console.error(`DỪNG: chỉ dựng lại DB test tên dạng mes_test_*. Đang là: "${name}"`);
    process.exit(1);
  }
}

// Không để lỗi nào làm tiến trình chết im lặng (đã từng gặp: thoát không in gì, npm báo exit 9).
process.on('unhandledRejection', (e) => { console.error('Lỗi chưa bắt:', e); process.exit(1); });
process.on('uncaughtException', (e) => { console.error('Lỗi chưa bắt:', e); process.exit(1); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Xóa + tạo lại 1 DB. Thử lại vì có thể có kết nối chen vào giữa lúc ngắt và lúc xóa. */
async function recreate(TEST_DB, attempt = 1) {
  const admin = new Client({
    host: process.env.PGHOST, port: process.env.PGPORT, user: process.env.PGUSER,
    password: process.env.PGPASSWORD, database: 'postgres',
  });
  await admin.connect();
  try {
    // Ngắt các kết nối còn treo tới DB test (test lần trước thoát giữa đường) rồi xóa hẳn.
    await admin.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [TEST_DB]);
    await admin.query(`DROP DATABASE IF EXISTS "${TEST_DB}" WITH (FORCE)`); // tên đã kiểm regex ở trên
    await admin.query(`CREATE DATABASE "${TEST_DB}"`);
  } catch (err) {
    if (attempt >= 3) throw err;
    console.warn(`  ${TEST_DB}: ${err.message} — thử lại (lần ${attempt + 1}/3)`);
    await sleep(700);
    return recreate(TEST_DB, attempt + 1);
  } finally {
    await admin.end().catch(() => {});
  }
}

(async () => {
  for (const TEST_DB of targets) {
    await recreate(TEST_DB);
    // Dựng schema. migrate.js đọc PGDATABASE từ env nên phải truyền đúng DB đang dựng.
    try {
      execFileSync(process.execPath, [path.join(__dirname, 'migrate.js')], {
        env: { ...process.env, PGDATABASE: TEST_DB }, stdio: 'pipe', maxBuffer: 32 * 1024 * 1024,
      });
    } catch (err) {
      // stdio 'pipe' giữ output của migrate — in ra, nếu không thì lỗi schema rất khó tìm.
      console.error(`Migrate lỗi trên ${TEST_DB}:`, err.message);
      if (err.stdout) console.error(String(err.stdout));
      if (err.stderr) console.error(String(err.stderr));
      process.exit(1);
    }
    // Test chấm công (hr.*) cần ca CA_NGAY / CA_DEM + tổ mẫu của seed_hr.js
    if (TEST_DB === DEFAULT_DB) {
      execFileSync(process.execPath, [path.join(__dirname, 'seed_hr.js')], { env: { ...process.env, PGDATABASE: TEST_DB }, stdio: 'pipe' });
    }
    console.log(`Đã dựng lại DB test sạch: ${TEST_DB}`);
  }
})().catch((err) => {
  console.error('Lỗi khi dựng lại DB test:', err.message);
  process.exit(1);
});
