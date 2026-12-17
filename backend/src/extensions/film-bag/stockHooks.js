// backend/src/extensions/film-bag/stockHooks.js — GHI KHO / HOÀN KHO theo công đoạn của khách in bao bì màng.
// P2-08 (2026-12-08): DỜI NGUYÊN VĂN từ lõi (modules/production/stockPostingService.postTaskStock và
// taskCompletionService.reopenTask). Chỉ đổi phần "vỏ": khai báo hàm, và `return bail(400, X)` →
// `return { block: X }` để LÕI tự ROLLBACK + trả 400 như cũ.
//   Thổi: nhập cuộn vào kho BTP (1 dòng = 1 cuộn con).
//   Cắt : trừ cuộn ở BTP (FIFO, ưu tiên lô của lệnh; thiếu cuộn vẫn cắt nhưng ghi ngoại lệ — Q4/D7), nhập bao bì vào TP.
// Công đoạn khác → trả undefined: "không phải việc của tôi", lõi chạy trung tính.
const { buildSpecKey } = require('../../core/lib/specs');
const { upUnit } = require('../../core/lib/units');
const rollsLib = require('../../core/lib/rolls');
const { allocRollCode } = require('../../core/lib/rolls');
const { applyStock, whOutboundOkSql } = require('../../core/lib/stock');
const { currentUser, userName } = require('../../core/requestContext');
const { locOf, resolveBlowOutput, resolveCutRollProduct, getRollProductId } = require('../../modules/production/stockPostingService');

const FILM_BAG_STAGES = new Set(['Thổi', 'Cắt']);

