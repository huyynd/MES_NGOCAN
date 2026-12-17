// P2-03 (+ phần còn lại của P2-02): lọc ngày lịch sử kho DẠNG KHOẢNG, dùng được index.
// Plan: docs/ai/plans/2026-12-08-p2-03-loc-ngay-lich-su-kho.md
//
// Trước: `(tr.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date >= $n::date` — ép kiểu CỘT trước khi
// so nên Postgres không dùng được index, phải quét toàn bảng inventory_transactions (bảng lớn nhanh
// nhất). Sau: so dạng khoảng trên chính cột timestamptz:
//   created_at >= 00:00 giờ VN của ngày đầu  AND  created_at < 00:00 giờ VN của ngày SAU ngày cuối
// KẾT QUẢ PHẢI GIỐNG HỆT TRƯỚC, kể cả sát nửa đêm giờ VN (UTC+7) — đó là chỗ dễ sai nhất.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api, uid, testCode } = require('./helpers/fixtures');
const db = require('../src/core/db');

let srv, admin, prod, loc, tag;

before(async () => {
  await prepareTestDb();
  srv = await startServer();
  admin = await makeUser({ isAdmin: true });
  tag = `DR${uid()}`;   // gắn vào ref_code để chỉ đếm giao dịch của test này
  const wh = (await db.query(`INSERT INTO warehouses (warehouse_code, name, warehouse_type) VALUES ($1, $2, 'NVL') RETURNING id`,
    [testCode('WD'), `Kho ngày ${tag}`])).rows[0].id;
  loc = (await db.query(`INSERT INTO locations (warehouse_id, location_code, name) VALUES ($1, $2, $3) RETURNING id`,
    [wh, testCode('LD'), `VT ngày ${tag}`])).rows[0].id;
  prod = (await db.query(`INSERT INTO products (product_code, product_name, product_type, product_types, unit)
    VALUES ($1, $2, 'Nguyên vật liệu', '["Nguyên vật liệu"]', 'KG') RETURNING id`, [testCode('PD'), `NVL ngày ${tag}`])).rows[0].id;

  // Các thời điểm SÁT BIÊN, ghi rõ theo giờ VN (+07). Ngày cần lọc: 2026-03-10.
  const moc = {
    A_truoc_1_phut: '2026-03-09 23:59:00+07',   // ngày 09 → KHÔNG thuộc ngày 10
    B_dau_ngay:     '2026-03-10 00:00:00+07',   // đúng 00:00 ngày 10 → THUỘC
    C_khuya:        '2026-03-10 23:30:00+07',   // = 16:30 UTC ngày 10 → THUỘC
    D_qua_nua_dem:  '2026-03-11 00:30:00+07',   // = 17:30 UTC ngày 10 (!) → KHÔNG thuộc ngày 10
    E_ngay_11:      '2026-03-11 10:00:00+07',   // thuộc ngày 11
  };
  for (const [ten, t] of Object.entries(moc)) {
    await db.query(
      `INSERT INTO inventory_transactions (product_id, location_id, trx_type, quantity, unit, ref_code, created_at)
       VALUES ($1, $2, 'Nhập', 1, 'KG', $3, $4::timestamptz)`, [prod, loc, `${tag}-${ten}`, t]);
  }
});
after(async () => { await srv?.close(); await db.pool.end(); });

const lichSu = async (qs) => {
  const r = await api(srv.base, admin.token, 'GET', `/api/inventory/transactions?q=${tag}&${qs}`);
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
  return (r.body.data || []).map((x) => x.ref_code.replace(`${tag}-`, '')).sort();
};

// ── Kết quả giống hệt trước, kể cả biên múi giờ ──────────────────────────────
test('Lọc đúng MỘT ngày theo giờ VN: lấy 00:00 và 23:30, bỏ 23:59 hôm trước và 00:30 hôm sau', async () => {
  assert.deepEqual(await lichSu('date_from=2026-03-10&date_to=2026-03-10'), ['B_dau_ngay', 'C_khuya'],
    '00:30 giờ VN ngày 11 là 17:30 UTC ngày 10 — so theo UTC sẽ lấy nhầm nó');
});

test('Lọc khoảng 2 ngày: ngày cuối tính TRỌN ngày (lấy cả 10:00 ngày 11)', async () => {
  assert.deepEqual(await lichSu('date_from=2026-03-10&date_to=2026-03-11'), ['B_dau_ngay', 'C_khuya', 'D_qua_nua_dem', 'E_ngay_11']);
});

