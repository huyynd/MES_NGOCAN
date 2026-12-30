// backend/controllers/salesOrderController.js — Đơn hàng + dòng hàng (xuất phiếu)
const db = require('../../core/db');
const { stockAvailability } = require('../../core/lib/availability');
const { buildSpecKey, legacyAttrs, specsFromBody } = require('../../core/lib/specs');
const { upUnit } = require('../../core/lib/units');
const { guardDelete, findDependent } = require('../../core/lib/deleteGuard');
const { lsxProgressByItems } = require('../../core/lib/lsxProgress');
const { gateErrorResponse } = require('../../core/lib/gateError');
const { assertFree: assertProductionFree } = require('../../core/lib/orderLock');
const { orderLock } = require('./salesLocks');
const { lockErrorResponse } = require('../../core/lib/editLock');

// Trạng thái hợp lệ (khớp CHECK sales_orders_status_check) — chặn status rác → 500
const ORDER_STATUSES = ['Mới', 'Đang sản xuất', 'Hoàn thành sản xuất', 'Chuyển hàng 1 phần', 'Đang vận chuyển',
  'Đã vận chuyển, chưa thanh toán', 'Đã thanh toán', 'Hoàn thành', 'Đã hủy'];

exports.list = async (req, res) => {
  try {
    const where = ['so.is_deleted = FALSE'];
    const params = []; let i = 1;
    const { q, status, customer_id } = req.query;
    if (status) { where.push(`so.status = $${i++}`); params.push(status); }
    if (customer_id) { where.push(`so.customer_id = $${i++}`); params.push(customer_id); }
    if (q) { where.push(`(so.order_code ILIKE $${i} OR c.name ILIKE $${i})`); params.push(`%${q}%`); i++; }
    const { rows } = await db.query(`
      SELECT so.*, c.name AS customer_name, c.phone AS customer_phone,
             (SELECT COUNT(*)::int FROM sales_order_items it WHERE it.sales_order_id = so.id) AS item_count,
             (SELECT COALESCE(SUM(it.quantity),0) FROM sales_order_items it WHERE it.sales_order_id = so.id) AS total_qty,
             (SELECT COALESCE(SUM(it.unit_price*it.quantity),0) FROM sales_order_items it WHERE it.sales_order_id = so.id) AS total_amount
      FROM sales_orders so JOIN customers c ON c.id = so.customer_id
      WHERE ${where.join(' AND ')} ORDER BY so.created_at DESC`, params);
    if (!canViewAmounts(req)) rows.forEach((r) => { delete r.total_amount; }); // ẩn tổng tiền nếu không có quyền
    res.json({ data: rows });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi lấy danh sách đơn hàng' }); }
};

// Tính NVL cho 1 dòng đơn: định mức (theo BOM × SL dòng), tồn kho, cần bổ sung, đã dùng cho đơn.
async function lineMaterials(it) {
  const bom = (await db.query(
    `SELECT id, output_quantity FROM boms WHERE product_id=$1 AND is_deleted=FALSE AND status='Hoạt động' ORDER BY created_at DESC LIMIT 1`,
    [it.product_id])).rows[0];
  if (!bom) return [];
  const factor = Number(it.quantity) / (Number(bom.output_quantity) || 1);
  const lines = (await db.query(
    `SELECT bl.material_id, bl.quantity, bl.unit, p.product_code, p.product_name
     FROM bom_lines bl JOIN products p ON p.id=bl.material_id WHERE bl.bom_id=$1 ORDER BY bl.line_no`, [bom.id])).rows;
  const usedRows = (await db.query(
    `SELECT mu.material_id, COALESCE(SUM(mu.qty),0)::numeric AS used
     FROM production_material_usage mu
     JOIN production_orders po ON po.id = mu.production_order_id
     WHERE po.sales_order_item_id = $1 AND po.is_deleted = FALSE
     GROUP BY mu.material_id`, [it.id])).rows;
  const usedMap = Object.fromEntries(usedRows.map((r) => [r.material_id, Number(r.used)]));
  const avail = await stockAvailability(db, lines.map((l) => l.material_id));
  return Promise.all(lines.map(async (l) => {
    const required = Number(l.quantity) * factor;
    const onHand = avail.get(String(l.material_id)).available; // khả dụng
    const used = usedMap[l.material_id] || 0;
    return {
      material_id: l.material_id, material_code: l.product_code, material_name: l.product_name, unit: l.unit,
      required, on_hand: onHand, to_replenish: Math.max(0, required - onHand), used,
    };
  }));
}

// Quyền xem thông tin tiền của Đơn hàng (đơn giá / thành tiền / tổng đơn)
// Quyền xem tiền ở Đơn hàng — helper dùng chung (gate theo quyền 'orders')
const { canViewAmounts: canViewAmountsBase, moneyNoteFilter } = require('../../core/lib/money');
const canViewAmounts = (req) => canViewAmountsBase(req, 'orders');

exports.getById = async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT so.*, c.name AS customer_name, c.phone AS customer_phone, c.address AS customer_address
      FROM sales_orders so JOIN customers c ON c.id = so.customer_id
      WHERE so.id = $1 AND so.is_deleted = FALSE`, [req.params.id]);
    if (!rows.length) return res.status(404).json({ message: 'Không tìm thấy đơn hàng' });
    const items = await db.query(`
      SELECT it.*, p.product_name, p.product_code
      FROM sales_order_items it JOIN products p ON p.id = it.product_id
      WHERE it.sales_order_id = $1 ORDER BY p.product_code`, [req.params.id]);
    const showAmt = canViewAmounts(req);
    const totalAmount = items.rows.reduce((s, it) => s + Number(it.unit_price || 0) * Number(it.quantity || 0), 0);
    // Làm giàu từng dòng: lệnh SX + tag NVL (định mức / tồn / cần bổ sung / đã dùng)
    const lsxByItem = await lsxProgressByItems(db, items.rows.map((it) => it.id));
    const enriched = await Promise.all(items.rows.map(async (it) => {
      const orders = lsxByItem.get(it.id) || [];
      const materials = await lineMaterials(it);
      const row = { ...it, production_orders: orders, materials };
      if (showAmt) row.amount = Number(it.unit_price || 0) * Number(it.quantity || 0);
      else { delete row.unit_price; row.amount = undefined; } // ẩn giá phía server nếu không có quyền
      return row;
    }));
    // R6: thông tin cho nút "Đóng" / "Hủy hoàn thành" (quyền, khoảng ngày, lệnh SX còn chặn) — đội E
    // làm mờ nút + ghi chú từ đây, không cần API riêng.
    const info = await closeInfo(req, req.params.id);
    res.json({ ...rows[0], items: enriched, ...info, ...(showAmt ? { total_amount: totalAmount } : {}) });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi lấy chi tiết đơn hàng' }); }
};

// Đơn hàng + dòng hàng của 1 khách (chỉ để xem ở màn khách hàng)
exports.byCustomer = async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT so.id, so.order_code, so.order_date, so.due_date, so.status
      FROM sales_orders so
      WHERE so.customer_id = $1 AND so.is_deleted = FALSE
      ORDER BY so.created_at DESC`, [req.params.id]);
    if (rows.length) {
      const ids = rows.map((r) => r.id);
      const items = await db.query(`
        SELECT it.sales_order_id, it.quantity, it.unit, it.specs, it.attr_size, it.attr_thickness, it.attr_color,
               p.product_code, p.product_name
        FROM sales_order_items it JOIN products p ON p.id = it.product_id
        WHERE it.sales_order_id = ANY($1) ORDER BY p.product_code`, [ids]);
      const byOrder = {};
      items.rows.forEach((it) => { (byOrder[it.sales_order_id] = byOrder[it.sales_order_id] || []).push(it); });
      rows.forEach((r) => { r.items = byOrder[r.id] || []; });
    }
    res.json({ data: rows });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi lấy đơn hàng của khách' }); }
};

