// P2-08 — ĐIỂM MỞ RỘNG ghi kho theo công đoạn + extension film-bag (Thổi/Cắt).
// Plan: docs/ai/plans/2026-12-08-p2-08-film-bag-extension.md
//
// Spec §4: "Mỗi hook: một chữ ký cố định, có test cho trường hợp KHÔNG CÓ extension (lõi chạy
// trung tính)". Các test hành vi kho Thổi/Cắt/hủy hoàn thành có sẵn (rolls.*, cut.shortage, nvl.*)
// là lưới chính và KHÔNG bị sửa; file này khóa phần mới: hook, trung tính, chốt an toàn.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { prepareTestDb, startServer } = require('./helpers/db');
const { setupRollWorld, mkOrder } = require('./helpers/rolls');
const db = require('../src/core/db');

let srv, w;
before(async () => { await prepareTestDb(); srv = await startServer(); w = await setupRollWorld(); });
after(async () => { await srv?.close(); await db.pool.end(); });

const hooks = () => require('../src/core/hooks');
const { _postTaskStock } = require('../src/modules/production/productionController');

/** Lấy thân một hàm cấp cao nhất trong file (từ dòng khai báo tới '}' ở đầu dòng / '};'). */
function thanHam(file, dongKhaiBao) {
  const src = fs.readFileSync(path.join(__dirname, '../src/modules/production', file), 'utf8');
  const i = src.indexOf(dongKhaiBao);
  assert.ok(i >= 0, `không thấy ${dongKhaiBao} trong ${file}`);
  const j = src.slice(i).search(/\n\}\;?\r?\n/);
  return src.slice(i, i + j);
}

// ── Hook ─────────────────────────────────────────────────────────────────────
test('Tên hook cố định: đăng ký tên lạ thì báo lỗi ngay (tránh gõ sai tên rồi hook không bao giờ chạy)', () => {
  assert.throws(() => hooks().register('production.stepCompletd', async () => 1), /không có hook/i);
});

test('film-bag đã đăng ký đủ 2 hook ghi kho / hoàn kho', () => {
  const h = hooks();
  assert.ok(h.isLoaded(), 'registry phải đã được nạp khi app chạy');
  assert.ok(h.handlersOf('production.stepCompleted').length >= 1, 'thiếu hook ghi kho');
  assert.ok(h.handlersOf('production.stepReopened').length >= 1, 'thiếu hook hoàn kho');
});

test('CHƯA nạp registry mà gọi hook → BÁO LỖI, không lặng lẽ bỏ qua việc ghi kho', async () => {
  const h = hooks();
  await h._withStateForTest({ loaded: false, handlers: {} }, async () => {
    await assert.rejects(() => h.call('production.stepCompleted', null, {}), /registry/i,
      'lặng lẽ trả undefined = không ghi kho mà không ai biết');
  });
});

// ── Trung tính khi KHÔNG có extension ───────────────────────────────────────
test('Không extension nào: hoàn thành dòng Thổi → KHÔNG ghi kho, trả 0 (đúng nhánh "công đoạn khác")', async () => {
  const po = await mkOrder(w);
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const task = (await client.query(
      `INSERT INTO production_tasks (production_order_id, task_code, stage, seq, quantity, status, actual_qty)
       VALUES ($1, $2, 'Thổi', 1, 50, 'Hoàn thành', 50) RETURNING *`, [po.id, `HK-${po.order_code}`])).rows[0];
    const truoc = Number((await client.query(`SELECT COUNT(*) FROM inventory_transactions WHERE ref_code = $1`, [po.order_code])).rows[0].count);
    const fullPo = (await client.query(`SELECT po.*, p.product_code FROM production_orders po JOIN products p ON p.id = po.product_id WHERE po.id = $1`, [po.id])).rows[0];

    const h = hooks();
    const posted = await h._withStateForTest({ loaded: true, handlers: {} }, () => _postTaskStock(client, fullPo, task));
    assert.equal(posted, 0, 'không extension thì không ghi kho');
    const sau = Number((await client.query(`SELECT COUNT(*) FROM inventory_transactions WHERE ref_code = $1`, [po.order_code])).rows[0].count);
    assert.equal(sau, truoc, 'không extension mà vẫn có giao dịch kho');

    // Đối chứng: CÓ film-bag thì cùng dòng đó ghi kho (chứng minh test trên không xanh vì lý do khác).
    const posted2 = await _postTaskStock(client, fullPo, task);
    assert.equal(Number(posted2), 50, 'có film-bag thì Thổi phải nhập 50 kg cuộn');
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});

test('Hook trả undefined cho công đoạn không phải của mình → lõi chạy trung tính', async () => {
  const h = hooks();
  const r = await h._withStateForTest({ loaded: true, handlers: { 'production.stepCompleted': [async () => undefined] } },
    () => h.call('production.stepCompleted', null, {}));
  assert.equal(r, undefined);
});

// ── Lõi không còn Thổi/Cắt trong luồng ghi kho (nghiệm thu lộ trình) ────────
test('postTaskStock (lõi) không còn chuỗi Thổi/Cắt', () => {
  const than = thanHam('stockPostingService.js', 'async function postTaskStock(');
  assert.doesNotMatch(than, /'(Thổi|Cắt)'/, 'lõi còn rẽ nhánh theo tên công đoạn của khách');
  assert.match(than, /production\.stepCompleted/, 'lõi phải gọi điểm mở rộng');
});

test('Khối hoàn kho của reopenTask (lõi) không còn rẽ nhánh Thổi/Cắt', () => {
  const than = thanHam('taskCompletionService.js', 'exports.reopenTask =');
  assert.doesNotMatch(than, /row\.stage === '(Thổi|Cắt)'/, 'hoàn kho còn rẽ nhánh theo công đoạn của khách trong lõi');
  assert.match(than, /production\.stepReopened/, 'lõi phải gọi điểm mở rộng hoàn kho');
});
