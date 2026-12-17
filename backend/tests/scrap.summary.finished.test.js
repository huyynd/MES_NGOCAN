// Báo cáo sản lượng (2026-11-10): tỷ lệ phế = phế / (TP + phế). TP lấy từ công đoạn CUỐI đã hoàn thành
// (có Cắt → Cắt, chỉ Thổi → Thổi), không lấy finished_qty của phiếu phế (luôn 0 → tỷ lệ 100%).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const db = require('../src/core/db');

const DAY = '2030-01-15';
const W = 'TEST_SCRAP_SUMMARY_W';
let srv, user;
const ids = { products: [], orders: [], records: [] };

before(async () => {
  await prepareTestDb();
  srv = await startServer();
  user = await makeUser({ permissions: { production: { view: 'ALLOW' } } });

  const p = (await db.query(
    `INSERT INTO products (product_code, product_name, product_type, unit) VALUES ($1, 'SP test phế', 'Bán thành phẩm', 'KG') RETURNING id`,
    ['TST-SCRAP-' + Date.now()])).rows[0].id;
  ids.products.push(p);
  const order = async (code) => {
    const id = (await db.query(`INSERT INTO production_orders (order_code, product_id, quantity) VALUES ($1, $2, 1000) RETURNING id`,
      [code + Date.now(), p])).rows[0].id;
    ids.orders.push(id); return id;
  };
  const task = (po, code, stage, qty, status = 'Hoàn thành') => db.query(
    `INSERT INTO production_tasks (production_order_id, task_code, stage, quantity, actual_qty, status, assigned_worker, updated_at)
     VALUES ($1, $2, $3, $4, $4, $5, $6, $7::date + time '10:00')`, [po, code + Date.now(), stage, qty, status, W, DAY]);

  const po1 = await order('TST-PO1-');            // Thổi 300 + Cắt 280 → TP = 280 (công đoạn cuối)
  await task(po1, 'T1-', 'Thổi', 300);
  await task(po1, 'T2-', 'Cắt', 280);
  const po2 = await order('TST-PO2-');            // chỉ Thổi 100 → TP = 100
  await task(po2, 'T3-', 'Thổi', 100);
  await task(po2, 'T4-', 'Thổi', 999, 'Đang sản xuất'); // chưa hoàn thành → không tính

  const r = (await db.query(`INSERT INTO daily_scrap_records (worker_name, record_date) VALUES ($1, $2) RETURNING id`, [W, DAY])).rows[0].id;
  ids.records.push(r);
  await db.query(`INSERT INTO daily_scrap_items (record_id, product_id, finished_qty, scrap_qty) VALUES ($1, $2, 0, 20)`, [r, p]);
});

after(async () => {
  await db.query(`DELETE FROM daily_scrap_items WHERE record_id = ANY($1)`, [ids.records]);
  await db.query(`DELETE FROM daily_scrap_records WHERE id = ANY($1)`, [ids.records]);
  await db.query(`DELETE FROM production_tasks WHERE production_order_id = ANY($1)`, [ids.orders]);
  await db.query(`DELETE FROM production_orders WHERE id = ANY($1)`, [ids.orders]);
  await db.query(`DELETE FROM products WHERE id = ANY($1)`, [ids.products]);
  await srv?.close(); await db.pool.end();
});