// Đơn hàng của 1 khách CÓ THỂ GIAO: trạng thái đang/đã SX hoặc đang giao dở, và còn SL chưa giao > 0
exports.deliverableOrders = async (req, res) => {
  try {
    const { rows } = await db.query(`
      SELECT so.id, so.order_code, so.order_date, so.due_date, so.status,
             (SELECT COALESCE(SUM(it.quantity),0) FROM sales_order_items it WHERE it.sales_order_id = so.id) AS ordered_total,
             (SELECT COALESCE(SUM(COALESCE(di.actual_quantity, di.quantity) - di.returned_qty),0) FROM delivery_note_items di
                JOIN delivery_notes dn ON dn.id = di.delivery_note_id
                JOIN sales_order_items it2 ON it2.id = di.sales_order_item_id
                WHERE it2.sales_order_id = so.id AND ${moneyNoteFilter('dn')}) AS delivered_total
      FROM sales_orders so
      WHERE so.customer_id = $1 AND so.is_deleted = FALSE
        AND so.close_reason IS NULL   -- R6: đơn đã đóng thì dòng chưa giao KHÔNG còn ở "Hàng giao được"
        AND so.status IN ('Đang sản xuất','Hoàn thành sản xuất','Chuyển hàng 1 phần','Đang vận chuyển')
      ORDER BY so.created_at DESC`, [req.params.id]);
    const data = rows
      .map((r) => ({ ...r, remaining_total: Number(r.ordered_total) - Number(r.delivered_total) }))
      .filter((r) => r.remaining_total > 1e-6);
    res.json({ data });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi lấy đơn giao được' }); }
};

const numOrNull = (v) => (v === '' || v == null ? null : v);

// Kiểm dòng hàng có chọn sản phẩm: SL là số > 0, đơn giá (nếu gửi) là số ≥ 0. Trả thông báo lỗi hoặc null.
// Đơn giá bỏ trống = NV không có quyền tiền → không gửi, hợp lệ.
function itemsError(items) {
  const list = Array.isArray(items) ? items : [];
  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    if (!it || !it.product_id) continue;
    const q = Number(it.quantity);
    if (it.quantity === '' || it.quantity == null || !Number.isFinite(q) || q <= 0) return `Dòng ${i + 1}: Số lượng phải là số lớn hơn 0.`;
    if (it.unit_price !== undefined && it.unit_price !== '' && it.unit_price !== null) {
      const p = Number(it.unit_price);
      if (!Number.isFinite(p) || p < 0) return `Dòng ${i + 1}: Đơn giá phải là số không âm.`;
    }
  }
  return null;
}

