// T5: issueSlipFIFO(client, slipId) — lõi FIFO tách từ confirmOutboundSlip, KHÔNG tự BEGIN/COMMIT.
// Mọi ca chạy trong BEGIN … ROLLBACK (không để lại dữ liệu).
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb } = require('./helpers/db');
const { uid } = require('./helpers/fixtures');
const { mkWarehouse } = require('./helpers/rolls');
const db = require('../src/core/db');
const { applyStock } = require('../src/core/lib/stock');
const { issueSlipFIFO, SlipIssueError } = require('../src/core/lib/slipIssue');

let loc;
before(async () => { await prepareTestDb(); loc = await mkWarehouse('NVL'); });
after(async () => { await db.pool.end(); });

const qtyOf = async (c, product, lot) => Number((await c.query(
  `SELECT quantity FROM inventory_stock WHERE product_id = $1 AND location_id = $2 AND lot_code = $3`, [product, loc, lot])).rows[0]?.quantity ?? 0);

/** Dựng SP + 2 lô (A cũ hơn B, mỗi lô 100) + phiếu Chờ xuất SL `need`, tất cả trong transaction c. */
async function world(c, need) {
  const s = uid();
  const product = (await c.query(`INSERT INTO products (product_code, product_name, product_type, unit)
    VALUES ($1, 'Hạt NVL test', 'Nguyên vật liệu', 'KG') RETURNING id`, [`NV${s}`])).rows[0].id;
  for (const [lot, age] of [[`B${s}`, '1 day'], [`A${s}`, '2 days']]) {
    await applyStock(c, { product_id: product, location_id: loc, delta: 100, unit: 'KG', specs: {}, lot_code: lot, trx_type: 'Nhập', ref_code: 'T5' });
    await c.query(`UPDATE inventory_stock SET created_at = now() - $3::interval WHERE product_id = $1 AND lot_code = $2`, [product, lot, age]);
  }
  const slip = (await c.query(`INSERT INTO outbound_slips (slip_code, purpose, location_id) VALUES ($1, 'Khác', $2) RETURNING id`,
    [`PX${s}`, loc])).rows[0].id;
  await c.query(`INSERT INTO outbound_slip_lines (slip_id, product_id, quantity, unit) VALUES ($1, $2, $3, 'KG')`, [slip, product, need]);
  return { s, product, slip, lotA: `A${s}`, lotB: `B${s}` };
}

test('Trừ FIFO: lô cũ hơn hết trước, lô sau trừ phần còn lại', async () => {
  const c = await db.pool.connect();
  try {
    await c.query('BEGIN');
    const w = await world(c, 150);
    const out = await issueSlipFIFO(c, w.slip);
    assert.equal(await qtyOf(c, w.product, w.lotA), 0);
    assert.equal(await qtyOf(c, w.product, w.lotB), 50);
    assert.deepEqual(out.allocations.map((a) => [a.lot_code, a.quantity]), [[w.lotA, 100], [w.lotB, 50]]);
  } finally { await c.query('ROLLBACK'); c.release(); }
});

test('Thiếu tồn → ném SlipIssueError 400 kèm danh sách khả dụng/cần/thiếu, không trừ gì', async () => {
  const c = await db.pool.connect();
  try {
    await c.query('BEGIN');
    const w = await world(c, 250);
    await assert.rejects(issueSlipFIFO(c, w.slip), (e) => {
      assert.ok(e instanceof SlipIssueError);
      assert.equal(e.status, 400);
      assert.match(e.message, /khả dụng 200 KG, cần 250 KG → thiếu 50 KG/);
      assert.equal(e.shortages.length, 1);
      assert.equal(e.shortages[0].buy, 50);
      return true;
    });
    assert.equal(await qtyOf(c, w.product, w.lotA), 100);
  } finally { await c.query('ROLLBACK'); c.release(); }
});

test('Không tự COMMIT: người gọi ROLLBACK thì tồn giữ nguyên', async () => {
  const c = await db.pool.connect();
  let w;
  try {
    // dữ liệu nền phải tồn tại ngoài transaction để kiểm sau ROLLBACK → dựng trong tx riêng đã COMMIT rồi xóa cuối test
    await c.query('BEGIN');
    w = await world(c, 30);
    await c.query('COMMIT');
    await c.query('BEGIN');
    await issueSlipFIFO(c, w.slip);
    await c.query('ROLLBACK');
    assert.equal(await qtyOf(c, w.product, w.lotA), 100);
  } finally {
    if (w) {
      await c.query(`DELETE FROM outbound_slip_lines WHERE slip_id = $1`, [w.slip]);
      await c.query(`DELETE FROM outbound_slips WHERE id = $1`, [w.slip]);
      await c.query(`DELETE FROM inventory_roll_moves WHERE product_id = $1`, [w.product]);
      await c.query(`DELETE FROM inventory_transactions WHERE product_id = $1`, [w.product]);
      await c.query(`DELETE FROM inventory_stock WHERE product_id = $1`, [w.product]);
      await c.query(`DELETE FROM products WHERE id = $1`, [w.product]);
    }
    c.release();
  }
});
