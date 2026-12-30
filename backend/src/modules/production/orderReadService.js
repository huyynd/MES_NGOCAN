// backend/src/modules/production/orderReadService.js — Đọc lệnh sản xuất: danh sách, chi tiết, câu SELECT dùng chung.
// P2-07 (2026-12-08): tách ra từ productionController.js, CHỈ DỜI code, không sửa.
// productionController.js giữ vai trò mặt tiền, xuất lại đúng các tên cũ.
const db = require('../../core/db');
const { getDataScope } = require('../../core/dataScope');
// S1-21: chốt chặn phạm vi dữ liệu cho các đường đọc theo một lệnh — MỘT định nghĩa (luật 10).
const { denyOutOfScope, poScopeCond } = require('../../core/lib/scopeGuard');
const { isNewFlow, RUN_TASK_STATUSES, hasIssuedMaterials, assertCanRun, assertCanRecordOutput, gateErrorResponse, isQtyReached, canComplete, materialsProgress } = require('./materialGate');
// Công đoạn cuối của 1 lệnh: 'Cắt' nếu có task Cắt, ngược lại 'Thổi'
// Thành phẩm (bao bì) luôn tính theo Cắt, kể cả khi chưa có dòng Cắt — khớp finalStageOf() (cần alias p = products).
const FINAL_STAGE = require('../../core/lib/finalStage').finalStageSql('po.id'); // định nghĩa chung
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// NN-2: id lệnh không phải UUID → 404 (như /finish), không để Postgres ném lỗi 500
const notUuid = (res, id) => (UUID_RE.test(String(id || '')) ? false : (res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' }), true));
const { getRollProductId } = require('./stockPostingService');
const { stageScope } = require('../../core/lib/stageScope');
const { orderVisibleSql, applyStageView } = require('./stageView');

const SELECT_JOIN = `
  SELECT po.*,
         p.product_name, p.product_code, p.product_type,
         c.name AS customer_name, c.phone AS customer_phone, c.address AS customer_address,
         m.name AS machine_name, m.factory AS machine_factory,
         so.order_code AS sales_order_code, so.order_date AS sales_order_date,
         (SELECT COUNT(*)::int FROM production_tasks t WHERE t.production_order_id = po.id) AS task_count,
         (SELECT COUNT(*)::int FROM production_tasks t WHERE t.production_order_id = po.id AND t.status = 'Hoàn thành') AS task_done,
         COALESCE((SELECT SUM(COALESCE(t.actual_qty, t.quantity)) FROM production_tasks t
                   WHERE t.production_order_id = po.id AND t.status = 'Hoàn thành'
                     AND t.stage = ${FINAL_STAGE}), 0) AS produced_qty,
         COALESCE((SELECT SUM(t.scrap_qty) FROM production_tasks t WHERE t.production_order_id = po.id), 0) AS scrap_qty,
         COALESCE((SELECT MIN(t.planned_date) FROM production_tasks t WHERE t.production_order_id = po.id AND t.planned_date IS NOT NULL), po.planned_date) AS start_date,
         -- Máy hiển thị: danh sách các máy từ tasks, fallback về machine_id của lệnh
         COALESCE(
           (SELECT STRING_AGG(DISTINCT m2.name, ', ') FROM production_tasks t2
            JOIN machines m2 ON m2.id = t2.machine_id
            WHERE t2.production_order_id = po.id AND t2.machine_id IS NOT NULL),
           m.name
         ) AS machine_name_display,
         -- Ngày SX hiển thị: ưu tiên ngày nhỏ nhất từ tasks, fallback về planned_date của lệnh
         COALESCE(
           (SELECT MIN(t3.planned_date) FROM production_tasks t3
            WHERE t3.production_order_id = po.id AND t3.planned_date IS NOT NULL),
           po.planned_date
         ) AS planned_date_display,
         -- Ca hiển thị: gộp danh sách các ca từ tasks, fallback về shift của lệnh
         COALESCE(
           NULLIF((SELECT STRING_AGG(DISTINCT t4.shift, ', ') FROM production_tasks t4
            WHERE t4.production_order_id = po.id AND t4.shift IS NOT NULL AND t4.shift != ''), ''),
           po.shift
         ) AS shift_display,
         COALESCE(
           NULLIF((SELECT STRING_AGG(DISTINCT t5.assigned_team, ', ') FROM production_tasks t5
            WHERE t5.production_order_id = po.id AND t5.assigned_team IS NOT NULL AND t5.assigned_team != ''), ''),
           po.assigned_team
         ) AS assigned_team_display
  FROM production_orders po
  JOIN products p   ON p.id = po.product_id
  LEFT JOIN customers c ON c.id = po.customer_id
  LEFT JOIN machines  m ON m.id = po.machine_id
  LEFT JOIN sales_orders so ON so.id = po.sales_order_id
`;

// Thứ tự danh sách lệnh (tham số ?sort=):
//  default   — ưu tiên Cao → Trung bình → còn lại, rồi lệnh tạo sau trước. Lịch SX / Trạm cân / Tem QR dùng.
//  code_desc — màn Lệnh sản xuất (chốt 2026-12-17): CHỈ theo mã lệnh, mã lớn trước, so theo SỐ
//              (LSX100000 trước LSX99999); mã không dạng LSX+chữ số xuống cuối.
const LSX_CODE = `po.order_code ~ '^LSX[0-9]{1,18}$'`;
const LIST_SORTS = {
  default: `CASE WHEN po.priority = 'Cao' THEN 1 WHEN po.priority = 'Trung bình' THEN 2 ELSE 3 END, po.created_at DESC`,
  code_desc: `CASE WHEN ${LSX_CODE} THEN substr(po.order_code, 4)::bigint END DESC NULLS LAST, po.order_code DESC, po.created_at DESC`,
};
exports.LIST_SORTS = LIST_SORTS;

exports.list = async (req, res) => {
  try {
    const where = ['po.is_deleted = FALSE'];
    const params = []; let i = 1;
    const { status, machine_id, customer_id, q, planned_date } = req.query;
    if (status)      { where.push(`po.status = $${i++}`); params.push(status); }
    if (machine_id)  { where.push(`po.machine_id = $${i++}`); params.push(machine_id); }
    if (customer_id) { where.push(`po.customer_id = $${i++}`); params.push(customer_id); }
    if (planned_date){ where.push(`po.planned_date = $${i++}`); params.push(planned_date); }
    if (q)           { where.push(`(po.order_code ILIKE $${i} OR p.product_name ILIKE $${i})`); params.push(`%${q}%`); i++; }
    // Tham số tùy chọn (không truyền → trả đủ như cũ):
    //  date_from / date_to: theo "ngày của lệnh" — GIỐNG HỆT orderDate() ở Báo cáo sản lượng (OutputReport.jsx):
    //    ngày dự kiến sớm nhất của phân công → ngày dự kiến của lệnh → ngày tạo (theo giờ UTC như chuỗi ISO trình duyệt cắt)
    //  recent_days: lệnh chưa xong (khác Hoàn thành / Đã hủy) HOẶC tạo trong N ngày gần đây (màn danh sách LSX)
    //  limit / offset: phân trang phía máy chủ
    const { date_from, date_to, recent_days } = req.query;
    const ORDER_DATE = `COALESCE((SELECT MIN(td.planned_date) FROM production_tasks td WHERE td.production_order_id = po.id AND td.planned_date IS NOT NULL),
                                 po.planned_date, (po.created_at AT TIME ZONE 'UTC')::date)`;
    const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));
    if (isDate(date_from)) { where.push(`${ORDER_DATE} >= $${i++}::date`); params.push(date_from); }
    if (isDate(date_to))   { where.push(`${ORDER_DATE} <= $${i++}::date`); params.push(date_to); }
    const days = parseInt(recent_days, 10);
    if (days > 0) { where.push(`(po.status NOT IN ('Hoàn thành', 'Đã hủy') OR po.created_at >= now() - make_interval(days => $${i++}))`); params.push(Math.min(days, 3650)); }
    const { stages } = await stageScope(req); // đội nào chỉ thấy lệnh có việc của đội đó
    if (stages) { where.push(orderVisibleSql(`$${i++}`)); params.push(stages); }
    const limit = parseInt(req.query.limit, 10), offset = parseInt(req.query.offset, 10);
    const pageSql = limit > 0 ? ` LIMIT ${Math.min(limit, 5000)} OFFSET ${offset > 0 ? offset : 0}` : '';

    // Áp dụng Data Scope. S1-20: getDataScope push giá trị vào params và trả $n đúng vị trí.
    // Gọi SAU khi mọi tham số khác đã push xong — dưới đây không còn $n nào được đánh nữa.
    const scopeCond = getDataScope(req, 'production', 'view', { factoryCol: 'po.assigned_team', params });
    where.push(`(${scopeCond})`);

    const orderBy = Object.hasOwn(LIST_SORTS, req.query.sort) ? LIST_SORTS[req.query.sort] : LIST_SORTS.default;   // chỉ nhận khóa có sẵn, không ghép giá trị người gửi
    const sql = `${SELECT_JOIN} WHERE ${where.join(' AND ')} ORDER BY ${orderBy}${pageSql}`;
    const { rows } = await db.query(sql, params);
    res.json({ data: await applyStageView(rows, stages) });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi lấy danh sách lệnh sản xuất' }); }
};

exports.getById = async (req, res) => {
  if (notUuid(res, req.params.id)) return;
  if (await denyOutOfScope(req, res, req.params.id)) return;   // S1-21
  try {
    const { rows } = await db.query(`${SELECT_JOIN} WHERE po.id = $1 AND po.is_deleted = FALSE`, [req.params.id]);
    if (!rows.length) return res.status(404).json({ message: 'Không tìm thấy lệnh sản xuất' });
    // Sản phẩm cuộn mặc định (điền sẵn ô "Sản phẩm đầu ra" dòng Thổi trên frontend)
    const drp = await getRollProductId(db);
    const nvl = await materialsProgress(db, rows[0]); // T13: NVL đã xuất / tiêu hao / còn lại + câu khóa ghi SL
    res.json({ ...rows[0], default_roll_product_id: drp, ...nvl });
  } catch (err) { console.error(err); res.status(500).json({ message: 'Lỗi khi lấy chi tiết' }); }
};

// Dùng chung với các file khác của module production.
Object.assign(exports, { SELECT_JOIN });