// UPSERT dòng hàng: giữ id cũ (không xóa-tạo lại) để bảo toàn ngày thực tế + liên kết lệnh SX.
async function saveItems(client, req, orderId, items) {
  const list = (Array.isArray(items) ? items : []).filter((x) => x && x.product_id && x.quantity);
  const keepIds = list.filter((x) => x.id).map((x) => x.id);
  // Xóa các dòng bị bỏ khỏi form (dòng còn giữ thì cập nhật)
  if (keepIds.length) await client.query(`DELETE FROM sales_order_items WHERE sales_order_id = $1 AND id <> ALL($2::uuid[])`, [orderId, keepIds]);
  else await client.query(`DELETE FROM sales_order_items WHERE sales_order_id = $1`, [orderId]);

  for (const it of list) {
    const specs = specsFromBody(it);
    const a = legacyAttrs(specs);
    // Đơn giá: undefined/'' (người dùng không có quyền tiền → không gửi) ⇒ null để COALESCE giữ giá cũ, không ghi đè
    const priceVal = (it.unit_price === undefined || it.unit_price === '' || it.unit_price === null) ? null : Number(it.unit_price);
    const base = [it.product_id, it.quantity, upUnit(it.unit), JSON.stringify(specs), buildSpecKey(specs),
    a.size, a.thickness, a.color, numOrNull(it.core_weight), numOrNull(it.total_weight), it.note || null,
    it.planned_start_date || null, it.planned_end_date || null, it.material_type || null, JSON.stringify(it.mix_ratio || []), priceVal];
    if (it.id) {
      await client.query(
        `UPDATE sales_order_items SET product_id=$1, quantity=$2, unit=$3, specs=$4::jsonb, spec_key=$5,
           attr_size=$6, attr_thickness=$7, attr_color=$8, core_weight=$9, total_weight=$10, note=$11,
           planned_start_date=$12, planned_end_date=$13, material_type=$14, mix_ratio=$15::jsonb,
           unit_price=COALESCE($16, unit_price)
         WHERE id=$17 AND sales_order_id=$18`, [...base, it.id, orderId]);
      // LSX kế thừa thông số từ dòng đơn: lệnh CHƯA nhập kho đi theo thông số mới
      // (lệnh đã nhập kho giữ nguyên — đổi giữa chừng sẽ lệch tồn, xem L57 ở productionController).
      const hit = await client.query(
        `UPDATE production_orders SET specs=$1::jsonb, spec_key=$2, attr_size=$3, attr_thickness=$4, attr_color=$5,
           group_key = product_id::text || '||' || $2
         WHERE sales_order_item_id=$6 AND is_deleted=FALSE AND COALESCE(posted_qty,0)=0
           AND status NOT IN ('Hoàn thành','Đã hủy') AND spec_key IS DISTINCT FROM $2 RETURNING id, order_code`,
        [JSON.stringify(specs), buildSpecKey(specs), a.size, a.thickness, a.color, it.id]);
      // Lệnh đang có người sửa: báo và hủy cả lần lưu đơn, tránh hai bên đè thông số của nhau
      for (const po of hit.rows) await assertProductionFree(client, req, po.id, `lệnh ${po.order_code} của đơn này`);
    } else {
      await client.query(
        `INSERT INTO sales_order_items
           (sales_order_id, product_id, quantity, unit, specs, spec_key, attr_size, attr_thickness, attr_color,
            core_weight, total_weight, note, planned_start_date, planned_end_date, material_type, mix_ratio, unit_price)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,COALESCE($17::numeric,0))`,
        [orderId, ...base]);
    }
  }
}