/** Hook production.stepCompleted — (client, { po, task, finishLots, q }) → số lượng đã ghi kho | undefined. */
async function stepCompleted(client, { po, task, finishLots = [], q }) {
  if (!FILM_BAG_STAGES.has(task.stage)) return undefined;   // không phải công đoạn của film-bag
  const specs = po.specs || {};
  const btpLoc = await locOf(client, 'BTP');
  // Dòng cũ (tạo trước khi có tồn theo cuộn) chưa có mã cuộn → cấp ngay trước khi ghi kho, để cuộn luôn có mã
  if (!task.roll_code && rollsLib.STAGE_NO[task.stage]) {
    task.roll_code = await allocRollCode(client, po.id, task.stage);
    await client.query(`UPDATE production_tasks SET roll_code = $2 WHERE id = $1`, [task.id, task.roll_code]);
  }

  if (task.stage === 'Thổi') {
    if (!btpLoc) throw new Error('Chưa có kho Bán thành phẩm (BTP) để nhập cuộn — vui lòng tạo kho trước.');
    // Sản phẩm đầu ra của dòng Thổi (ô chọn trên màn phân công; mặc định = cuộn cấu hình / SP lệnh nếu lệnh là BTP).
    const outProduct = await resolveBlowOutput(client, po, task);
    await applyStock(client, {
      product_id: outProduct, location_id: btpLoc, delta: q, unit: 'kg',
      specs, lot_code: po.order_code, prod_order_id: po.id, clampZero: false,
      trx_type: 'Nhập', ref_code: po.order_code, note: `Nhập cuộn — Thổi (LSX ${po.order_code})`,
    });
    // TỒN THEO CUỘN: 1 dòng Thổi = 1 cuộn con trong lô (dòng cũ chưa có mã → không tạo cuộn)
    await rollsLib.addRoll(client, { product_id: outProduct, location_id: btpLoc, spec_key: buildSpecKey(specs), lot_code: po.order_code },
      { roll_code: task.roll_code, stage: 1, qty: q, specs, task_code: task.task_code });
    await client.query(`UPDATE production_tasks SET posted_location_id = $2 WHERE id = $1`, [task.id, btpLoc]); // K-10
    return q;
  }

  if (task.stage === 'Cắt') {
    const tpLoc = await locOf(client, 'TP');
    if (!tpLoc) throw new Error('Chưa có kho Thành phẩm (TP) để nhập bao bì — vui lòng tạo kho trước.');
    if (!btpLoc) throw new Error('Chưa có kho Bán thành phẩm (BTP) để trừ cuộn — vui lòng tạo kho trước.');
    const rollId = await resolveCutRollProduct(client, po); // cuộn cần trừ = SP đầu ra của dòng Thổi trong lệnh
    const cutOutput = task.output_product_id || po.product_id; // bao bì đầu ra (ô chọn; mặc định = SP lệnh)
    if (upUnit(po.unit) !== 'KG') throw new Error(`Đơn vị sản phẩm "${po.product_code}" là "${po.unit}" — công đoạn Cắt chỉ hỗ trợ đơn vị kg.`);

    const specKey = buildSpecKey(specs);
    // Các lô cuộn khả dụng ở BTP, khớp 100% thông số; ưu tiên lô của chính lệnh rồi FIFO. Khóa để chống cắt song song.
    const lots = (await client.query(`
      SELECT s.id, s.location_id, s.lot_code, s.quantity, s.specs
      FROM inventory_stock s
      JOIN locations l  ON l.id = s.location_id
      JOIN warehouses w ON w.id = l.warehouse_id
      WHERE s.product_id = $1 AND s.spec_key = $2 AND w.warehouse_type = 'BTP' AND s.quantity > 0
        AND ${whOutboundOkSql('w', 'l')}
      ORDER BY (s.lot_code = $3) DESC, s.created_at ASC
      FOR UPDATE OF s`, [rollId, specKey, po.order_code])).rows;
    const total = lots.reduce((s, r) => s + Number(r.quantity), 0);
    // Q4 / S1-24 — THIẾU CUỘN VẪN CHO CẮT, NHƯNG PHẢI GHI NGOẠI LỆ (chủ dự án chốt 2026-12-03).
    //
    // Vì sao cho phép: xưởng phải chạy được (sai số cân, cuộn nhập sau...). Nhưng hệ quả là phần
    // thiếu được nhập thành bao bì mà KHÔNG có cuộn nào bị trừ — tồn kho và giá thành lệch đúng
    // bằng số đó. Trước đây chỗ này chỉ `console.warn`, tức vết MẤT khi khởi động lại máy chủ và
    // không ai tra được. Nay ghi thành dòng trong production_cut_exceptions.
    //
    // Ghi bằng CHÍNH `client` của lần nhập kho này (cùng transaction): nhập kho thành công thì
    // chắc chắn có vết; nhập kho lỗi và rollback thì không để lại vết rác.
    if (total < q - 1e-6) {
      const u = currentUser();
      await client.query(`
        INSERT INTO production_cut_exceptions
          (production_order_id, task_id, roll_product_id, output_product_id, spec_key, specs, unit,
           required_qty, available_qty, shortage_qty, created_by, created_by_name)
        VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12)`,
      [po.id, task.id || null, rollId, cutOutput || null, specKey, JSON.stringify(specs || {}),
        upUnit(po.unit) || null, q, total, q - total, u?.id || null, userName(u)]);
    }

    const finishSet = new Set((finishLots || []).map(String));
    let need = q;
    for (const lot of lots) {
      const avail = Number(lot.quantity);
      const take = Math.min(avail, Math.max(need, 0));
      const marked = finishSet.has(lot.lot_code);
      const writeOff = marked ? avail - take : 0; // phần dư xóa do "đã hết cuộn"
      if (take <= 1e-6 && writeOff <= 1e-6) { if (need <= 1e-6) continue; else continue; }
      // TỒN THEO CUỘN: applyStock tự trừ cuộn của lô (001→n; "đã hết cuộn" → phần dư làm mọi cuộn về 0) và báo lại cuộn nào
      const usedTake = [], usedOff = [];
      if (take > 0) {
        await applyStock(client, {
          rolls_used: usedTake,
          product_id: rollId, location_id: lot.location_id, delta: -take, unit: 'kg',
          specs: lot.specs || specs, spec_key: specKey, lot_code: lot.lot_code, prod_order_id: po.id,
          clampZero: true, trx_type: 'Xuất', ref_code: po.order_code,
          note: `Trừ cuộn để cắt (LSX ${po.order_code}, lô ${lot.lot_code})`,
        });
      }
      if (writeOff > 1e-6) {
        await applyStock(client, {
          rolls_used: usedOff,
          product_id: rollId, location_id: lot.location_id, delta: -writeOff, unit: 'kg',
          specs: lot.specs || specs, spec_key: specKey, lot_code: lot.lot_code, prod_order_id: po.id,
          clampZero: true, trx_type: 'Điều chỉnh', ref_code: po.order_code,
          note: `Hao hụt cắt — ${task.task_code} (lô ${lot.lot_code})`,
        });
      }
      // 1 dòng usage / cuộn bị trừ (+ 1 dòng roll_code NULL cho phần "Không rõ cuộn") → hủy hoàn thành hoàn đúng cuộn
      for (const u of rollsLib.splitUsage(take, writeOff, usedTake, usedOff)) {
        await client.query(
          `INSERT INTO production_roll_usage
             (production_order_id, task_code, roll_product_id, location_id, lot_code, spec_key, specs, qty_used, qty_written_off, roll_code)
           VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10)`,
          [po.id, task.task_code, rollId, lot.location_id, lot.lot_code, specKey,
           JSON.stringify(lot.specs || specs), u.used, u.off, u.roll_code]);
      }
      need -= take;
    }

    // Nhập bao bì (sản phẩm đầu ra của dòng Cắt; mặc định = SP của lệnh) vào TP
    await applyStock(client, {
      product_id: cutOutput, location_id: tpLoc, delta: q, unit: 'kg',
      specs, lot_code: po.order_code, prod_order_id: po.id, clampZero: false,
      trx_type: 'Nhập', ref_code: po.order_code, note: `Nhập bao bì — Cắt (LSX ${po.order_code})`,
    });
    await rollsLib.addRoll(client, { product_id: cutOutput, location_id: tpLoc, spec_key: specKey, lot_code: po.order_code },
      { roll_code: task.roll_code, stage: 2, qty: q, specs, task_code: task.task_code }); // QT5: cuộn con TP mang mã dòng Cắt
    await client.query(`UPDATE production_tasks SET posted_location_id = $2 WHERE id = $1`, [task.id, tpLoc]); // K-10
    return q;
  }
}

