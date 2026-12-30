import { DEFAULT_STAGES, stageFactory, workersForStage } from "../../productionDefaults.js";

/* Hộp "Phân công nhanh" ở đơn hàng: điền sẵn máy + người của lệnh gần nhất (chủ dự án chốt 2026-12-29).
   Công đoạn vẫn luôn là Thổi + Cắt vì hộp không có nút thêm / xóa công đoạn. */

/** Mã lệnh tạo sau cùng của đơn (bỏ lệnh đã hủy); null nếu chưa có */
export function latestOrderId(items) {
  const orders = (items || []).flatMap((it) => it.production_orders || []).filter((o) => o.status !== "Đã hủy");
  return orders.reduce((a, b) => (!a || new Date(b.created_at) >= new Date(a.created_at) ? b : a), null)?.id ?? null;
}

// Giao lại / đổi máy / ghi cuộn làm một công đoạn có nhiều dòng. Dòng chưa xong là của người đang giữ việc
// (cuộn cũ của người trước đã Hoàn thành nhưng số thứ tự có thể lớn hơn); xong hết thì lấy dòng sau cùng.
const currentTask = (tasks, stage) => (tasks || [])
  .filter((t) => t.stage === stage && t.status !== "Đã hủy" && !t.other_stage)
  .sort((a, b) => (a.status === "Hoàn thành") - (b.status === "Hoàn thành") || b.seq - a.seq)[0];

/** Dòng phân bổ cho hộp. Chỉ điền máy / người còn chọn được ở hộp và máy chủ còn nhận, không thì để trống. */
export function prefillStages(tasks, { machines, employees }) {
  return DEFAULT_STAGES.map((stage, i) => {
    const team = stageFactory(stage), t = currentTask(tasks, stage);
    const machine = t && (machines || []).find((m) => m.id === t.machine_id && m.factory === team && m.status !== "Bảo trì");
    const worker = t && workersForStage(employees, stage).find((e) => e.factory === team && (!e.status || e.status === "Hoạt động") && (t.assigned_worker_id ? e.id === t.assigned_worker_id : e.name === t.assigned_worker));
    return { _k: i, name: stage, stage, machine_id: machine?.id || "", shift: "", assigned_team: team, assigned_worker: worker?.name || "" };
  });
}