exports.create = async (req, res) => {
  const client = await db.pool.connect();
  try {
    const b = req.body;
    if (!b.customer_id) return res.status(400).json({ message: 'Vui lòng chọn Khách hàng' });
    if (!Array.isArray(b.items) || !b.items.filter(x => x.product_id && x.quantity).length)
      return res.status(400).json({ message: 'Đơn hàng cần ít nhất 1 dòng hàng hợp lệ' });
    const itemErr = itemsError(b.items);
    if (itemErr) return res.status(400).json({ message: itemErr });
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO sales_orders (customer_id, order_date, due_date, status, note, material_type, priority, mix_ratio, has_vat)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      // Đơn mới LUÔN "Mới" (bỏ qua b.status) — các trạng thái sau đi theo sản xuất / giao hàng
      [b.customer_id, b.order_date || new Date(), b.due_date || null, 'Mới', b.note || null, b.material_type || null, b.priority || 'Trung bình', JSON.stringify(b.mix_ratio || []),
       b.has_vat !== false]); // mặc định CÓ VAT (như trước); chỉ false khi bỏ tick
    await saveItems(client, req, rows[0].id, b.items);
    await client.query('COMMIT');
    res.status(201).json(rows[0]);
  } catch (err) { await client.query('ROLLBACK'); console.error(err); res.status(500).json({ message: 'Lỗi khi tạo đơn hàng' }); }
  finally { client.release(); }
};

// B1: đơn còn phiếu giao (chưa hủy) hoặc LSX chưa hủy thì KHÔNG được hủy / xóa — trả thông báo hoặc null.
const ORDER_DEPENDENTS = [
  {
    sql: `SELECT DISTINCT dn.note_code AS code FROM delivery_note_items di
          JOIN delivery_notes dn ON dn.id = di.delivery_note_id
          JOIN sales_order_items it ON it.id = di.sales_order_item_id
          WHERE it.sales_order_id = $1 AND dn.is_deleted = FALSE AND dn.status <> 'Đã hủy' ORDER BY 1`,
    message: (rows) => `Đơn đã có phiếu giao (${rows.map((r) => r.code).join(', ')}) — không thể hủy / xóa. Hãy hủy hoặc xóa phiếu giao trước.`,
  },
  {
    sql: `SELECT order_code AS code FROM production_orders
          WHERE sales_order_id = $1 AND is_deleted = FALSE AND status <> 'Đã hủy' ORDER BY 1`,
    message: (rows) => `Đơn đã có lệnh sản xuất chưa hủy (${rows.map((r) => r.code).join(', ')}) — không thể hủy / xóa. Hãy hủy lệnh sản xuất trước.`,
  },
];

exports.update = async (req, res) => {
  const client = await db.pool.connect();
  try {
    const b = req.body;
    const itemErr = b.items !== undefined ? itemsError(b.items) : null;
    if (itemErr) return res.status(400).json({ message: itemErr });
    if (b.status !== undefined) {
      const cur = (await client.query(`SELECT status FROM sales_orders WHERE id = $1 AND is_deleted = FALSE`, [req.params.id])).rows[0];
      if (!cur) return res.status(404).json({ message: 'Không tìm thấy đơn hàng' });
      if (b.status !== cur.status) {
        if (!ORDER_STATUSES.includes(b.status)) return res.status(400).json({ message: `Trạng thái "${b.status}" không hợp lệ.` });
        // Đơn đã hủy chỉ được khôi phục về "Mới"
        if (cur.status === 'Đã hủy' && b.status !== 'Mới') return res.status(400).json({ message: 'Đơn đã hủy chỉ có thể khôi phục về trạng thái "Mới".' });
        if (b.status === 'Đã hủy') {
          const dep = await findDependent(req.params.id, ORDER_DEPENDENTS);
          if (dep) return res.status(400).json({ message: dep });
        }
      }
    }
    await client.query('BEGIN');
    // R6: đơn đã đóng thủ công thì KHÔNG sửa được — sửa SL đặt / dòng hàng sau khi đóng sẽ làm sai
    // số chốt unshipped_qty / unshipped_amount. Muốn sửa thì "Hủy hoàn thành" trước.
    const closed = (await client.query(
      `SELECT order_code FROM sales_orders WHERE id = $1 AND is_deleted = FALSE AND close_reason IS NOT NULL`,
      [req.params.id])).rows[0];
    if (closed) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: `Đơn ${closed.order_code} đã đóng — "Hủy hoàn thành" đơn trước khi sửa.`, code: 'ORDER_CLOSED' });
    }
    const fields = ['customer_id', 'order_date', 'due_date', 'status', 'note', 'material_type', 'priority', 'mix_ratio', 'has_vat'];
    const cols = [], vals = []; let i = 1;
    for (const f of fields) if (b[f] !== undefined) {
      cols.push(`${f} = $${i++}`);
      vals.push(f === 'has_vat' ? b[f] !== false : b[f] === '' ? null : (f === 'mix_ratio' ? JSON.stringify(b[f]) : b[f]));
    }
    if (cols.length) {
      const r = await client.query(`UPDATE sales_orders SET ${cols.join(', ')} WHERE id = $${i} AND is_deleted = FALSE RETURNING id`, [...vals, req.params.id]);
      if (!r.rows.length) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Không tìm thấy đơn hàng' }); }
    }
    if (b.items !== undefined) await saveItems(client, req, req.params.id, b.items);
    await client.query('COMMIT');
    res.json({ message: 'Đã cập nhật đơn hàng' });
  } catch (err) { await client.query('ROLLBACK'); if (gateErrorResponse(res, err)) return; console.error(err); res.status(500).json({ message: 'Lỗi khi cập nhật' }); }
  finally { client.release(); }
};

