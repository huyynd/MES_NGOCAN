// Khóa sửa lệnh sản xuất (docs/specs/khoa-sua-lenh-san-xuat.md) — cơ chế chung ở core/lib/editLock.js.
const { editLock } = require('./editLock');
const { ROLL_NOTE_PREFIX } = require('./rolls');
const { stageError } = require('./stageScope');

/** Dấu vân tay nội dung lệnh + phân công + NVL (bỏ qua cuộn đã ghi trên app) — biết lệnh có bị đổi trong lúc mất khóa không. */
async function orderStamp(conn, poId) {
  const { rows: [r] } = await conn.query(
    `SELECT md5(concat_ws('~',
        (SELECT jsonb_build_array(product_id, customer_id, quantity, unit, specs, due_date, note, priority, material_type, mix_ratio, finishing,
                  machine_id, planned_date, shift, assigned_team, assigned_worker)::text FROM production_orders WHERE id = $1),
        (SELECT jsonb_agg(jsonb_build_array(task_code, stage, quantity, actual_qty, scrap_qty, machine_id, shift, planned_date, planned_end_date,
                  assigned_team, assigned_worker, assigned_worker_id, status, note, output_product_id) ORDER BY task_code)::text
           FROM production_tasks WHERE production_order_id = $1 AND NOT (status = 'Hoàn thành' AND starts_with(COALESCE(note, ''), $2))),
        (SELECT jsonb_agg(jsonb_build_array(material_id, qty, unit, note) ORDER BY material_id, id)::text
           FROM production_order_materials WHERE production_order_id = $1))) AS stamp`, [poId, ROLL_NOTE_PREFIX]);
  return r.stamp;
}

const lock = editLock({
  entity: 'production-orders', noun: 'lệnh', table: 'production_orders', stamp: orderStamp, fail: stageError,
  refuse: (po) => (po.status === 'Đã hủy' ? 'Lệnh đã Hủy — không thể sửa.' : null),
});

/**
 * Cuộn công nhân ghi trên app sau khi web tải bảng phân công: thêm lại vào danh sách sắp lưu (không coi là web xóa),
 * và dòng việc vừa được bắt đầu nhờ ghi cuộn thì không kéo ngược về "Chờ". Sửa trực tiếp mảng tasks.
 */
function keepNewRolls(prevRows, tasks) {
  const sent = new Set(tasks.map((t) => t.task_code).filter(Boolean));
  const rolls = prevRows.filter((r) => r.status === 'Hoàn thành' && String(r.note || '').startsWith(ROLL_NOTE_PREFIX) && !sent.has(r.task_code))
    .sort((a, b) => a.seq - b.seq);
  const from = new Set(rolls.map((r) => r.note.slice(ROLL_NOTE_PREFIX.length)));
  const started = new Set(prevRows.filter((r) => r.status === 'Đang sản xuất' && from.has(r.task_code)).map((r) => r.task_code));
  for (const t of tasks) if (t.status === 'Chờ' && started.has(t.task_code)) t.status = 'Đang sản xuất';
  tasks.push(...rolls);
}

module.exports = { ...lock, keepNewRolls };
