// S1-17 (docs/specs/01-execution-roadmap.md) — CHẠY ĐỒNG THỜI: Đóng lệnh (closingController.close)
// và Lập phiếu trả NVL (productionController.createMaterialReturn) cùng lúc trên cùng một lệnh.
// Hai API này đều trả NVL về kho. Rủi ro: (a) DEADLOCK vì khóa hai bảng theo thứ tự khác nhau,
// (b) LỆCH KHO vì cả hai cùng đọc "còn trả được" rồi cùng trả → NVL vào kho hai lần.
// Cả hai đang khóa theo CÙNG thứ tự: phiếu xuất của lệnh (outbound_slips FOR UPDATE) → dòng lệnh
// (production_orders FOR UPDATE) — closingController.js:406-409 và productionController.js:1197-1198.
// Dựng race chắc chắn bằng helpers/race.js (xem mô tả trong file đó).
// CHỈ VIẾT TEST — không sửa code nghiệp vụ.
process.env.TEST_PGDATABASE = process.env.TEST_PGDATABASE || 'mes_test_rolls';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { prepareTestDb, startServer } = require('./helpers/db');
const { makeUser, api } = require('./helpers/fixtures');
const { setupRollWorld } = require('./helpers/rolls');
const { nvlLoc, mkMaterial, mkNvlOrder, stockOf, orderRow } = require('./helpers/nvl');
const { raceUnderCodeLock } = require('./helpers/race');
const db = require('../src/core/db');

let srv, user, w, loc;

