// GET /receivables-period?period=week|month | ?from=&to= — CÔNG NỢ THEO KỲ cho app (chủ dự án duyệt 2026-12-21). Chỉ đọc.
//   Nợ đầu kỳ + nợ đầu kỳ khai trong kỳ + phát sinh − đã thu = nợ cuối kỳ (âm = khách trả trước).
// Cùng nguồn chứng từ với customerDebts (core/lib/receivables.js) nhưng đặt theo NGÀY chứng từ:
//   phát sinh = phiếu giao tính tiền theo ngày giao; đã thu = phiếu thanh toán + lần thu cũ theo ngày thu.
// Tính lại từ chứng từ ĐANG hiệu lực: trả hàng / hủy phiếu sau này làm đổi cả số của kỳ cũ.
const db = require('../../core/db');
const { canViewAmounts, moneyNoteFilter } = require('../../core/lib/money');
const { customerDebts } = require('../../core/lib/receivables');
const { directorPeriod } = require('../../core/lib/reportPeriod');

const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

async function periodDebts(from, to) {
  const { rows } = await db.query(`
    WITH ev AS (
      SELECT d.customer_id, COALESCE(d.delivery_date, d.created_at::date) AS day, d.total_amount AS billed, 0 AS paid, 0 AS declared
      FROM delivery_notes d WHERE ${moneyNoteFilter('d')}
      UNION ALL
      SELECT r.customer_id, r.pay_date, 0, r.amount, 0 FROM payment_receipts r WHERE r.is_cancelled = FALSE
      UNION ALL -- lần thu cũ, trước khi có phiếu thanh toán
      SELECT d.customer_id, p.pay_date, 0, p.amount, 0
      FROM delivery_payments p JOIN delivery_notes d ON d.id = p.delivery_note_id
      WHERE p.receipt_id IS NULL AND NOT p.from_opening AND p.is_cancelled = FALSE AND ${moneyNoteFilter('d')}
      UNION ALL -- nợ đầu kỳ đã khai cho khách, tính từ ngày chốt
      SELECT o.customer_id, o.cutoff_date, 0, 0, o.total_debt - o.paid_before FROM customer_opening_balances o
    )
    SELECT ev.customer_id, c.customer_code, c.name AS customer_name,
           COALESCE(SUM(billed - paid + declared) FILTER (WHERE day < $1::date), 0) AS opening,
           COALESCE(SUM(declared) FILTER (WHERE day >= $1::date), 0) AS declared,
           COALESCE(SUM(billed) FILTER (WHERE day >= $1::date), 0) AS billed,
           COALESCE(SUM(paid) FILTER (WHERE day >= $1::date), 0) AS paid,
           SUM(billed - paid + declared) AS closing
    FROM ev JOIN customers c ON c.id = ev.customer_id
    WHERE day <= $2::date
    GROUP BY ev.customer_id, c.customer_code, c.name
    ORDER BY closing DESC, c.name`, [from, to]);
  return rows.map((r) => {
    const closing = r2(r.closing);
    return { ...r, opening: r2(r.opening), declared: r2(r.declared), billed: r2(r.billed), paid: r2(r.paid),
      closing, debt: Math.max(closing, 0), credit: Math.max(-closing, 0) };
  }).filter((r) => r.opening || r.declared || r.billed || r.paid || r.closing); // bỏ khách không có số nào trong kỳ
}

exports.receivablesPeriod = async (req, res) => {
  if (!canViewAmounts(req)) return res.status(403).json({ message: 'Bạn không có quyền xem số liệu tiền / công nợ.' });
  try {
    const { period, from, to, error } = directorPeriod(req.query);
    if (error) return res.status(400).json({ message: error });
    // Quá hạn / nợ xấu / vượt hạn mức: tình trạng HÔM NAY, cùng hàm với Báo cáo công nợ
    const [rows, today] = await Promise.all([periodDebts(from, to), customerDebts(db)]);
    const nowOf = new Map(today.rows.map((r) => [r.customer_id, r]));
    const sum = (list, k) => r2(list.reduce((s, x) => s + x[k], 0));
    const totals = Object.fromEntries(['opening', 'declared', 'billed', 'paid', 'closing', 'debt', 'credit'].map((k) => [k, sum(rows, k)]));
    res.json({
      period, from, to, settings: today.settings,
      totals: { ...totals, debt_count: rows.filter((r) => r.debt > 0).length, credit_count: rows.filter((r) => r.credit > 0).length },
      now: { overdue_debt: sum(today.rows, 'overdue_debt'), bad_count: today.rows.filter((r) => r.is_bad).length },
      data: rows.map((r) => {
        const n = nowOf.get(r.customer_id) || {};
        return { ...r, now: { overdue_debt: n.overdue_debt || 0, oldest_days: n.oldest_days || 0, is_bad: !!n.is_bad, over_limit: !!n.over_limit } };
      }),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Lỗi khi lấy công nợ theo kỳ' });
  }
};
