// backend/src/core/lib/orderStatus.js
// TRẠNG THÁI ĐƠN HÀNG SUY TỪ CÁC LỆNH SX CỦA ĐƠN — MỘT định nghĩa cho mọi nơi.
// Tách từ recomputeOrder (productionController.js) 2026-12-01 để Đội C (đóng đơn hàng) dùng chung
// thay vì chép lại câu SQL. ĐÂY LÀ TÁCH CODE, KHÔNG ĐỔI LOGIC: giữ nguyên tuyệt đối hành vi cũ.

/**
 * Trạng thái đơn tính từ các lệnh SX của nó.
 *   • Mọi lệnh đã "Hoàn thành" VÀ không còn dòng đơn chưa lên kế hoạch → 'Hoàn thành sản xuất'
 *   • Còn lệnh "Đang sản xuất" / "Hoàn thành" → 'Đang sản xuất'
 *   • Không suy ra được (đơn chưa có lệnh nào) → null  (người gọi KHÔNG đổi trạng thái)
 * @param {object} conn  db hoặc client trong transaction
 * @param {string} salesOrderId
 * @returns {Promise<'Hoàn thành sản xuất'|'Đang sản xuất'|null>}
 */
async function statusFromProductionOrders(conn, salesOrderId) {
  const agg = (await conn.query(`
    SELECT COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE status = 'Hoàn thành')::int AS done,
           COUNT(*) FILTER (WHERE status IN ('Đang sản xuất','Hoàn thành'))::int AS active
    FROM production_orders WHERE sales_order_id = $1 AND is_deleted = FALSE`, [salesOrderId])).rows[0];
  const pending = (await conn.query(
    `SELECT COUNT(*)::int AS n FROM sales_order_items WHERE sales_order_id = $1 AND is_planned = FALSE`,
    [salesOrderId])).rows[0].n;
  // SX xong toàn bộ → "Hoàn thành sản xuất" (các khâu giao hàng/thanh toán quản lý tiếp sau đó)
  if (agg.total > 0 && agg.done === agg.total && pending === 0) return 'Hoàn thành sản xuất';
  if (agg.active > 0) return 'Đang sản xuất';
  return null;
}

// Trạng thái đơn mà hệ thống được TỰ đè (đơn đã sang khâu giao hàng / thanh toán thì không đụng).
const AUTO_OVERRIDABLE_SO_STATUSES = ['Mới', 'Đang sản xuất', 'Hoàn thành sản xuất'];

/**
 * Ghi trạng thái suy ra vào đơn (không suy được thì không ghi gì). Cùng câu UPDATE của recomputeOrder cũ.
 * @returns {Promise<string|null>} trạng thái đã ghi, hoặc null nếu không ghi
 */
async function syncOrderStatusFromProduction(client, salesOrderId) {
  const soStatus = await statusFromProductionOrders(client, salesOrderId);
  if (!soStatus) return null;
  await client.query(
    `UPDATE sales_orders SET status = $1 WHERE id = $2 AND is_deleted = FALSE AND status = ANY($3::text[])`,
    [soStatus, salesOrderId, AUTO_OVERRIDABLE_SO_STATUSES]);
  return soStatus;
}

module.exports = { statusFromProductionOrders, syncOrderStatusFromProduction, AUTO_OVERRIDABLE_SO_STATUSES };
