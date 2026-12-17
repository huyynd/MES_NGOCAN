// backend/src/modules/production/orderService.js — Tạo / sửa / xóa lệnh sản xuất.
// P2-07 (2026-12-08): tách ra từ productionController.js, CHỈ DỜI code, không sửa.
// productionController.js giữ vai trò mặt tiền, xuất lại đúng các tên cũ.
const db = require('../../core/db');
const { buildSpecKey, legacyAttrs, specsFromBody, cleanSpecs, specValuesLabel } = require('../../core/lib/specs');
const { upUnit } = require('../../core/lib/units');
const { guardDelete } = require('../../core/lib/deleteGuard');
const { applyStock, stockErrorResponse, whOutboundOkSql, whInboundOkSql } = require('../../core/lib/stock');
const { orderSources, remaining, netByProduct, postReturn, materialNeeds, syncPendingSlip } = require('../../core/lib/materialReturns');
const { isNewFlow, RUN_TASK_STATUSES, hasIssuedMaterials, assertCanRun, assertCanRecordOutput, gateErrorResponse, isQtyReached, canComplete, materialsProgress } = require('./materialGate');
const { qtyError, roundQty } = require('../../core/lib/qty');
const { EPS, computeConsumption, getIssuedState, producedQtyLastStage, nonMaterialError, inputCapError, previewInputCap, storedInputKg } = require('./materialGate');

// M04: chuyển trạng thái lệnh SX được phép (đặt tay qua PUT). "Đã hủy" là trạng thái cuối.
const PO_TRANSITIONS = {
  'Chờ duyệt':           ['Đã lên kế hoạch', 'Chờ nguyên vật liệu', 'Đang sản xuất', 'Hoàn thành', 'Đã hủy'],
  'Đã lên kế hoạch':     ['Chờ duyệt', 'Chờ nguyên vật liệu', 'Đang sản xuất', 'Hoàn thành', 'Đã hủy'],
  'Chờ nguyên vật liệu': ['Chờ duyệt', 'Đã lên kế hoạch', 'Đang sản xuất', 'Hoàn thành', 'Đã hủy'],
  'Đang sản xuất':       ['Chờ duyệt', 'Đã lên kế hoạch', 'Chờ nguyên vật liệu', 'Hoàn thành', 'Đã hủy'],
  'Hoàn thành':          ['Đang sản xuất'], // Hoàn thành không hủy được
  'Đã hủy':              [],
};
// Trạng thái "chưa sản xuất / huỷ": lệnh đã có sản lượng nhập kho không được chuyển về (sẽ treo tồn đã nhập).
const PO_NO_STOCK_STATUSES = new Set(['Chờ duyệt', 'Đã lên kế hoạch', 'Đã hủy']);

// L57: lệnh đã có sản lượng nhập kho chưa (theo từng lần — posted_qty của production_tasks).
async function hasPostedStock(conn, poId) {
  const r = await conn.query(
    `SELECT COALESCE(SUM(posted_qty), 0) AS s FROM production_tasks WHERE production_order_id = $1`, [poId]);
  return Number(r.rows[0].s) > 0;
}

// Hủy lệnh: hủy phiếu NVL còn Chờ xuất; phần NVL đã xuất chưa trả nhập lại kho dưới 1 mã phiếu trả TNVL….
// Gọi trong transaction, đã khóa phiếu rồi đến lệnh. Trả về mã phiếu trả, hoặc null nếu không có gì để trả.
async function returnMaterialsOnCancel(client, poId, orderCode) {
  await client.query(`UPDATE outbound_slips SET status = 'Đã hủy' WHERE prod_order_id = $1 AND status = 'Chờ xuất'`, [poId]);
  const picks = (await orderSources(client, poId)).filter((r) => remaining(r) > 1e-6)
    .map((source) => ({ source, quantity: remaining(source) }));
  const code = picks.length ? await postReturn(client, { orderId: poId, reason: `Trả NVL do hủy LSX ${orderCode}`, picks }) : null;
  await client.query(`UPDATE production_orders SET materials_issued = FALSE WHERE id = $1`, [poId]);
  return code;
}

