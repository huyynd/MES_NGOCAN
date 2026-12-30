// Khóa sửa của nhóm kinh doanh (docs/specs/khoa-sua-dung-chung.md)
const { editLock } = require('../../core/lib/editLock');

module.exports = {
  // Cột kế hoạch / thực tế do sản xuất tự ghi, không nằm trong màn sửa đơn
  orderLock: editLock({ entity: 'sales-orders', noun: 'đơn hàng', table: 'sales_orders', children: [['sales_order_items', 'sales_order_id']],
    ignore: ['planned_qty', 'is_planned', 'actual_start_date', 'actual_end_date'] }),
  deliveryLock: editLock({ entity: 'deliveries', noun: 'phiếu giao', table: 'delivery_notes', children: [['delivery_note_items', 'delivery_note_id']],
    ignore: ['paid_amount'] }),
  receiptLock: editLock({ entity: 'payment-receipts', noun: 'phiếu thanh toán', table: 'payment_receipts',
    refuse: (r) => (r.is_cancelled ? 'Phiếu đã hủy — không thể sửa.' : null) }),
  // Nợ đầu kỳ: mỗi khách một dòng (có thể chưa có) → khóa theo khách hàng
  openingLock: editLock({ entity: 'customer-openings', noun: 'nợ đầu kỳ của khách', table: 'customers', idOf: (req) => req.params.customerId,
    stamp: async (conn, id) => (await conn.query(
      `SELECT md5(COALESCE((SELECT concat_ws('~', cutoff_date, total_debt, paid_before, note) FROM customer_opening_balances WHERE customer_id = $1), '')) AS s`, [id])).rows[0].s }),
};
