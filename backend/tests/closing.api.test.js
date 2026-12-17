// S1-10 (docs/specs/01-execution-roadmap.md) — khóa luồng CHỐT & ĐÓNG LỆNH CUỐI THÁNG.
// Phủ: 403 cho cả 10 API khi thiếu quyền close_period · khoảng ngày mở chốt · 3 lý do đóng ·
// chặn dòng đang chạy · hao hụt NVL vượt ngưỡng cần approve_material_loss · Hủy hoàn thành.
// CHỈ VIẾT TEST — không sửa code nghiệp vụ.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api, uid, testCode } = require('./helpers/fixtures');
const { setupRollWorld } = require('./helpers/rolls');
const { nvlLoc, mkMaterial, mkNvlOrder, mkTask, orderRow } = require('./helpers/nvl');
const db = require('../src/core/db');
const { vnToday } = require('../src/core/lib/dates');

let srv, closer, approver, noPerm, admin, w, loc;

/** Ngày mở chốt: 1 = luôn trong khoảng; dùng số khác để thử ngoài khoảng. */
const setOpenDay = (d) => db.query(
  `INSERT INTO app_settings (key, value) VALUES ('month_close_open_day', to_jsonb($1::int))
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [d]);
const setLossThreshold = (p) => db.query(
  `INSERT INTO app_settings (key, value) VALUES ('nvl_close_loss_percent', to_jsonb($1::numeric))
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [p]);

before(async () => {
  await prepareTestDb();
  srv = await startServer();
  w = await setupRollWorld();
  loc = await nvlLoc();
  // Quyền chốt lệnh, KHÔNG có quyền duyệt hao hụt
  closer = await makeUser({ permissions: { production: { view: 'ALLOW', edit: 'ALLOW', request: 'ALLOW', close_period: 'ALLOW' } } });
  // Quyền chốt lệnh + duyệt hao hụt
  approver = await makeUser({ permissions: { production: { view: 'ALLOW', edit: 'ALLOW', request: 'ALLOW', close_period: 'ALLOW', approve_material_loss: 'ALLOW' } } });
  // Có quyền sản xuất nhưng KHÔNG có close_period
  noPerm = await makeUser({ permissions: { production: { view: 'ALLOW', edit: 'ALLOW' } } });
  admin = await makeUser({ isAdmin: true });
  await setOpenDay(1);       // mặc định: trong khoảng ngày chốt
  await setLossThreshold(5); // ngưỡng hao hụt mặc định
});
after(async () => { await srv?.close(); await db.pool.end(); });

const call = (who, method, path, body) => api(srv.base, who.token, method, path, body);
const close = (who, po, body) => call(who, 'POST', `/api/production-orders/${po.id}/close`, body);
const reopen = (who, po) => call(who, 'POST', `/api/production-orders/${po.id}/reopen`);
const order = (extra = {}) => mkNvlOrder({ world: w, ...extra });

/** Đơn hàng rỗng (sales_orders.customer_id NOT NULL nên phải có khách). */
async function mkSalesOrder(extra = '') {
  const s = uid();
  const cust = (await db.query(`INSERT INTO customers (customer_code, name) VALUES ($1, $2) RETURNING id`,
    [testCode('KC'), `KH chốt ${s}`])).rows[0].id;
  return (await db.query(
    `INSERT INTO sales_orders (customer_id${extra ? ', close_reason, closed_at' : ''})
     VALUES ($1${extra ? ", 'khac', now()" : ''}) RETURNING id, order_code`, [cust])).rows[0];
}

/** Lệnh đã xuất NVL (đang sản xuất, có NVL để trả khi đóng). */
async function issuedOrder(qty = 100) {
  const m = await mkMaterial(loc, qty * 5);
  const po = await order({ materials: [{ id: m, qty }] });
  assert.equal((await call(closer, 'POST', `/api/production-orders/${po.id}/request-materials`, {})).status, 200);
  return { po, material: m };
}

// ───────────────────── Quyền: 403 khi thiếu close_period ─────────────────────

