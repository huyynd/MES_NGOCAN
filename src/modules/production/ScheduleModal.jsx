// P2-13: tách từ Production.jsx (dùng chung với màn Kế hoạch).
import React, { useState, useEffect, useRef } from "react";
import { Save, Pencil } from "lucide-react";
import { production } from "../../mesApi.js";
import { machinesForStage } from "../../productionDefaults.js";
import { inputCls, statusClass, toast } from "../../ui.js";
import { DialogBehavior, confirmClose, DateInput, Select } from "../../components.jsx";
import WorkerSelect, { withWorker } from "./WorkerSelect.jsx";
import EditLockBar from "../../EditLockBar.jsx";
import { useEditLock } from "../../useEditLock.js";

/* ---- Modal lập lịch (popup) ---- */
export function ScheduleModal({ lookups, order, onClose, onSaved }) {
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const onCloseRef = useRef(onClose); onCloseRef.current = onClose;
  const knownCodesRef = useRef([]); // mã dòng đã tải — gửi kèm khi Lưu để không xóa nhầm cuộn từ cân

  // Mở hộp = vào chế độ Sửa: giữ khóa trước rồi mới tải. Người khác đang sửa thì chỉ xem.
  const lock = useEditLock(`/production-orders/${order.id}`);
  const { acquire } = lock;
  const load = React.useCallback(() => production.getTasks(order.id).then((d) => { knownCodesRef.current = d.map((t) => t.task_code); setTasks(d); setLoading(false); })
    .catch(e => { toast.error("Lỗi tải phân công: " + e.message); onCloseRef.current(); }), [order.id]);
  const enter = React.useCallback(() => acquire().then(load), [acquire, load]);
  useEffect(() => { enter(); }, [enter]); // P-09: KHÔNG phụ thuộc onClose (hàm mới mỗi lần cha vẽ lại → tải lại, mất phần đang sửa)
  const resume = async () => {
    const r = await acquire();
    if (r?.changed) { await load(); toast("Lệnh đã được người khác sửa — đã tải dữ liệu mới, hãy sửa lại phần chưa lưu.", { icon: "⚠️", duration: 8000 }); }
  };

  const [saving, setSaving] = useState(false); // M40: chống bấm "Lưu thay đổi" 2 lần
  const savingRef = useRef(false);
  const save = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await production.saveTasks(order.id, tasks.filter(t => t.stage), knownCodesRef.current);
      toast.success("Lưu lịch phân công thành công");
      onSaved();
    } catch (e) {
      toast.error("Lỗi lưu lập lịch: " + e.message);
    } finally { savingRef.current = false; setSaving(false); }
  };

  const setTask = (id, k, v) => setTasks(ts => ts.map(t => t.id === id ? { ...t, [k]: v } : t));

  return (
    <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center p-4 z-[60]">
      <div className="bg-white rounded-lg shadow-xl w-full max-w-4xl flex flex-col max-h-[90vh]">
        <DialogBehavior onClose={onClose} />
        <div className="flex items-center justify-between p-4 border-b border-slate-100">
          <h2 className="text-lg font-semibold text-slate-800">Phân công - {order.order_code}</h2>
          <button onClick={(e) => confirmClose(e, onClose)} className="text-slate-400 hover:text-slate-600">&times;</button>
        </div>
        <div className="p-4 overflow-y-auto space-y-3">
          <EditLockBar lock={lock} onResume={resume} />
          {loading ? <p className="text-slate-500">Đang tải…</p> : (
            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-500 text-xs uppercase">
                  <tr>
                    <th className="px-3 py-2 text-left">Công đoạn</th>
                    <th className="px-3 py-2 text-left">Máy</th>
                    <th className="px-3 py-2 text-left">Ngày</th>
                    <th className="px-3 py-2 text-left">Ca</th>
                    <th className="px-3 py-2 text-left">Công nhân</th>
                    <th className="px-3 py-2 text-left">Trạng thái</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {tasks.length === 0 && <tr><td colSpan="6" className="p-4 text-center text-slate-500">Lệnh chưa được chia công đoạn. Vui lòng vào Chi tiết lệnh để Phân công.</td></tr>}
                  {tasks.filter((t) => !t.other_stage).map(t => {
                    const dis = !lock.held || t.status === "Hoàn thành" || t.status === "Đã hủy" || t.status === "Đang sản xuất";
                    return (
                      <tr key={t.id}>
                        <td className="px-3 py-2 font-medium text-slate-700">{t.stage}</td>
                        <td className="px-3 py-2">
                          <Select disabled={dis} className={inputCls} value={t.machine_id || ""} onChange={e => setTask(t.id, "machine_id", e.target.value)}>
                            <option value="">- Chọn máy -</option>
                            {machinesForStage(lookups.machines, t.stage).map(m => (
                              <option key={m.id} value={m.id}>{m.name}</option>
                            ))}
                          </Select>
                        </td>
                        <td className="px-3 py-2">
                          <DateInput disabled={dis} className={inputCls} value={t.planned_date?.slice(0, 10) || ""} onChange={e => setTask(t.id, "planned_date", e.target.value)} />
                        </td>
                        <td className="px-3 py-2">
                          <input disabled={dis} className={inputCls} placeholder="VD: Ca 1" value={t.shift || ""} onChange={e => setTask(t.id, "shift", e.target.value)} />
                        </td>
                        <td className="px-3 py-2">
                          <WorkerSelect row={t} emps={lookups.employees} disabled={dis} className={inputCls} onPick={(emp) => setTasks((ts) => ts.map((x) => (x.id === t.id ? withWorker(x, emp) : x)))} />
                        </td>
                        <td className="px-3 py-2">
                          <span className={`inline-flex px-2 py-0.5 rounded-full text-xs font-medium ${statusClass(t.status)}`}>{t.status}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div className="p-4 border-t border-slate-100 flex justify-end gap-3 bg-slate-50 rounded-b-lg">
          <button onClick={(e) => confirmClose(e, onClose)} className="px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-200 rounded-lg transition-colors">Hủy</button>
          {!loading && !lock.held && !lock.other && !lock.lost
            ? <button onClick={enter} className="btn-primary"><Pencil size={16} /> Vào sửa</button>
            : <button onClick={save} disabled={loading || saving || !lock.held} className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors flex items-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"><Save size={16}/> {saving ? "Đang lưu…" : "Lưu thay đổi"}</button>}
        </div>
      </div>
    </div>
  );
}
