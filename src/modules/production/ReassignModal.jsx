import React, { useEffect, useState } from "react";
import { Modal, SearchSelect, LoadError, useSaving } from "../../components.jsx";
import { production } from "../../mesApi.js";
import { fmt, toast } from "../../ui.js";

/* Giao lại việc cho người khác (docs/specs/phan-quyen-cong-doan.md):
   người cũ giữ phần đã làm, người mới chỉ nhận phần còn lại. Máy chủ lọc sẵn người nhận theo công đoạn / tổ. */
export default function ReassignModal({ task, onClose, onSaved }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [empId, setEmpId] = useState("");
  const [saving, guard] = useSaving();
  const load = () => {
    setErr("");
    production.reassignOptions(task.id).then(setData).catch((e) => setErr(e.message));
  };
  useEffect(load, [task.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const unit = data?.task.unit || "";
  const from = data?.task.assigned_worker;
  const to = data?.employees.find((e) => e.id === empId);
  const full = data && data.done > 0 && !(data.remaining > 0);
  const save = () => guard(async () => {
    try {
      const r = await production.reassign(task.id, empId);
      toast.success(r.message);
      onSaved(); onClose();
    } catch (e) { toast.error(e.message, { duration: 6000 }); }
  });

  return (
    <Modal title={from ? "Giao lại việc" : "Giao việc"} onClose={onClose} size="md" dirty={!!empId} locked={saving}
      footer={<>
        <button type="button" className="btn-ghost" onClick={onClose} disabled={saving}>Hủy</button>
        {!full && <button type="button" className="btn-primary disabled:opacity-60" onClick={save} disabled={!empId || saving}>{saving ? "Đang lưu…" : "Giao việc"}</button>}
      </>}>
      {err ? <LoadError message={err} onRetry={load} /> : !data ? <div className="py-6 text-center text-sm text-slate-400">Đang tải…</div> : (
        <div className="space-y-4 text-sm">
          <div>
            <div className="font-semibold text-slate-800">{data.task.order_code} · {data.task.stage}</div>
            <div className="text-slate-500">Đang giao: <b className="text-slate-700">{from || "chưa giao ai"}</b></div>
          </div>
          <div className="grid grid-cols-3 gap-2 text-center">
            {[["Kế hoạch", data.task.quantity], ["Đã làm", data.done], ["Còn lại", data.remaining]].map(([l, v]) => (
              <div key={l} className="rounded-lg border border-slate-200 bg-slate-50 py-2">
                <div className="text-xs text-slate-500">{l}</div><div className="font-bold tabular-nums text-slate-800">{fmt(v)} {unit}</div>
              </div>
            ))}
          </div>
          {full ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-amber-800">{from || "Người cũ"} đã làm đủ số lượng, không còn phần để giao. Hãy Hoàn thành việc này.</div>
          ) : (
            <>
              <div>
                <div className="mb-1 font-medium text-slate-600">Người nhận việc</div>
                <SearchSelect value={empId} onChange={setEmpId} placeholder="-- Chọn người nhận --" ariaLabel="Người nhận việc"
                  options={data.employees.map((e) => ({ value: e.id, label: `${e.name}${e.employee_code ? ` (${e.employee_code})` : ""} — ${e.unit_name}` }))} />
                {!data.employees.length && <div className="mt-1 text-xs text-amber-700">Chưa có ai khác trong tổ {data.task.stage}. Xếp người vào tổ ở màn Đơn vị sản xuất.</div>}
              </div>
              {data.done > 0 && (
                <div className="rounded-lg border border-blue-100 bg-blue-50 p-3 text-blue-900">
                  <b>{from}</b> giữ <b>{fmt(data.done)} {unit}</b> đã làm. <b>{to?.name || "Người nhận"}</b> chỉ nhận <b>{fmt(data.remaining)} {unit}</b> còn lại.
                </div>
              )}
            </>
          )}
        </div>
      )}
    </Modal>
  );
}
