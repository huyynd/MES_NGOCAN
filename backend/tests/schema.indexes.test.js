// P2-01 — KHÔNG ĐƯỢC CÓ INDEX TRÙNG. Plan: docs/ai/plans/2026-12-08-p2-01-bo-index-trung.md
//
// Audit 08 §2 tìm ra 15 index thừa (14 nhóm): cùng bảng, cùng cột, cùng điều kiện với một index
// khác. Mỗi lần ghi vào bảng là phải cập nhật thêm một index vô ích.
//
// Truy vấn dưới là TỔNG QUÁT — nó bắt mọi nhóm trùng, kể cả nhóm phát sinh sau này, không chỉ 15
// cái đã biết. Ai thêm một CREATE INDEX trùng vào schema thì test này đỏ.
//
// Kiểm cả HAI đường của migrate.js:
//   • DB MỚI  → nạp toàn bộ schema_consolidated.sql (DB test được dựng đúng đường này).
//   • DB ĐÃ CÓ (PRD) → chỉ chạy khối POST-MIGRATION, CHẠY LẠI MỖI LẦN DEPLOY. Test idempotent bên
//     dưới áp khối đó thêm hai lần: không được lỗi, và không được dựng lại bản trùng.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_schema_idx';   // DB riêng: test này sửa cấu trúc index
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { prepareTestDb } = require('./helpers/db');
const db = require('../src/core/db');

before(async () => { await prepareTestDb(); });
after(async () => { await db.pool.end(); });

/** Các nhóm index trùng: cùng bảng + cùng cột + cùng opclass + cùng biểu thức + cùng điều kiện + cùng tính UNIQUE. */
const nhomTrung = async () => (await db.query(`
  SELECT i.indrelid::regclass::text AS bang,
         array_agg(c.relname::text ORDER BY c.relname) AS cac_index
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE n.nspname = 'public'
   GROUP BY i.indrelid, i.indkey::text, i.indclass::text, i.indisunique,
            COALESCE(pg_get_expr(i.indexprs, i.indrelid), ''),
            COALESCE(pg_get_expr(i.indpred, i.indrelid), '')
  HAVING COUNT(*) > 1
   ORDER BY 1`)).rows;

/** 14 bản được GIỮ — mỗi nhóm một cái. Thiếu bản nào là bảng đó mất index trên cột đó. */
const BAN_GIU = [
  'idx_bl_bom', 'idx_dni_dn', 'idx_dn_so', 'idx_ist_product', 'idx_ist_location',
  'idx_itx_product', 'idx_itx_ref', 'idx_obsl_slip', 'idx_obs_po', 'idx_pom_po',
  'idx_pom_mat', 'idx_po_soi', 'idx_po_so', 'idx_soi_order',
];
const coIndex = async (ten) => (await db.query(
  `SELECT 1 FROM pg_class WHERE relkind = 'i' AND relname = $1`, [ten])).rowCount > 0;

test('P2-01: DB dựng mới không còn nhóm index trùng nào', async () => {
  const trung = await nhomTrung();
  assert.deepEqual(trung, [],
    `còn ${trung.length} nhóm index trùng:\n${trung.map((t) => `  ${t.bang}: ${t.cac_index.join(', ')}`).join('\n')}`);
});

test('P2-01: đủ 14 bản index được giữ (bỏ trùng không làm mất index nào)', async () => {
  for (const ten of BAN_GIU) assert.ok(await coIndex(ten), `mất index ${ten} — bảng đó không còn index trên cột này`);
});

test('P2-01: áp khối POST-MIGRATION thêm 2 lần (như 2 lần deploy) → không lỗi, không dựng lại bản trùng', async () => {
  const sql = fs.readFileSync(path.join(__dirname, '../migrations/schema_consolidated.sql'), 'utf8');
  const moc = sql.indexOf('-- POST-MIGRATION');
  assert.ok(moc > 0, 'không tìm thấy mốc POST-MIGRATION');
  const khoi = sql.slice(moc);
  await db.query(khoi);
  await db.query(khoi);
  assert.deepEqual(await nhomTrung(), [], 'deploy lại đã dựng lại index trùng');
  for (const ten of BAN_GIU) assert.ok(await coIndex(ten), `sau deploy lại mất index ${ten}`);
});

