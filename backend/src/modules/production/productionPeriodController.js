// GET /reports/production-period?period=week|month | ?from=&to= — tab Sản xuất của app theo kỳ (chủ dự án duyệt 2026-12-21).
// Thành phẩm / phế / lệnh của kỳ dùng CÙNG hàm với Báo cáo giám đốc (periodOutput, scrapByDay) → cùng kỳ ra cùng số.
const db = require('../../core/db');
const { directorPeriod } = require('../../core/lib/reportPeriod');
const { periodOutput, IS_KG_ORDER } = require('../../core/lib/periodOutput');
const { scrapByDay } = require('../../core/lib/scrapSummary');

const MAX_DAY_ROWS = 31; // kỳ dài hơn → gộp theo tháng
const r1 = (v) => Math.round((Number(v) || 0) * 10) / 10;

// Từng máy: việc HOÀN THÀNH trong kỳ (ngày = updated_at giờ VN, cùng quy ước periodOutput); sản lượng chỉ cộng lệnh KG.
// Tính cả Thổi và Cắt nên tổng các máy có thể lớn hơn thành phẩm.
async function machineRows(from, to) {
  const { rows } = await db.query(`
    WITH done AS (
      SELECT t.machine_id, COUNT(*)::int AS tasks_done,
             SUM(COALESCE(t.actual_qty, t.quantity)) FILTER (WHERE ${IS_KG_ORDER()}) AS output_kg
      FROM production_tasks t
      JOIN production_orders po ON po.id = t.production_order_id AND po.is_deleted = FALSE
      LEFT JOIN products p ON p.id = po.product_id
      WHERE t.status = 'Hoàn thành'
        AND t.updated_at >= $1::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'
        AND t.updated_at < ($2::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'
      GROUP BY t.machine_id
    )
    SELECT m.id, m.machine_code, m.name, m.factory, m.status,
           COALESCE(d.tasks_done, 0) AS tasks_done, COALESCE(d.output_kg, 0)::numeric AS output_kg
    FROM machines m LEFT JOIN done d ON d.machine_id = m.id
    WHERE m.is_deleted = FALSE
    ORDER BY COALESCE(d.output_kg, 0) DESC, COALESCE(d.tasks_done, 0) DESC, m.machine_code`, [from, to]);
  return rows.map((r) => ({ ...r, output_kg: r1(r.output_kg) }));
}

/** Thành phẩm / phế từng ngày (chỉ ngày có số); kỳ dài hơn 31 ngày thì gộp theo tháng 'YYYY-MM'. */
function toSeries(byDay, from, to) {
  const days = (Date.parse(to) - Date.parse(from)) / 86400000 + 1;
  const unit = days > MAX_DAY_ROWS ? 'month' : 'day';
  const groups = new Map();
  for (const r of byDay) {
    const key = unit === 'month' ? r.date.slice(0, 7) : r.date;
    const g = groups.get(key) || { finished: 0, scrap: 0 };
    groups.set(key, { finished: g.finished + r.finished_qty, scrap: g.scrap + r.scrap_qty });
  }
  return { unit, rows: [...groups].map(([date, g]) => ({ date, finished: r1(g.finished), scrap: r1(g.scrap) })) };
}

exports.productionPeriod = async (req, res) => {
  try {
    const { period, from, to, error } = directorPeriod(req.query);
    if (error) return res.status(400).json({ message: error });
    const [out, scrap, machines] = await Promise.all([periodOutput(db, from, to), scrapByDay(db, from, to), machineRows(from, to)]);
    const s = out.summary, fin = scrap.total_finished, bad = scrap.total_scrap;
    res.json({
      period, from, to,
      output: { actual: s.actual, scrap: r1(bad), scrap_rate: fin > 0 ? Math.round(bad / (fin + bad) * 1000) / 10 : null },
      orders: { total: s.total, carry: s.carry_count, new: s.new_count, done: s.done, running: s.running,
        wait_nvl: s.wait_nvl, not_started: s.not_started, cancelled: s.cancelled, overdue: s.overdue },
      series: toSeries(scrap.by_day, from, to),
      machines,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Lỗi khi lấy báo cáo sản xuất theo kỳ' });
  }
};
