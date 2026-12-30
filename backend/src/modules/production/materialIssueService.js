// backend/src/modules/production/materialIssueService.js — Yêu cầu xuất NVL, phiếu trả NVL.
// P2-07 (2026-12-08): tách ra từ productionController.js, CHỈ DỜI code, không sửa.
// productionController.js giữ vai trò mặt tiền, xuất lại đúng các tên cũ.
const db = require('../../core/db');
const { upUnit } = require('../../core/lib/units');
// S1-21: chốt chặn phạm vi dữ liệu cho các đường đọc theo một lệnh — MỘT định nghĩa (luật 10).
const { denyOutOfScope, poScopeCond } = require('../../core/lib/scopeGuard');
const { applyStock, stockErrorResponse, whOutboundOkSql, whInboundOkSql } = require('../../core/lib/stock');
const { nextSlipCode } = require('../../core/lib/codes');
const { stockAvailability, assertAvailable } = require('../../core/lib/availability');
const { orderSources, remaining, netByProduct, postReturn, materialNeeds, syncPendingSlip } = require('../../core/lib/materialReturns');
const { issueSlipFIFO, SlipIssueError } = require('../../core/lib/slipIssue');
const { isNewFlow, RUN_TASK_STATUSES, hasIssuedMaterials, assertCanRun, assertCanRecordOutput, gateErrorResponse, isQtyReached, canComplete, materialsProgress } = require('./materialGate');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const { qtyError, roundQty } = require('../../core/lib/qty');
const { EPS, computeConsumption, getIssuedState, producedQtyLastStage, nonMaterialError, inputCapError, previewInputCap, storedInputKg } = require('./materialGate');
// NN-2: id lệnh không phải UUID → 404 (như /finish), không để Postgres ném lỗi 500
const notUuid = (res, id) => (UUID_RE.test(String(id || '')) ? false : (res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' }), true));
const { plannedLinesError, replacePlannedLines } = require('./materialPlanService');
const { recomputeOrder } = require('./orderRecompute');
const { assertFree } = require('../../core/lib/orderLock');

// POST /api/production-orders/:id/request-materials — YÊU CẦU NVL: tạo PHIẾU "Chờ xuất" cho phần còn thiếu (lần đầu hoặc bổ sung)
exports.requestMaterials = async (req, res) => {
  if (notUuid(res, req.params.id)) return;
  if (Array.isArray(req.body?.lines)) {
    const badLine = plannedLinesError(req.body.lines.filter((l) => l && l.material_id));
    if (badLine) return res.status(400).json({ message: badLine });
  }
  const client = await db.pool.connect();
  try {
    const poId = req.params.id;
    await client.query('BEGIN');
    // E3: đọc + KHÓA lệnh trong transaction — 2 lần bấm đồng thời: lần sau chờ rồi thấy materials_issued = TRUE
    // Lệnh nvl_strict: khóa này còn là chốt chống xuất 2 lần (T7) — lần sau chờ, rồi thấy phần thiếu = 0.
    // R7: khóa phiếu xuất của lệnh TRƯỚC lệnh — cùng thứ tự với createMaterialReturn / finish / savePlannedMaterials.
    await client.query(`SELECT 1 FROM outbound_slips WHERE prod_order_id = $1 ORDER BY id FOR UPDATE`, [poId]);
    const po = (await client.query(
      `SELECT order_code, materials_issued, status, nvl_strict FROM production_orders WHERE id = $1 AND is_deleted = FALSE FOR UPDATE`, [poId])).rows[0];
    if (!po) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' }); }
    await assertFree(client, req, poId);
    const strict = isNewFlow(po);
    if (['Đã hủy', 'Hoàn thành'].includes(po.status)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: `Lệnh sản xuất đang "${po.status}" — không yêu cầu xuất NVL được.` });
    }
    const pending = (await client.query(`SELECT slip_code FROM outbound_slips WHERE prod_order_id = $1 AND status = 'Chờ xuất' LIMIT 1`, [poId])).rows[0];
    if (pending) { await client.query('ROLLBACK'); return res.status(400).json({ message: `Lệnh đang có phiếu ${pending.slip_code} chờ xuất — hãy sửa danh sách NVL, phiếu sẽ tự cập nhật.` }); }

    // Lưu danh sách gửi kèm (nếu có) trước khi tạo phiếu
    // Tổng trước khi sửa danh sách: đã vượt trần từ trước thì chỉ chặn khi tăng (không gửi danh sách → tổng không đổi)
    const baseline = await storedInputKg(client, poId);
    if (Array.isArray(req.body.lines)) {
      const lines = req.body.lines.filter((l) => l && l.material_id);
      if (new Set(lines.map((l) => l.material_id)).size < lines.length) { await client.query('ROLLBACK'); return res.status(400).json({ message: 'Danh sách có NVL bị trùng — mỗi NVL chỉ nhập 1 dòng.' }); }
      const notNvl = strict ? await nonMaterialError(client, lines) : null; // lệnh mới: chỉ sản phẩm loại NVL
      if (notNvl) { await client.query('ROLLBACK'); return res.status(400).json({ message: notNvl }); }
      await replacePlannedLines(client, poId, lines);
    }
    // Trần NVL đầu vào (lệnh mới KG/GRAM) — cả lần đầu và bổ sung, trước khi xuất; đã vượt từ trước thì chỉ chặn khi tăng
    const capErr = await inputCapError(client, poId, { baseline });
    if (capErr) { await client.query('ROLLBACK'); return res.status(400).json({ message: capErr }); }

    const plan = await materialNeeds(client, poId);
    if (!plan.length) { await client.query('ROLLBACK'); return res.status(400).json({ message: 'NVL đã xuất đủ theo danh sách (hoặc chưa có NVL) — không có gì để yêu cầu thêm.' }); }

    const nvlLoc = (await client.query(
      `SELECT l.id FROM locations l JOIN warehouses w ON w.id = l.warehouse_id
       WHERE w.warehouse_type = 'NVL' AND l.is_deleted = FALSE AND w.is_deleted = FALSE
       ORDER BY ${whOutboundOkSql('w', 'l')} DESC, l.created_at LIMIT 1`)).rows[0]?.id || null;
    if (!nvlLoc) { await client.query('ROLLBACK'); return res.status(400).json({ message: 'Hệ thống chưa có Kho Nguyên vật liệu.' }); }
    // Lệnh cũ: kiểm khả dụng trước khi giữ phiếu Chờ xuất. Lệnh mới: issueSlipFIFO tự kiểm + báo từng NVL thiếu.
    if (!strict) await assertAvailable(client, plan.map((l) => ({ product_id: l.material_id, qty: l.need, location_id: nvlLoc })));

    // Sinh mã phiếu PXK00001… (D1: khóa theo bảng — tạo đồng thời không trùng mã)
    const slipCode = await nextSlipCode(client);

    // Lệnh cũ — 2 BƯỚC: phiếu "CHỜ XUẤT", App Kho xác nhận (confirmOutboundSlip) mới trừ tồn.
    // Lệnh mới (nvl_strict) — phiếu "ĐÃ XUẤT" + trừ tồn FIFO ngay trong transaction này; thiếu thì ROLLBACK cả phiếu.
    const slip = (await client.query(
      `INSERT INTO outbound_slips (slip_code, purpose, location_id, prod_order_id, status, note, created_by, confirmed_at)
       VALUES ($1,'Xuất cho sản xuất',$2,$3,$6,$4,$5, CASE WHEN $7::boolean THEN now() END) RETURNING id, slip_code`,
      [slipCode, nvlLoc, poId, `Xuất NVL cho lệnh ${po.order_code}`, req.userId || null, strict ? 'Đã xuất' : 'Chờ xuất', strict])).rows[0];

    // Ghi dòng phiếu theo SL YÊU CẦU (FIFO + trừ kho lúc xuất)
    for (const l of plan) await client.query(
      `INSERT INTO outbound_slip_lines (slip_id, product_id, quantity, unit, lot_code, note) VALUES ($1,$2,$3,$4,'',$5)`,
      [slip.id, l.material_id, l.need, upUnit(l.unit), l.note || null]);

    if (strict) {
      try { await issueSlipFIFO(client, slip.id); } catch (e) {
        if (!(e instanceof SlipIssueError)) throw e;
        await client.query('ROLLBACK');
        return res.status(e.status).json(e.shortages ? { message: e.message, shortages: e.shortages } : { message: e.message });
      }
      // Spec 10.9: requested_initial (định mức) = MAX(định mức cũ, SL trong danh sách) — chỉ tăng khi tăng số kg trong danh sách;
      // trả NVL rồi xin lại chỉ bù phần đã trả, không tăng định mức. Không giảm khi trả NVL (QT4).
      for (const l of plan) await client.query(
        `UPDATE production_order_materials SET requested_initial = GREATEST(COALESCE(requested_initial, 0), $3::numeric)
          WHERE id = (SELECT id FROM production_order_materials WHERE production_order_id = $1 AND material_id = $2
                       ORDER BY created_at, id LIMIT 1)`, [poId, l.material_id, Number(l.qty)]);
      await client.query(`UPDATE production_orders SET materials_issued = TRUE, status = 'Đang sản xuất' WHERE id = $1`, [poId]);
      await recomputeOrder(client, poId); // đồng bộ trạng thái đơn hàng
      await client.query('COMMIT');
      return res.json({ message: `Đã xuất NVL phiếu ${slip.slip_code} — lệnh ${po.order_code} chuyển sang "Đang sản xuất".`, slip_code: slip.slip_code, slip_id: slip.id, count: plan.length });
    }

    // Đánh dấu lệnh đã có phiếu NVL
    await client.query(`UPDATE production_orders SET materials_issued = TRUE WHERE id = $1`, [poId]);
    await client.query('COMMIT');
    res.json({ message: `Đã tạo phiếu xuất kho ${slip.slip_code} (Chờ xuất). Vào Kho → Xuất kho để xác nhận trừ tồn.`, slip_code: slip.slip_code, slip_id: slip.id, count: plan.length });
  } catch (err) {
    await client.query('ROLLBACK'); if (gateErrorResponse(res, err)) return; console.error(err);
    if (stockErrorResponse(res, err)) return;
    res.status(500).json({ message: 'Lỗi khi yêu cầu NVL — vui lòng thử lại hoặc báo quản trị.' }); // không trả chi tiết CSDL
  }
  finally { client.release(); }
};

