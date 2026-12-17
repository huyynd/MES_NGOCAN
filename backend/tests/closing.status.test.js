// S1-11 (docs/specs/01-execution-roadmap.md) — recomputeOrder phải TÔN TRỌNG close_reason.
// Vì sao quan trọng: lệnh đóng thủ công ở 60–90% SL mà bị lần tính kế tiếp kéo về "Đang sản xuất"
// thì cả tính năng đóng lệnh cuối tháng (R5) thành vô nghĩa — số báo cáo tháng sẽ tự đổi lại.
// Guard nằm ở productionController.js:375 và CHỈ chặn đúng câu UPDATE status; mọi đồng bộ khác
// (posted_qty, ngày dòng đơn, trạng thái đơn) vẫn phải chạy. Test gọi trực tiếp hàm đã export.
// CHỈ VIẾT TEST — không sửa code nghiệp vụ.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb } = require('./helpers/db');
const { uid, testCode } = require('./helpers/fixtures');
const { mkNvlOrder, mkTask, orderRow } = require('./helpers/nvl');
const db = require('../src/core/db');
const production = require('../src/modules/production/productionController');

// SL lệnh của mkNvlOrder = 1000; ngưỡng đủ = (100 − nvl_shortfall_percent)% = 980 (mặc định 2%).
const QTY = 1000, ENOUGH = 1000, NOT_ENOUGH = 600;

const recompute = (poId, opts) => production._recomputeOrder(db, poId, opts);
const setOrder = (id, fields) => {
  const keys = Object.keys(fields);
  return db.query(`UPDATE production_orders SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`,
    [id, ...keys.map((k) => fields[k])]);
};
/** Dòng công đoạn cuối đã hoàn thành với sản lượng `qty`. */
const doneTask = (po, qty) => mkTask(po, { stage: 'Thổi', quantity: qty, status: 'Hoàn thành' });

before(async () => { await prepareTestDb(); });
after(async () => { await db.pool.end(); });

test('Lệnh cũ đóng thủ công dưới mức đủ → KHÔNG bị kéo về "Đang sản xuất"', async () => {
  // Lệnh cũ (nvl_strict = false) để chỉ còn guard close_reason quyết định — nếu thiếu guard,
  // produced 600 < 1000 + đã có dòng chạy sẽ đưa lệnh về "Đang sản xuất".
  const po = await mkNvlOrder({ strict: false });
  await doneTask(po, NOT_ENOUGH);
  await setOrder(po.id, { status: 'Hoàn thành', close_reason: 'khach_khong_lay', closed_at: new Date() });

  const r = await recompute(po.id);
  assert.equal(r.status, null, 'recomputeOrder không được tính ra trạng thái mới cho lệnh đã đóng tay');
  assert.equal((await orderRow(po.id)).status, 'Hoàn thành');

  // Chạy lại nhiều lần vẫn vậy (lệnh bị tính lại mỗi khi ghi sản lượng / sửa dòng)
  await recompute(po.id);
  await recompute(po.id);
  assert.equal((await orderRow(po.id)).status, 'Hoàn thành', 'tính lại nhiều lần vẫn phải giữ Hoàn thành');
});

test('Lệnh mới đóng thủ công: guard close_reason thắng cả cờ reopen', async () => {
  // opts.reopen = true là đường duy nhất bỏ qua chốt "lệnh mới đã Hoàn thành thì không tự đổi".
  // Còn close_reason thì vẫn phải chặn — nếu không, "Hủy hoàn thành" sẽ chạy sai thứ tự.
  const po = await mkNvlOrder();
  await doneTask(po, NOT_ENOUGH);
  await setOrder(po.id, { status: 'Hoàn thành', close_reason: 'khac', closed_at: new Date() });

  assert.equal((await recompute(po.id, { reopen: true })).status, null);
  assert.equal((await orderRow(po.id)).status, 'Hoàn thành');
});