test('Chỉ có date_from / chỉ có date_to vẫn đúng biên', async () => {
  assert.deepEqual(await lichSu('date_from=2026-03-11'), ['D_qua_nua_dem', 'E_ngay_11']);
  assert.deepEqual(await lichSu('date_to=2026-03-09'), ['A_truoc_1_phut']);
});

// ── Dùng được index ──────────────────────────────────────────────────────────
test('Có index trên inventory_transactions(created_at)', async () => {
  const { rows } = await db.query(
    `SELECT indexdef FROM pg_indexes WHERE tablename = 'inventory_transactions' AND indexname = 'idx_itx_created_at'`);
  assert.equal(rows.length, 1, 'thiếu idx_itx_created_at (mục 48)');
  assert.match(rows[0].indexdef, /\(created_at DESC\)/);
});

test('Điều kiện ngày dạng khoảng DÙNG ĐƯỢC index (EXPLAIN, tắt seq scan)', async () => {
  const { vnDayStart, vnDayEnd } = require('../src/core/lib/dates');
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    // Bảng test nhỏ nên Postgres vẫn thích quét toàn bảng; tắt seq scan để hỏi thẳng:
    // "nếu được phép dùng index thì điều kiện này CÓ dùng được không?"
    await client.query('SET LOCAL enable_seqscan = off');
    const plan = (await client.query(
      `EXPLAIN SELECT 1 FROM inventory_transactions tr
        WHERE tr.created_at >= ${vnDayStart('$1')} AND tr.created_at < ${vnDayEnd('$2')}`,
      ['2026-03-10', '2026-03-10'])).rows.map((r) => r['QUERY PLAN']).join('\n');
    assert.match(plan, /idx_itx_created_at/, `điều kiện mới không dùng index:\n${plan}`);

    // Đối chứng: cách CŨ (ép kiểu cột) không dùng được index dù đã tắt seq scan.
    const cu = (await client.query(
      `EXPLAIN SELECT 1 FROM inventory_transactions tr
        WHERE (tr.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date >= $1::date`, ['2026-03-10']))
      .rows.map((r) => r['QUERY PLAN']).join('\n');
    assert.doesNotMatch(cu, /Index (Only )?Scan using idx_itx_created_at|Index Cond/, `đối chứng sai — cách cũ lại dùng được index?\n${cu}`);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});

test('Controller không còn ép kiểu cột created_at để lọc ngày', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/modules/inventory/inventoryController.js'), 'utf8');
  assert.ok(!src.includes(`(tr.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date`),
    'còn ép kiểu cột → không dùng được index, quét toàn bảng');
});

// ── Không phụ thuộc múi giờ máy chủ Postgres ────────────────────────────────
// Postgres ở máy dev đặt TimeZone = Asia/Bangkok (cũng UTC+7) → code QUÊN đổi giờ vẫn ra đúng ở đây,
// mấy test API ở trên KHÔNG bắt được (đã kiểm ngược: bỏ đổi giờ mà vẫn xanh). PRD có thể đặt UTC.
// Test này chạy chính điều kiện lọc dưới nhiều múi giờ phiên: kết quả phải y hệt nhau.
test('Kết quả lọc KHÔNG phụ thuộc múi giờ máy chủ Postgres (UTC, +07, New York)', async () => {
  const { vnDayStart, vnDayEnd } = require('../src/core/lib/dates');
  for (const tz of ['UTC', 'Asia/Bangkok', 'America/New_York']) {
    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL TimeZone = '${tz}'`);   // hằng trong test, không phải dữ liệu người dùng
      const got = (await client.query(
        `SELECT ref_code FROM inventory_transactions tr
          WHERE tr.ref_code LIKE $3 AND tr.created_at >= ${vnDayStart('$1')} AND tr.created_at < ${vnDayEnd('$2')}
          ORDER BY ref_code`,
        ['2026-03-10', '2026-03-10', `${tag}-%`])).rows.map((r) => r.ref_code.replace(`${tag}-`, ''));
      assert.deepEqual(got, ['B_dau_ngay', 'C_khuya'], `máy chủ đặt TimeZone=${tz} thì lọc lệch: ${got.join(', ')}`);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }
});
