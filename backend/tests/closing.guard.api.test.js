// Chặn trả NVL sau khi lệnh đã ĐÓNG — chủ dự án chốt 2026-12-08 (phương án A).
// Plan: docs/ai/plans/2026-12-08-chan-tra-nvl-sau-khi-dong-lenh.md · Quyết định: D14.
//
// LỖI ĐANG CHẠY (phát hiện qua test chập chờn closing.race.test.js:161):
//   createMaterialReturn chỉ chặn status === 'Đã hủy', KHÔNG kiểm cờ đã đóng (close_reason). Nên:
//     Đóng lệnh trước: khai hao hụt 100, không trả gì → NVL vẫn "còn trả được 100"
//     Rồi ai trả 100  → kho +100, mà hao hụt 100 vẫn nằm đó → SỔ THỪA 100
//   Con số hao hụt KHÔNG sai (lúc ghi thật sự chưa ai trả gì); cái sai là CHO TRẢ SAU KHI CHỐT SỔ.
//
// CHẶN MỘT CHIỀU (chủ dự án chốt): đóng-rồi-trả thì chặn; trả-rồi-đóng VẪN PHẢI CHO QUA, vì bên
// đóng khi đó thấy không còn gì để trả nên hao hụt 0 và sổ vẫn đúng. Test dưới khóa cả hai chiều
// để không ai "siết cho nhất quán" rồi chặn oan chiều đúng.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const { setupRollWorld } = require('./helpers/rolls');
const { nvlLoc, mkMaterial, mkNvlOrder, stockOf, orderRow } = require('./helpers/nvl');
const db = require('../src/core/db');

let srv, user, w, loc;