test('close_reason về NULL (sau Hủy hoàn thành) → đủ SL + hết NVL thì tự "Hoàn thành" lại', async () => {
  const po = await mkNvlOrder(); // không có NVL nào phải trả → canComplete ok
  await doneTask(po, ENOUGH);
  await setOrder(po.id, { status: 'Đang sản xuất', close_reason: null, closed_at: null });

  assert.equal((await recompute(po.id)).status, 'Hoàn thành');
  assert.equal((await orderRow(po.id)).status, 'Hoàn thành');
});

test('close_reason NULL + chưa đủ SL + đã có dòng chạy → "Đang sản xuất"', async () => {
  const po = await mkNvlOrder({ strict: false });
  await doneTask(po, NOT_ENOUGH);
  await setOrder(po.id, { status: 'Hoàn thành', close_reason: null });

  assert.equal((await recompute(po.id)).status, 'Đang sản xuất', 'không có close_reason thì phải tính lại bình thường');
  assert.equal((await orderRow(po.id)).status, 'Đang sản xuất');
});

test('Lệnh đã đóng tay VẪN đồng bộ posted_qty và inventory_posted', async () => {
  // Guard chỉ chặn câu UPDATE status. Nếu chặn rộng hơn, số tồn/kho của lệnh sẽ lệch sau khi đóng.
  const po = await mkNvlOrder({ strict: false });
  const t = await doneTask(po, NOT_ENOUGH);
  await db.query(`UPDATE production_tasks SET posted_qty = 555 WHERE id = $1`, [t.id]);
  await setOrder(po.id, { status: 'Hoàn thành', close_reason: 'khac', posted_qty: 0, inventory_posted: false });

  await recompute(po.id);
  const row = await orderRow(po.id);
  assert.equal(Number(row.posted_qty), 555, 'posted_qty phải đồng bộ dù lệnh đã đóng tay');
  assert.equal(row.inventory_posted, true);
  assert.equal(row.status, 'Hoàn thành', 'vẫn không được đổi trạng thái');
});

test('Trạng thái do người dùng đặt tay ("Đã hủy", "Chờ nguyên vật liệu") không bị đè', async () => {
  for (const manual of ['Đã hủy', 'Chờ nguyên vật liệu']) {
    const po = await mkNvlOrder({ strict: false });
    await doneTask(po, ENOUGH);
    await setOrder(po.id, { status: manual, close_reason: null });
    await recompute(po.id);
    assert.equal((await orderRow(po.id)).status, manual, `trạng thái "${manual}" bị đè`);
  }
});

test('Lệnh đã đóng tay VẪN ghi ngày thực tế lên dòng đơn hàng', async () => {
  const s = uid();
  const cust = (await db.query(`INSERT INTO customers (customer_code, name) VALUES ($1, $2) RETURNING id`,
    [testCode('KS'), `KH S1-11 ${s}`])).rows[0].id;
  const so = (await db.query(`INSERT INTO sales_orders (customer_id) VALUES ($1) RETURNING id`, [cust])).rows[0].id;
  const po = await mkNvlOrder({ strict: false });
  const item = (await db.query(
    `INSERT INTO sales_order_items (sales_order_id, product_id, quantity, unit) VALUES ($1, $2, $3, 'KG') RETURNING id`,
    [so, po.product, QTY])).rows[0].id;
  await doneTask(po, NOT_ENOUGH);
  await setOrder(po.id, {
    sales_order_id: so, sales_order_item_id: item,
    status: 'Hoàn thành', close_reason: 'du_dung_sai', closed_at: new Date(),
  });

  await recompute(po.id);
  const it = (await db.query(
    `SELECT actual_start_date, actual_end_date FROM sales_order_items WHERE id = $1`, [item])).rows[0];
  assert.ok(it.actual_start_date, 'thiếu ngày bắt đầu thực tế');
  assert.ok(it.actual_end_date, 'lệnh của dòng đều đã Hoàn thành → phải có ngày kết thúc thực tế');
  assert.equal((await orderRow(po.id)).status, 'Hoàn thành');
});