before(async () => {
  await prepareTestDb();
  srv = await startServer();
  w = await setupRollWorld();
  loc = await nvlLoc();
  // Một tài khoản có đủ quyền cho cả hai API: trả NVL (edit), đóng lệnh (close_period),
  // duyệt hao hụt (approve_material_loss — trả thiếu số đề xuất thì cần).
  user = await makeUser({
    permissions: {
      production: {
        view: 'ALLOW', edit: 'ALLOW', request: 'ALLOW',
        close_period: 'ALLOW', approve_material_loss: 'ALLOW',
      },
    },
  });
  await db.query(`INSERT INTO app_settings (key, value) VALUES ('month_close_open_day', to_jsonb(1::int))
                  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);   // luôn trong khoảng ngày chốt
  await db.query(`INSERT INTO app_settings (key, value) VALUES ('nvl_close_loss_percent', to_jsonb(5::numeric))
                  ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
});
after(async () => { await srv?.close(); await db.pool.end(); });

const call = (method, path, body) => api(srv.base, user.token, method, path, body);
const close = (po, body) => () => call('POST', `/api/production-orders/${po.id}/close`, body);
const giveBack = (po, items) => () => call('POST', `/api/production-orders/${po.id}/material-returns`, { items });

/** Lệnh đã xuất NVL: kho còn `stock − issued`, lệnh "Đang sản xuất", có phần NVL trả được. */
async function issuedOrder({ issued = 100, stock = 500 } = {}) {
  const material = await mkMaterial(loc, stock);
  const po = await mkNvlOrder({ world: w, materials: [{ id: material, qty: issued }] });
  const r = await call('POST', `/api/production-orders/${po.id}/request-materials`, {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await stockOf(material, loc), stock - issued, 'dựng dữ liệu: xuất NVL chưa trừ đúng kho');
  // Dòng NVL trả được (trx_id dùng cho CẢ hai API — cùng nguồn orderSources)
  const pre = await call('GET', `/api/production-orders/${po.id}/close-preview`);
  assert.equal(pre.status, 200, JSON.stringify(pre.body));
  const src = (pre.body.suggested_items || []).filter((x) => Number(x.suggested_qty) > 0);
  assert.equal(src.length, 1, `close-preview phải có 1 dòng trả được: ${JSON.stringify(pre.body).slice(0, 300)}`);
  return { po, material, stock, issued, trxId: src[0].trx_id, suggested: Number(src[0].suggested_qty) };
}

/** Tổng NVL đã nhập lại kho của lệnh (mọi phiếu trả, kể cả phiếu do đóng lệnh sinh ra). */
const returnedOf = async (poId) => Number((await db.query(
  `SELECT COALESCE(SUM(ri.quantity), 0) AS q FROM material_return_items ri
     JOIN material_returns r ON r.id = ri.return_id
    WHERE r.production_order_id = $1 OR r.closing_production_order_id = $1`, [poId])).rows[0].q);

/** Không được có lỗi hệ thống / deadlock: chỉ 200, 201 hoặc 400 (chặn có thông báo). */
function assertNoDeadlock(rs) {
  for (const r of rs) {
    assert.ok([200, 201, 400].includes(r.status), `status lạ ${r.status}: ${JSON.stringify(r.body)}`);
    assert.doesNotMatch(String(r.body?.message || ''), /deadlock|thử lại/i, JSON.stringify(r.body));
  }
}
const okCount = (rs) => rs.filter((r) => r.status === 200 || r.status === 201).length;

// ── 1. Cùng trả TOÀN BỘ phần còn lại → chỉ một bên thành công ─────────────────

test('Đóng lệnh + trả NVL cùng lúc, cả hai trả hết: đúng 1 bên thành công, NVL chỉ vào kho 1 lần', async () => {
  const o = await issuedOrder();
  const rs = await raceUnderCodeLock('inventory_transactions', [
    close(o.po, { close_reason: 'du_dung_sai', return_items: [{ trx_id: o.trxId, quantity: o.suggested }] }),
    giveBack(o.po, [{ trx_id: o.trxId, quantity: o.suggested }]),
  ]);
  assertNoDeadlock(rs);
  assert.equal(okCount(rs), 1, `phải đúng 1 bên thành công: ${JSON.stringify(rs.map((r) => [r.status, r.body?.message]))}`);
  const loser = rs.find((r) => r.status === 400);
  // D14: bên thua bị chặn vì MỘT TRONG HAI lý do, tùy bên nào thắng — cả hai đều đúng:
  //   • bên trả thắng trước → bên đóng (hoặc bên trả thứ hai) thấy "chỉ còn trả được 0"
  //   • bên đóng thắng trước → lệnh đã chốt sổ → "đã đóng, bấm Hủy hoàn thành" (code ORDER_CLOSED)
  // Khóa cứng vào MỘT câu là khóa vào thứ tự thắng — đó chính là cách test này từng chập chờn
  // (6/20 lượt đỏ). Điều cần khóa là: bên thua BỊ CHẶN CÓ LÝ DO ĐỌC ĐƯỢC, không phải câu nào.
  assert.match(loser.body.message, /chỉ còn trả được|đã đóng/,
    `bên thua phải bị chặn với lý do đọc được: ${JSON.stringify(loser.body)}`);

  assert.equal(await returnedOf(o.po.id), o.suggested, 'NVL bị trả hai lần');
  assert.equal(await stockOf(o.material, loc), o.stock - o.issued + o.suggested, 'tồn kho lệch');
});

// ── 2. Mỗi bên trả một nửa → sổ không lệch, bất kể thứ tự ─────────────────────

// D14 (2026-12-08): kỳ vọng cũ (`okCount === 2` + tổng đã trả === số đề xuất) CŨNG CHE một lỗi
// lệch sổ. Trước khi chặn, nếu bên ĐÓNG thắng trước: nó trả 50 và khai hao hụt 50, rồi bên trả
// thủ công vẫn trả thêm 50 → kho nhận đủ 100 NHƯNG hao hụt 50 vẫn nằm đó → SỔ THỪA 50. Test cũ
// vẫn XANH vì nó không kiểm hao hụt bao giờ. Nay khóa đúng đẳng thức sổ, và không phụ thuộc thứ tự.
test('Mỗi bên trả một nửa cùng lúc: sổ không lệch, bất kể bên nào thắng', async () => {
  const o = await issuedOrder();
  const half = o.suggested / 2;
  const rs = await raceUnderCodeLock('inventory_transactions', [
    close(o.po, { close_reason: 'khac', loss_reason: 'hao hụt do tràn máy', return_items: [{ trx_id: o.trxId, quantity: half }] }),
    giveBack(o.po, [{ trx_id: o.trxId, quantity: half }]),
  ]);
  assertNoDeadlock(rs);
  assert.ok(okCount(rs) >= 1, `phải có ít nhất 1 bên thành công: ${JSON.stringify(rs.map((r) => [r.status, r.body?.message]))}`);

  const daTra = await returnedOf(o.po.id);
  const haoHut = Number((await db.query(
    `SELECT COALESCE(SUM(loss_qty), 0) AS q FROM production_material_losses WHERE production_order_id = $1`,
    [o.po.id])).rows[0].q);

  // KHÓA CHÍNH: đã trả + hao hụt == số đề xuất. Hai kết cục hợp lệ:
  //   • bên trả thắng trước → đóng thấy còn 50, trả nốt → (100, 0)
  //   • bên đóng thắng trước → (50, 50), bên trả còn lại bị chặn vì lệnh đã chốt sổ
  assert.equal(daTra + haoHut, o.suggested,
    `SỔ LỆCH: đã trả ${daTra} + hao hụt ${haoHut} != số đề xuất ${o.suggested}`);
  assert.equal(await stockOf(o.material, loc), o.stock - o.issued + daTra, 'kho không khớp số đã trả');
  assert.equal((await orderRow(o.po.id)).close_reason, 'khac', 'lệnh phải đã đóng');
});

// ── 3. Bấm Đóng lệnh hai lần cùng lúc → chỉ đóng một lần ─────────────────────

test('Bấm Đóng lệnh hai lần cùng lúc: chỉ 1 lần đóng, chỉ 1 phiếu trả NVL, kho cộng 1 lần', async () => {
  const o = await issuedOrder();
  const body = { close_reason: 'du_dung_sai', return_items: [{ trx_id: o.trxId, quantity: o.suggested }] };
  const rs = await raceUnderCodeLock('inventory_transactions', [close(o.po, body), close(o.po, body)]);
  assertNoDeadlock(rs);
  assert.equal(okCount(rs), 1, JSON.stringify(rs.map((r) => [r.status, r.body?.message])));

  const slips = (await db.query(
    `SELECT COUNT(*)::int n FROM material_returns WHERE production_order_id = $1 OR closing_production_order_id = $1`,
    [o.po.id])).rows[0].n;
  assert.equal(slips, 1, 'đóng lệnh hai lần sinh hai phiếu trả NVL');
  assert.equal(await returnedOf(o.po.id), o.suggested);
  assert.equal(await stockOf(o.material, loc), o.stock - o.issued + o.suggested);

  const po = await orderRow(o.po.id);
  assert.equal(po.close_reason, 'du_dung_sai');
  // Lệnh SX CHƯA có bảng nhật ký đóng/hủy đóng (task S1-22, chờ Q3) — làm xong thì thêm vào đây
  // assert "chỉ 1 dòng nhật ký đóng". Hiện chỉ kiểm được cờ đóng + số phiếu trả.
});

// ── 4. Hai lệnh khác nhau, cùng một NVL → không deadlock, kho cộng đủ cả hai ──

test('Hai lệnh khác nhau trả CÙNG một NVL cùng lúc: không deadlock, kho cộng đủ cả hai', async () => {
  const material = await mkMaterial(loc, 1000);
  const mk = async () => {
    const po = await mkNvlOrder({ world: w, materials: [{ id: material, qty: 100 }] });
    assert.equal((await call('POST', `/api/production-orders/${po.id}/request-materials`, {})).status, 200);
    const pre = await call('GET', `/api/production-orders/${po.id}/close-preview`);
    const src = (pre.body.suggested_items || []).filter((x) => Number(x.suggested_qty) > 0);
    assert.equal(src.length, 1, JSON.stringify(pre.body).slice(0, 300));
    return { po, trxId: src[0].trx_id, suggested: Number(src[0].suggested_qty) };
  };
  const a = await mk();
  const b = await mk();
  assert.equal(await stockOf(material, loc), 800, 'dựng dữ liệu: hai lệnh phải xuất 100 + 100');

  const rs = await raceUnderCodeLock('inventory_transactions', [
    close(a.po, { close_reason: 'khach_khong_lay', return_items: [{ trx_id: a.trxId, quantity: a.suggested }] }),
    giveBack(b.po, [{ trx_id: b.trxId, quantity: b.suggested }]),
  ]);
  assertNoDeadlock(rs);
  assert.equal(okCount(rs), 2, JSON.stringify(rs.map((r) => [r.status, r.body?.message])));
  assert.equal(await stockOf(material, loc), 800 + a.suggested + b.suggested);
  assert.equal(await returnedOf(a.po.id), a.suggested);
  assert.equal(await returnedOf(b.po.id), b.suggested);
});

// ── 5. Trả NVL thắng trước thì Đóng lệnh phải thấy phần đã trả ───────────────

// D14 (2026-12-08) — TEST NÀY TRƯỚC ĐÂY CHẬP CHỜN, và nó chụp được một LỖI THẬT.
// Kỳ vọng cũ là `okCount === 2` + `hao hụt === 0`, tức mặc định bên TRẢ luôn thắng. Nhưng
// raceUnderCodeLock cho hai bên vào cùng lúc nên thứ tự thắng là NGẪU NHIÊN → ~1/10 lượt bên ĐÓNG
// thắng và test đỏ với "100 !== 0". Câu báo lỗi cũ ("bên đóng đọc số cũ") ĐOÁN SAI nguyên nhân:
// hai bên khóa cùng thứ tự nên không ai đọc số bẩn. Lỗ thật là createMaterialReturn không chặn
// lệnh ĐÃ ĐÓNG → đóng-rồi-trả làm kho +N trong khi hao hụt N vẫn còn → sổ THỪA N. Đã chặn (D14).
//
// Kỳ vọng mới KHÔNG phụ thuộc thứ tự thắng, nên test hết chập chờn: dù bên nào thắng,
//   • ít nhất một bên thành công (không được khóa chết cả hai), và
//   • SỔ SÁCH PHẢI ĐÚNG: (đã trả về kho) + (hao hụt đã ghi) == số đề xuất, không thừa không thiếu.
// Chính đẳng thức đó là thứ cần khóa — nó là định nghĩa "sổ không lệch".
test('Trả NVL và Đóng lệnh cùng lúc: thứ tự nào thắng cũng KHÔNG lệch sổ', async () => {
  const o = await issuedOrder();
  // Bên đóng gửi 0 (khai hao hụt hết); bên trả trả hết. Đây đúng tình huống từng làm sổ thừa.
  const rs = await raceUnderCodeLock('inventory_transactions', [
    giveBack(o.po, [{ trx_id: o.trxId, quantity: o.suggested }]),
    close(o.po, { close_reason: 'khac', loss_reason: 'hao hụt do tràn máy', return_items: [{ trx_id: o.trxId, quantity: 0 }] }),
  ]);
  assertNoDeadlock(rs);
  assert.ok(okCount(rs) >= 1, `phải có ít nhất 1 bên thành công: ${JSON.stringify(rs.map((r) => [r.status, r.body?.message]))}`);

  const daTra = await returnedOf(o.po.id);
  const haoHut = Number((await db.query(
    `SELECT COALESCE(SUM(loss_qty), 0) AS q FROM production_material_losses WHERE production_order_id = $1`,
    [o.po.id])).rows[0].q);

  // KHÓA CHÍNH: tổng phải khớp số đề xuất. Trước khi sửa, khi bên đóng thắng thì daTra=100 VÀ
  // haoHut=100 → tổng 200 → đỏ. Sau khi sửa: hoặc (100, 0) hoặc (0, 100), luôn bằng 100.
  assert.equal(daTra + haoHut, o.suggested,
    `SỔ LỆCH: đã trả ${daTra} + hao hụt ${haoHut} != số đề xuất ${o.suggested}`);
  // Và kho phải khớp đúng phần đã thực trả, không nhiều hơn.
  assert.equal(await stockOf(o.material, loc), o.stock - o.issued + daTra, 'kho không khớp số đã trả');
  assert.ok(daTra <= o.suggested, 'không được trả nhiều hơn số đề xuất');
});
