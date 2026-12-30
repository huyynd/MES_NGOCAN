import React, { useState } from "react";
import { Modal, SearchSelect, DateInput, useSaving } from "../../components.jsx";
import { machinesForStage } from "../../productionDefaults.js";
import { fmt, fmtDate, inputCls, toast } from "../../ui.js";

const Field = ({ label, children }) => (
  <div><div className="mb-1 text-sm font-medium text-slate-600">{label}</div>{children}</div>
);

/* Xếp một việc vào máy + khoảng ngày. onSave(task, { machine_id, start, end }) trả true nếu lưu được. */
export default function ScheduleTaskModal({ task: t, machines, today, canEdit, onSave, onClose, onOpenOrder }) {
  const [v, setV] = useState({ machine_id: t.machine_id || "", start: t.start || "", end: t.end || "" });
  const [saving, guard] = useSaving();
  const closed = t.status === "Hoàn thành";
  const ro = !canEdit || closed;
  const running = t.status !== "Chờ" && !closed; // đang làm / tạm dừng: máy + ngày bắt đầu đã có thì khóa
  const dirty = v.machine_id !== (t.machine_id || "") || v.start !== (t.start || "") || v.end !== (t.end || "");

  const save = (body) => guard(async () => {
    if (body.start && body.end && body.end < body.start) return toast.error("Ngày xong phải từ ngày bắt đầu trở đi.");
    if (await onSave(t, body)) onClose();
  });
  const options = machinesForStage(machines, t.stage).map((m) => ({ value: m.id, label: m.status === "Bảo trì" ? `${m.name} (bảo trì)` : m.name }));

  return (
    <Modal title={`${t.order_code} · ${t.stage}`} onClose={onClose} size="md" dirty={!ro && dirty} locked={saving}
      footer={<>
        {onOpenOrder && <button type="button" className="btn-ghost mr-auto" onClick={() => onOpenOrder(t.production_order_id)}>Mở lệnh</button>}
        {!ro && !running && (t.start || t.machine_id) && (
          <button type="button" className="btn-ghost" disabled={saving} onClick={() => save({ machine_id: null, start: null, end: null })}>Bỏ lịch</button>
        )}
        <button type="button" className="btn-ghost" onClick={onClose} disabled={saving}>{ro ? "Đóng" : "Hủy"}</button>
        {!ro && <button type="button" className="btn-primary disabled:opacity-60" disabled={saving || !dirty}
          onClick={() => save({ machine_id: v.machine_id || null, start: v.start || null, end: v.end || null })}>{saving ? "Đang lưu…" : "Lưu lịch"}</button>}
      </>}>
      <div className="space-y-4 text-sm">
        <div>
          <div className="font-semibold text-slate-800">{t.product_name}</div>
          <div className="text-slate-500">{[t.attr_color, t.attr_size, `${fmt(t.quantity)} ${t.unit || ""}`, t.shift].filter(Boolean).join(" · ")}</div>
          <div className="text-slate-500">Người làm: <b className="text-slate-700">{t.assigned_worker || "chưa giao ai"}</b> · {t.status}{t.due_date && <> · Giao hàng {fmtDate(t.due_date)}</>}</div>
        </div>
        {t.blow_pending && <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-slate-600">Lệnh này chưa Thổi xong. Xếp lịch trước được, nhưng chưa Cắt được.</div>}
        {running && !ro && <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-800">Việc đang làm: chỉ đổi được ngày xong dự kiến.</div>}
        <Field label="Máy">
          <SearchSelect value={v.machine_id} onChange={(x) => setV({ ...v, machine_id: x })} options={options} placeholder="-- Chọn máy --"
            ariaLabel="Máy" disabled={ro || (running && !!t.machine_id)} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Từ ngày">
            <DateInput className={inputCls} value={v.start} min={today} disabled={ro || (running && !!t.start)} aria-label="Từ ngày"
              onChange={(e) => { const start = e.target.value; setV((o) => ({ ...o, start, end: !o.end || o.end < start ? start : o.end })); }} />
          </Field>
          <Field label="Đến ngày">
            <DateInput className={inputCls} value={v.end} min={v.start || today} disabled={ro} aria-label="Đến ngày" onChange={(e) => setV({ ...v, end: e.target.value })} />
          </Field>
        </div>
      </div>
    </Modal>
  );
}