// GET /api/production-orders/:id/material-returns — phần NVL đã xuất còn trả được + các phiếu trả đã lập
exports.materialReturns = async (req, res) => {
  if (notUuid(res, req.params.id)) return;
  if (await denyOutOfScope(req, res, req.params.id)) return;   // S1-21
  try {
    const lines = await orderSources(db, req.params.id);
    const returns = (await db.query(
      `SELECT r.return_code, r.reason, r.note, r.created_by_name, r.created_at, COALESCE(SUM(i.quantity), 0) AS total_qty
         FROM material_returns r LEFT JOIN material_return_items i ON i.return_id = r.id
        WHERE r.production_order_id = $1 GROUP BY r.id ORDER BY r.created_at DESC`, [req.params.id])).rows;
    res.json({ data: { lines, returns } });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi lấy dữ liệu trả NVL' }); }
};

// POST /api/production-orders/:id/material-returns  body { note, items: [{ trx_id, quantity }] } — trả NVL thừa về kho
exports.createMaterialReturn = async (req, res) => {
  if (notUuid(res, req.params.id)) return;
  // NN-1: dòng có nhập số (khác rỗng/0) thì phải hợp lệ; dòng 0/rỗng bỏ qua như trước
  const raw = (Array.isArray(req.body?.items) ? req.body.items : []).filter((x) => x && x.quantity !== undefined && x.quantity !== null && x.quantity !== '' && Number(x.quantity) !== 0);
  for (const x of raw) { const e = qtyError(x.quantity, { label: 'Số lượng trả' }); if (e) return res.status(400).json({ message: e }); }
  const items = raw.map((x) => ({ ...x, quantity: roundQty(x.quantity) }));
  if (!items.length) return res.status(400).json({ message: 'Nhập số lượng trả cho ít nhất 1 dòng.' });
  const client = await db.pool.connect();
  try {
    const poId = req.params.id;
    await client.query('BEGIN');
    await client.query(`SELECT 1 FROM outbound_slips WHERE prod_order_id = $1 ORDER BY id FOR UPDATE`, [poId]);
    const po = (await client.query(`SELECT id, order_code, status, quantity, nvl_strict, close_reason FROM production_orders WHERE id = $1 AND is_deleted = FALSE FOR UPDATE`, [poId])).rows[0];
    if (!po) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' }); }
    if (po.status === 'Đã hủy') { await client.query('ROLLBACK'); return res.status(400).json({ message: 'Lệnh đã Hủy — NVL đã được trả khi hủy lệnh.' }); }
    await assertFree(client, req, poId);
    // D14 — LỆNH ĐÃ ĐÓNG = ĐÃ CHỐT SỔ, không trả NVL được nữa. Chặn MỘT CHIỀU (chủ dự án chốt
    // 2026-12-08): "trả rồi mới đóng" VẪN CHO QUA (bên đóng thấy không còn gì để trả → hao hụt 0,
    // sổ đúng); chỉ chặn "đóng rồi mới trả".
    // Vì sao: khi đóng, phần NVL chưa dùng mà không trả đã được ghi thành HAO HỤT (có lý do, vượt
    // ngưỡng thì phải duyệt). Cho trả thêm sau đó thì kho +N trong khi hao hụt N vẫn nằm đó → sổ
    // THỪA N so với số thực xuất. Bản ghi hao hụt có thể đã được duyệt nên KHÔNG sửa nó; chặn ở
    // đây là chỗ đúng. Người dùng muốn trả thật thì bấm "Hủy hoàn thành" rồi trả.
    // Đọc close_reason SAU khi đã lấy khóa FOR UPDATE ở trên — đọc trước khóa là lại đọc số cũ.
    if (po.close_reason != null) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        code: 'ORDER_CLOSED',
        message: `Lệnh ${po.order_code} đã đóng — bấm "Hủy hoàn thành" trước nếu muốn trả NVL.`,
      });
    }
    const sources = await orderSources(client, poId);
    const byId = new Map(sources.map((r) => [r.trx_id, r]));
    const picks = [];
    const taken = new Map(); // TC8: cộng dồn theo dòng nguồn — tách 1 dòng thành nhiều mục cũng không trả vượt
    for (const it of items) {
      const source = byId.get(it.trx_id);
      if (!source) { await client.query('ROLLBACK'); return res.status(400).json({ message: 'Dòng trả không thuộc lệnh này — vui lòng tải lại.' }); }
      const quantity = Number(it.quantity);
      const sofar = (taken.get(source.trx_id) || 0) + quantity;
      taken.set(source.trx_id, sofar);
      if (!Number.isFinite(quantity) || sofar > remaining(source) + 1e-6) {
        await client.query('ROLLBACK');
        return res.status(400).json({ message: `${source.product_code} ${source.product_name}: chỉ còn trả được ${remaining(source).toLocaleString('vi-VN')}.` });
      }
      picks.push({ source, quantity });
    }
    // Spec 10.13 (lệnh mới): tổng trả mỗi NVL trong phiếu ≤ Còn lại theo QT4 — tính SAU khi đã khóa phiếu + lệnh,
    // nên request đồng thời thứ hai chờ và thấy phần vừa trả. Cùng định nghĩa với màn chi tiết / canComplete.
    if (isNewFlow(po)) {
      const { perMaterial } = await getIssuedState(client, poId);
      const cons = computeConsumption(po, perMaterial, await producedQtyLastStage(client, poId));
      if (cons) {
        const left = new Map(cons.map((c) => [c.product_id, c.remaining]));
        const want = new Map();
        for (const p of picks) want.set(p.source.product_id, (want.get(p.source.product_id) || 0) + p.quantity);
        for (const [pid, q] of want) {
          const can = roundQty(left.get(pid) || 0);
          if (q > can + EPS) {
            const src = picks.find((p) => p.source.product_id === pid).source;
            await client.query('ROLLBACK');
            return res.status(400).json({ message: `${src.product_code} ${src.product_name}: chỉ còn trả được ${can.toLocaleString('vi-VN')} (Còn lại = đã xuất − đã trả − tiêu hao).` });
          }
        }
      }
    }
    // Giảm danh sách cần phần vượt quá chênh lệch sẵn có — nếu không, phần vừa trả sẽ bị tính là "còn thiếu"
    const net = netByProduct(sources);
    const returned = new Map();
    for (const p of picks) returned.set(p.source.product_id, (returned.get(p.source.product_id) || 0) + p.quantity);
    for (const [pid, r] of returned) {
      const plan = (await client.query(`SELECT id, qty FROM production_order_materials WHERE production_order_id = $1 AND material_id = $2 ORDER BY created_at LIMIT 1`, [poId, pid])).rows[0];
      if (!plan) continue;
      const excess = Math.max((net.get(pid) || 0) - Number(plan.qty), 0);
      const cut = Math.max(r - excess, 0);
      if (cut > 0) await client.query(`UPDATE production_order_materials SET qty = GREATEST(qty - $2::numeric, 0) WHERE id = $1`, [plan.id, cut]);
    }
    const code = await postReturn(client, { orderId: poId, reason: `Trả NVL thừa LSX ${po.order_code}`, note: req.body.note || null, picks });
    await syncPendingSlip(client, poId);
    // Lệnh mới đang SX: trả xong phần còn lại mà đã đạt mức đủ → tự Hoàn thành (plan câu hỏi mở 3)
    if (isNewFlow(po) && po.status === 'Đang sản xuất') await recomputeOrder(client, poId);
    await client.query('COMMIT');
    res.status(201).json({ message: `Đã lập phiếu ${code} và nhập NVL về kho.`, return_code: code });
  } catch (err) {
    await client.query('ROLLBACK'); if (gateErrorResponse(res, err)) return; console.error(err);
    if (stockErrorResponse(res, err)) return;
    res.status(500).json({ message: 'Lỗi khi trả NVL' });
  } finally { client.release(); }
};
