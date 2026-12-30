// Lọc theo công đoạn cho các màn XEM lệnh (Lệnh theo trạng thái, Kế hoạch, Báo cáo) — docs/specs/phan-quyen-cong-doan.md mục 7.
// Lệnh có cả Thổi lẫn Cắt vẫn hiện cho cả hai đội, nhưng máy / ngày / ca / tiến độ chỉ tính phần của đội đang xem.
// p: vị trí tham số SQL ('$1'…) chứa mảng công đoạn; các biểu thức dùng bí danh po = production_orders.
const db = require('../../core/db');

/** Lệnh thấy được: có việc của đội, hoặc chưa chia công đoạn nào (chưa thuộc đội nào). */
const orderVisibleSql = (p) => `(EXISTS (SELECT 1 FROM production_tasks sv WHERE sv.production_order_id = po.id AND sv.stage = ANY(${p}::text[]))
  OR NOT EXISTS (SELECT 1 FROM production_tasks sv WHERE sv.production_order_id = po.id))`;

/** Ngày SX của đội; cả lệnh chưa xếp ngày cho việc nào thì lấy ngày của lệnh. */
const stageDateSql = (p) => `(CASE WHEN EXISTS (SELECT 1 FROM production_tasks sd WHERE sd.production_order_id = po.id AND sd.planned_date IS NOT NULL)
  THEN (SELECT MIN(sd.planned_date) FROM production_tasks sd WHERE sd.production_order_id = po.id AND sd.stage = ANY(${p}::text[]))
  ELSE po.planned_date END)`;

/** Đã làm của từng lệnh ở công đoạn của đội (việc đã Hoàn thành). */
const doneByStageSql = (p) => `
  SELECT t.production_order_id, SUM(COALESCE(t.actual_qty, t.quantity)) AS done_qty
    FROM production_tasks t WHERE t.status = 'Hoàn thành' AND t.stage = ANY(${p}::text[]) GROUP BY t.production_order_id`;

/** Máy của công đoạn: nhà máy hoặc loại máy chứa tên công đoạn (cùng quy tắc machinesForStage ở web). */
const machineOfStageSql = (p, m = 'm') => `EXISTS (SELECT 1 FROM unnest(${p}::text[]) ms
  WHERE concat_ws(' ', ${m}.factory, ${m}.machine_type) ILIKE '%' || ms || '%')`;

/** Sản phẩm có việc cho đội: mọi hàng đều qua Thổi; hàng chỉ là Bán thành phẩm (cuộn) thì không qua Cắt. */
const productForStagesSql = (p, x = 'p') => `('Thổi' = ANY(${p}::text[]) OR NOT (
  CASE WHEN jsonb_array_length(COALESCE(${x}.product_types, '[]'::jsonb)) > 0
       THEN ${x}.product_types ? 'Bán thành phẩm' AND NOT ${x}.product_types ? 'Thành phẩm'
       ELSE COALESCE(${x}.product_type = 'Bán thành phẩm', FALSE) END))`;

/** Thay các cột hiển thị của lệnh bằng số của đội (sửa ngay trên rows). stages = null: giữ nguyên. */
async function applyStageView(rows, stages) {
  if (!stages || !rows.length) return rows;
  const { rows: own } = await db.query(
    `SELECT po.id, ${stageDateSql('$2')} AS start_date,
            COUNT(*)::int AS task_count, COUNT(*) FILTER (WHERE t.status = 'Hoàn thành')::int AS task_done,
            COALESCE(SUM(COALESCE(t.actual_qty, t.quantity)) FILTER (WHERE t.status = 'Hoàn thành'), 0) AS produced_qty,
            COALESCE(SUM(t.scrap_qty), 0) AS scrap_qty,
            STRING_AGG(DISTINCT m.name, ', ') AS machines, STRING_AGG(DISTINCT NULLIF(t.shift, ''), ', ') AS shifts,
            STRING_AGG(DISTINCT NULLIF(t.assigned_team, ''), ', ') AS teams, STRING_AGG(DISTINCT NULLIF(t.assigned_worker, ''), ', ') AS workers
       FROM production_orders po
       JOIN production_tasks t ON t.production_order_id = po.id AND t.stage = ANY($2::text[])
       LEFT JOIN machines m ON m.id = t.machine_id
      WHERE po.id = ANY($1::uuid[]) GROUP BY po.id`, [rows.map((r) => r.id), stages]);
  const byId = new Map(own.map((o) => [o.id, o]));
  for (const r of rows) {
    const o = byId.get(r.id);
    if (!o) continue; // lệnh chưa chia công đoạn
    Object.assign(r, {
      task_count: o.task_count, task_done: o.task_done, produced_qty: o.produced_qty, scrap_qty: o.scrap_qty,
      start_date: o.start_date, planned_date: o.start_date, planned_date_display: o.start_date,
      machine_name: o.machines, machine_name_display: o.machines, shift: o.shifts, shift_display: o.shifts,
      assigned_team: o.teams, assigned_team_display: o.teams, assigned_worker: o.workers,
    });
  }
  return rows;
}

module.exports = { orderVisibleSql, stageDateSql, doneByStageSql, machineOfStageSql, productForStagesSql, applyStageView };