// ===== GHI KHO THEO SỰ KIỆN (thiết kế cuộn BTP — xem docs/ai/plans/2026-10-08-thiet-ke-cuon-btp.md) =====
// Thổi hoàn thành → nhập cuộn vào BTP. Cắt hoàn thành → trừ cuộn BTP (FIFO, ưu tiên lô của lệnh) + nhập bao bì TP.
// Chỉ ghi khi một dòng CHUYỂN sang Hoàn thành mà posted_qty = 0. Dòng hoàn thành bị khóa nên không ghi lại.

// Tính lại planned_qty của 1 dòng đơn = Σ SL các lệnh SX CHƯA hủy/chưa xóa gắn với dòng đó.
// Gọi khi hủy / xóa / sửa lệnh → dòng đơn hiện đúng "còn phải lên kế hoạch" (trước đây chỉ cộng, không trừ).
async function recomputePlannedQty(conn, soItemId) {
  if (!soItemId) return;
  await conn.query(`
    UPDATE sales_order_items it SET
      planned_qty = sub.s,
      is_planned  = (sub.s >= it.quantity)
    FROM (
      SELECT COALESCE(SUM(po.quantity), 0) AS s
      FROM production_orders po
      WHERE po.sales_order_item_id = $1 AND po.is_deleted = FALSE AND po.status <> 'Đã hủy'
    ) sub
    WHERE it.id = $1`, [soItemId]);
}

