import React from "react";
import { toast } from "./ui.js";

/* Bảng nhiều ô (lịch làm việc, phân ca, cài đặt): ô vừa bị người khác đổi thì máy chủ giữ nguyên và trả về ở `conflicts`.
   Quy tắc: docs/specs/khoa-sua-dung-chung.md, nhóm 3. */
const vnDay = (d) => d.split("-").reverse().join("/");

/** Dòng báo cho một ô ca làm việc. empty: chữ hiện khi ô không còn ca */
export const shiftConflictText = (empty) => (c) =>
  `${c.employee_name || "Nhân viên"} · ${vnDay(c.work_date)}: ${c.by || "người khác"} vừa đổi thành “${c.shift_name || empty}”`;

/** Báo kết quả lưu: đủ hết, hay có ô bị giữ lại */
export function toastSaved(total, conflicts, okText, opts) {
  if (!conflicts.length) return toast.success(okText, opts);
  return toast.error(`Đã lưu ${total - conflicts.length}/${total} ô. ${conflicts.length} ô chưa lưu vì người khác vừa đổi.`, opts);
}

export default function ConflictNotice({ lines, onClose }) {
  if (!lines.length) return null;
  return (
    <div role="alert" className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <div className="flex-1 min-w-0">
        <div className="font-medium">{lines.length} ô chưa lưu vì người khác vừa đổi trước bạn</div>
        <ul className="mt-1 list-disc pl-5 max-h-40 overflow-y-auto">{lines.map((l) => <li key={l}>{l}</li>)}</ul>
        <div className="mt-1 text-amber-800">Bảng đang hiện giá trị mới nhất. Nếu vẫn muốn đổi, sửa lại ô đó rồi bấm Lưu.</div>
      </div>
      <button type="button" className="btn-ghost shrink-0" onClick={onClose}>Đã hiểu</button>
    </div>
  );
}