exports.remove = async (req, res) => {
  try {
    const g = await guardDelete('sales_orders', req.params.id, {
      allow: ['Mới', 'Đã hủy'],
      message: 'Không thể xóa đơn hàng đang xử lý. Chỉ xóa được đơn "Mới" hoặc "Đã hủy" — vui lòng chuyển đơn sang "Đã hủy" trước, rồi mới xóa.',
      dependents: ORDER_DEPENDENTS,
    });
    if (g.notFound) return res.status(404).json({ message: 'Không tìm thấy đơn hàng' });
    if (g.blocked) return res.status(400).json({ message: g.message });

    const { rowCount } = await db.query(`UPDATE sales_orders SET is_deleted = TRUE WHERE id = $1 AND is_deleted = FALSE`, [req.params.id]);
    if (!rowCount) return res.status(404).json({ message: 'Không tìm thấy đơn hàng' });
    res.json({ message: 'Đã xóa đơn hàng' });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi xóa' }); }
};

// ───────────────────────────────────────────────────────────────────────────────
// R6 — ĐÓNG ĐƠN HÀNG GIAO THIẾU (Đội C)
// Quyết định 14: CHỈ MỘT thao tác "Đóng" + close_reason + ghi chú. Không có cờ "giao thiếu" riêng.
// Luồng này TUYỆT ĐỐI KHÔNG gọi applyStock và không sinh dòng inventory_transactions (tiêu chí 14):
// thành phẩm dư khách không lấy vẫn nằm nguyên ở kho, chỉ thôi bị ràng buộc với đơn (dòng chưa giao
// rời khỏi "Hàng giao được") nên tự nhiên thành tồn tự do, bán cho khách khác bằng phiếu giao mới.
// Công nợ KHÔNG đổi (R7): vẫn = SL thực giao × đơn giá, nguồn duy nhất là receivableTotals().
const { hasAppPerm } = require('../../core/requireAuth');
const { currentUser } = require('../../core/requestContext');
// Khoảng ngày chốt cuối tháng: hàm dùng chung do Đội B viết (core/lib/monthClose.js) — không nhân bản.
const { assertCloseWindow, closeWindowOpen, closeWindowErrorResponse, logSalesOrderClosing } = require('../../core/lib/monthClose');
// Quy tắc trạng thái đơn theo LSX: tách từ recomputeOrder, do Đội B viết (core/lib/orderStatus.js).
const { statusFromProductionOrders } = require('../../core/lib/orderStatus');
// Trạng thái đơn theo GIAO HÀNG: dùng lại đúng hàm của phiếu giao, không chép công thức.
const { updateOrderStatusAfterDelivery } = require('./deliveryController');

const CLOSE_REASONS = ['du_dung_sai', 'khach_khong_lay', 'khac'];
const CLOSE_NOTE_MAX = 500;
const NO_PERM = 'Bạn không có quyền thực hiện thao tác này';

// Ghi chú đóng / mở đơn: NFC → trim → rỗng thành null. Trả { value } hoặc { error }.
function cleanCloseNote(v) {
  if (v === undefined || v === null) return { value: null };
  if (typeof v !== 'string') return { error: 'Ghi chú không hợp lệ.' };
  const s = v.normalize('NFC').trim();
  if (!s) return { value: null };
  if ([...s].length > CLOSE_NOTE_MAX) return { error: `Ghi chú quá dài (tối đa ${CLOSE_NOTE_MAX} ký tự).` };
  return { value: s };
}

// SL đặt / đã giao / chưa giao của từng dòng đơn. "Đã giao" chỉ tính phiếu đã giao (moneyNoteFilter) —
// KHÔNG tự viết điều kiện trạng thái phiếu. Giao vượt → chưa giao kẹp về 0 (giao vượt chỉ cảnh báo).
async function unshippedLines(conn, salesOrderId) {
  const { rows } = await conn.query(`
    SELECT it.id, it.unit, it.quantity AS ordered, it.unit_price,
           COALESCE((SELECT SUM(COALESCE(di.actual_quantity, di.quantity) - di.returned_qty)
                       FROM delivery_note_items di
                       JOIN delivery_notes dn ON dn.id = di.delivery_note_id
                      WHERE di.sales_order_item_id = it.id AND ${moneyNoteFilter('dn')}), 0) AS delivered
      FROM sales_order_items it WHERE it.sales_order_id = $1 ORDER BY it.id`, [salesOrderId]);
  return rows.map((r) => {
    const ordered = Number(r.ordered || 0);
    const delivered = Number(r.delivered || 0);
    const unshipped = Math.max(0, ordered - delivered);
    return {
      id: r.id, unit: r.unit, quantity: ordered, delivered_qty: delivered,
      unshipped_qty: Number(unshipped.toFixed(2)), unit_price: Number(r.unit_price || 0),
    };
  });
}

// Lệnh SX của đơn chưa ở "Hoàn thành" / "Đã hủy" (quyết định 15) — trả mảng mã lệnh.
async function blockingProductionOrders(conn, salesOrderId) {
  const { rows } = await conn.query(
    `SELECT order_code FROM production_orders
      WHERE sales_order_id = $1 AND is_deleted = FALSE AND status NOT IN ('Hoàn thành', 'Đã hủy')
      ORDER BY order_code`, [salesOrderId]);
  return rows.map((r) => r.order_code);
}

// POST /api/sales-orders/:id/close — đóng đơn giao thiếu.
// Quyền production.close_period + trong khoảng ngày chốt cuối tháng (quyết định 2, 3).
exports.close = async (req, res) => {
  if (!hasAppPerm(req, 'production', 'close_period')) return res.status(403).json({ message: NO_PERM });
  const reason = typeof req.body?.close_reason === 'string' ? req.body.close_reason.trim() : '';
  if (!CLOSE_REASONS.includes(reason)) return res.status(400).json({ message: 'Vui lòng chọn lý do đóng đơn.' });
  const n = cleanCloseNote(req.body?.close_note);
  if (n.error) return res.status(400).json({ message: n.error });
  const who = currentUser();
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    // Cổng duy nhất cho thao tác Đóng: ngoài khoảng ngày → CloseWindowError (400). Câu thông báo do
    // monthClose.js của Đội B viết (nêu rõ khoảng ngày + chỗ sửa cấu hình) — không viết câu riêng.
    await assertCloseWindow(client);
    const so = (await client.query(
      `SELECT id, order_code, status, close_reason FROM sales_orders
        WHERE id = $1 AND is_deleted = FALSE FOR UPDATE`, [req.params.id])).rows[0];
    if (!so) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Không tìm thấy đơn hàng' }); }
    await orderLock.assertFree(client, req, so.id, `đơn ${so.order_code}`); // đang có người sửa đơn này → chờ, hoặc Admin mở khóa
    if (so.close_reason) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: `Đơn ${so.order_code} đã đóng — "Hủy hoàn thành" đơn trước nếu muốn đóng lại.` });
    }
    if (so.status === 'Đã hủy') {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: `Đơn ${so.order_code} đã hủy — không đóng được.` });
    }
    const blocking = await blockingProductionOrders(client, so.id);
    if (blocking.length) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        message: `Còn lệnh sản xuất chưa hoàn thành: ${blocking.join(', ')} — hoàn thành hoặc hủy các lệnh này trước khi đóng đơn.`,
        code: 'PRODUCTION_PENDING', production_orders: blocking,
      });
    }
    // SL chưa giao lưu THEO TỪNG DÒNG (đơn vị mỗi dòng khác nhau: KG / CÁI / CUỘN — quy ước: đơn vị luôn tách).
    const lines = await unshippedLines(client, so.id);
    for (const l of lines) {
      await client.query(`UPDATE sales_order_items SET unshipped_qty = $1 WHERE id = $2`, [l.unshipped_qty, l.id]);
    }
    // Tiền thì cộng được → 1 cột tổng ở đơn, TRƯỚC VAT (như mọi chỗ tính tiền của money.js).
    const amount = Number(lines.reduce((s, l) => s + l.unshipped_qty * l.unit_price, 0).toFixed(2));
    await client.query(
      `UPDATE sales_orders SET status = 'Hoàn thành', close_reason = $1, close_note = $2,
              closed_by = $3, closed_by_name = $4, closed_at = now(), unshipped_amount = $5, updated_at = now()
        WHERE id = $6`,
      [reason, n.value, who?.id || null, who?.name || null, amount, so.id]);
    // Nhật ký (D9): dùng hàm chung của monthClose.js, cùng client = cùng transaction.
    await logSalesOrderClosing(client, {
      salesOrderId: so.id, action: 'close', closeReason: reason, note: n.value,
      statusBefore: so.status, statusAfter: 'Hoàn thành',
      unshippedSnapshot: lines.map((l) => ({ item_id: l.id, unit: l.unit, ordered: l.quantity, delivered: l.delivered_qty, unshipped: l.unshipped_qty })),
      user: who,
    });
    await client.query('COMMIT');
    const showAmt = canViewAmounts(req);
    res.json({
      message: `Đã đóng đơn ${so.order_code}.`,
      id: so.id, order_code: so.order_code, status: 'Hoàn thành',
      close_reason: reason, close_note: n.value, closed_by_name: who?.name || null,
      items: lines.map((l) => ({
        id: l.id, unit: l.unit, quantity: l.quantity, delivered_qty: l.delivered_qty, unshipped_qty: l.unshipped_qty,
        ...(showAmt ? { unit_price: l.unit_price } : {}),
      })),
      ...(showAmt ? { unshipped_amount: amount } : {}),
    });
  } catch (err) {
    await client.query('ROLLBACK');
    if (closeWindowErrorResponse(res, err) || lockErrorResponse(res, err)) return; // cùng lối stockErrorResponse
    console.error(err); res.status(500).json({ message: 'Lỗi khi đóng đơn hàng' });
  } finally { client.release(); }
};