exports.create = async (req, res) => {
  try {
    const b = req.body;
    if (!b.product_id || !b.quantity) return res.status(400).json({ message: 'Thiếu Sản phẩm hoặc Số lượng' });
    const qtyErr = qtyError(b.quantity);
    if (qtyErr) return res.status(400).json({ message: qtyErr });
    const qty = roundQty(b.quantity);
    const finishing = Array.isArray(b.finishing)
      ? b.finishing.filter(f => f && f.name).map(f => ({ name: f.name, checked: !!f.checked }))
      : [];
    const specs = specsFromBody(b);
    const a = legacyAttrs(specs);
    const group_key = [b.product_id, buildSpecKey(specs)].join('||');
    let priority = b.priority || 'Trung bình';
    if (!b.priority && b.sales_order_id) {
       const so = (await db.query(`SELECT priority FROM sales_orders WHERE id = $1`, [b.sales_order_id])).rows[0];
       if (so && so.priority) priority = so.priority;
    }

    const { rows } = await db.query(
      `INSERT INTO production_orders
         (sales_order_id, customer_id, product_id, quantity, unit,
          specs, spec_key, attr_size, attr_thickness, attr_color, finishing,
          machine_id, planned_date, shift, assigned_team, group_key, due_date, status, note, assigned_worker, priority, mix_ratio, material_type,
          nvl_strict)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,
          TRUE) -- lệnh mới: xuất NVL ngay khi yêu cầu (materialGate.js)
       RETURNING *`,
      [
        b.sales_order_id || null, b.customer_id || null, b.product_id, qty, upUnit(b.unit),
        JSON.stringify(specs), buildSpecKey(specs), a.size || null, a.thickness || null, a.color || null, JSON.stringify(finishing),
        b.machine_id || null, b.planned_date || null, b.shift || null, b.assigned_team || null,
        // Lệnh mới LUÔN "Chờ duyệt" (bỏ qua b.status) — Hoàn thành chỉ suy ra từ sản lượng, Đã lên kế hoạch qua xếp lịch
        group_key, b.due_date || null, 'Chờ duyệt', b.note || null, b.assigned_worker || null, priority,
        JSON.stringify(b.mix_ratio || []), b.material_type || null
      ]
    );
    res.status(201).json(rows[0]);
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi tạo lệnh sản xuất' }); }
};

// S1-23: mọi chốt chặn + lần ghi nằm TRONG MỘT transaction, kiểm LẠI sau khi đã khóa dòng lệnh.
// Trước đây các chốt chặn đọc bằng `db` (không khóa) rồi mới UPDATE → người khác kịp nhập kho /
// xuất NVL giữa lúc kiểm và lúc ghi, nên đổi được sản phẩm / đơn vị / thông số hoặc lùi được trạng
// thái của lệnh vừa có tồn → LỆCH TỒN. Thứ tự khóa: phiếu xuất của lệnh → dòng lệnh (CÙNG thứ tự
// với createMaterialReturn, finish, requestMaterials, closingController.close, remove).
exports.update = async (req, res) => {
  const client = await db.pool.connect();
  try {
    const b = req.body;
    await client.query('BEGIN');
    const bail = async (code, body) => { await client.query('ROLLBACK'); return res.status(code).json(body); };
    await client.query(`SELECT 1 FROM outbound_slips WHERE prod_order_id = $1 ORDER BY id FOR UPDATE`, [req.params.id]);
    await client.query(`SELECT 1 FROM production_orders WHERE id = $1 AND is_deleted = FALSE FOR UPDATE`, [req.params.id]);
    // Không cho sửa NỘI DUNG lệnh đã Hoàn thành/Đã hủy, TRỪ KHI lệnh Hoàn thành mà
    // có công đoạn chưa gán máy/ca/đội/công nhân/thực tế (cần bổ sung).
    const contentKeys = Object.keys(b).filter((k) => k !== 'status');
    let restrictToAssignment = false; // lệnh Hoàn thành: chỉ cho bổ sung máy/ca/đội/công nhân/ghi chú
    let capCheck = false; // trần NVL: chỉ kiểm khi SL / đơn vị THỰC SỰ đổi (form gửi lại đủ trường mỗi lần lưu)
    if (contentKeys.length) {
      const cur = (await client.query(`SELECT id, order_code, nvl_strict, status, product_id, customer_id, quantity, unit, spec_key, specs, sales_order_item_id FROM production_orders WHERE id = $1 AND is_deleted = FALSE`, [req.params.id])).rows[0];
      if (cur && cur.status === 'Đã hủy') {
        return bail(400, { message: `Lệnh đã Hủy — không thể sửa.` });
      }
      // Spec 10.10: lệnh mới đã xuất NVL → không đổi số lượng (định mức/tiêu hao tính theo SL lệnh lúc xuất)
      if (cur && isNewFlow(cur) && b.quantity !== undefined && Number(b.quantity) !== Number(cur.quantity) && await hasIssuedMaterials(client, cur)) {
        return bail(400, { message: `Lệnh ${cur.order_code} đã xuất NVL nên không sửa số lượng được. Muốn làm thêm, hãy tạo lệnh sản xuất mới.` });
      }
      // LSX tạo từ dòng đơn hàng: Sản phẩm / Khách hàng / SL cần SX / Đơn vị KẾ THỪA từ đơn, không sửa ở LSX
      // (sửa ở đây sẽ lệch ngược với đơn: planned_qty của dòng đơn tính theo Σ SL các LSX).
      // Chỉ chặn khi giá trị THỰC SỰ đổi — form vẫn gửi lại đủ trường mỗi lần lưu.
      if (cur && cur.sales_order_item_id) {
        const s = (v) => (v == null ? '' : String(v));
        const changed = [];
        if (b.product_id !== undefined && s(b.product_id) !== s(cur.product_id)) changed.push('sản phẩm');
        if (b.customer_id !== undefined && s(b.customer_id) !== s(cur.customer_id)) changed.push('khách hàng');
        if (b.quantity !== undefined && Number(b.quantity) !== Number(cur.quantity)) changed.push('số lượng cần sản xuất');
        if (b.unit !== undefined && s(b.unit && upUnit(b.unit)) !== s(cur.unit && upUnit(cur.unit))) changed.push('đơn vị');
        if (changed.length) {
          return bail(400, { message: `Lệnh tạo từ đơn hàng — ${changed.join(', ')} kế thừa từ đơn, không sửa ở lệnh sản xuất. Hãy sửa ở đơn hàng (hoặc hủy lệnh rồi lên kế hoạch lại).` });
        }
        // Thông số cũng KẾ THỪA từ dòng đơn: bỏ qua thông số form gửi lên (trước đây form kiểu cũ ghi đè,
        // làm mất Số lớp và gộp "Rộng × Dài" → hàng nhập kho lệch thông số với đơn, phiếu giao không thấy hàng).
        for (const k of ['specs', 'attr_size', 'attr_thickness', 'attr_color']) delete b[k];
      }
      if (cur && cur.status === 'Hoàn thành') {
        // Kiểm tra xem có công đoạn chưa đủ thông tin không
        const { rows: incompleteTasks } = await client.query(
          `SELECT id FROM production_tasks
           WHERE production_order_id = $1
             AND (machine_id IS NULL OR shift IS NULL OR shift = ''
                  OR assigned_team IS NULL OR assigned_team = ''
                  OR assigned_worker IS NULL OR assigned_worker = ''
                  OR actual_qty IS NULL)`,
          [req.params.id]
        );
        if (!incompleteTasks.length) {
          return bail(400, { message: `Lệnh đã Hoàn thành và tất cả công đoạn đã đầy đủ thông tin — không thể sửa.` });
        }
        // Lệnh ĐÃ nhập kho: KHÔNG cho đổi sản phẩm / số lượng (sẽ lệch tồn),
        // chỉ cho bổ sung máy/ca/đội/công nhân/ghi chú.
        if ((b.product_id !== undefined && b.product_id !== cur.product_id) ||
            (b.quantity !== undefined && Number(b.quantity) !== Number(cur.quantity))) {
          return bail(400, { message: 'Lệnh đã Hoàn thành (đã nhập kho) — chỉ được bổ sung máy/ca/đội/công nhân/ghi chú, KHÔNG được đổi sản phẩm hoặc số lượng.' });
        }
        restrictToAssignment = true;
      }
      capCheck = !!cur && !restrictToAssignment
        && ((b.quantity !== undefined && Number(b.quantity) !== Number(cur.quantity))
          || (b.unit !== undefined && (upUnit(b.unit) || '') !== (upUnit(cur.unit) || '')));
      // L57: lệnh (chưa Hoàn thành) đã có sản lượng nhập kho → KHÔNG đổi sản phẩm / đơn vị / thông số.
      // syncOrderInventory nhập kho theo product_id + specs HIỆN TẠI của lệnh và chỉ nhớ posted_qty:
      // đổi giữa chừng thì phần đã nhập nằm ở SP cũ, còn mọi điều chỉnh sau đó cộng/trừ vào SP mới → lệch kho.
      // Chỉ chặn khi giá trị THỰC SỰ đổi (form gửi lại đủ trường mỗi lần lưu). Đổi SL vẫn được.
      if (cur && !restrictToAssignment && await hasPostedStock(client, req.params.id)) {
        const changed = [];
        if (b.product_id !== undefined && b.product_id !== cur.product_id) changed.push('sản phẩm');
        if (b.unit !== undefined && cur.unit != null && upUnit(b.unit) !== upUnit(cur.unit)) changed.push('đơn vị');
        const specKeys = ['specs', 'attr_size', 'attr_thickness', 'attr_color'];
        if (specKeys.some((k) => b[k] !== undefined)) {
          const curKey = cur.spec_key != null ? cur.spec_key : buildSpecKey(cur.specs || {});
          if (buildSpecKey(specsFromBody(b, cur.specs)) !== curKey) changed.push('thông số');
        }
        if (changed.length) {
          return bail(400, { message: `Lệnh đã có sản lượng nhập kho — không đổi được ${changed.join(', ')}. Hãy đưa SL thực các lần về 0 (kho tự trừ lại) rồi mới đổi, hoặc tạo lệnh mới.` });
        }
      }
    }
    // M04: chuyển trạng thái theo bảng PO_TRANSITIONS — áp cả khi body CHỈ có `status`
    // (trước đây khối kiểm ở trên bỏ qua `status` → mở lại được lệnh "Đã hủy", đưa lệnh đã nhập kho về
    // "Chờ duyệt" rồi xoá). Lệnh đã có sản lượng nhập kho không lùi về trạng thái "chưa sản xuất" / huỷ.
    if (b.status !== undefined) {
      const cur = (await client.query(`SELECT id, order_code, status, nvl_strict FROM production_orders WHERE id = $1 AND is_deleted = FALSE`, [req.params.id])).rows[0];
      if (!cur) return bail(404, { message: 'Không tìm thấy lệnh sản xuất' });
      if (b.status !== cur.status) {
        // Lệnh mới đã Hoàn thành chỉ mở lại qua "Hủy hoàn thành" dòng phân công (Nhật ký T12) — không đổi tay trạng thái
        if (isNewFlow(cur) && cur.status === 'Hoàn thành') {
          return bail(400, { message: `Lệnh ${cur.order_code} đã hoàn thành — không đổi trạng thái được. Nếu cần làm tiếp, nhờ Admin bấm "Hủy hoàn thành" ở dòng phân công của lệnh.` });
        }
        if (b.status === 'Đang sản xuất') await assertCanRun(client, cur); // QT2
        if (!(PO_TRANSITIONS[cur.status] || []).includes(b.status)) {
          return bail(400, { message: `Không thể chuyển trạng thái lệnh "${cur.status}" → "${b.status}".` });
        }
        if (PO_NO_STOCK_STATUSES.has(b.status) && await hasPostedStock(client, req.params.id)) {
          return bail(400, { message: `Lệnh đã có sản lượng nhập kho — không chuyển về "${b.status}" được. Hãy đưa SL thực các lần về 0 (kho tự trừ lại) trước.` });
        }
      }
    }
    // Kho nay ghi theo SỰ KIỆN (khi từng dòng phân công hoàn thành — completeTasks). Nếu cho đặt tay
    // lệnh sang 'Hoàn thành' qua đây, lệnh sẽ mang trạng thái Hoàn thành mà KHÔNG ghi kho (tồn thiếu).
    // Trạng thái 'Hoàn thành' cấp lệnh chỉ được suy ra tự động từ các dòng đã hoàn thành (recomputeOrder).
    if (b.status === 'Hoàn thành') {
      return bail(400, { message: 'Không đặt tay trạng thái lệnh sang "Hoàn thành". Hãy hoàn thành từng dòng phân công ở màn chi tiết lệnh (nút "Hoàn thành"); lệnh sẽ tự chuyển Hoàn thành khi đủ sản lượng.' });
    }
    // Khi lệnh đã Hoàn thành: CHỈ cho phép các trường bổ sung bên dưới (không đụng SP/SL/thông số).
    const ASSIGNMENT_ONLY = new Set(['machine_id', 'shift', 'assigned_team', 'assigned_worker', 'planned_date', 'note', 'status']);
    const fields = ['sales_order_id','customer_id','product_id','quantity','unit',
      'machine_id','planned_date','shift','assigned_team','assigned_worker','due_date','status','note','priority','mix_ratio','material_type'];
    const cols = [], vals = []; let i = 1;
    for (const f of fields) {
      if (b[f] === undefined) continue;
      if (restrictToAssignment && !ASSIGNMENT_ONLY.has(f)) continue; // lệnh Hoàn thành: bỏ qua field không được phép sửa
      cols.push(`${f} = $${i++}`); vals.push(f === 'unit' ? upUnit(b[f]) : (b[f] === '' ? null : (f === 'mix_ratio' ? JSON.stringify(b[f]) : b[f])));
    }
    if (b.finishing !== undefined && !restrictToAssignment) {
      const finishing = Array.isArray(b.finishing) ? b.finishing.filter(f => f && f.name).map(f => ({ name: f.name, checked: !!f.checked })) : [];
      cols.push(`finishing = $${i++}::jsonb`); vals.push(JSON.stringify(finishing));
    }
    if (!restrictToAssignment && (b.specs !== undefined || b.attr_size !== undefined || b.attr_thickness !== undefined || b.attr_color !== undefined)) {
      // Client cũ chỉ gửi attr_* → giữ các thông số đang có mà attr_* không mang (Số lớp…)
      const curSpecs = b.specs === undefined
        ? (await client.query(`SELECT specs FROM production_orders WHERE id = $1`, [req.params.id])).rows[0]?.specs
        : null;
      const specs = specsFromBody(b, curSpecs);
      const a = legacyAttrs(specs);
      cols.push(`specs = $${i++}::jsonb`); vals.push(JSON.stringify(specs));
      cols.push(`spec_key = $${i++}`); vals.push(buildSpecKey(specs));
      cols.push(`attr_size = $${i++}`); vals.push(a.size || null);
      cols.push(`attr_thickness = $${i++}`); vals.push(a.thickness || null);
      cols.push(`attr_color = $${i++}`); vals.push(a.color || null);
      cols.push(`group_key = $${i++}`); vals.push([b.product_id || '', buildSpecKey(specs)].join('||'));
    }
    if (!cols.length) return bail(400, { message: 'Không có trường để cập nhật' });
    const updateSql = `UPDATE production_orders SET ${cols.join(', ')} WHERE id = $${i} AND is_deleted = FALSE RETURNING *`;
    const updateVals = [...vals, req.params.id];
    let rows, materialReturn = null;
    if (b.status === 'Đã hủy') {
      // Hủy + trả NVL: kiểm lại điều kiện SAU KHI ĐÃ KHÓA (khóa lấy ở đầu hàm).
      const po = (await client.query(
        `SELECT order_code, status FROM production_orders WHERE id = $1 AND is_deleted = FALSE`, [req.params.id])).rows[0];
      const blocked = !po ? [404, 'Không tìm thấy lệnh sản xuất']
        : po.status === 'Hoàn thành' ? [400, 'Lệnh đã Hoàn thành — không hủy được.']
        : await hasPostedStock(client, req.params.id) ? [400, 'Lệnh đã có sản lượng nhập kho — không hủy được. Hãy đưa SL thực các lần về 0 (kho tự trừ lại) trước.'] : null;
      if (blocked) return bail(blocked[0], { message: blocked[1] });
      if (po.status !== 'Đã hủy') materialReturn = await returnMaterialsOnCancel(client, req.params.id, po.order_code);
      rows = (await client.query(updateSql, updateVals)).rows;
    } else {
      rows = (await client.query(updateSql, updateVals)).rows;
      if (capCheck) {
        // Đổi SL / đơn vị: kiểm lại trần NVL đầu vào (lệnh nvl_strict) trong cùng transaction — vượt thì ROLLBACK + 400.
        // (Nhánh 'Đã hủy' ở trên CỐ Ý không kiểm trần: hủy lệnh không tăng NVL, phải luôn hủy được.)
        const capErr = rows.length ? await inputCapError(client, req.params.id) : null;
        if (capErr) return bail(400, { message: capErr });
      }
    }
    if (!rows.length) return bail(404, { message: 'Không tìm thấy lệnh sản xuất' });
    // Hủy lệnh hoặc đổi SL → tính lại planned_qty của dòng đơn gắn với lệnh
    await recomputePlannedQty(client, rows[0].sales_order_item_id);
    await client.query('COMMIT');
    res.json({ ...rows[0], material_return_code: materialReturn });
  } catch (err) {
    await client.query('ROLLBACK');
    if (gateErrorResponse(res, err)) return;
    if (stockErrorResponse(res, err)) return;
    console.error(err); res.status(500).json({ message: 'Lỗi khi cập nhật' });
  } finally { client.release(); }
};

// S1-23: mọi chốt chặn + lần ghi nằm TRONG MỘT transaction, kiểm LẠI sau khi đã khóa dòng lệnh.
// Trước đây 4 câu đọc rời không khóa → người khác kịp xuất NVL / nhập kho giữa lúc kiểm và lúc ghi,
// xóa được lệnh đã có tồn hoặc đã xuất NVL → tồn / NVL mồ côi.
// Thứ tự khóa: phiếu xuất của lệnh → dòng lệnh (CÙNG thứ tự với createMaterialReturn, finish,
// requestMaterials, closingController.close — đổi thứ tự là deadlock).
exports.remove = async (req, res) => {
  const client = await db.pool.connect();
  try {
    const poId = req.params.id;
    await client.query('BEGIN');
    const bail = async (code, message) => { await client.query('ROLLBACK'); return res.status(code).json({ message }); };
    await client.query(`SELECT 1 FROM outbound_slips WHERE prod_order_id = $1 ORDER BY id FOR UPDATE`, [poId]);
    const po = (await client.query(
      `SELECT sales_order_item_id, materials_issued FROM production_orders
        WHERE id = $1 AND is_deleted = FALSE FOR UPDATE`, [poId])).rows[0];
    if (!po) return bail(404, 'Không tìm thấy lệnh sản xuất');

    // M04: lệnh đã có sản lượng nhập kho thì không xoá (dù đang ở trạng thái nào) — tồn đã nhập sẽ mồ côi.
    if (await hasPostedStock(client, poId)) {
      return bail(400, 'Lệnh đã có sản lượng nhập kho — không xoá được. Hãy đưa SL thực các lần về 0 (kho tự trừ lại) trước.');
    }
    // Đã yêu cầu / xuất NVL: phải Hủy lệnh trước để hệ thống xử lý phiếu và trả NVL (xóa thẳng sẽ mất NVL)
    if (po.materials_issued) {
      return bail(400, 'Lệnh đã yêu cầu / xuất NVL — vui lòng Hủy lệnh trước (hệ thống tự trả NVL), rồi mới xóa.');
    }
    const g = await guardDelete('production_orders', poId, {
      conn: client, // kiểm trạng thái TRONG transaction, sau khi đã khóa dòng
      allow: ['Đã hủy', 'Chờ duyệt'],
      message: 'Không thể xóa lệnh đang sản xuất / đã lên kế hoạch / đã hoàn thành. Chỉ xóa được lệnh ở trạng thái "Đã hủy" (hoặc "Chờ duyệt" chưa lên lịch). Vui lòng hủy lệnh trước.',
    });
    if (g.notFound) return bail(404, 'Không tìm thấy lệnh sản xuất');
    if (g.blocked) return bail(400, g.message);

    const { rowCount } = await client.query(
      `UPDATE production_orders SET is_deleted = TRUE WHERE id = $1 AND is_deleted = FALSE`, [poId]);
    if (!rowCount) return bail(404, 'Không tìm thấy lệnh sản xuất');
    await recomputePlannedQty(client, po.sales_order_item_id); // trừ lại planned_qty của dòng đơn
    await client.query('COMMIT');
    res.json({ message: 'Đã xóa lệnh sản xuất' });
  } catch (err) {
    await client.query('ROLLBACK'); console.error(err); res.status(500).json({ message: 'Lỗi khi xóa' });
  } finally { client.release(); }
};

/* ===== Phân công sản xuất (chia lệnh nhỏ theo công đoạn + sản lượng) ===== */