test('P2-01: DB CŨ còn bản trùng (như PRD trước bản này) → khối POST-MIGRATION dọn sạch', async () => {
  // Dựng lại đúng tình trạng PRD trước khi sửa: thêm lại 2 bản thừa tiêu biểu (một ở schema nền,
  // một ở POST-MIGRATION cũ), rồi áp POST-MIGRATION như một lần deploy.
  await db.query(`CREATE INDEX IF NOT EXISTS idx_dni_note ON public.delivery_note_items (delivery_note_id)`);
  await db.query(`CREATE INDEX IF NOT EXISTS idx_trx_product ON public.inventory_transactions (product_id)`);
  try {
    assert.ok((await nhomTrung()).length >= 2, 'dựng dữ liệu: phải đang có bản trùng');
    const sql = fs.readFileSync(path.join(__dirname, '../migrations/schema_consolidated.sql'), 'utf8');
    await db.query(sql.slice(sql.indexOf('-- POST-MIGRATION')));
    assert.deepEqual(await nhomTrung(), [], 'deploy không dọn được bản trùng trên DB cũ');
  } finally {
    // Test cố tình làm bẩn DB → phải tự dọn dù đạt hay không, kẻo lượt chạy sau đỏ oan
    // (DB test giữ nguyên giữa các lượt).
    await db.query(`DROP INDEX IF EXISTS public.idx_dni_note`);
    await db.query(`DROP INDEX IF EXISTS public.idx_trx_product`);
  }
});

test('P2-01: DB CŨ THIẾU bản giữ (lịch sử dựng khác) → deploy tạo lại bản giữ trước khi xóa bản thừa', async () => {
  // Trường hợp xấu: DB chỉ có bản THỪA, không có bản giữ. Nếu migration xóa mù bản thừa thì bảng
  // mất hẳn index trên cột đó. Mục 47 phải CREATE bản giữ trước rồi mới DROP.
  await db.query(`DROP INDEX IF EXISTS public.idx_po_so`);
  await db.query(`CREATE INDEX IF NOT EXISTS idx_po_sales_order ON public.production_orders (sales_order_id)`);

  try {
    const sql = fs.readFileSync(path.join(__dirname, '../migrations/schema_consolidated.sql'), 'utf8');
    await db.query(sql.slice(sql.indexOf('-- POST-MIGRATION')));
    assert.ok(await coIndex('idx_po_so'), 'bảng production_orders mất index trên sales_order_id');
    assert.ok(!(await coIndex('idx_po_sales_order')), 'bản thừa phải bị xóa');
  } finally {
    // Trả DB về đúng trạng thái dù đạt hay không — lượt chạy trước test này từng để mất idx_po_so.
    await db.query(`CREATE INDEX IF NOT EXISTS idx_po_so ON public.production_orders (sales_order_id)`);
    await db.query(`DROP INDEX IF EXISTS public.idx_po_sales_order`);
  }
});

test('P2-01: schema không còn dòng CREATE nào của 15 bản thừa (tránh dựng-rồi-xóa mỗi lần deploy)', () => {
  // Kẽ hở mà 4 test trên KHÔNG bắt được: thêm lại một dòng CREATE bản thừa vào mục 8 thì mục 47
  // vẫn xóa nó đi → kết quả cuối không trùng, test DB vẫn xanh — nhưng MỖI LẦN DEPLOY sẽ dựng lại
  // index rồi xóa, khóa bảng vô ích. Nên khóa thẳng vào văn bản schema.
  const sql = fs.readFileSync(path.join(__dirname, '../migrations/schema_consolidated.sql'), 'utf8');
  const BAN_THUA = [
    'idx_bomlines_bom', 'idx_dni_note', 'idx_dni_delivery_note', 'idx_dn_sales_order', 'idx_stock_product',
    'idx_stock_location', 'idx_trx_product', 'idx_trx_ref_code', 'idx_osl_slip', 'idx_os_prod_order',
    'idx_pom_production_order', 'idx_pom_material', 'idx_po_sales_order_item', 'idx_po_sales_order',
    'idx_soi_sales_order',
  ];
  // Ghép chuỗi thường, KHÔNG dùng template literal: trong template literal `\s` thành chữ "s" và
  // `\b` thành ký tự backspace → regex hỏng, không bao giờ khớp, test xanh vô nghĩa (đã gặp, kiểm
  // ngược mới lộ ra).
  const conTao = BAN_THUA.filter((ten) =>
    new RegExp('^\\s*CREATE\\s+INDEX\\s+(IF\\s+NOT\\s+EXISTS\\s+)?' + ten + '\\b', 'mi').test(sql));
  assert.deepEqual(conTao, [], `schema còn dòng CREATE của bản thừa: ${conTao.join(', ')} — mỗi lần deploy sẽ dựng lại rồi mục 47 xóa đi`);
});
