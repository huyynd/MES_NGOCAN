const db = require('../../core/db');
const { upUnit } = require('../../core/lib/units');
const { FINAL_STAGE_OF_TASK } = require('../../core/lib/finalStage');
const { scrapByDay } = require('../../core/lib/scrapSummary');
const { periodOutput, summarize } = require('../../core/lib/periodOutput');
const { isYmd, directorPeriod } = require('../../core/lib/reportPeriod');
const { getDataScope } = require('../../core/dataScope');
const { SELECT_JOIN } = require('./productionController');
const { hasAppPerm } = require('../../core/requireAuth');
const { stageScope } = require('../../core/lib/stageScope');
const { orderVisibleSql, stageDateSql, doneByStageSql, machineOfStageSql } = require('./stageView');

// A5: nguồn tồn kho cho báo cáo — bỏ tồn của SP / kho / vị trí đã xóa (cùng điều kiện màn Tồn kho)
// G3: kỳ báo cáo — nhận cả fromDate/toDate lẫn from/to (các màn cũ dùng khác nhau), không đổi tham số cũ
const periodOf = (q = {}) => ({ fromDate: q.fromDate || q.from || undefined, toDate: q.toDate || q.to || undefined });

const VISIBLE_STOCK = `inventory_stock s
      JOIN products p ON p.id = s.product_id
      LEFT JOIN locations l ON l.id = s.location_id
      LEFT JOIN warehouses w ON w.id = l.warehouse_id
      WHERE p.is_deleted = FALSE AND COALESCE(l.is_deleted, FALSE) = FALSE AND COALESCE(w.is_deleted, FALSE) = FALSE`;

// L67: "Đã sản xuất" của một lệnh = Σ lần HOÀN THÀNH ở CÔNG ĐOẠN CUỐI (có Cắt → Cắt, không → Thổi).
// Cùng định nghĩa với recomputeOrder / produced_qty ở productionController. Trước đây cộng mọi
// công đoạn, mọi trạng thái → lệnh Thổi 1000 + Cắt 1000 báo "đã SX 2000" (200%), lại cộng kg với cái.
const DONE_BY_ORDER = `
        SELECT t.production_order_id, SUM(COALESCE(t.actual_qty, t.quantity)) AS done_qty
        FROM production_tasks t
        WHERE t.status = 'Hoàn thành'
          AND t.stage = ${FINAL_STAGE_OF_TASK}
        GROUP BY t.production_order_id`;

