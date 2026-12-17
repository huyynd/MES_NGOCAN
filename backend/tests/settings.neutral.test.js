// P2-10 — THÔNG TIN CÔNG TY, CORS: bỏ giá trị RIÊNG KHÁCH khỏi code; lấy từ app_settings / biến môi trường.
// Nghiệm thu lộ trình: grep không còn tên công ty trong backend/src.
//
// GIỮ NGUYÊN PRD: nếu PRD chưa từng lưu thông tin công ty ở "Cài đặt hệ thống" mà vẫn dựa vào giá trị
// gõ cứng, bỏ đi sẽ làm phiếu in MẤT tên công ty. Migration mục 49 chép giá trị cũ vào app_settings —
// CHỈ với CSDL đã có dữ liệu nghiệp vụ, KHÔNG ghi đè giá trị admin đã sửa. CSDL mới → ô trống.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_settings';   // DB riêng: test đụng app_settings
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { prepareTestDb, startServer } = require('./helpers/db');
const { uid, testCode } = require('./helpers/fixtures');
const db = require('../src/core/db');

let srv;
before(async () => { await prepareTestDb(); srv = await startServer(); });
after(async () => { await srv?.close(); await db.pool.end(); });

const RIENG_KHACH = /ngọc an thư|ngoc an thu|0318115683|baobingocanthu|procject-mes\.vercel\.app|119\/1 Đường Đỗ Mười|938381486/i;
const COMPANY = ['company_name', 'company_tax', 'company_address', 'company_phone', 'company_bank', 'company_email'];

function quet(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : quet(p);
    return /\.(js|jsx|json)$/.test(e.name) ? [p] : [];
  });
}

test('Nghiệm thu: backend/src và backend/app.js KHÔNG còn thông tin riêng của khách', () => {
  const files = [...quet(path.join(__dirname, '../src')), path.join(__dirname, '../app.js')];
  const dinh = files.filter((f) => RIENG_KHACH.test(fs.readFileSync(f, 'utf8')))
    .map((f) => path.relative(path.join(__dirname, '..'), f));
  assert.deepEqual(dinh, [], `còn thông tin riêng khách trong: ${dinh.join(', ')}`);
});

test('Mặc định thông tin công ty trong DEFS là RỖNG (trung tính cho khách mới)', () => {
  const { DEFS } = require('../src/core/lib/settings');
  for (const k of COMPANY) assert.equal(DEFS[k].def, '', `${k} còn giá trị mặc định riêng khách`);
});

test('CSDL MỚI (chưa có dữ liệu nghiệp vụ lúc migrate) → thông tin công ty trống, KHÔNG bị gán của khách cũ', async () => {
  const { getAppSettings } = require('../src/core/lib/settings');
  const s = await getAppSettings(db);
  for (const k of COMPANY) assert.equal(s[k], '', `${k} trên CSDL mới đang là "${s[k]}"`);
});

/** Khối SQL mục 49 trong schema (chạy y như POST-MIGRATION mỗi lần deploy). */
function sqlMuc49() {
  const sql = fs.readFileSync(path.join(__dirname, '../migrations/schema_consolidated.sql'), 'utf8');
  const a = sql.indexOf('-- 49)');
  assert.ok(a > 0, 'thiếu mục 49 trong schema');
  const b = sql.indexOf('-- ----', a);
  return sql.slice(a, b > 0 ? b : undefined);
}

test('CSDL ĐÃ CÓ dữ liệu (như PRD), chưa lưu thông tin công ty → mục 49 chép giá trị cũ → phiếu in KHÔNG mất tên', async () => {
  const c = await db.pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`DELETE FROM app_settings WHERE key = ANY($1)`, [COMPANY]);
    const kh = (await c.query(`INSERT INTO customers (customer_code, name) VALUES ($1, $2) RETURNING id`, [testCode('KS'), `KH ${uid()}`])).rows[0].id;
    await c.query(`INSERT INTO sales_orders (customer_id) VALUES ($1)`, [kh]);   // giờ CSDL "đã có dữ liệu"
    await c.query(sqlMuc49());
    const r = (await c.query(`SELECT value FROM app_settings WHERE key = 'company_name'`)).rows[0];
    assert.ok(r, 'không chép thông tin công ty cho CSDL đã có dữ liệu → PRD in phiếu mất tên công ty');
    assert.match(String(r.value), /NGỌC AN THƯ/);
  } finally { await c.query('ROLLBACK'); c.release(); }
});

test('Admin ĐÃ SỬA thông tin công ty → mục 49 KHÔNG ghi đè', async () => {
  const c = await db.pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`INSERT INTO app_settings (key, value) VALUES ('company_name', to_jsonb('Tên admin tự sửa'::text))
                     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    const kh = (await c.query(`INSERT INTO customers (customer_code, name) VALUES ($1, $2) RETURNING id`, [testCode('KS'), `KH ${uid()}`])).rows[0].id;
    await c.query(`INSERT INTO sales_orders (customer_id) VALUES ($1)`, [kh]);
    await c.query(sqlMuc49());
    const r = (await c.query(`SELECT value FROM app_settings WHERE key = 'company_name'`)).rows[0];
    assert.equal(r.value, 'Tên admin tự sửa', 'mục 49 ghi đè giá trị admin đã sửa');
  } finally { await c.query('ROLLBACK'); c.release(); }
});

test('CORS mặc định chỉ cho localhost (khi không đặt CORS_ORIGINS): tên miền của khách không còn được tin sẵn', async () => {
  if (process.env.CORS_ORIGINS) return;   // môi trường đã đặt riêng → không kiểm mặc định
  const hoi = (origin) => fetch(`${srv.base}/api/auth/me`, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'GET' } });
  const ok = await hoi('http://localhost:5173');
  assert.equal(ok.headers.get('access-control-allow-origin'), 'http://localhost:5173');
  const kh = await hoi('https://procject-mes.vercel.app');
  assert.notEqual(kh.headers.get('access-control-allow-origin'), 'https://procject-mes.vercel.app', 'mặc định còn tin tên miền của khách');
});