before(async () => {
  await prepareTestDb();
  srv = await startServer();
  w = await setupRollWorld();
  loc = await nvlLoc();
  user = await makeUser({
    permissions: {
      production: {
        view: 'ALLOW', edit: 'ALLOW', request: 'ALLOW',
        close_period: 'ALLOW', approve_material_loss: 'ALLOW',
      },
    },
  });
  await db.query(`INSERT INTO app_settings (key, value) VALUES ('month_close_open_day', to_jsonb(1::int))
                  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
  await db.query(`INSERT INTO app_settings (key, value) VALUES ('nvl_close_loss_percent', to_jsonb(5::numeric))
                  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
});
after(async () => { await srv?.close(); await db.pool.end(); });

const call = (method, path, body) => api(srv.base, user.token, method, path, body);
const giveBack = (po, items) => call('POST', `/api/production-orders/${po.id}/material-returns`, { items });
const closePo = (po, body) => call('POST', `/api/production-orders/${po.id}/close`, body);
const reopenPo = (po) => call('POST', `/api/production-orders/${po.id}/reopen`);
/** Trả NVL thành công = 201 (tạo phiếu mới). Dùng hàm chung để không nhớ sai mã ở từng chỗ. */
const laTraDuoc = (r, ghiChu) => assert.ok(r.status === 201 || r.status === 200,
  `${ghiChu}: mong 201/200, nhận ${r.status} ${JSON.stringify(r.body).slice(0, 250)}`);

/** Lệnh đã xuất NVL, còn phần trả được. */
async function issuedOrder({ issued = 100, stock = 500 } = {}) {
  const material = await mkMaterial(loc, stock);
  const po = await mkNvlOrder({ world: w, materials: [{ id: material, qty: issued }] });
  assert.equal((await call('POST', `/api/production-orders/${po.id}/request-materials`, {})).status, 200);
  const pre = await call('GET', `/api/production-orders/${po.id}/close-preview`);
  assert.equal(pre.status, 200, JSON.stringify(pre.body).slice(0, 300));
  const src = (pre.body.suggested_items || []).filter((x) => Number(x.suggested_qty) > 0);
  assert.equal(src.length, 1, 'dựng dữ liệu: phải có đúng 1 dòng trả được');
  return { po, material, stock, issued, trxId: src[0].trx_id, suggested: Number(src[0].suggested_qty) };
}

/** Số phiếu trả NVL của lệnh (kể cả phiếu do đóng lệnh sinh ra). */
const soPhieuTra = async (poId) => Number((await db.query(
  `SELECT COUNT(*)::int AS n FROM material_returns
    WHERE production_order_id = $1 OR closing_production_order_id = $1`, [poId])).rows[0].n);

const haoHutCuaLenh = async (poId) => Number((await db.query(
  `SELECT COALESCE(SUM(loss_qty), 0) AS q FROM production_material_losses WHERE production_order_id = $1`,
  [poId])).rows[0].q);

// ── 1. Lệnh đã đóng → trả NVL bị chặn, KHÔNG để lại vết ─────────────────────
test('Lệnh đã ĐÓNG (khai hao hụt, không trả) → trả NVL bị chặn 400, kho không đổi', async () => {
  const o = await issuedOrder();
  // Đóng mà KHÔNG trả gì → khai hao hụt. Đây đúng là tình huống còn hở.
  const c = await closePo(o.po, {
    close_reason: 'khac', loss_reason: 'hao hụt do tràn máy',
    return_items: [{ trx_id: o.trxId, quantity: 0 }],
  });
  assert.equal(c.status, 200, JSON.stringify(c.body).slice(0, 300));
  assert.ok((await orderRow(o.po.id)).close_reason, 'tiền đề: lệnh phải ở trạng thái đã đóng');
  assert.equal(await haoHutCuaLenh(o.po.id), o.suggested, 'tiền đề: phải đã ghi hao hụt');

  const khoTruoc = await stockOf(o.material, loc);
  const phieuTruoc = await soPhieuTra(o.po.id);

  const r = await giveBack(o.po, [{ trx_id: o.trxId, quantity: o.suggested }]);
  assert.equal(r.status, 400, `lệnh đã chốt sổ mà vẫn trả được NVL → sổ thừa ${o.suggested}. Thực tế: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);

  // Không để lại vết rác
  assert.equal(await stockOf(o.material, loc), khoTruoc, 'bị chặn mà kho vẫn thay đổi');
  assert.equal(await soPhieuTra(o.po.id), phieuTruoc, 'bị chặn mà vẫn tạo phiếu trả');
  assert.equal(await haoHutCuaLenh(o.po.id), o.suggested, 'bị chặn thì hao hụt phải giữ nguyên');
});

test('Câu chặn phải CHỈ ĐƯỜNG cho người dùng: nhắc "Hủy hoàn thành"', async () => {
  const o = await issuedOrder();
  assert.equal((await closePo(o.po, {
    close_reason: 'khac', loss_reason: 'hao hụt do tràn máy',
    return_items: [{ trx_id: o.trxId, quantity: 0 }],
  })).status, 200);

  const r = await giveBack(o.po, [{ trx_id: o.trxId, quantity: o.suggested }]);
  assert.equal(r.status, 400);
  const msg = String(r.body?.message || '');
  assert.match(msg, /Hủy hoàn thành/i,
    `câu chặn phải nói cách làm tiếp, đang là: "${msg}"`);
  assert.match(msg, new RegExp(o.po.order_code),
    'câu chặn phải nêu mã lệnh để người dùng biết lệnh nào');
});

// ── 2. CHIỀU ĐÚNG không được chặn oan ───────────────────────────────────────
test('Lệnh CHƯA đóng → trả NVL vẫn 200 (không chặn oan)', async () => {
  const o = await issuedOrder();
  const r = await giveBack(o.po, [{ trx_id: o.trxId, quantity: o.suggested }]);
  laTraDuoc(r, 'chiều đúng bị chặn oan');
  assert.equal(await stockOf(o.material, loc), o.stock - o.issued + o.suggested, 'NVL phải về kho');
});

test('Trả NVL TRƯỚC rồi đóng sau → vẫn được, và hao hụt = 0', async () => {
  const o = await issuedOrder();
  laTraDuoc(await giveBack(o.po, [{ trx_id: o.trxId, quantity: o.suggested }]), 'trả trước khi đóng');
  // Đã trả hết → bên đóng không còn gì để trả, không có hao hụt nên KHÔNG cần loss_reason.
  const c = await closePo(o.po, { close_reason: 'khac', return_items: [] });
  assert.equal(c.status, 200, JSON.stringify(c.body).slice(0, 300));
  assert.equal(await haoHutCuaLenh(o.po.id), 0, 'đã trả hết thì không được ghi hao hụt');
});

test('Sau "Hủy hoàn thành" → trả NVL lại được (chặn không được dính luôn)', async () => {
  const o = await issuedOrder();
  assert.equal((await closePo(o.po, {
    close_reason: 'khac', loss_reason: 'hao hụt do tràn máy',
    return_items: [{ trx_id: o.trxId, quantity: 0 }],
  })).status, 200);
  assert.equal((await giveBack(o.po, [{ trx_id: o.trxId, quantity: o.suggested }])).status, 400);

  // Mở lệnh ra là làm tiếp được — đây là cách người dùng đi qua chốt chặn.
  const rp = await reopenPo(o.po);
  assert.equal(rp.status, 200, `Hủy hoàn thành phải được: ${JSON.stringify(rp.body).slice(0, 300)}`);
  assert.equal((await orderRow(o.po.id)).close_reason, null, 'sau reopen cờ đóng phải về rỗng');

  laTraDuoc(await giveBack(o.po, [{ trx_id: o.trxId, quantity: o.suggested }]), 'sau khi mở lệnh phải trả được');
});

// ── 3. Lệnh "Đã hủy" vẫn chặn như cũ (không làm vỡ chốt chặn có sẵn) ────────
test('Lệnh "Đã hủy" vẫn bị chặn với câu cũ (chốt chặn sẵn có không bị thay)', async () => {
  const o = await issuedOrder();
  await db.query(`UPDATE production_orders SET status = 'Đã hủy' WHERE id = $1`, [o.po.id]);
  const r = await giveBack(o.po, [{ trx_id: o.trxId, quantity: o.suggested }]);
  assert.equal(r.status, 400);
  assert.match(String(r.body?.message || ''), /đã Hủy/i, 'phải giữ câu riêng của lệnh đã hủy');
});

// ── 4. T5 — DÒ hai luồng cùng loại: lệnh đã đóng thì XUẤT NVL / NHẬP SẢN LƯỢNG có bị chặn? ──
// Chỉ GHI NHẬN HIỆN TRẠNG, không siết. Phạm vi chủ dự án chốt (phương án A) chỉ gồm trả NVL.
// Nếu một trong hai cho qua thì đó là lỗ CÙNG LOẠI (ghi vào sổ sau khi đã chốt sổ) và phải hỏi
// chủ dự án trước khi chặn — chặn thêm là đổi cách công nhân làm việc.
// Test này đặt ở đây để hiện trạng được KHÓA: hôm nào hành vi đổi, nó đỏ và buộc phải xem lại.
test('DÒ (không siết): lệnh đã đóng thì XUẤT NVL và NHẬP SẢN LƯỢNG được hay bị chặn?', async () => {
  const o = await issuedOrder();
  // Dòng công đoạn phải tạo TRƯỚC khi đóng; để 'Hoàn thành' để việc đóng lệnh không bị chặn vì
  // "còn dòng đang chạy".
  const taskId = (await db.query(
    `INSERT INTO production_tasks (production_order_id, task_code, stage, seq, quantity, status, actual_qty)
     VALUES ($1, $2, 'Thổi', 1, 10, 'Hoàn thành', 10) RETURNING id`,
    [o.po.id, `TG-${o.po.order_code}`])).rows[0].id;

  assert.equal((await closePo(o.po, {
    close_reason: 'khac', loss_reason: 'hao hụt do tràn máy',
    return_items: [{ trx_id: o.trxId, quantity: 0 }],
  })).status, 200);
  assert.ok((await orderRow(o.po.id)).close_reason, 'tiền đề: lệnh đã đóng');

  // (a) Xuất NVL cho lệnh đã đóng
  const xuat = await call('POST', `/api/production-orders/${o.po.id}/request-materials`, {});

  // (b) Nhập sản lượng: dùng dòng công đoạn đã tạo SẴN TRƯỚC KHI ĐÓNG (xem đầu test).
  const nhap = await call('PUT', `/api/production/tasks/${taskId}`, { actual_qty: 7 });

  // HIỆN TRẠNG ĐO ĐƯỢC 2026-12-08 — xem ghi chú ở trên trước khi đổi hai số này.
  assert.equal(xuat.status, 400,
    `HIỆN TRẠNG ĐỔI: xuất NVL cho lệnh đã đóng giờ trả ${xuat.status} (${JSON.stringify(xuat.body).slice(0, 160)}). Nếu thành 2xx thì đó là lỗ cùng loại với D14 — hỏi chủ dự án trước khi chặn.`);
  assert.ok(nhap.status === 400 || nhap.status === 403,
    `HIỆN TRẠNG ĐỔI: nhập sản lượng cho lệnh đã đóng trả ${nhap.status} (${JSON.stringify(nhap.body).slice(0, 160)}). Nếu là 2xx thì sản lượng ghi được sau khi chốt sổ — lỗ cùng loại với D14.`);
});