exports.kpi = async (req, res) => {
  try {
    // Người thuộc đội: lệnh / máy / sản lượng / phế của đội mình; tồn kho là của cả nhà máy (không thuộc công đoạn nào)
    const { stages } = await stageScope(req);
    const P = stages ? [stages] : [];
    const mine = stages ? `AND ${orderVisibleSql('$1')}` : '';
    const myTask = stages ? 'AND pt.stage = ANY($1::text[])' : '';
    const kpi = await db.query(`
      SELECT
        (SELECT COUNT(*)::int FROM production_orders po WHERE is_deleted = FALSE ${mine}) AS total_production_orders,
        (SELECT COUNT(*)::int FROM production_orders po WHERE is_deleted = FALSE AND status = 'Đang sản xuất' ${mine}) AS active_production_orders,
        (SELECT COUNT(*)::int FROM machines m WHERE is_deleted = FALSE AND status = 'Hoạt động' ${stages ? `AND ${machineOfStageSql('$1')}` : ''}) AS active_machines
    `, P);
    // F3: tổng tồn TÁCH THEO ĐƠN VỊ (không cộng lẫn cái + kg). A5: bỏ tồn của SP / kho / vị trí đã xóa.
    const byUnit = await db.query(`
      SELECT UPPER(TRIM(COALESCE(NULLIF(s.unit, ''), p.unit, ''))) AS unit_key,
             MIN(COALESCE(NULLIF(s.unit, ''), p.unit, '')) AS unit, SUM(s.quantity)::numeric AS qty
      FROM ${VISIBLE_STOCK}
      GROUP BY 1 HAVING SUM(s.quantity) <> 0 ORDER BY SUM(s.quantity) DESC`);
    kpi.rows[0].inventory_by_unit = byUnit.rows.map((r) => ({ unit: upUnit(r.unit) || '(không đơn vị)', qty: Number(r.qty) }));
    const trendQuery = await db.query(`
      WITH dates AS (
        SELECT generate_series(CURRENT_DATE - INTERVAL '6 days', CURRENT_DATE, '1 day'::interval)::date AS d
      )
      SELECT to_char(d.d, 'DD/MM') AS date,
             COALESCE(SUM(pt.quantity), 0) AS plan_qty,
             COALESCE(SUM(pt.actual_qty), 0) AS actual_qty
      FROM dates d
      LEFT JOIN production_tasks pt ON pt.planned_date = d.d ${myTask}
      GROUP BY d.d
      ORDER BY d.d
    `, P);
    const statusQuery = await db.query(`SELECT status AS name, COUNT(*)::int AS value FROM production_orders po WHERE is_deleted = FALSE ${mine} GROUP BY status`, P);
    const productQuery = await db.query(`
      SELECT p.product_name AS name, SUM(po.quantity) AS plan_qty
      FROM production_orders po JOIN products p ON p.id = po.product_id WHERE po.is_deleted = FALSE ${mine} GROUP BY p.product_name ORDER BY plan_qty DESC LIMIT 5
    `, P);
    // Biểu đồ tồn theo loại SP — tách theo đơn vị để cột không cộng lẫn cái + kg
    const inventoryQuery = await db.query(`
      SELECT p.product_types->>0 AS type, MIN(COALESCE(NULLIF(s.unit, ''), p.unit, '')) AS unit, SUM(s.quantity)::numeric AS value
      FROM ${VISIBLE_STOCK}
      GROUP BY p.product_types->>0, UPPER(TRIM(COALESCE(NULLIF(s.unit, ''), p.unit, '')))
      HAVING SUM(s.quantity) <> 0 ORDER BY 1, 2`);
    inventoryQuery.rows = inventoryQuery.rows.map((r) => ({
      name: `${r.type || 'Khác'}${upUnit(r.unit) ? ` (${upUnit(r.unit)})` : ''}`, value: Number(r.value),
    }));
    const invAlertQuery = await db.query(`
      WITH stock_per_wh AS (
        SELECT s.product_id, l.warehouse_id, SUM(s.quantity) AS qty
        FROM inventory_stock s
        JOIN locations l ON l.id = s.location_id
        WHERE l.is_deleted = FALSE
        GROUP BY s.product_id, l.warehouse_id
      ),
      product_limits AS (
        SELECT id AS product_id,
               (jsonb_array_elements(warehouse_limits)->>'warehouse_id')::uuid AS warehouse_id,
               (jsonb_array_elements(warehouse_limits)->>'min_quantity')::numeric AS min_quantity
        FROM products
        WHERE is_deleted = FALSE AND warehouse_limits IS NOT NULL AND jsonb_array_length(warehouse_limits) > 0
      )
      SELECT COUNT(DISTINCT pl.product_id)::int AS count
      FROM product_limits pl
      LEFT JOIN stock_per_wh spw ON pl.product_id = spw.product_id AND pl.warehouse_id = spw.warehouse_id
      WHERE COALESCE(spw.qty, 0) < pl.min_quantity
    `);
    const qualityQuery = await db.query(`SELECT COALESCE(SUM(actual_qty),0) AS passed, COALESCE(SUM(scrap_qty),0) AS failed FROM production_tasks pt WHERE (actual_qty > 0 OR scrap_qty > 0) ${myTask}`, P);

    res.json({
      stages,
      kpi: kpi.rows[0],
      charts: {
        trend: trendQuery.rows,
        status: statusQuery.rows,
        products: productQuery.rows,
        inventory: inventoryQuery.rows,
        inventoryAlert: invAlertQuery.rows[0].count,
        quality: qualityQuery.rows[0]
      }
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Lỗi khi lấy dữ liệu KPI' });
  }
};

exports.detailed = async (req, res) => {
  try {
    const { orderCode, productId, status } = req.query;
    const { fromDate, toDate } = periodOf(req.query);

    // Build filter conditions
    const params = [];
    const conditions = ['po.is_deleted = FALSE'];
    const { stages } = await stageScope(req); // người thuộc đội: $1 = công đoạn của đội
    if (stages) { params.push(stages); conditions.push(orderVisibleSql('$1')); }
    const DONE = stages ? doneByStageSql('$1') : DONE_BY_ORDER;
    const PLAN_DATE = stages ? stageDateSql('$1') : 'po.planned_date';

    if (fromDate && toDate) {
      params.push(fromDate, toDate);
      conditions.push(`po.created_at::date >= $${params.length - 1} AND po.created_at::date <= $${params.length}`);
    }
    if (orderCode) {
      params.push(`%${orderCode}%`);
      conditions.push(`po.order_code ILIKE $${params.length}`);
    }
    if (productId) {
      params.push(productId);
      conditions.push(`po.product_id = $${params.length}`);
    }
    if (status && status !== 'Tất cả') {
      params.push(status);
      conditions.push(`po.status = $${params.length}`);
    }

    const whereClause = conditions.join(' AND ');

    // Summary stats
    const summaryQuery = await db.query(`
      SELECT
        COUNT(*)::int AS total_orders,
        COALESCE(SUM(po.quantity), 0) AS total_plan_qty,
        COALESCE(SUM(COALESCE(pt.done_qty, 0)), 0) AS total_done_qty,
        COUNT(*) FILTER (WHERE po.status = 'Đang sản xuất')::int AS in_production,
        COUNT(*) FILTER (WHERE po.due_date < CURRENT_DATE AND po.status NOT IN ('Hoàn thành', 'Đã hủy'))::int AS overdue
      FROM production_orders po
      LEFT JOIN (
        ${DONE}
      ) pt ON pt.production_order_id = po.id
      WHERE ${whereClause}
    `, params);

    // R-03: SL kế hoạch / hoàn thành tách theo đơn vị (không cộng lẫn kg + cuộn + cái)
    const byUnitQuery = await db.query(`
      SELECT MIN(COALESCE(NULLIF(po.unit, ''), p.unit, '')) AS unit,
             COALESCE(SUM(po.quantity), 0)::numeric AS plan_qty,
             COALESCE(SUM(COALESCE(pt.done_qty, 0)), 0)::numeric AS done_qty
      FROM production_orders po
      LEFT JOIN products p ON p.id = po.product_id
      LEFT JOIN (
        ${DONE}
      ) pt ON pt.production_order_id = po.id
      WHERE ${whereClause}
      GROUP BY UPPER(TRIM(COALESCE(NULLIF(po.unit, ''), p.unit, '')))
      ORDER BY SUM(po.quantity) DESC
    `, params);
    summaryQuery.rows[0].qty_by_unit = byUnitQuery.rows.map((r) => ({
      unit: upUnit(r.unit) || '(không đơn vị)', plan_qty: Number(r.plan_qty), done_qty: Number(r.done_qty),
    }));

    // Chart 1: Quantity by status (bar chart)
    const byStatusQuery = await db.query(`
      SELECT po.status, COALESCE(SUM(po.quantity), 0) AS plan_qty,
             COALESCE(SUM(COALESCE(pt.done_qty, 0)), 0) AS done_qty,
             COUNT(*)::int AS cnt
      FROM production_orders po
      LEFT JOIN (
        ${DONE}
      ) pt ON pt.production_order_id = po.id
      WHERE ${whereClause}
      GROUP BY po.status
    `, params);

    // Chart 2: Plan vs Done over time (line chart, group by planned_date)
    const trendQuery = await db.query(`
      SELECT to_char(${PLAN_DATE}, 'DD/MM') AS date,
             COALESCE(SUM(po.quantity), 0) AS plan_qty,
             COALESCE(SUM(COALESCE(pt.done_qty, 0)), 0) AS done_qty
      FROM production_orders po
      LEFT JOIN (
        ${DONE}
      ) pt ON pt.production_order_id = po.id
      WHERE ${whereClause}
      GROUP BY ${stages ? '1' : 'po.planned_date'}
      ORDER BY ${stages ? `MIN(${PLAN_DATE})` : 'po.planned_date'}
    `, params);

    // Chart 3: Status distribution (donut)
    const statusDistQuery = await db.query(`
      SELECT po.status AS name, COUNT(*)::int AS value
      FROM production_orders po
      WHERE ${whereClause}
      GROUP BY po.status
    `, params);

    // Main list
    const detailedQuery = await db.query(`
      SELECT po.id, po.order_code, po.quantity, po.unit, po.status,
             ${PLAN_DATE} AS planned_date, po.due_date, po.note,
             p.product_name, c.name AS customer_name,
             COALESCE(pt.done_qty, 0) AS actual_qty
      FROM production_orders po
      JOIN products p ON p.id = po.product_id
      LEFT JOIN customers c ON c.id = po.customer_id
      LEFT JOIN (
        ${DONE}
      ) pt ON pt.production_order_id = po.id
      WHERE ${whereClause}
      ORDER BY po.created_at DESC
      LIMIT 200
    `, params);

    // Products list for filter dropdown
    const productsQuery = await db.query(`
      SELECT id, product_name FROM products
      WHERE is_deleted = FALSE
      ORDER BY product_name
    `);

    // Order codes list for filter dropdown
    const orderCodesQuery = await db.query(`
      SELECT order_code, product_id, status FROM production_orders po
      WHERE is_deleted = FALSE ${stages ? `AND ${orderVisibleSql('$1')}` : ''}
      ORDER BY order_code DESC
    `, stages ? [stages] : []);

    res.json({
      summary: summaryQuery.rows[0],
      charts: {
        byStatus: byStatusQuery.rows,
        trend: trendQuery.rows,
        statusDist: statusDistQuery.rows
      },
      data: detailedQuery.rows,
      products: productsQuery.rows,
      orderCodes: orderCodesQuery.rows
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Lỗi khi lấy dữ liệu chi tiết' });
  }
};

exports.machines = async (req, res) => {
  try {
    // Người thuộc đội: chỉ máy của công đoạn mình
    const { stages } = await stageScope(req);
    const P = stages ? [stages] : [];
    const mine = stages ? `AND ${machineOfStageSql('$1')}` : '';
    // Thống kê trạng thái máy
    const statusQuery = await db.query(`
      SELECT status, COUNT(*)::int AS count
      FROM machines m
      WHERE is_deleted = FALSE ${mine}
      GROUP BY status
    `, P);

    // Dữ liệu máy — chỉ dùng các cột thực sự tồn tại trong schema
    const machinesQuery = await db.query(`
      SELECT m.id, m.machine_code, m.name, m.factory, m.machine_type, m.status,
             COALESCE(m.capacity_per_hour, 0) AS capacity_per_hour,
             COUNT(t.id) FILTER (WHERE t.status = 'Hoàn thành')::int AS tasks_done,
             COUNT(t.id)::int AS tasks_total,
             COALESCE(SUM(t.actual_qty) FILTER (WHERE t.status = 'Hoàn thành'), 0) AS total_actual_qty
      FROM machines m
      LEFT JOIN production_tasks t ON t.machine_id = m.id
      WHERE m.is_deleted = FALSE ${mine}
      GROUP BY m.id, m.machine_code, m.name, m.factory, m.machine_type, m.status, m.capacity_per_hour
      ORDER BY m.machine_code
    `, P);
    
    // Dự đoán sản lượng trong 7 ngày tới dựa trên capacity
    const predictionQuery = await db.query(`
       WITH next_7_days AS (
         SELECT generate_series(CURRENT_DATE, CURRENT_DATE + interval '6 days', interval '1 day')::date AS date
       )
       SELECT d.date, COALESCE(SUM(m.capacity_per_hour * 8), 0) AS predicted_output
       FROM next_7_days d
       CROSS JOIN machines m
       WHERE m.is_deleted = FALSE AND m.status = 'Hoạt động' ${mine}
       GROUP BY d.date
       ORDER BY d.date
    `, P);

    res.json({
      status_distribution: statusQuery.rows,
      machine_stats: machinesQuery.rows,
      prediction: predictionQuery.rows
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Lỗi khi lấy dữ liệu máy móc' });
  }
};

// GET /reports/employees — tổng hợp hiệu suất từng nhân viên
// Hiệu suất từng nhân viên — NGUỒN DUY NHẤT cho màn Hiệu suất nhân viên và tab Nhân sự của Báo cáo giám đốc
// (sản lượng, phế theo Quản lý phế, giờ công 8h/ngày có làm). Đổi logic ở đây thì cả 2 màn cùng đổi.
// scope.stages: chỉ người của đội + ai từng làm công đoạn đó (tính đúng phần làm ở công đoạn đó);
// scope.self: công nhân xem chính mình thì đủ mọi công đoạn đã làm.
async function employeeRows({ fromDate, toDate, stage, shift, team, orderCode } = {}, { stages = null, self = '' } = {}) {
    const params = []; let i = 1;
    
    const taskWhere = [];
    const scrapWhere = [];

    // Dùng COALESCE(updated_at::date, planned_date, ...) — ưu tiên ngày hoàn thành thực tế
    // để không bỏ sót lệnh được làm trong kỳ nhưng kế hoạch từ trước
    if (fromDate)  { 
      taskWhere.push(`COALESCE(updated_at::date, planned_date, po_planned_date, po_created_at::date) >= $${i}`); 
      scrapWhere.push(`dsr.record_date >= $${i}`);
      params.push(fromDate); 
      i++; 
    }
    if (toDate)    { 
      taskWhere.push(`COALESCE(updated_at::date, planned_date, po_planned_date, po_created_at::date) <= $${i}`); 
      scrapWhere.push(`dsr.record_date <= $${i}`);
      params.push(toDate); 
      i++; 
    }
    if (stage)     { taskWhere.push(`stage = $${i++}`); params.push(stage); }
    if (shift)     { taskWhere.push(`shift = $${i++}`); params.push(shift); }
    if (orderCode) { taskWhere.push(`order_code ILIKE $${i++}`); params.push(`%${orderCode}%`); }
    
    let stageEmp = '';
    if (stages) {
      taskWhere.push(`(stage = ANY($${i}::text[]) OR final_worker = $${i + 1})`);
      stageEmp = `WHERE e.name = $${i + 1} OR t.id IS NOT NULL OR EXISTS (
        SELECT 1 FROM employees me JOIN org_units mu ON mu.id = me.org_unit_id WHERE me.id = e.id AND mu.stage = ANY($${i}::text[]))`;
      params.push(stages, self || ''); i += 2;
    }

    // Bỏ comment block này nếu muốn giới hạn nhân viên chỉ xem được hiệu suất của chính mình
    // Tuy nhiên, đối với màn hình Leaderboard (Top 5), thường cho phép xem hiệu suất của tất cả mọi người.
    /*
    if (req.user && req.user.linked_worker) {
      taskWhere.push(`final_worker = $${i}`);
      scrapWhere.push(`dsr.worker_name = $${i}`);
      params.push(req.user.linked_worker);
      i++;
    }
    */
    
    const taskWhereClause = taskWhere.length ? `AND ${taskWhere.join(' AND ')}` : '';
    const scrapWhereClause = scrapWhere.length ? `WHERE ${scrapWhere.join(' AND ')}` : '';

    // Điều kiện cho nhân viên
    const empWhere = [`e.is_deleted = FALSE`];
    if (team) {
      empWhere.push(`e.factory = $${i++}`);
      params.push(team);
    }

    const { rows } = await db.query(`
      WITH raw_tasks AS (
        SELECT COALESCE(t.id, po.id) AS id,
               po.id AS production_order_id,
               -- Kế hoạch: luôn dùng po.quantity (SL lệnh gốc) thay vì t.quantity
               -- Đơn gấp (priority='Cao') không có kế hoạch phân công nên t.quantity
               -- có thể là giá trị cũ/không phản ánh thực tế → dùng po.quantity nhất quán
               po.quantity AS quantity,
               COALESCE(t.status, po.status) AS status,
               -- Sản lượng CHỈ tính khi LSX đã/đang sản xuất: Hoàn thành, Đang sản xuất,
               -- Chờ nguyên vật liệu, Tạm dừng. KHÔNG tính khi LSX Chờ duyệt / Đã lên kế hoạch /
               -- Đã hủy, hoặc khi chính lần (task) đó đã hủy.
               CASE
                 WHEN po.status IN ('Chờ duyệt', 'Đã lên kế hoạch', 'Đã hủy') THEN 0
                 WHEN t.status = 'Đã hủy' THEN 0
                 WHEN COALESCE(t.status, po.status) = 'Hoàn thành'
                   THEN COALESCE(t.actual_qty, po.posted_qty, po.quantity)
                 ELSE COALESCE(t.actual_qty, po.posted_qty, 0)
               END AS actual_qty,
               COALESCE(t.updated_at, po.updated_at) AS updated_at,
               COALESCE(t.planned_date, po.planned_date) AS planned_date,
               po.planned_date AS po_planned_date,
               po.created_at AS po_created_at,
               COALESCE(t.stage, 'Chung') AS stage,
               COALESCE(t.shift, po.shift) AS shift,
               COALESCE(t.assigned_worker, po.assigned_worker) AS final_worker,
               t.assigned_worker_id AS final_worker_id,
               po.order_code,
               po.priority
        FROM production_orders po
        LEFT JOIN production_tasks t ON t.production_order_id = po.id
        WHERE po.is_deleted = FALSE
          AND COALESCE(t.assigned_worker, po.assigned_worker) IS NOT NULL
          AND COALESCE(t.assigned_worker, po.assigned_worker) != ''
      ),
      filtered_tasks AS (
        SELECT * FROM raw_tasks
        WHERE 1=1 ${taskWhereClause}
      ),
      worker_scrap AS (
        SELECT COALESCE(dsr.employee_id,
                 (SELECT e2.id FROM employees e2 WHERE e2.is_deleted=false AND e2.name = dsr.worker_name
                    AND (SELECT count(*) FROM employees e3 WHERE e3.is_deleted=false AND e3.name = dsr.worker_name)=1 LIMIT 1)
               ) AS emp_id,
               SUM(dsi.scrap_qty) as total_scrap
        FROM daily_scrap_records dsr
        JOIN daily_scrap_items dsi ON dsi.record_id = dsr.id
        ${scrapWhereClause}
        GROUP BY 1
      ),
      dedup_employees AS (
        SELECT id, name, factory
        FROM employees e
        WHERE ${empWhere.join(' AND ')}
      )
      SELECT
        e.id                                                                          AS employee_id, -- lọc theo tổ (tablet tổ trưởng)
        e.name                                                                        AS worker,
        e.factory                                                                     AS team,
        COUNT(t.id)::int                                                              AS tasks_count,
        COUNT(DISTINCT t.production_order_id)::int                                    AS orders_count,
        COALESCE(SUM(t.quantity), 0)::numeric                                         AS planned_qty,
        -- S\u1ea3n l\u01b0\u1ee3ng l\u00e0m \u0111\u01b0\u1ee3c: c\u1ed9ng SL th\u1ef1c c\u1ee7a T\u1eeaNG l\u1ea7n, t\u00ednh c\u1ea3 LSX \u0111ang SX (l\u00e0m d\u1edf nhi\u1ec1u ng\u00e0y).
        -- raw_tasks.actual_qty \u0111\u00e3 x\u1eed l\u00fd: Ho\u00e0n th\u00e0nh\u2192actual|posted|k\u1ebf ho\u1ea1ch; \u0111ang l\u00e0m\u2192actual|posted|0.
        COALESCE(SUM(t.actual_qty), 0)::numeric                                        AS actual_qty,
        COALESCE(MAX(ws.total_scrap), 0)::numeric                                     AS scrap_qty,
        -- work_days: s\u1ed1 ng\u00e0y l\u00e0m vi\u1ec7c th\u1ef1c t\u1ebf (d\u00f9ng updated_at n\u1ebfu c\u00f3, fallback planned_date)
        COUNT(DISTINCT COALESCE(t.updated_at::date, t.planned_date))::int             AS work_days,
        -- work_hours: 8h m\u1ed7i ng\u00e0y l\u00e0m vi\u1ec7c th\u1ef1c t\u1ebf
        COUNT(DISTINCT COALESCE(t.updated_at::date, t.planned_date)) * 8              AS work_hours,
        COUNT(t.id) FILTER (WHERE t.status = 'Ho\u00e0n th\u00e0nh')::int                       AS done_count,
        COUNT(t.id) FILTER (WHERE t.status IN ('\u0110ang s\u1ea3n xu\u1ea5t','Ch\u1edd'))::int           AS active_count,
        COUNT(t.id) FILTER (WHERE t.status = 'D\u1eebng s\u1ea3n xu\u1ea5t')::int                   AS paused_count,
        STRING_AGG(DISTINCT t.stage, ', ' ORDER BY t.stage)                           AS stages,
        STRING_AGG(DISTINCT t.shift, ', ')
          FILTER (WHERE t.shift IS NOT NULL AND t.shift != '')                        AS shifts
      FROM dedup_employees e
      LEFT JOIN filtered_tasks t ON (t.final_worker_id = e.id OR (t.final_worker_id IS NULL AND t.final_worker = e.name))
      LEFT JOIN worker_scrap ws ON ws.emp_id = e.id
      ${stageEmp}
      GROUP BY e.id, e.name, e.factory
      ORDER BY actual_qty DESC, planned_qty DESC, e.name
    `, params);
    return rows;
}

/**
 * Q8 / S1-25 (chốt 2026-12-05 — xem D11): cổng quyền cho HAI báo cáo nhân viên.
 * Chốt ở ĐÂY chứ không ở route, vì điều kiện có nhánh: ngoài quyền "Hiệu suất nhân viên" /
 * "Báo cáo giám đốc", tài khoản gắn công nhân (linked_worker) cũng phải đi qua được để TỰ XEM
 * MÌNH — route không biết chuyện đó. Việc giới hạn "chỉ thấy của mình" nằm ngay dưới, trong
 * chính hai hàm này (lọc ở employees, chặn tên khác ở employeeTasks).
 * Trả true nghĩa là ĐÃ trả lời 403, hàm gọi phải dừng.
 */
const denyEmployeeReport = (req, res) => {
  const u = req.user;
  if (!u) { res.status(401).json({ message: 'Chưa xác thực' }); return true; }
  if (u.is_admin) return false;
  if (hasAppPerm(req, 'rep_employee', 'view') || hasAppPerm(req, 'rep_director', 'view')) return false;
  if (u.linked_worker) return false;   // nhân viên xưởng: cho qua cổng, nhưng chỉ thấy của mình
  res.status(403).json({ message: 'Bạn không có quyền thực hiện thao tác này' });
  return true;
};

exports.employees = async (req, res) => {
  if (denyEmployeeReport(req, res)) return;
  try {
    let rows = await employeeRows({ ...req.query, ...periodOf(req.query) },
      { stages: (await stageScope(req)).stages, self: req.user?.linked_worker });
    // Tài khoản gắn với 1 công nhân (linked_worker) mà không được cấp xem "Hiệu suất nhân viên" / "Báo cáo giám đốc"
    // → chỉ thấy số của chính mình (giống /reports/employees/:worker/tasks). Tài khoản văn phòng (không gắn) giữ nguyên.
    const u = req.user;
    if (u && !u.is_admin && u.linked_worker
        && !hasAppPerm(req, 'rep_employee', 'view') && !hasAppPerm(req, 'rep_director', 'view')) {
      rows = rows.filter((r) => r.worker === u.linked_worker);
    }
    res.json({ data: rows });
  } catch (err) { console.error(err); res.status(500).json({ message: 'L\u1ed7i khi l\u1ea5y b\u00e1o c\u00e1o nh\u00e2n vi\u00ean' }); }
};


// GET /reports/employees/:worker/tasks — chi tiết lệnh + phân tích theo ngày & công đoạn
exports.employeeTasks = async (req, res) => {
  if (denyEmployeeReport(req, res)) return;   // Q8 / S1-25 — xem D11
  try {
    const worker = req.params.worker;
    
    // Nếu user bị gán cố định với 1 worker, và yêu cầu truy cập chi tiết worker khác thì chặn
    if (req.user && req.user.linked_worker && req.user.linked_worker !== worker) {
      return res.status(403).json({ message: 'Bạn không có quyền xem báo cáo của nhân viên khác' });
    }
    
    // Tổ trưởng: chỉ xem người của đội / người từng làm công đoạn của đội. Công nhân xem chính mình: đủ mọi công đoạn.
    const stages = req.user?.linked_worker === worker ? null : (await stageScope(req)).stages;
    if (stages && !(await db.query(
      `SELECT 1 FROM employees e JOIN org_units u ON u.id = e.org_unit_id WHERE e.name = $1 AND e.is_deleted = FALSE AND u.stage = ANY($2::text[])
       UNION ALL SELECT 1 FROM production_tasks t WHERE t.assigned_worker = $1 AND t.stage = ANY($2::text[]) LIMIT 1`, [worker, stages])).rows.length) {
      return res.status(403).json({ message: 'Nhân viên này không thuộc công đoạn của bạn' });
    }
    const { stage, shift, team } = req.query;
    const { fromDate, toDate } = periodOf(req.query);
    const params = [worker]; let i = 2;
    // Match task-level OR order-level assigned_worker
    // Dùng updated_at ưu tiên: để tìm task được hoàn thành trong kỳ dù planned_date có thể lệch
    const where = [`final_worker = $1`];
    if (stages) { where.push(`stage = ANY($${i++}::text[])`); params.push(stages); }
    if (fromDate) { where.push(`COALESCE(updated_at::date, planned_date, po_planned_date, po_created_at::date) >= $${i++}`); params.push(fromDate); }
    if (toDate)   { where.push(`COALESCE(updated_at::date, planned_date, po_planned_date, po_created_at::date) <= $${i++}`); params.push(toDate); }
    if (stage)    { where.push(`stage = $${i++}`); params.push(stage); }
    if (shift)    { where.push(`shift = $${i++}`); params.push(shift); }
    if (team)     { where.push(`final_team = $${i++}`); params.push(team); }
    const ws = where.join(' AND ');

    // Params riêng cho scrap query
    const scrapParams = [worker];
    const scrapWhere = [`dsr.worker_name = $1`];
    let si = 2;
    if (fromDate) { scrapWhere.push(`dsr.record_date >= $${si++}`); scrapParams.push(fromDate); }
    if (toDate)   { scrapWhere.push(`dsr.record_date <= $${si++}`); scrapParams.push(toDate); }

    const rawTasksCTE = `
      WITH raw_tasks AS (
        SELECT COALESCE(t.id, po.id) AS id,
               t.task_code,
               COALESCE(t.stage, 'Chung') AS stage,
               -- Kế hoạch: dùng po.quantity (SL lệnh gốc) nhất quán
               -- Đơn gấp không có kế hoạch phân công → t.quantity không đáng tin
               po.quantity AS quantity,
               -- Sản lượng CHỈ tính khi LSX đã/đang sản xuất: Hoàn thành, Đang sản xuất,
               -- Chờ nguyên vật liệu, Tạm dừng. KHÔNG tính khi LSX Chờ duyệt / Đã lên kế hoạch /
               -- Đã hủy, hoặc khi chính lần (task) đó đã hủy.
               CASE
                 WHEN po.status IN ('Chờ duyệt', 'Đã lên kế hoạch', 'Đã hủy') THEN 0
                 WHEN t.status = 'Đã hủy' THEN 0
                 WHEN COALESCE(t.status, po.status) = 'Hoàn thành'
                   THEN COALESCE(t.actual_qty, po.posted_qty, po.quantity)
                 ELSE COALESCE(t.actual_qty, po.posted_qty, 0)
               END AS actual_qty,
               COALESCE(t.scrap_qty, 0) AS scrap_qty,
               COALESCE(t.status, po.status) AS status,
               COALESCE(t.planned_date, po.planned_date) AS planned_date,
               po.planned_date AS po_planned_date,
               po.created_at AS po_created_at,
               COALESCE(t.updated_at, po.updated_at) AS updated_at,
               COALESCE(t.shift, po.shift) AS shift,
               COALESCE(t.assigned_team, po.assigned_team) AS final_team,
               COALESCE(t.assigned_worker, po.assigned_worker) AS final_worker,
               po.id AS order_id, po.order_code, po.unit, po.material_type,
               po.priority,
               so.order_code AS sales_order_code,
               p.product_name, p.product_code, c.name AS customer_name
        FROM production_orders po
        LEFT JOIN production_tasks t ON t.production_order_id = po.id
        JOIN products p ON p.id = po.product_id
        LEFT JOIN sales_orders so ON so.id = po.sales_order_id
        LEFT JOIN customers c ON c.id = po.customer_id
        WHERE po.is_deleted = FALSE
      )
    `;

    const [tasksQ, dailyQ, stagesQ, scrapDailyQ] = await Promise.all([
      db.query(`
        ${rawTasksCTE}
        SELECT *
        FROM raw_tasks
        WHERE ${ws}
        ORDER BY COALESCE(updated_at, planned_date::timestamp) DESC NULLS LAST, order_code
      `, params),
      db.query(`
        ${rawTasksCTE}
        SELECT
               COALESCE(updated_at::date, planned_date) AS planned_date,
               to_char(COALESCE(updated_at::date, planned_date), 'DD/MM') AS date_label,
               COALESCE(SUM(actual_qty),0)::numeric AS actual_qty, -- tính cả LSX đang SX
               COALESCE(SUM(quantity),0)::numeric AS planned_qty
        FROM raw_tasks
        WHERE ${ws} AND COALESCE(updated_at::date, planned_date) IS NOT NULL
        GROUP BY COALESCE(updated_at::date, planned_date)
        ORDER BY COALESCE(updated_at::date, planned_date)
      `, params),
      db.query(`
        ${rawTasksCTE}
        SELECT stage,
               COALESCE(SUM(actual_qty),0)::numeric AS actual_qty, -- tính cả LSX đang SX
               COALESCE(SUM(quantity),0)::numeric AS planned_qty,
               COUNT(*)::int AS tasks_count
        FROM raw_tasks
        WHERE ${ws}
        GROUP BY stage

        ORDER BY actual_qty DESC
      `, params),
      // Scrap query dùng params riêng — tránh phụ thuộc vào thứ tự params chính
      db.query(`
        SELECT dsr.record_date as date,
               to_char(dsr.record_date, 'DD/MM') AS date_label,
               COALESCE(SUM(dsi.scrap_qty),0)::numeric AS total_scrap
        FROM daily_scrap_records dsr
        JOIN daily_scrap_items dsi ON dsi.record_id = dsr.id
        WHERE ${scrapWhere.join(' AND ')}
        GROUP BY dsr.record_date
        ORDER BY dsr.record_date
      `, scrapParams),
    ]);
    res.json({ tasks: tasksQ.rows, daily: dailyQ.rows, stages: stagesQ.rows, scrapDaily: scrapDailyQ.rows });
  } catch (err) { console.error(err); res.status(500).json({ message: 'L\u1ed7i khi l\u1ea5y chi ti\u1ebft nh\u00e2n vi\u00ean' }); }
};

// Quy\u1ec1n xem ti\u1ec1n (doanh thu/c\u00f4ng n\u1ee3) \u2014 helper d\u00f9ng chung
const { canViewAmounts, moneyNoteFilter } = require('../../core/lib/money');
const { receivableTotals } = require('../../core/lib/receivables');

// GET /reports/director?period=week|month | ?from=&to= \u2014 B\u00e1o c\u00e1o t\u1ed5ng h\u1ee3p cho gi\u00e1m \u0111\u1ed1c (3 kh\u1ed1i)
exports.director = async (req, res) => {
  try {
    const { period, from: f, to: t, error } = directorPeriod(req.query);
    if (error) return res.status(400).json({ message: error });
    const showAmt = canViewAmounts(req);
    // Công nợ: CÙNG hàm tổng với Dashboard / Báo cáo công nợ (core/lib/receivables.js → receivableTotals):
    // ngưỡng quá hạn = app_settings.debt_bad_days; đã thu = Σ phiếu thanh toán (+ lần thu cũ), gồm cả tiền trả trước.
    const debt = await receivableTotals(db);
    const badDays = debt.settings.bad_days;

    const [salesQ, moneyQ, poQ, scrapQ, shortQ, lowQ, empRows, salesListQ, deliveriesListQ, cutExQ] = await Promise.all([
      // Kh\u1ed1i 1: \u0111\u01a1n h\u00e0ng trong k\u1ef3 + gi\u00e1 tr\u1ecb + \u0111\u00e3 giao / ch\u01b0a giao (theo \u0111\u01a1n)
      db.query(`
        WITH ord AS (
          SELECT so.id,
            COALESCE((SELECT SUM(it.quantity*COALESCE(it.unit_price,0)) FROM sales_order_items it WHERE it.sales_order_id=so.id),0) AS val,
            COALESCE((SELECT SUM((COALESCE(di.actual_quantity, di.quantity) - di.returned_qty)*COALESCE(soi.unit_price,0))
                      FROM delivery_note_items di
                      JOIN delivery_notes dn ON dn.id=di.delivery_note_id
                      LEFT JOIN sales_order_items soi ON soi.id=di.sales_order_item_id
                      WHERE soi.sales_order_id=so.id AND ${moneyNoteFilter('dn')}),0) AS delivered_val
          FROM sales_orders so
          WHERE so.is_deleted=FALSE AND so.status<>'\u0110\u00e3 h\u1ee7y' AND so.order_date BETWEEN $1 AND $2
        )
        SELECT COUNT(*)::int AS order_count,
               COALESCE(SUM(val),0)::numeric AS total_value,
               COALESCE(SUM(delivered_val),0)::numeric AS delivered_value,
               GREATEST(0, COALESCE(SUM(val),0)-COALESCE(SUM(delivered_val),0))::numeric AS undelivered_value,
               COUNT(*) FILTER (WHERE delivered_val > 0)::int AS shipped_count,
               COUNT(*) FILTER (WHERE val > 0 AND delivered_val >= val - 1e-6)::int AS fully_count
        FROM ord`, [f, t]),
      // Kh\u1ed1i 1: \u0111\u00e3 thu / c\u00f4ng n\u1ee3 (theo phi\u1ebfu giao trong k\u1ef3)
      db.query(`
        SELECT COALESCE(SUM(paid_amount),0)::numeric AS collected,
               COALESCE(SUM(total_amount-paid_amount),0)::numeric AS debt,
               COALESCE(SUM(total_amount),0)::numeric AS invoiced
        FROM delivery_notes
        WHERE ${moneyNoteFilter('delivery_notes')} AND delivery_date BETWEEN $1 AND $2`, [f, t]),
      // Khối 2: LSX của kỳ — lệnh mới + lệnh cũ còn mở (chuyển kỳ). MỘT định nghĩa: core/lib/periodOutput.js
      periodOutput(db, f, t),
      // Kh\u1ed1i 2: ph\u1ebf theo ng\u00e0y \u2014 ngu\u1ed3n Qu\u1ea3n l\u00fd ph\u1ebf (c\u00f9ng /scrap/summary)
      // TP = công đoạn cuối hoàn thành trong ngày (trước đây finished_qty phiếu phế luôn 0 → tỷ lệ "—")
      scrapByDay(db, f, t),
      // Kh\u1ed1i 2: NVL \u0110ANG THI\u1ebeU \u2014 t\u00ecnh tr\u1ea1ng HI\u1ec6N T\u1ea0I (kh\u00f4ng l\u1ecdc k\u1ef3): C\u1ed8NG D\u1ed2N "NVL c\u1ea7n cung c\u1ea5p" c\u1ee7a m\u1ecdi l\u1ec7nh
      // \u0111ang m\u1edf CH\u01afA xu\u1ea5t NVL (\u0111\u00e3 xu\u1ea5t th\u00ec kho \u0111\u00e3 tr\u1eeb r\u1ed3i), so v\u1edbi t\u1ed3n kho NVL.
      db.query(`
        WITH need AS (
          SELECT pom.material_id, SUM(pom.qty) AS need, COUNT(DISTINCT po.id)::int AS po_count,
                 MAX(pom.unit) AS unit
          FROM production_order_materials pom
          JOIN production_orders po ON po.id=pom.production_order_id
          WHERE po.is_deleted=FALSE AND COALESCE(po.materials_issued,FALSE)=FALSE
            AND po.status NOT IN ('Ho\u00e0n th\u00e0nh','\u0110\u00e3 h\u1ee7y') AND pom.qty > 0
          GROUP BY pom.material_id
        ),
        nvl AS (
          SELECT s.product_id, SUM(s.quantity) AS oh
          FROM inventory_stock s JOIN locations l ON l.id=s.location_id JOIN warehouses w ON w.id=l.warehouse_id
          WHERE w.warehouse_type='NVL' AND w.is_deleted=FALSE AND l.is_deleted=FALSE GROUP BY s.product_id
        )
        SELECT p.product_code AS code, p.product_name AS name, COALESCE(n.unit, p.unit) AS unit,
               n.need::numeric AS need, COALESCE(nvl.oh,0)::numeric AS on_hand, n.po_count,
               (n.need - COALESCE(nvl.oh,0))::numeric AS short
        FROM need n JOIN products p ON p.id=n.material_id
        LEFT JOIN nvl ON nvl.product_id=n.material_id
        WHERE n.need > COALESCE(nvl.oh,0)
        ORDER BY (n.need - COALESCE(nvl.oh,0)) DESC`),
      // Kh\u1ed1i 2: C\u1ea2NH B\u00c1O T\u1ed2N \u2014 d\u01b0\u1edbi "T\u1ed3n t\u1ed1i thi\u1ec3u" khai \u1edf Master data s\u1ea3n ph\u1ea9m (\u0110\u1ecbnh m\u1ee9c theo Kho).
      // C\u00f9ng \u0111\u1ecbnh ngh\u0129a v\u1edbi Dashboard / m\u00e0n T\u1ed3n kho: so t\u1ed3n T\u1eeaNG KHO v\u1edbi m\u1ee9c t\u1ed1i thi\u1ec3u c\u1ee7a kho \u0111\u00f3.
      db.query(`
        WITH lim AS (
          SELECT p.id AS product_id, p.product_code, p.product_name, p.unit,
                 (x->>'warehouse_id')::uuid AS warehouse_id, NULLIF(x->>'min_quantity','')::numeric AS min_qty
          FROM products p CROSS JOIN LATERAL jsonb_array_elements(COALESCE(p.warehouse_limits,'[]'::jsonb)) x
          WHERE p.is_deleted=FALSE
        ),
        oh AS (
          SELECT s.product_id, l.warehouse_id, SUM(s.quantity) AS qty
          FROM inventory_stock s JOIN locations l ON l.id=s.location_id
          WHERE l.is_deleted=FALSE
          GROUP BY s.product_id, l.warehouse_id
        )
        SELECT lim.product_code AS code, lim.product_name AS name, lim.unit, w.name AS warehouse,
               COALESCE(oh.qty,0)::numeric AS on_hand, lim.min_qty
        FROM lim
        LEFT JOIN oh ON oh.product_id=lim.product_id AND oh.warehouse_id=lim.warehouse_id
        LEFT JOIN warehouses w ON w.id=lim.warehouse_id
        WHERE lim.min_qty > 0 AND COALESCE(oh.qty,0) < lim.min_qty
        ORDER BY COALESCE(oh.qty,0) / lim.min_qty ASC`),
      // Kh\u1ed1i 3: hi\u1ec7u su\u1ea5t t\u1eebng nh\u00e2n vi\u00ean \u2014 D\u00d9NG CHUNG v\u1edbi m\u00e0n Hi\u1ec7u su\u1ea5t nh\u00e2n vi\u00ean (employeeRows), c\u00f9ng k\u1ef3
      employeeRows({ fromDate: f, toDate: t }),
      // Q11 — Công nợ: KHÔNG tự viết SQL ở đây nữa. Mọi số công nợ (tổng, quá hạn, tuổi nợ, theo khách)
      // lấy từ receivableTotals() đã gọi ở trên, nên LUÔN khớp Dashboard và Báo cáo công nợ và
      // LUÔN gồm nợ đầu kỳ. Trước đây hai câu SQL riêng ở chỗ này chỉ đọc delivery_notes nên thiếu
      // nợ đầu kỳ → cùng một màn mà ô "Phải thu" có, ô "Tổng công nợ" lại không (vi phạm luật 10).
      // Danh sách đơn hàng trong kỳ
      db.query(`
        SELECT so.id, so.order_code, so.order_date, c.name AS customer_name,
          COALESCE((SELECT SUM(it.quantity*COALESCE(it.unit_price,0)) FROM sales_order_items it WHERE it.sales_order_id=so.id),0) AS val,
          COALESCE((SELECT SUM((COALESCE(di.actual_quantity, di.quantity) - di.returned_qty)*COALESCE(soi.unit_price,0))
                    FROM delivery_note_items di
                    JOIN delivery_notes dn ON dn.id=di.delivery_note_id
                    LEFT JOIN sales_order_items soi ON soi.id=di.sales_order_item_id
                    WHERE soi.sales_order_id=so.id AND ${moneyNoteFilter('dn')}),0) AS delivered_val
        FROM sales_orders so
        LEFT JOIN customers c ON c.id=so.customer_id
        WHERE so.is_deleted=FALSE AND so.status<>'Đã hủy' AND so.order_date BETWEEN $1 AND $2
        ORDER BY so.order_date DESC
      `, [f, t]),
      // Danh sách phiếu giao (đã xuất/thu tiền) trong kỳ
      db.query(`
        SELECT dn.id, dn.note_code, dn.delivery_date, c.name AS customer_name,
               dn.total_amount, dn.paid_amount
        FROM delivery_notes dn
        LEFT JOIN customers c ON c.id=dn.customer_id
        WHERE ${moneyNoteFilter('dn')} AND dn.delivery_date BETWEEN $1 AND $2
        ORDER BY dn.delivery_date DESC
      `, [f, t]),
      // Q4 / S1-24 — Ngoại lệ CẮT THIẾU CUỘN trong kỳ. Mỗi dòng là một lần nhập bao bì nhiều hơn
      // số cuộn thực có ở kho BTP: phần thiếu thành thành phẩm mà không có cuộn nào bị trừ, nên
      // tồn kho và giá thành lệch đúng bằng số đó. Hiện ở đây để chủ dự án thấy ngay, không phải
      // mở CSDL ra tra. 5 lần gần nhất + tổng trong kỳ.
      db.query(`
        SELECT e.created_at, e.shortage_qty, e.required_qty, e.available_qty, e.unit,
               e.created_by_name, po.order_code, p.product_code AS roll_code, p.product_name AS roll_name
        FROM production_cut_exceptions e
        JOIN production_orders po ON po.id = e.production_order_id
        LEFT JOIN products p ON p.id = e.roll_product_id
        WHERE e.created_at::date BETWEEN $1 AND $2
        ORDER BY e.created_at DESC`, [f, t]),
    ]);

    const s = salesQ.rows[0], m = moneyQ.rows[0];
    const num = (x) => Math.round(Number(x) || 0);

    // Hi\u1ec7u su\u1ea5t: n\u0103ng su\u1ea5t/gi\u1edd = s\u1ea3n l\u01b0\u1ee3ng / gi\u1edd c\u00f4ng (gi\u1edd c\u00f4ng = s\u1ed1 ng\u00e0y l\u00e0m \u00d7 8)
    // Cùng số liệu màn Hiệu suất nhân viên: sản lượng (kg), phế (kg, Quản lý phế), giờ công.
    const perf = empRows
      .map((r) => ({ worker: r.worker, team: r.team, actual: Number(r.actual_qty) || 0, scrap: Number(r.scrap_qty) || 0, hours: Number(r.work_hours) || 0 }))
      .filter((r) => r.actual > 0);
    // Tổng phế cộng trên MỌI nhân viên (kể cả người sản lượng = 0 trong kỳ: phế lọc theo ngày ghi phế,
    // sản lượng theo ngày hoàn thành → có thể lệch kỳ) — đúng như "Báo cáo chung" màn Hiệu suất nhân viên.
    const totScrap = empRows.reduce((a, r) => a + (Number(r.scrap_qty) || 0), 0);
    const r3 = (x) => Math.round(x * 1000) / 1000;
    const totActual = perf.reduce((a, r) => a + r.actual, 0);
    const totHours = perf.reduce((a, r) => a + r.hours, 0);
    const top = perf
      .map((r) => ({ worker: r.worker, per_hour: r.hours > 0 ? Math.round(r.actual / r.hours) : 0, output: Math.round(r.actual) }))
      .sort((a, b) => b.per_hour - a.per_hour || b.output - a.output)
      .slice(0, 5);

    res.json({
      period, from: f, to: t, can_view_amounts: showAmt,
      sales: {
        order_count: s.order_count,
        shipped_count: s.shipped_count,
        fully_count: s.fully_count,
        total_value: showAmt ? num(s.total_value) : null,
        collected: showAmt ? num(m.collected) : null,
        debt: showAmt ? num(m.debt) : null,
        delivered_value: showAmt ? num(s.delivered_value) : null,
        undelivered_value: showAmt ? num(s.undelivered_value) : null,
        orders: showAmt ? salesListQ.rows.map((r) => ({
          id: r.id, order_code: r.order_code, date: r.order_date, customer: r.customer_name,
          total: num(r.val), delivered: num(r.delivered_val), undelivered: Math.max(0, num(r.val) - num(r.delivered_val))
        })) : [],
        deliveries: showAmt ? deliveriesListQ.rows.map((r) => ({
          id: r.id, code: r.note_code, date: r.delivery_date, customer: r.customer_name,
          total: num(r.total_amount), paid: num(r.paid_amount)
        })) : [],
      },
      production: (() => {
        const n = (x) => Number(x) || 0;
        const r1 = (x) => Math.round(n(x) * 10) / 10;
        // Chốt 2026-11-13: kế hoạch chuyển kỳ — CÙNG hàm periodOutput với Báo cáo sản lượng.
        const list = poQ.orders, s = poQ.summary;
        const scrapDays = [...scrapQ.by_day].reverse()
          .map((r) => ({ date: r.date, scrap: r1(r.scrap_qty), finished: r1(r.finished_qty) }));
        const scrap = scrapQ.total_scrap, fin = scrapQ.total_finished;
        const low = lowQ.rows.map((r) => ({ code: r.code, name: r.name, warehouse: r.warehouse, unit: r.unit,
          on_hand: r1(r.on_hand), min_qty: r1(r.min_qty) }));
        return {
          output: { // sản lượng (kg): kế hoạch = chuyển từ kỳ trước + lệnh mới; thực tế = làm ra trong kỳ
            plan: s.plan, carry_plan: s.carry_plan, new_plan: s.new_plan, actual: s.actual, progress: s.actual,
            remaining: s.remaining, over: s.over,
            // R8: SL đặt − Giảm do khách = KH hiệu lực (plan)
            plan_gross: s.plan_gross, cut: s.cut, cut_count: s.cut_count,
            cut_rate: s.plan_gross > 0 ? Math.round(s.cut / s.plan_gross * 1000) / 10 : null,
            // G1: chưa có thành phẩm (fin = 0) thì tỷ lệ phế không có nghĩa → null (web hiện "—"), không báo 100%
            scrap: r1(scrap), scrap_rate: fin > 0 ? Math.round(scrap / (fin + scrap) * 1000) / 10 : null,
            non_kg_count: s.non_kg_count,
          },
          orders: { total: s.total, carry: s.carry_count, new: s.new_count, done: s.done, running: s.running,
            wait_nvl: s.wait_nvl, not_started: s.not_started, cancelled: s.cancelled, overdue: s.overdue },
          // R8: "% sản lượng bị khách cắt" theo khách hàng — mẫu số là SL đặt trong kỳ CỦA RIÊNG khách đó.
          // Chỉ cộng lệnh KG (cùng quy ước mọi số sản lượng); lệnh không gán khách gộp vào 1 dòng.
          cut_by_customer: (() => {
            const by = new Map();
            for (const o of list) {
              if (!o.is_kg || o.plan_gross <= 0) continue;
              const name = o.customer_name || 'Không có khách hàng';
              const g = by.get(name) || { customer: name, plan_gross: 0, cut: 0, actual: 0, order_count: 0 };
              g.plan_gross += o.plan_gross; g.cut += o.cut; g.actual += o.actual; g.order_count += 1;
              by.set(name, g);
            }
            return [...by.values()]
              .map((g) => ({ ...g, plan_gross: r1(g.plan_gross), cut: r1(g.cut), actual: r1(g.actual),
                percent: g.plan_gross > 0 ? Math.round(g.cut / g.plan_gross * 1000) / 10 : null }))
              .filter((g) => g.cut > 0)
              .sort((a, b) => b.cut - a.cut);
          })(),
          order_list: list,      // bảng chi tiết cuối tab
          scrap_days: scrapDays, // bảng chi tiết khi chọn thẻ Phế phẩm
          shortages: shortQ.rows.map((r) => ({ code: r.code, name: r.name, unit: r.unit, need: r1(r.need),
            on_hand: r1(r.on_hand), short: r1(r.short), po_count: r.po_count })),
          low_stock: low,
          // Q4 — Cắt thiếu cuộn: số lần + tổng kg thiếu trong kỳ, kèm 5 lần gần nhất.
          // count = 0 thì web không hiện gì (chuyện bình thường, không cần làm nhiễu báo cáo).
          cut_shortage: {
            count: cutExQ.rows.length,
            total_shortage: r3(cutExQ.rows.reduce((n2, r) => n2 + Number(r.shortage_qty || 0), 0)),
            recent: cutExQ.rows.slice(0, 5).map((r) => ({
              at: r.created_at, order_code: r.order_code,
              roll: r.roll_code ? `${r.roll_code} — ${r.roll_name}` : null,
              required: r3(r.required_qty), available: r3(r.available_qty),
              shortage: r3(r.shortage_qty), unit: r.unit, by: r.created_by_name,
            })),
          },
          // Trường cũ — giữ cho app mobile (MES_Mobile) đang đọc
          request_count: list.length, // nghĩa cũ: MỌI LSX tạo trong kỳ, GỒM cả lệnh hủy (web dùng orders.total)
          low_materials: low.map((x) => ({ name: x.name, on_hand: Math.round(x.on_hand), unit: x.unit || 'KG' })),
        };
      })(),
      workforce: {
        worker_count: empRows.length,            // tổng nhân viên (chưa xóa)
        active_count: perf.length,               // nhân viên có sản lượng trong kỳ
        // 3 chữ số thập phân — như fmt() của màn Hiệu suất nhân viên, không làm tròn mất số lẻ
        total_output: r3(totActual),
        total_scrap: r3(totScrap),
        scrap_ratio: totActual > 0 ? r3(totScrap / totActual) : null, // kg phế / 1 kg thành phẩm (TB toàn xưởng); G1: chưa có SL → null
        // Danh sách người có sản lượng — web tự xếp theo 3 tiêu chí như màn Hiệu suất nhân viên
        workers: perf.map((r) => ({ worker: r.worker, team: r.team, output: r3(r.actual),
          scrap: r3(r.scrap), scrap_ratio: r3(r.actual > 0 ? r.scrap / r.actual : 0),
          per_hour: r.hours > 0 ? Math.round(r.actual / r.hours) : 0, hours: r.hours })),
        // Trường cũ — giữ cho app mobile (MES_Mobile)
        avg_per_hour: totHours > 0 ? Math.round(totActual / totHours) : 0,
        top,
      },
      // Công nợ phải thu (as-of-now) — cho tab Kinh doanh; chỉ trả khi có quyền xem tiền
      receivables: showAmt ? (() => {
        return {
          overdue_days: badDays,
          // TẤT CẢ từ receivableTotals — cùng số với Dashboard & Báo cáo công nợ, đã gồm nợ đầu kỳ.
          // Đã thu GỒM tiền trả trước chưa trừ vào phiếu giao.
          total_debt: num(debt.debt),
          billed_total: num(debt.billed),
          collected_total: num(debt.paid),
          credit_total: num(debt.credit),
          customer_count: debt.customer_count,
          overdue_amount: num(debt.overdue),
          // Trong hạn = còn nợ − quá hạn (không tính lại từ đầu → không có cách nào lệch nhau).
          intime_amount: num(debt.debt - debt.overdue),
          overdue_count: debt.overdue_count,
          // Top khách NỢ XẤU (có tiền quá hạn), nhiều tiền quá hạn nhất trước — cùng nguồn với Báo cáo công nợ
          ...(() => {
            const bad = debt.rows.filter((x) => x.is_bad)
              .sort((x, y) => y.overdue_debt - x.overdue_debt || y.oldest_days - x.oldest_days);
            return {
              bad_count: bad.length,
              bad_total: num(bad.reduce((s2, x) => s2 + x.overdue_debt, 0)),
              bad_customers: bad.slice(0, 10).map((x) => ({
                customer_id: x.customer_id, name: x.customer_name, overdue: num(x.overdue_debt),
                debt: num(x.debt), oldest_days: x.oldest_days, over_limit: x.over_limit,
              })),
            };
          })(),
          // Tuổi nợ: ≤1 tháng (0–30) · 1–2 tháng (31–60) · 2–6 tháng (61–180) · trên 6 tháng (>180).
          // Tính từ ngày giao với phiếu giao, từ cutoff_date với nợ đầu kỳ. Σ 4 khoảng = total_debt.
          buckets: {
            m1: num(debt.buckets.m1), m2: num(debt.buckets.m2),
            m3_6: num(debt.buckets.m3_6), gt6: num(debt.buckets.gt6),
          },
          // Top 8 khách nợ nhiều nhất — cùng nguồn, nên khách chỉ có nợ đầu kỳ cũng hiện ra.
          by_customer: debt.rows
            .filter((r) => r.debt > 0)
            .sort((x, y) => y.debt - x.debt)
            .slice(0, 8)
            .map((r) => ({
              name: r.customer_name || '(không rõ)', debt: num(r.debt),
              m1: num(r.b_m1), m2: num(r.b_m2), m3_6: num(r.b_m3_6), gt6: num(r.b_gt6),
            })),
        };
      })() : null,
    });
  } catch (err) { console.error(err); res.status(500).json({ message: 'L\u1ed7i khi l\u1ea5y b\u00e1o c\u00e1o gi\u00e1m \u0111\u1ed1c' }); }
};


// Báo cáo sản lượng (/production/output) — kế hoạch chuyển kỳ, CÙNG hàm periodOutput với Báo cáo giám đốc (chốt 2026-11-13).
// Lọc sản phẩm / đội / trạng thái ở máy chủ rồi tổng hợp bằng summarize() → web không tự cộng.
// Phạm vi dữ liệu (nhà máy) áp ngay trong periodOutput. Báo cáo giám đốc xem toàn xưởng (không áp phạm vi).
exports.output = async (req, res) => {
  try {
    const { from, to, product = '', team = '', status = '' } = req.query;
    if (!isYmd(from) || !isYmd(to) || from > to) return res.status(400).json({ message: 'Khoảng ngày không hợp lệ' });
    // S1-20: mảng tham số bắt đầu bằng [from, to] (đúng $1, $2 của periodOutput), getDataScope
    // push giá trị phạm vi vào $3 và trả đúng $n.
    const scopeParams = [from, to];
    const scopeSql = getDataScope(req, 'production', 'view', { factoryCol: 'po.assigned_team', params: scopeParams });
    const period = await periodOutput(db, from, to, { scopeSql, scopeParams });
    const byId = new Map(period.orders.map((o) => [o.id, o]));
    const { rows } = byId.size
      ? await db.query(`${SELECT_JOIN} WHERE po.id = ANY($1::uuid[]) ORDER BY po.created_at DESC`, [[...byId.keys()]])
      : { rows: [] };
    const teamsOf = (r) => String(r.assigned_team_display || r.assigned_team || '').split(',').map((x) => x.trim()).filter(Boolean);
    const all = rows.map((r) => ({ ...r, period: byId.get(r.id) }));
    const list = all.filter((r) => {
      const teams = teamsOf(r);
      return (!product || r.product_code === product)
        && (!team || (team === '__no_team__' ? teams.length === 0 : teams.includes(team)))
        && (!status || (status === '__overdue__' ? r.period.overdue : r.period.status === status));
    });
    res.json({ from, to, summary: summarize(list.map((r) => r.period)), data: list,
      // danh sách chọn lấy từ toàn bộ lệnh của kỳ (không phụ thuộc bộ lọc đang chọn)
      options: { products: [...new Map(all.map((r) => [r.product_code, { code: r.product_code, name: r.product_name, type: r.product_type }])).values()],
        teams: [...new Set(all.flatMap(teamsOf))], has_no_team: all.some((r) => teamsOf(r).length === 0) } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Lỗi khi lấy báo cáo sản lượng' });
  }
};