/** Hook production.stepReopened — (client, { row, q, specs, specKey }) → { block } | { done: true } | undefined. */
async function stepReopened(client, { row, q, specs, specKey }) {
  if (!FILM_BAG_STAGES.has(row.stage)) return undefined;
    const rollId = await getRollProductId(client);
    // K-10: hoàn kho ở ĐÚNG vị trí đã nhập lúc hoàn thành (posted_location_id), không phải vị trí mặc định hiện tại.
    // Dữ liệu cũ chưa ghi vị trí → tìm vị trí (đúng loại kho) đang giữ lô của lệnh, đủ số lượng; cuối cùng mới về mặc định.
    const postedLoc = async (productId, whType) => {
      if (row.posted_location_id) return row.posted_location_id;
      const hit = (await client.query(
        `SELECT s.location_id FROM inventory_stock s
           JOIN locations l ON l.id = s.location_id JOIN warehouses w ON w.id = l.warehouse_id
          WHERE s.product_id = $1 AND s.spec_key = $2 AND s.lot_code = $3 AND w.warehouse_type = $4 AND s.quantity >= $5
          ORDER BY s.quantity DESC LIMIT 1`, [productId, specKey, row.order_code, whType, q - 1e-6])).rows[0]?.location_id;
      return hit || locOf(client, whType);
    };

    if (row.stage === 'Thổi') {
      const outProduct = row.output_product_id || (row.product_type === 'Bán thành phẩm' ? row.product_id : rollId);
      const btpLoc = await postedLoc(outProduct, 'BTP');
      // Khóa lô RỒI cuộn (cùng thứ tự applyStock) trước khi kiểm — Cắt / xuất / chuyển kho chạy cùng lúc phải xếp hàng
      const blowLot = { product_id: outProduct, location_id: btpLoc, spec_key: specKey, lot_code: row.order_code };
      const { lot_qty: lotQ, roll } = await rollsLib.lockLotRoll(client, blowLot, row.roll_code);
      if (lotQ == null || lotQ < q - 1e-6) {
        return { block: 'Cuộn của lần thổi này đã được cắt / bán — hãy "Hủy hoàn thành" dòng Cắt trước.' };
      }
      // TỒN THEO CUỘN (Q5 + cổng B 2026-11-17): dòng có mã cuộn mà cuộn không còn NGUYÊN ở đúng vị trí đã nhập (không thấy
      // cuộn, đã bị cắt / chuyển kho / xuất / giao dù một phần) → chặn. Còn nguyên → bỏ cuộn (mã vẫn gắn với dòng).
      // Dòng cũ không mã cuộn (trước cập nhật) → chỉ kiểm lô như trước.
      if (row.roll_code && !rollsLib.rollIntact(roll, q)) {
        return { block: `Cuộn ${row.roll_code} không còn nguyên ở kho đã nhập (đã bị cắt, chuyển kho, xuất hoặc giao một phần) — không hủy hoàn thành được. Hãy "Hủy hoàn thành" dòng Cắt / đảo phiếu liên quan trước.` };
      }
      await rollsLib.removeRoll(client, blowLot, row.roll_code);
      await applyStock(client, {
        product_id: outProduct, location_id: btpLoc, delta: -q, unit: 'kg', specs, spec_key: specKey,
        lot_code: row.order_code, prod_order_id: row.production_order_id, clampZero: true,
        trx_type: 'Điều chỉnh', ref_code: row.order_code, note: `Hủy hoàn thành Thổi — ${row.task_code}`,
      });
    } else if (row.stage === 'Cắt') {
      const cutOutput = row.output_product_id || row.product_id; // bao bì đầu ra đã nhập TP
      const tpLoc = await postedLoc(cutOutput, 'TP');
      // Khóa lô TP RỒI cuộn TP (cùng thứ tự applyStock) trước khi kiểm
      const cutLot = { product_id: cutOutput, location_id: tpLoc, spec_key: specKey, lot_code: row.order_code };
      const { lot_qty: lotQ, roll } = await rollsLib.lockLotRoll(client, cutLot, row.roll_code);
      if (lotQ == null || lotQ < q - 1e-6) {
        return { block: 'Bao bì của lần cắt này đã được giao / dùng tiếp — không hủy hoàn thành được.' };
      }
      // Cổng B 2026-11-17: cuộn TP của dòng đã xuất / giao / chuyển kho dù một phần → chặn (không trừ nhầm cuộn TP khác)
      if (row.roll_code && !rollsLib.rollIntact(roll, q)) {
        return { block: `Bao bì ${row.roll_code} không còn nguyên ở kho đã nhập (đã giao, xuất hoặc chuyển kho một phần) — không hủy hoàn thành được.` };
      }
      // Trừ lại bao bì ở TP — bỏ cuộn TP của dòng trước để phần trừ rơi đúng vào nó (không trừ nhầm cuộn khác)
      await rollsLib.removeRoll(client, cutLot, row.roll_code);
      await applyStock(client, {
        product_id: cutOutput, location_id: tpLoc, delta: -q, unit: 'kg', specs, spec_key: specKey,
        lot_code: row.order_code, prod_order_id: row.production_order_id, clampZero: true,
        trx_type: 'Điều chỉnh', ref_code: row.order_code, note: `Hủy hoàn thành Cắt — ${row.task_code}` });
      // Hoàn lại cuộn vào đúng lô đã trừ (gồm cả phần hao hụt)
      const usage = (await client.query(
        `SELECT * FROM production_roll_usage WHERE production_order_id = $1 AND task_code = $2`,
        [row.production_order_id, row.task_code])).rows;
      for (const u of usage) {
        const back = Number(u.qty_used) + Number(u.qty_written_off);
        if (back > 1e-6) await applyStock(client, {
          product_id: u.roll_product_id, location_id: u.location_id, delta: back, unit: 'kg',
          specs: u.specs || specs, spec_key: u.spec_key, lot_code: u.lot_code,
          prod_order_id: row.production_order_id, clampZero: false,
          trx_type: 'Điều chỉnh', ref_code: row.order_code, note: `Hoàn cuộn (hủy hoàn thành Cắt ${row.task_code})` });
        if (back > 1e-6 && u.roll_code) await rollsLib.restoreRolls(client,
          { product_id: u.roll_product_id, location_id: u.location_id, spec_key: u.spec_key, lot_code: u.lot_code },
          [{ roll_code: u.roll_code, qty: back }]);
      }
      await client.query(`DELETE FROM production_roll_usage WHERE production_order_id = $1 AND task_code = $2`,
        [row.production_order_id, row.task_code]);
    }
  return { done: true };
}

module.exports = { stepCompleted, stepReopened, FILM_BAG_STAGES };