// GET /api/sales-orders/:id/close-log — nhật ký đóng / "Hủy hoàn thành" của một đơn (D9).
// MỚI NHẤT TRƯỚC. Chỉ đọc; không có đường sửa hay xoá. Cùng cổng quyền production.close_period với
// mọi API chốt, KHÔNG chặn theo khoảng ngày — xem lịch sử thì lúc nào cũng xem được, như "Hủy hoàn
// thành". Trả cả 4 cột bù ở migration 46, trong đó closed_by_name_before / closed_at_before là chỗ
// DUY NHẤT còn giữ "ai đóng, đóng lúc nào" sau khi đơn đã bị hủy hoàn thành.
const SO_CLOSE_REASON_LABELS = { du_dung_sai: 'Dư dung sai', khach_khong_lay: 'Khách không lấy', khac: 'Khác' };
const SO_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

exports.closeLog = async (req, res) => {
  if (!hasAppPerm(req, 'production', 'close_period')) return res.status(403).json({ message: NO_PERM });
  const id = req.params.id;
  if (!SO_UUID_RE.test(String(id || ''))) return res.status(404).json({ message: 'Không tìm thấy đơn hàng' });
  try {
    const { rows } = await db.query(`
      SELECT id, action, close_reason, note, status_before, status_after,
             closed_at_before, closed_by_name_before, unshipped_snapshot,
             acted_by_name, acted_at
        FROM sales_order_close_log
       WHERE sales_order_id = $1
       ORDER BY acted_at DESC, id DESC`, [id]);
    res.json({ data: rows.map((r) => ({
      ...r,
      reason_label: r.close_reason ? (SO_CLOSE_REASON_LABELS[r.close_reason] || r.close_reason) : null,
    })) });
  } catch (err) {
    console.error('[salesOrder.closeLog]', err);
    res.status(500).json({ message: 'Lỗi khi đọc nhật ký đóng đơn hàng' });
  }
};