test('403: cả 10 API chốt lệnh đều chặn tài khoản không có quyền close_period', async () => {
  const po = await order();
  const so = (await mkSalesOrder()).id;
  const month = vnToday().slice(0, 7) + '-01';
  const calls = [
    ['GET', '/api/production/closing/window'],
    ['GET', '/api/production/closing/orders'],
    ['POST', '/api/production/closing/reviews', { production_order_id: po.id, decision: 'dong' }],
    ['GET', '/api/production/closing/periods'],
    ['GET', `/api/production/closing/periods/${month}`],
    ['GET', `/api/production-orders/${po.id}/close-preview`],
    ['POST', `/api/production-orders/${po.id}/close`, { close_reason: 'khac' }],
    ['POST', `/api/production-orders/${po.id}/reopen`],
    ['POST', `/api/sales-orders/${so}/close`, { close_reason: 'khac' }],
    ['POST', `/api/sales-orders/${so}/reopen`],
  ];
  for (const [method, path, body] of calls) {
    const r = await call(noPerm, method, path, body);
    assert.equal(r.status, 403, `${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
  }
  // Không có quyền thì không được đổi gì
  assert.equal((await orderRow(po.id)).close_reason, null);
});

test('Có quyền close_period → vào được danh sách chốt và khoảng ngày', async () => {
  const win = await call(closer, 'GET', '/api/production/closing/window');
  assert.equal(win.status, 200, JSON.stringify(win.body));
  assert.equal(win.body.window.open, true);
  assert.equal((await call(closer, 'GET', '/api/production/closing/orders')).status, 200);
  assert.equal((await call(closer, 'GET', '/api/production/closing/periods')).status, 200);
});

// ───────────────────── Khoảng ngày mở chốt ─────────────────────

test('Ngoài khoảng ngày → Đóng lệnh bị chặn 400 CLOSE_WINDOW, nhưng Hủy hoàn thành KHÔNG bị chặn', async () => {
  const today = vnToday();
  const [y, m, d] = today.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d >= daysInMonth) {
    // Hôm nay là ngày cuối tháng → cấu hình nào cũng mở; logic kẹp ngày đã có test thuần riêng.
    return;
  }
  // Lệnh đã đóng sẵn (đóng trong khoảng ngày) để thử Hủy hoàn thành ở bước sau
  const po = await order();
  assert.equal((await close(closer, po, { close_reason: 'khac' })).status, 200);

  await setOpenDay(d + 1); // mai mới mở → hôm nay ngoài khoảng
  try {
    const po2 = await order();
    const r = await close(closer, po2, { close_reason: 'khac' });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.code, 'CLOSE_WINDOW');
    assert.equal((await orderRow(po2.id)).close_reason, null);
    // Danh sách chốt cũng chặn
    assert.equal((await call(closer, 'GET', '/api/production/closing/orders')).status, 400);
    // Quyết định 9: "Hủy hoàn thành" KHÔNG chịu khoảng ngày
    const rp = await reopen(closer, po);
    assert.equal(rp.status, 200, JSON.stringify(rp.body));
    assert.equal((await orderRow(po.id)).close_reason, null);
    // Xem lịch sử đợt chốt cũng không chịu khoảng ngày
    assert.equal((await call(closer, 'GET', '/api/production/closing/periods')).status, 200);
  } finally {
    await setOpenDay(1);
  }
});

// ───────────────────── Đóng lệnh ─────────────────────

for (const reason of ['du_dung_sai', 'khach_khong_lay', 'khac']) {
  test(`Đóng lệnh với lý do "${reason}" → Hoàn thành + ghi đủ 5 cột cờ đóng`, async () => {
    const po = await order();
    const r = await close(closer, po, { close_reason: reason, close_note: 'ghi chú ' + reason });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const row = await orderRow(po.id);
    assert.equal(row.status, 'Hoàn thành');
    assert.equal(row.close_reason, reason);
    assert.equal(row.close_note, 'ghi chú ' + reason);
    assert.ok(row.closed_by, 'thiếu closed_by');
    assert.ok(row.closed_at, 'thiếu closed_at');
    assert.ok(row.closed_by_name, 'thiếu closed_by_name — phải biết AI đã đóng lệnh');
    // Tự ghi kết quả duyệt "dong" vào đợt tháng hiện tại (R3)
    const rev = (await db.query(
      `SELECT decision FROM production_closing_reviews WHERE production_order_id = $1`, [po.id])).rows;
    assert.deepEqual(rev, [{ decision: 'dong' }]);
  });
}

test('Lý do đóng không hợp lệ → 400, không đổi gì', async () => {
  const po = await order();
  for (const body of [{}, { close_reason: '' }, { close_reason: 'ly_do_la' }]) {
    const r = await close(closer, po, body);
    assert.equal(r.status, 400, JSON.stringify(r.body));
  }
  assert.equal((await orderRow(po.id)).close_reason, null);
});

test('Lệnh đã "Hoàn thành" / "Đã hủy" → 400 "không cần đóng"', async () => {
  for (const status of ['Hoàn thành', 'Đã hủy']) {
    const po = await order({ status });
    const r = await close(closer, po, { close_reason: 'khac' });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.match(r.body.message, /không cần đóng/);
  }
});

test('Còn dòng phân công đang chạy → 400 RUNNING_TASKS, không đóng', async () => {
  const po = await order();
  await mkTask(po, { machine_id: w.machine, status: 'Đang sản xuất' });
  const r = await close(closer, po, { close_reason: 'khac' });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.equal(r.body.code, 'RUNNING_TASKS');
  assert.equal((await orderRow(po.id)).close_reason, null);
});

test('close-preview chỉ đọc: gọi xong lệnh vẫn chưa đóng', async () => {
  const { po } = await issuedOrder();
  const r = await call(closer, 'GET', `/api/production-orders/${po.id}/close-preview`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await orderRow(po.id)).close_reason, null);
});

// ───────────────────── Hao hụt NVL vượt ngưỡng ─────────────────────

test('Hao hụt vượt ngưỡng: thiếu quyền duyệt → 403, lệnh KHÔNG đóng; có quyền → đóng được', async () => {
  const a = await issuedOrder();
  // Không trả gì trong khi còn NVL đã xuất → hao hụt 100% > ngưỡng 5%
  const r = await close(closer, a.po, { close_reason: 'khac', loss_reason: 'hụt do tràn máy', return_items: [] });
  assert.equal(r.status, 403, JSON.stringify(r.body));
  assert.match(r.body.message, /duyệt hao hụt/i);
  assert.equal((await orderRow(a.po.id)).close_reason, null, 'bị 403 mà vẫn đóng lệnh');
  assert.equal((await db.query(
    `SELECT COUNT(*)::int n FROM production_material_losses WHERE production_order_id = $1`, [a.po.id])).rows[0].n, 0,
    'bị 403 mà vẫn ghi hao hụt');

  const b = await issuedOrder();
  const r2 = await close(approver, b.po, { close_reason: 'khac', loss_reason: 'hụt do tràn máy', return_items: [] });
  assert.equal(r2.status, 200, JSON.stringify(r2.body));
  const loss = (await db.query(
    `SELECT requires_approval, reason, approved_by, approved_by_name, created_by_name
       FROM production_material_losses WHERE production_order_id = $1`,
    [b.po.id])).rows;
  assert.equal(loss.length, 1, JSON.stringify(loss));
  assert.equal(loss[0].requires_approval, true);
  assert.equal(loss[0].reason, 'hụt do tràn máy');
  assert.ok(loss[0].approved_by, 'hao hụt vượt ngưỡng phải ghi người duyệt');
  assert.ok(loss[0].approved_by_name, 'thiếu TÊN người duyệt hao hụt');
  assert.ok(loss[0].created_by_name, 'thiếu TÊN người lập');
});

test('Có hao hụt dương mà thiếu lý do → 400, không đóng', async () => {
  const { po } = await issuedOrder();
  const r = await close(approver, po, { close_reason: 'khac', return_items: [] });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.message, /lý do hao hụt/i);
  assert.equal((await orderRow(po.id)).close_reason, null);
});

test('Trả đủ số đề xuất → không ghi hao hụt, có phiếu trả NVL', async () => {
  const { po } = await issuedOrder();
  const pre = await call(closer, 'GET', `/api/production-orders/${po.id}/close-preview`);
  assert.equal(pre.status, 200, JSON.stringify(pre.body));
  const items = (pre.body.suggested_items || [])
    .filter((x) => x.suggested_qty > 0)
    .map((x) => ({ trx_id: x.trx_id, quantity: x.suggested_qty }));
  assert.ok(items.length, `close-preview không trả dòng trả NVL: ${JSON.stringify(pre.body).slice(0, 400)}`);
  const r = await close(closer, po, { close_reason: 'du_dung_sai', return_items: items });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.losses, 0, JSON.stringify(r.body));
  assert.ok(r.body.return_code, 'phải lập phiếu trả NVL');
});

// ───────────────────── Hủy hoàn thành ─────────────────────

test('Hủy hoàn thành: lệnh không phải đóng thủ công → 400', async () => {
  const po = await order({ status: 'Hoàn thành' });
  const r = await reopen(closer, po);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.message, /không phải lệnh đóng thủ công/);
});

test('Hủy hoàn thành lệnh đã đóng → xóa cờ đóng và kết quả duyệt tháng này', async () => {
  const po = await order();
  assert.equal((await close(closer, po, { close_reason: 'khac' })).status, 200);
  assert.equal((await db.query(
    `SELECT COUNT(*)::int n FROM production_closing_reviews WHERE production_order_id = $1`, [po.id])).rows[0].n, 1);

  const r = await reopen(closer, po);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const row = await orderRow(po.id);
  assert.equal(row.close_reason, null);
  assert.equal(row.closed_at, null);
  assert.equal(row.closed_by_name, null);
  // D1/quyết định đã ghi: kết quả duyệt tháng hiện tại bị XÓA (không giữ lịch sử trong tháng)
  assert.equal(r.body.review_removed, 1);
  assert.equal((await db.query(
    `SELECT COUNT(*)::int n FROM production_closing_reviews WHERE production_order_id = $1`, [po.id])).rows[0].n, 0);
});

test('Đơn hàng đã đóng → chặn Hủy hoàn thành lệnh của đơn đó', async () => {
  const so = await mkSalesOrder('closed');
  const po = await order();
  await db.query(`UPDATE production_orders SET sales_order_id = $2, close_reason = 'khac', closed_at = now(), status = 'Hoàn thành' WHERE id = $1`,
    [po.id, so.id]);
  const r = await reopen(closer, po);
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.message, /đã đóng/);
  assert.equal((await orderRow(po.id)).close_reason, 'khac', 'bị chặn mà vẫn mở lệnh');
});

// ───────────────────── Lưu kết quả duyệt ─────────────────────

test('saveReview: chỉ nhận decision "dong"; lệnh ngoài phạm vi chốt → 400', async () => {
  const po = await order();
  const bad = await call(closer, 'POST', '/api/production/closing/reviews', { production_order_id: po.id, decision: 'lam_tiep' });
  assert.equal(bad.status, 400, JSON.stringify(bad.body));

  const ok = await call(closer, 'POST', '/api/production/closing/reviews', { production_order_id: po.id, decision: 'dong', reason: 'xong' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.review.decision, 'dong');
  assert.equal(ok.body.review.reason, 'xong');

  const done = await order({ status: 'Hoàn thành' });
  const r = await call(closer, 'POST', '/api/production/closing/reviews', { production_order_id: done.id, decision: 'dong' });
  assert.equal(r.status, 400, JSON.stringify(r.body));
  assert.match(r.body.message, /không còn trong danh sách chốt/);
});

test('Admin đi qua được cổng quyền close_period', async () => {
  const po = await order();
  assert.equal((await call(admin, 'GET', '/api/production/closing/window')).status, 200);
  assert.equal((await close(admin, po, { close_reason: 'khac' })).status, 200);
});

// ───────────── Tên người thao tác (ai đóng lệnh, ai duyệt) ─────────────

// Trước đây 5 chỗ đọc `req.user.name` — trường KHÔNG tồn tại trên user của requireAuth, nên
// closed_by_name / decided_by_name / created_by_name luôn NULL kể cả trên PRD. Nay dùng chung
// `userName()` ở `core/requestContext.js`. Test này khóa lại để không tái phát.
test('Đóng lệnh ghi đủ TÊN người thao tác ở cả 3 bảng', async () => {
  const po = await order();
  assert.equal((await close(closer, po, { close_reason: 'khac' })).status, 200);
  assert.ok((await orderRow(po.id)).closed_by_name, 'production_orders.closed_by_name');
  const r = (await db.query(`
    SELECT r.decided_by_name, p.created_by_name
      FROM production_closing_reviews r JOIN production_closing_periods p ON p.id = r.period_id
     WHERE r.production_order_id = $1`, [po.id])).rows[0];
  assert.ok(r.decided_by_name, 'production_closing_reviews.decided_by_name');
  assert.ok(r.created_by_name, 'production_closing_periods.created_by_name');
});
