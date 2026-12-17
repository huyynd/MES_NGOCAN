// backend/src/modules/production/orderRecompute.js — Tính lại trạng thái lệnh + đồng bộ đơn hàng (dùng chung bởi vật tư, công đoạn, kết thúc lệnh).
// P2-07 (2026-12-08): tách ra từ productionController.js, CHỈ DỜI code, không sửa.
// productionController.js giữ vai trò mặt tiền, xuất lại đúng các tên cũ.
const { isNewFlow, RUN_TASK_STATUSES, hasIssuedMaterials, assertCanRun, assertCanRecordOutput, gateErrorResponse, isQtyReached, canComplete, materialsProgress } = require('./materialGate');
const { producedFromTasks } = require('../../core/lib/finalStage');
const { syncOrderStatusFromProduction } = require('../../core/lib/orderStatus');

/**
 * Tính lại trạng thái lệnh từ các phân công trong DB, đồng bộ đơn hàng,
 * và backflush kho khi hoàn thành lần đầu. Dùng cho cả saveTasks lẫn quét QR.
 */
async function recomputeOrder(client, poId, opts = {}) {
  const ord = (await client.query(
    `SELECT po.id, po.nvl_strict, po.quantity, po.sales_order_id, po.sales_order_item_id, po.inventory_posted, po.posted_qty, po.close_reason, p.product_type, p.product_types
     FROM production_orders po LEFT JOIN products p ON p.id = po.product_id WHERE po.id = $1`, [poId])).rows[0];
  if (!ord) return;
  const tks = (await client.query(`SELECT stage, status, quantity, actual_qty FROM production_tasks WHERE production_order_id = $1`, [poId])).rows;
  const { finalStage, produced } = producedFromTasks(ord, tks);

  // M22: "Chờ duyệt" (= chưa lên lịch) KHÔNG còn là trạng thái thủ công — trước đây lệnh làm xong vẫn kẹt
  // "Chờ duyệt" (báo cáo tính 0, đơn không lên trạng thái). Chỉ còn "Chờ NVL" / "Đã hủy" là do người dùng đặt.
  const MANUAL_STATUSES = new Set(['Chờ nguyên vật liệu', 'Đã hủy']);
  const cur = (await client.query(`SELECT status FROM production_orders WHERE id = $1`, [poId])).rows[0]?.status;
  // Chỉ lên "Đang sản xuất" khi đã có lần thực sự bắt đầu (lưu phân công toàn lần "Chờ" thì giữ nguyên trạng thái);
  // lệnh đang "Hoàn thành" mà sản lượng giảm dưới SL lệnh thì quay lại "Đang sản xuất".
  const anyStarted = tks.some(t => ['Đang sản xuất', 'Dừng sản xuất', 'Hoàn thành'].includes(t.status));
  let poStatus = !tks.length ? null
    : (await isQtyReached(client, ord, produced)) ? 'Hoàn thành'
    : (anyStarted || cur === 'Hoàn thành') ? 'Đang sản xuất'
    : null;
  if (isNewFlow(ord)) {
    // QT5 / spec 10.6: đạt mức đủ nhưng còn NVL chưa trả → giữ "Đang sản xuất" tới khi lập phiếu trả.
    if (poStatus === 'Hoàn thành' && !(await canComplete(client, ord, produced)).ok) poStatus = 'Đang sản xuất';
    // Lệnh mới đã Hoàn thành (tự động hoặc "Kết thúc lệnh" dưới mức đủ) chỉ quay lại "Đang sản xuất" khi Hủy hoàn thành dòng.
    if (cur === 'Hoàn thành' && !opts.reopen) poStatus = null;
  }
  // Chỉ cập nhật nếu có kết quả tính toán VÀ trạng thái hiện tại không phải do người dùng đặt thủ công
  // QT2: lệnh mới chưa xuất NVL không TỰ lên "Đang sản xuất" từ trạng thái chưa chạy (đang chạy / Hoàn thành mở lại thì giữ như cũ).
  if (poStatus === 'Đang sản xuất' && cur !== 'Đang sản xuất' && cur !== 'Hoàn thành' && !(await hasIssuedMaterials(client, ord))) poStatus = null;
  // R5 — NGOẠI LỆ CÓ CHỦ Ý của quyết định 1 ("không sửa recomputeOrder"), phạm vi đúng MỘT ý:
  // lệnh đã ĐÓNG THỦ CÔNG (close_reason IS NOT NULL) thì không đổi trạng thái lệnh. Thiếu guard này,
  // lệnh đóng tay ở 60–90% sẽ bị kéo về "Đang sản xuất" ở lần tính kế tiếp → R5 vô nghĩa.
  // Vẫn đồng bộ posted_qty + ngày dòng đơn + trạng thái đơn như cũ (chỉ chặn đúng câu UPDATE status).
  // Sau "Hủy hoàn thành" close_reason về NULL → lệnh đủ SL + hết NVL tự "Hoàn thành" lại (hành vi đã chốt ở R5).
  if (ord.close_reason != null) poStatus = null;
  if (poStatus && !MANUAL_STATUSES.has(cur)) await client.query(`UPDATE production_orders SET status = $1 WHERE id = $2`, [poStatus, poId]);
  // Ghi kho KHÔNG còn làm ở đây: kho ghi theo sự kiện khi dòng hoàn thành (completeTasks → postTaskStock).
  // Chỉ đồng bộ lại posted_qty cấp lệnh (hiển thị/tương thích) = tổng posted_qty các lần công đoạn cuối.
  const pq = (await client.query(
    `SELECT COALESCE(SUM(posted_qty),0) AS s FROM production_tasks WHERE production_order_id = $1 AND stage = $2`,
    [poId, finalStage])).rows[0].s;
  await client.query(`UPDATE production_orders SET posted_qty = $2::numeric, inventory_posted = ($2::numeric > 0) WHERE id = $1`, [poId, pq]);

  // Ghi ngày thực tế lên dòng đơn hàng gắn với lệnh SX này
  if (ord.sales_order_item_id) {
    const started = tks.some(t => ['Đang sản xuất', 'Dừng sản xuất', 'Hoàn thành'].includes(t.status));
    if (started) {
      // Ngày bắt đầu thực tế = lần đầu một công đoạn của dòng được bắt đầu
      await client.query(
        `UPDATE sales_order_items SET actual_start_date = NOW() WHERE id = $1 AND actual_start_date IS NULL`,
        [ord.sales_order_item_id]);
    }
    // Ngày kết thúc thực tế = khi TẤT CẢ lệnh SX của dòng đều đã hoàn thành
    const poAgg = (await client.query(
      `SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status = 'Hoàn thành')::int AS done
       FROM production_orders WHERE sales_order_item_id = $1 AND is_deleted = FALSE`, [ord.sales_order_item_id])).rows[0];
    if (poAgg.total > 0 && poAgg.done === poAgg.total) {
      await client.query(
        `UPDATE sales_order_items SET actual_end_date = NOW() WHERE id = $1 AND actual_end_date IS NULL`,
        [ord.sales_order_item_id]);
    } else {
      // Nếu lại có lệnh chưa xong (ví dụ thêm LSX mới) thì bỏ ngày kết thúc
      await client.query(
        `UPDATE sales_order_items SET actual_end_date = NULL WHERE id = $1`, [ord.sales_order_item_id]);
    }
  }

  // Trạng thái đơn suy từ các lệnh: tách sang core/lib/orderStatus.js (2026-12-01) để đóng đơn hàng dùng chung
  // một định nghĩa — hành vi giữ nguyên tuyệt đối (không tự đè khi đơn đã sang khâu giao hàng/thanh toán).
  if (ord.sales_order_id) await syncOrderStatusFromProduction(client, ord.sales_order_id);
  return { produced, status: poStatus };
}

// Dùng chung với các file khác của module production.
Object.assign(exports, { recomputeOrder });
