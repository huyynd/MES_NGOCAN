import React from "react";
import { Select } from "../../components.jsx";
import { workersForStage, stageFactory } from "../../productionDefaults.js";

/** Đổi người làm của một dòng phân công: mã, tên và đội luôn đi cùng nhau. Bỏ chọn thì giữ đội cũ. */
export const withWorker = (row, emp) => ({
  ...row, assigned_worker_id: emp?.id || "", assigned_worker: emp?.name || "", assigned_team: emp?.factory || row.assigned_team,
});

/* Chọn công nhân cho một dòng phân công. Người của nhà máy theo công đoạn xếp trên, người khác xếp dưới;
   người của tổ công đoạn khác không hiện (máy chủ cũng chặn), người đang được giao thì luôn hiện. */
export default function WorkerSelect({ row, emps, onPick, disabled, className }) {
  const id = row.assigned_worker_id || "";
  const factory = stageFactory(row.stage);
  const list = workersForStage(emps, row.stage, id);
  const groups = [[factory, list.filter((e) => e.factory === factory)], ["Khác", list.filter((e) => e.factory !== factory)]];
  return (
    <Select disabled={disabled} className={className} value={id} aria-label={`Công nhân ${row.stage}`}
      onChange={(e) => e.target.value !== id && onPick(list.find((x) => x.id === e.target.value) || null)}>
      {/* Dòng cũ chỉ có tên, chưa có mã: vẫn hiện tên để không tưởng là chưa giao */}
      <option value="">{!id && row.assigned_worker ? `${row.assigned_worker} (chọn lại từ danh sách)` : "-- Công nhân --"}</option>
      {id && !list.some((e) => e.id === id) && <option value={id}>{row.assigned_worker || "—"}</option>}
      {groups.filter(([, g]) => g.length).map(([label, g]) => (
        <optgroup key={label} label={label}>
          {g.map((e) => <option key={e.id} value={e.id}>{e.employee_code ? `${e.employee_code} · ` : ""}{e.name}</option>)}
        </optgroup>
      ))}
    </Select>
  );
}