test('Tổng hợp phế: thành phẩm = Σ công đoạn cuối đã hoàn thành trong ngày', async () => {
  const r = await api(srv.base, user.token, 'GET', `/api/scrap/summary?from=${DAY}&to=${DAY}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const d = r.body.data;
  assert.equal(d.total_scrap, 20);
  assert.equal(d.total_finished, 380);
  assert.deepEqual(d.by_day, [{ date: DAY, scrap_qty: 20, finished_qty: 380 }]);
});

// Báo cáo giám đốc (2026-11-10): tỷ lệ phế phải dùng CÙNG nguồn với /scrap/summary — trước đây lấy
// finished_qty của phiếu phế (luôn 0) → scrap_rate luôn null ("—").
test('Báo cáo giám đốc: tỷ lệ phế khớp tổng hợp phế cùng kỳ, không còn null', async () => {
  const { vnToday } = require('../src/core/lib/dates');
  const today = vnToday();
  const p = ids.products[0];
  const po = (await db.query(`INSERT INTO production_orders (order_code, product_id, quantity) VALUES ($1, $2, 500) RETURNING id`,
    ['TST-PO3-' + Date.now(), p])).rows[0].id;
  ids.orders.push(po);
  await db.query(`INSERT INTO production_tasks (production_order_id, task_code, stage, quantity, actual_qty, status, assigned_worker)
                  VALUES ($1, $2, 'Thổi', 200, 200, 'Hoàn thành', $3)`, [po, 'T5-' + Date.now(), W]);
  const r = (await db.query(`INSERT INTO daily_scrap_records (worker_name, record_date) VALUES ($1, $2) RETURNING id`, [W, today])).rows[0].id;
  ids.records.push(r);
  await db.query(`INSERT INTO daily_scrap_items (record_id, product_id, finished_qty, scrap_qty) VALUES ($1, $2, 0, 10)`, [r, p]);

  const admin = await makeUser({ isAdmin: true });
  const rep = await api(srv.base, admin.token, 'GET', '/api/reports/director?period=month');
  assert.equal(rep.status, 200, JSON.stringify(rep.body));
  const out = rep.body.production.output;
  const sum = (await api(srv.base, user.token, 'GET', `/api/scrap/summary?from=${rep.body.from}&to=${rep.body.to}`)).body.data;
  assert.ok(sum.total_finished >= 200);
  assert.notEqual(out.scrap_rate, null);
  const expect = Math.round(sum.total_scrap / (sum.total_finished + sum.total_scrap) * 1000) / 10;
  assert.equal(out.scrap_rate, expect);
});

// Phương án A (2026-11-10): "SL thành phẩm" = làm ra TRONG KỲ (công đoạn cuối hoàn thành trong kỳ),
// kể cả lệnh tạo trước kỳ. Tiến độ (kế hoạch / còn lại / % đạt) vẫn theo lệnh tạo trong kỳ.
test('Phương án A: lệnh tạo trước kỳ nhưng làm trong kỳ được tính vào thành phẩm trong kỳ', async () => {
  const { vnToday } = require('../src/core/lib/dates');
  const today = vnToday();
  const p = ids.products[0];
  const old = (await db.query(`INSERT INTO production_orders (order_code, product_id, quantity, created_at)
                               VALUES ($1, $2, 900, '2025-01-01') RETURNING id`, ['TST-OLD-' + Date.now(), p])).rows[0].id;
  ids.orders.push(old);
  await db.query(`INSERT INTO production_tasks (production_order_id, task_code, stage, quantity, actual_qty, status, assigned_worker)
                  VALUES ($1, $2, 'Thổi', 150, 150, 'Hoàn thành', $3)`, [old, 'T6-' + Date.now(), W]);

  const admin = await makeUser({ isAdmin: true });
  const rep = (await api(srv.base, admin.token, 'GET', '/api/reports/director?period=month')).body;
  const sum = (await api(srv.base, user.token, 'GET', `/api/scrap/summary?from=${rep.from}&to=${rep.to}`)).body.data;
  // Chốt 2026-11-13: lệnh cũ còn mở → có trong danh sách kỳ với nguồn "chuyển kỳ", kế hoạch = phần còn lại đầu kỳ
  const o = rep.production.order_list.find((x) => x.id === old);
  assert.equal(o.origin, 'carry');
  assert.equal(o.actual, 150);
  // Báo cáo sản lượng lọc theo SP/đội/trạng thái được nhờ by_order
  const row = sum.by_order.find((x) => x.order_id === old);
  assert.equal(row.finished_qty, 150);
  assert.ok('product_code' in row && 'status' in row && 'team' in row);
});

// Quy tắc công đoạn cuối (chốt 2026-11-10): sản phẩm Thành phẩm (bao bì) → luôn Cắt, kể cả khi chưa có dòng Cắt
// → mới thổi xong thì thành phẩm = 0. Bán thành phẩm: có Cắt → Cắt, không → Thổi.
test('Lệnh bao bì (Thành phẩm) mới Thổi, chưa Cắt → thành phẩm = 0', async () => {
  const D = '2030-02-20';
  const tp = (await db.query(`INSERT INTO products (product_code, product_name, product_type, product_types)
                              VALUES ($1, 'Bao bì test', 'Thành phẩm', '["Thành phẩm"]') RETURNING id`, ['TST-TP-' + Date.now()])).rows[0].id;
  ids.products.push(tp);
  const po = (await db.query(`INSERT INTO production_orders (order_code, product_id, quantity) VALUES ($1, $2, 400) RETURNING id`,
    ['TST-TP-PO-' + Date.now(), tp])).rows[0].id;
  ids.orders.push(po);
  await db.query(`INSERT INTO production_tasks (production_order_id, task_code, stage, quantity, actual_qty, status, assigned_worker, updated_at)
                  VALUES ($1, $2, 'Thổi', 300, 300, 'Hoàn thành', $3, $4::date + time '09:00')`, [po, 'T7-' + Date.now(), W, D]);
  const sum = (await api(srv.base, user.token, 'GET', `/api/scrap/summary?from=${D}&to=${D}`)).body.data;
  assert.equal(sum.total_finished, 0);
});

// Chốt 2026-11-13 (thay chốt 2026-11-10): lệnh ĐÃ HỦY → GIỮ phần đã sản xuất; phế vẫn tính bình thường.
test('Lệnh đã hủy: vẫn tính phần đã làm, phế vẫn tính', async () => {
  const D = '2030-03-10';
  const p = ids.products[0];
  const po = (await db.query(`INSERT INTO production_orders (order_code, product_id, quantity, status) VALUES ($1, $2, 500, 'Đã hủy') RETURNING id`,
    ['TST-HUY-' + Date.now(), p])).rows[0].id;
  ids.orders.push(po);
  await db.query(`INSERT INTO production_tasks (production_order_id, task_code, stage, quantity, actual_qty, status, assigned_worker, updated_at)
                  VALUES ($1, $2, 'Thổi', 250, 250, 'Hoàn thành', $3, $4::date + time '09:00')`, [po, 'T8-' + Date.now(), W, D]);
  const r = (await db.query(`INSERT INTO daily_scrap_records (worker_name, record_date) VALUES ($1, $2) RETURNING id`, [W, D])).rows[0].id;
  ids.records.push(r);
  await db.query(`INSERT INTO daily_scrap_items (record_id, product_id, finished_qty, scrap_qty) VALUES ($1, $2, 0, 7)`, [r, p]);
  const sum = (await api(srv.base, user.token, 'GET', `/api/scrap/summary?from=${D}&to=${D}`)).body.data;
  assert.equal(sum.total_finished, 250);
  assert.equal(sum.total_scrap, 7);
  assert.equal(sum.by_order.length, 1);
});

// Chốt 2026-11-13: tỷ lệ phế CHỈ tính theo KG — thành phẩm của lệnh đơn vị khác không vào mẫu số.
test('Thành phẩm cho tỷ lệ phế chỉ cộng lệnh KG', async () => {
  const D = '2030-04-12';
  const p = ids.products[0];
  const mk = async (unit, qty) => {
    const po = (await db.query(`INSERT INTO production_orders (order_code, product_id, quantity, unit) VALUES ($1, $2, 500, $3) RETURNING id`,
      ['TST-U-' + Date.now() + unit, p, unit])).rows[0].id;
    ids.orders.push(po);
    await db.query(`INSERT INTO production_tasks (production_order_id, task_code, stage, quantity, actual_qty, status, assigned_worker, updated_at)
                    VALUES ($1, $2, 'Thổi', $3, $3, 'Hoàn thành', $4, $5::date + time '09:00')`, [po, 'TU-' + Date.now() + unit, qty, W, D]);
  };
  await mk('KG', 120);
  await mk('CÁI', 900);
  const sum = (await api(srv.base, user.token, 'GET', `/api/scrap/summary?from=${D}&to=${D}`)).body.data;
  assert.equal(sum.total_finished, 120);
  assert.equal(sum.by_order.length, 1);
});