// POST /api/sales-orders/:id/reopen — "Hủy hoàn thành" đơn đã đóng thủ công.
// Chỉ cần quyền production.close_period, KHÔNG bị giới hạn khoảng ngày (quyết định 9).
exports.reopen = async (req, res) => {
  if (!hasAppPerm(req, 'production', 'close_period')) return res.status(403).json({ message: NO_PERM });
  const n = cleanCloseNote(req.body?.note);
  if (n.error) return res.status(400).json({ message: n.error });
  const who = currentUser();
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const so = (await client.query(
      `SELECT id, order_code, status, close_reason, close_note, closed_at, closed_by_name FROM sales_orders
        WHERE id = $1 AND is_deleted = FALSE FOR UPDATE`, [req.params.id])).rows[0];
    if (!so) { await client.query('ROLLBACK'); return res.status(404).json({ message: 'Không tìm thấy đơn hàng' }); }
    await orderLock.assertFree(client, req, so.id, `đơn ${so.order_code}`);
    // close_reason IS NULL = chưa đóng thủ công (đơn tự "Hoàn thành" theo giao hàng không ghi cột này).
    if (!so.close_reason) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: `Đơn ${so.order_code} không phải đơn đóng thủ công — không có gì để "Hủy hoàn thành".` });
    }
    const snapshot = (await client.query(
      `SELECT id, unit, quantity, unshipped_qty FROM sales_order_items WHERE sales_order_id = $1 ORDER BY id`, [so.id])).rows;
    // Xoá đủ CẢ 5 cột cờ đóng + số chốt (DB không có CHECK "closed_at ⇔ close_reason").
    await client.query(
      `UPDATE sales_orders SET close_reason = NULL, close_note = NULL, closed_by = NULL, closed_by_name = NULL,
              closed_at = NULL, unshipped_amount = NULL, updated_at = now() WHERE id = $1`, [so.id]);
    await client.query(`UPDATE sales_order_items SET unshipped_qty = NULL WHERE sales_order_id = $1`, [so.id]);
    // Trạng thái tính lại, hai nhánh — không nhân bản quy tắc nào, không đặt cứng:
    //  (a) ĐÃ GIAO ≥ 1 → đúng công thức theo giao hàng của phiếu giao (afterReturn = true để không
    //      thoát sớm, nếu không đơn sẽ kẹt ở "Hoàn thành").
    //  (b) CHƯA GIAO GÌ → theo LSX (quy tắc của recomputeOrder, tách sẵn ở core/lib/orderStatus.js).
    //      KHÔNG gọi hàm theo giao hàng ở nhánh này: nó sẽ ra "Chuyển hàng 1 phần" cho đơn chưa giao
    //      một kg nào — trạng thái sai sự thật, đọc báo cáo sẽ hiểu sai.
    //      Đơn không có LSX nào (hàm trả null) thì đúng trạng thái là "Mới".
    const delivered = (await client.query(`
      SELECT COALESCE(SUM(COALESCE(di.actual_quantity, di.quantity) - di.returned_qty), 0) AS q
        FROM delivery_note_items di
        JOIN delivery_notes dn ON dn.id = di.delivery_note_id
        JOIN sales_order_items it ON it.id = di.sales_order_item_id
       WHERE it.sales_order_id = $1 AND ${moneyNoteFilter('dn')}`, [so.id])).rows[0];
    if (Number(delivered.q || 0) > 0) {
      await updateOrderStatusAfterDelivery(client, so.id, true);
    } else {
      const st = (await statusFromProductionOrders(client, so.id)) || 'Mới';
      await client.query(
        `UPDATE sales_orders SET status = $1, updated_at = now() WHERE id = $2 AND is_deleted = FALSE AND status <> 'Đã hủy'`,
        [st, so.id]);
    }
    const after = (await client.query(`SELECT id, order_code, status FROM sales_orders WHERE id = $1`, [so.id])).rows[0];
    // Nhật ký (D9): ghi SAU khi đã tính lại trạng thái, để status_after là trạng thái thật sau khi
    // hủy. closedAtBefore / closedByNameBefore chụp từ `so` — đọc TRƯỚC khi UPDATE đưa 2 cột đó về
    // NULL, nên đây là chỗ duy nhất còn giữ "ai đóng, đóng lúc nào" của lần đóng vừa bị hủy.
    await logSalesOrderClosing(client, {
      salesOrderId: so.id, action: 'reopen', closeReason: so.close_reason, note: n.value,
      statusBefore: so.status, statusAfter: after?.status || null,
      closedAtBefore: so.closed_at, closedByNameBefore: so.closed_by_name,
      unshippedSnapshot: snapshot.map((r) => ({ item_id: r.id, unit: r.unit, ordered: Number(r.quantity || 0), unshipped: r.unshipped_qty == null ? null : Number(r.unshipped_qty) })),
      user: who,
    });
    await client.query('COMMIT');
    res.json({ message: `Đã hủy hoàn thành đơn ${after.order_code}.`, ...after, close_reason: null, closed_at: null });
  } catch (err) {
    await client.query('ROLLBACK');
    if (lockErrorResponse(res, err)) return;
    console.error(err); res.status(500).json({ message: 'Lỗi khi hủy hoàn thành đơn hàng' });
  } finally { client.release(); }
};

// Thông tin cho nút "Đóng" / "Hủy hoàn thành" ở màn chi tiết đơn (đội E) — gắn vào getById.
async function closeInfo(req, salesOrderId) {
  const w = await closeWindowOpen(db); // bản không ném, chỉ hỏi
  return {
    can_close_period: hasAppPerm(req, 'production', 'close_period'),
    close_window_open: !!w.open,
    close_window_day: w.open_day, // đã kẹp về ngày cuối tháng

    blocking_production_orders: await blockingProductionOrders(db, salesOrderId),
  };
}
module.exports.closeInfo = closeInfo;
