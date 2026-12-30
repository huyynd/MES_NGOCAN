// Cân cuộn Thổi — màn Tablet (spec docs/ai/specs/2026-12-16-can-cuon-thoi.md, plan T9, T11, T12).
// Công nhân chọn trạm → gắn LSX + máy + công nhân → đặt cuộn, bấm nút TRÊN CÂN → cuộn hiện ở đây (hỏi server mỗi 1,5 giây).
// Không có nút Xác nhận trên Tablet (Q7). Lần cân chưa gán / bị từ chối: tổ trưởng xử lý trong hộp "Lần cân cần xử lý".
import React, { useState, useEffect, useRef, useCallback } from "react";
import { Scale, Unlink, ArrowLeftRight, Inbox, Settings2, KeyRound, FileSearch, Plus, Check, X } from "lucide-react";
import { scales, production } from "../../mesApi.js";
import { usePerm } from "../../perm.jsx";
import { ListHeader, SearchSelect, Modal, LoadError } from "../../components.jsx";
import { inputCls, fmt, fmtDec, fmtDateTime, toast } from "../../ui.js";
import { confirmDialog } from "../../confirmDialog.jsx";
import { machinesForStage } from "../../productionDefaults.js";

const POLL_MS = 1500;
const STATION_KEY = "mes_scale_station"; // trạm của Tablet này — nhớ trên máy, mở lại là vào thẳng
const RESULT_TEXT = {
  CREATED: "Đã ghi cuộn", UNASSIGNED: "Chưa gắn lệnh", REJECTED: "Bị từ chối", PARSE_ERROR: "Không đọc được số", DISMISSED: "Đã bỏ qua",
};
const RESULT_CLS = {
  CREATED: "bg-emerald-50 text-emerald-700", UNASSIGNED: "bg-amber-50 text-amber-700",
  REJECTED: "bg-rose-50 text-rose-700", PARSE_ERROR: "bg-rose-50 text-rose-700", DISMISSED: "bg-slate-100 text-slate-600",
};
const kg = (v) => (v == null ? "—" : `${fmtDec(v, 2)} kg`);

/** Tiếng bíp ngắn khi ghi cuộn thành công (Web Audio — không cần file âm thanh). */
function beep() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = beep.ctx || (beep.ctx = new Ctx());
    const o = ctx.createOscillator(); const g = ctx.createGain();
    o.type = "sine"; o.frequency.value = 1200; g.gain.value = 0.15;
    o.connect(g); g.connect(ctx.destination);
    o.start(); o.stop(ctx.currentTime + 0.15);
  } catch { /* trình duyệt chặn âm thanh — bỏ qua */ }
}

function ResultBadge({ result }) {
  return <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${RESULT_CLS[result] || ""}`}>{RESULT_TEXT[result] || result}</span>;
}

/** Ô chọn LSX đang SX + máy Thổi + công nhân — dùng chung cho Gắn trạm và Gán lần cân. */
function TargetFields({ lookups, value, onChange, orders }) {
  const machines = machinesForStage(lookups?.machines, "Thổi");
  const set = (k) => (v) => onChange({ ...value, [k]: v });
  return (
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
      <label className="block">
        <span className="block text-sm font-medium text-slate-600 mb-1.5">Lệnh sản xuất <span className="text-rose-500">*</span></span>
        <SearchSelect ariaLabel="Lệnh sản xuất" value={value.production_order_id} onChange={set("production_order_id")}
          options={orders.map((o) => ({ value: o.id, label: `${o.order_code} · ${o.product_name || ""}` }))} placeholder="Chọn lệnh đang sản xuất…" />
      </label>
      <label className="block">
        <span className="block text-sm font-medium text-slate-600 mb-1.5">Máy thổi</span>
        <SearchSelect ariaLabel="Máy thổi" value={value.machine_id} onChange={set("machine_id")}
          options={machines.map((m) => ({ value: m.id, label: `${m.machine_code} · ${m.name}` }))} placeholder="Chọn máy…" />
      </label>
      <label className="block">
        <span className="block text-sm font-medium text-slate-600 mb-1.5">Công nhân</span>
        <SearchSelect ariaLabel="Công nhân" value={value.assigned_worker_id} onChange={set("assigned_worker_id")}
          options={(lookups?.employees || []).map((e) => ({ value: e.id, label: `${e.employee_code} · ${e.name}` }))} placeholder="Chọn công nhân…" />
      </label>
    </div>
  );
}
const targetBody = (t, lookups) => {
  const emp = (lookups?.employees || []).find((e) => e.id === t.assigned_worker_id);
  return { production_order_id: t.production_order_id, machine_id: t.machine_id || null,
    assigned_worker_id: t.assigned_worker_id || null, assigned_worker: emp?.name || null };
};
const useRunningOrders = () => {
  const [orders, setOrders] = useState([]);
  useEffect(() => { production.list({ status: "Đang sản xuất" }).then((r) => setOrders(r || [])).catch(() => setOrders([])); }, []);
  return orders;
};

/* ---------- Chọn trạm ---------- */
function StationPicker({ onPick }) {
  const [rows, setRows] = useState(null); const [err, setErr] = useState("");
  const load = useCallback(() => { setErr(""); scales.list().then(setRows).catch((e) => setErr(e.message)); }, []);
  useEffect(() => { load(); }, [load]);
  if (err) return <LoadError message={err} onRetry={load} />;
  if (!rows) return <p className="text-sm text-slate-500">Đang tải…</p>;
  if (!rows.length) return <p className="text-sm text-slate-500">Chưa có trạm cân nào. Admin thêm trạm ở nút "Quản trị trạm".</p>;
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
      {rows.filter((s) => s.is_active).map((s) => (
        <button key={s.id} type="button" onClick={() => onPick(s.id)}
          className="text-left min-h-[72px] p-4 rounded-xl border border-slate-200 bg-white hover:border-blue-400 hover:bg-blue-50/40 transition-colors">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-800">{s.code} · {s.name}</span>
            <span className={`text-xs ${s.online ? "text-emerald-600" : "text-slate-400"}`}>{s.online ? "● Có tín hiệu" : "○ Chưa có tín hiệu"}</span>
          </div>
          <div className="text-sm text-slate-500 mt-1">{s.order_code ? `Đang gắn ${s.order_code}` : "Trống — chưa gắn lệnh"}</div>
        </button>
      ))}
    </div>
  );
}

/* ---------- Gắn trạm ---------- */
function BindForm({ stationId, lookups, canEdit, onDone }) {
  const orders = useRunningOrders();
  const [t, setT] = useState({ production_order_id: "", machine_id: "", assigned_worker_id: "" });
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    if (!t.production_order_id) return toast.error("Chọn lệnh sản xuất trước.");
    setSaving(true);
    try { await scales.bind(stationId, targetBody(t, lookups)); toast.success("Đã gắn trạm cân"); onDone(); }
    catch (e) { toast.error(e.message); } finally { setSaving(false); }
  };
  if (!canEdit) return <p className="text-sm text-slate-500">Trạm chưa gắn lệnh. Bạn không có quyền gắn trạm — nhờ tổ trưởng.</p>;
  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-4">
      <p className="text-sm text-slate-600">Trạm chưa gắn lệnh. Chọn lệnh đang sản xuất cho trạm này — mỗi lần bấm nút trên cân sẽ ghi 1 cuộn Thổi vào lệnh đó.</p>
      <TargetFields lookups={lookups} value={t} onChange={setT} orders={orders} />
      <div className="flex justify-end">
        <button type="button" className="btn-primary min-h-[56px] px-6 text-base disabled:opacity-50" disabled={saving} onClick={submit}>
          <Check size={18} aria-hidden="true" /> {saving ? "Đang gắn…" : "Gắn trạm"}
        </button>
      </div>
    </div>
  );
}

/* ---------- Đang cân ---------- */
function LivePanel({ data, canEdit, onRelease }) {
  const { binding: b, totals, recent, station } = data;
  const last = recent[0];
  const pct = totals && totals.planned_qty > 0 ? (totals.actual_kg / totals.planned_qty) * 100 : null;
  const tone = pct == null ? "text-slate-800" : pct > 100 ? "text-rose-600" : pct >= 100 ? "text-amber-600" : "text-slate-800";
  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex flex-wrap items-center gap-x-6 gap-y-2">
        <div className="min-w-0">
          <div className="text-lg font-bold text-slate-800">{b.order_code}</div>
          <div className="text-sm text-slate-500 truncate" title={b.product_name}>{b.product_code} · {b.product_name}</div>
        </div>
        <div className="text-sm text-slate-600">Máy: <b>{b.machine_code ? `${b.machine_code} ${b.machine_name}` : "—"}</b></div>
        <div className="text-sm text-slate-600">Công nhân: <b>{b.assigned_worker || "—"}</b></div>
        <div className="text-sm text-slate-600">Trạm: <b>{station.code}</b></div>
        {canEdit && (
          <button type="button" onClick={onRelease} className="ml-auto btn-ghost min-h-[56px] px-5 text-rose-600 border-rose-200 hover:bg-rose-50">
            <Unlink size={18} aria-hidden="true" /> Nhả trạm
          </button>
        )}
      </div>

      {!station.online && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-sm text-amber-800">
          Chưa nhận tín hiệu từ cân trong 5 phút. Nếu vừa bấm cân mà không thấy cuộn, kiểm tra nguồn cân và WiFi.
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="md:col-span-2 bg-white border border-slate-200 rounded-xl p-6 text-center" aria-live="polite">
          {!last ? (
            <p className="text-slate-500">Đặt cuộn lên cân và bấm nút trên cân để ghi cuộn đầu tiên.</p>
          ) : last.result === "CREATED" ? (
            <>
              <div className="text-sm text-slate-500">Cuộn vừa ghi · {fmtDateTime(last.received_at)}</div>
              <div className="text-5xl font-bold tabular-nums text-slate-800 my-2">{kg(last.weight_kg)}</div>
              <div className="text-lg font-semibold text-emerald-700">{last.roll_code}</div>
            </>
          ) : (
            <>
              <div className="text-sm text-slate-500">Lần cân gần nhất · {fmtDateTime(last.received_at)}</div>
              <div className="text-4xl font-bold tabular-nums text-slate-800 my-2">{kg(last.weight_kg)}</div>
              <div className="flex justify-center"><ResultBadge result={last.result} /></div>
              <p className="text-sm text-rose-700 mt-2">{last.reject_reason || (last.result === "UNASSIGNED" ? "Trạm chưa gắn lệnh — số đã lưu, tổ trưởng gán sau." : "")}</p>
            </>
          )}
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-6">
          <div className="text-sm text-slate-500">Cuộn Thổi của lệnh</div>
          <div className="text-2xl font-bold tabular-nums text-slate-800">{fmt(totals?.rolls ?? 0)} cuộn</div>
          <div className="text-xs text-slate-500 mb-3">trong đó {fmt(totals?.scale_rolls ?? 0)} cuộn từ cân</div>
          <div className="text-sm text-slate-500">Thực tế / kế hoạch</div>
          <div className={`text-2xl font-bold tabular-nums ${tone}`}>{fmtDec(totals?.actual_kg ?? 0, 1)} / {fmt(totals?.planned_qty)}</div>
          {pct != null && pct >= 100 && (
            <div className={`text-sm font-medium mt-1 ${pct > 100 ? "text-rose-600" : "text-amber-600"}`}>
              {pct > 100 ? `Vượt kế hoạch (${fmtDec(pct, 0)}%)` : "Đã đạt kế hoạch"}
            </div>
          )}
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50/70 text-xs font-semibold uppercase tracking-wide text-slate-500">
            <tr><th className="px-4 py-2 text-left">Giờ</th><th className="px-4 py-2 text-right">Khối lượng</th><th className="px-4 py-2 text-left">Mã cuộn</th><th className="px-4 py-2 text-left">Kết quả</th></tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {recent.length ? recent.map((r) => (
              <tr key={r.id}>
                <td className="px-4 py-2 text-slate-600">{fmtDateTime(r.received_at)}</td>
                <td className="px-4 py-2 text-right tabular-nums">{kg(r.weight_kg)}</td>
                <td className="px-4 py-2">{r.roll_code || <span className="text-slate-400">—</span>}</td>
                <td className="px-4 py-2"><ResultBadge result={r.result} />{r.reject_reason && <span className="text-xs text-slate-500 ml-2" title={r.reject_reason}>{r.reject_reason}</span>}</td>
              </tr>
            )) : <tr><td colSpan={4} className="px-4 py-3 text-slate-500">Chưa có lần cân nào</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ---------- T11: Lần cân cần xử lý (tổ trưởng) ---------- */
function PendingModal({ lookups, canEdit, onClose }) {
  const orders = useRunningOrders();
  const [rows, setRows] = useState(null); const [err, setErr] = useState("");
  const [pick, setPick] = useState(null); // lần cân đang gán
  const [t, setT] = useState({ production_order_id: "", machine_id: "", assigned_worker_id: "" });
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => { setErr(""); scales.pending().then(setRows).catch((e) => setErr(e.message)); }, []);
  useEffect(() => { load(); }, [load]);
  const assign = async () => {
    if (!t.production_order_id) return toast.error("Chọn lệnh sản xuất trước.");
    setBusy(true);
    try { const r = await scales.assignReading(pick.id, targetBody(t, lookups)); toast.success(`Đã ghi cuộn ${r.data.roll_code}`); setPick(null); load(); }
    catch (e) { toast.error(e.message); } finally { setBusy(false); }
  };
  const dismiss = async (r) => {
    if (!(await confirmDialog(`Bỏ qua lần cân ${kg(r.weight_kg)} lúc ${fmtDateTime(r.received_at)}?`))) return;
    try { await scales.dismissReading(r.id); toast.success("Đã bỏ qua lần cân"); load(); } catch (e) { toast.error(e.message); }
  };
  return (
    <Modal title="Lần cân cần xử lý" onClose={onClose} size="xl" closeOnBackdrop={!pick}>
      {err ? <LoadError message={err} onRetry={load} /> : !rows ? <p className="text-sm text-slate-500">Đang tải…</p> : (
        <div className="space-y-4">
          <p className="text-sm text-slate-500">Lần cân chưa gắn lệnh hoặc bị từ chối (vượt trần, chưa ổn định…). Số kg vẫn được giữ — gán vào lệnh để tạo cuộn, hoặc bỏ qua nếu là lần bấm nhầm.</p>
          {pick && (
            <div className="border border-blue-200 bg-blue-50/40 rounded-xl p-4 space-y-3">
              <div className="text-sm font-semibold text-slate-700">Gán lần cân {kg(pick.weight_kg)} ({pick.station_code}, {fmtDateTime(pick.received_at)}) vào lệnh</div>
              <TargetFields lookups={lookups} value={t} onChange={setT} orders={orders} />
              <div className="flex justify-end gap-2">
                <button type="button" className="btn-ghost" onClick={() => setPick(null)}>Hủy</button>
                <button type="button" className="btn-primary disabled:opacity-50" disabled={busy} onClick={assign}>{busy ? "Đang gán…" : "Gán vào lệnh"}</button>
              </div>
            </div>
          )}
          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-sm">
              <thead className="bg-slate-50/70 text-xs font-semibold uppercase tracking-wide text-slate-500">
                <tr><th className="px-3 py-2 text-left">Giờ</th><th className="px-3 py-2 text-left">Trạm</th><th className="px-3 py-2 text-right">Khối lượng</th><th className="px-3 py-2 text-left">Lý do</th><th className="px-3 py-2" /></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.length ? rows.map((r) => (
                  <tr key={r.id}>
                    <td className="px-3 py-2 text-slate-600 whitespace-nowrap">{fmtDateTime(r.received_at)}</td>
                    <td className="px-3 py-2">{r.station_code}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{kg(r.weight_kg)}</td>
                    <td className="px-3 py-2"><ResultBadge result={r.result} /> <span className="text-xs text-slate-500">{r.reject_reason}</span></td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      {canEdit && <>
                        <button type="button" className="btn-ghost py-1 px-2 text-xs" onClick={() => { setPick(r); setT({ production_order_id: "", machine_id: "", assigned_worker_id: "" }); }}>Gán vào lệnh</button>
                        <button type="button" title="Bỏ qua lần cân" aria-label="Bỏ qua lần cân" className="p-1.5 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors ml-1" onClick={() => dismiss(r)}><X size={16} aria-hidden="true" /></button>
                      </>}
                    </td>
                  </tr>
                )) : <tr><td colSpan={5} className="px-3 py-3 text-slate-500">Không có lần cân nào cần xử lý</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Modal>
  );
}

/* ---------- T12: Quản trị trạm cân (Admin) ---------- */
const MODES = [["STANDARD", "Chuẩn (ST/US, số + kg)"], ["REVERSED", "Đảo ngược ký tự"], ["CUSTOM_REGEX", "Regex tùy chỉnh"]];
function StationAdminModal({ onClose }) {
  const [rows, setRows] = useState(null); const [err, setErr] = useState("");
  const [edit, setEdit] = useState(null);      // trạm đang sửa / tạo (id rỗng = tạo mới)
  const [shownKey, setShownKey] = useState(null); // { code, key } — khóa chỉ hiện một lần
  const [raw, setRaw] = useState(null);        // { code, rows }
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => { setErr(""); scales.stations().then(setRows).catch((e) => setErr(e.message)); }, []);
  useEffect(() => { load(); }, [load]);
  const save = async () => {
    setBusy(true);
    const data = { code: edit.code, name: edit.name, min_weight_kg: edit.min_weight_kg, is_active: edit.is_active,
      parser_config: { mode: edit.mode, regex: edit.regex || undefined, unit: edit.unit || undefined, decimals: edit.decimals === "" ? undefined : Number(edit.decimals) } };
    try {
      if (edit.id) { await scales.updateStation(edit.id, data); toast.success(`Đã lưu trạm ${edit.code}`); }
      else { const r = await scales.createStation(data); setShownKey({ code: r.data.code, key: r.device_key }); toast.success(`Đã tạo trạm ${r.data.code}`); }
      setEdit(null); load();
    } catch (e) { toast.error(e.message); } finally { setBusy(false); }
  };
  const rotate = async (s) => {
    if (!(await confirmDialog(`Cấp khóa mới cho trạm ${s.code}? Khóa cũ hết hiệu lực ngay — phải nhập khóa mới vào bộ chuyển cân.`, { danger: true, okText: "Cấp khóa mới" }))) return;
    try { const r = await scales.rotateKey(s.id); setShownKey({ code: s.code, key: r.device_key }); } catch (e) { toast.error(e.message); }
  };
  const openRaw = async (s) => { try { setRaw({ code: s.code, rows: await scales.raw(s.id) }); } catch (e) { toast.error(e.message); } };
  const startEdit = (s) => setEdit(s ? { id: s.id, code: s.code, name: s.name, min_weight_kg: s.min_weight_kg, is_active: s.is_active,
    mode: s.parser_config?.mode || "STANDARD", regex: s.parser_config?.regex || "", unit: s.parser_config?.unit || "", decimals: s.parser_config?.decimals ?? "" }
    : { id: null, code: "", name: "", min_weight_kg: 0.1, is_active: true, mode: "STANDARD", regex: "", unit: "", decimals: "" });
  const f = (k) => (e) => setEdit({ ...edit, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value });

  return (
    <Modal title="Quản trị trạm cân" onClose={onClose} size="xl" closeOnBackdrop={!edit}>
      {err ? <LoadError message={err} onRetry={load} /> : !rows ? <p className="text-sm text-slate-500">Đang tải…</p> : (
        <div className="space-y-4">
          {shownKey && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-sm text-amber-800 space-y-1">
              <div>Khóa thiết bị của trạm <b>{shownKey.code}</b> — <b>chỉ hiện một lần</b>. Chép vào bộ chuyển cân (header <code>X-Scale-Key</code>) ngay:</div>
              <code className="block font-mono bg-white border border-amber-200 rounded px-2 py-1 select-all break-all">{shownKey.key}</code>
              <button type="button" className="btn-ghost py-1 px-2 text-xs" onClick={() => setShownKey(null)}>Đã chép, ẩn khóa</button>
            </div>
          )}
          {edit ? (
            <div className="border border-slate-200 rounded-xl p-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                <label className="block"><span className="block text-sm font-medium text-slate-600 mb-1.5">Mã trạm <span className="text-rose-500">*</span></span>
                  <input className={inputCls} value={edit.code} onChange={f("code")} spellCheck={false} autoComplete="off" placeholder="SCALE-01…" /></label>
                <label className="block"><span className="block text-sm font-medium text-slate-600 mb-1.5">Tên trạm <span className="text-rose-500">*</span></span>
                  <input className={inputCls} value={edit.name} onChange={f("name")} autoComplete="off" placeholder="Cân máy thổi 1…" /></label>
                <label className="block"><span className="block text-sm font-medium text-slate-600 mb-1.5">Khối lượng tối thiểu (kg)</span>
                  <input type="number" min="0" step="0.01" className={`${inputCls} no-spin`} value={edit.min_weight_kg} onChange={f("min_weight_kg")} /></label>
                <label className="block"><span className="block text-sm font-medium text-slate-600 mb-1.5">Kiểu đọc chuỗi</span>
                  <select className={inputCls} value={edit.mode} onChange={f("mode")}>{MODES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
                <label className="block"><span className="block text-sm font-medium text-slate-600 mb-1.5">Đơn vị cân gửi</span>
                  <select className={inputCls} value={edit.unit} onChange={f("unit")}><option value="">Tự nhận (theo chữ kg/g)</option><option value="kg">kg</option><option value="g">g</option></select></label>
                <label className="block"><span className="block text-sm font-medium text-slate-600 mb-1.5">Số chữ số lẻ (khi cân không gửi dấu chấm)</span>
                  <input type="number" min="0" max="4" className={`${inputCls} no-spin`} value={edit.decimals} onChange={f("decimals")} placeholder="Để trống nếu cân có dấu chấm…" /></label>
                {edit.mode === "CUSTOM_REGEX" && (
                  <label className="block sm:col-span-2"><span className="block text-sm font-medium text-slate-600 mb-1.5">Regex (1 nhóm bắt số)</span>
                    <input className={`${inputCls} font-mono`} value={edit.regex} onChange={f("regex")} spellCheck={false} placeholder="W:([-+]?\d+(?:\.\d+)?)…" /></label>
                )}
                <label className="flex items-center gap-2 text-sm text-slate-600"><input type="checkbox" checked={edit.is_active} onChange={f("is_active")} /> Đang dùng</label>
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" className="btn-ghost" onClick={() => setEdit(null)}>Hủy</button>
                <button type="button" className="btn-primary disabled:opacity-50" disabled={busy} onClick={save}>{busy ? "Đang lưu…" : edit.id ? "Lưu trạm" : "Tạo trạm"}</button>
              </div>
            </div>
          ) : (
            <div className="flex justify-end"><button type="button" className="btn-primary" onClick={() => startEdit(null)}><Plus size={16} aria-hidden="true" /> Thêm trạm cân</button></div>
          )}
          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-sm">
              <thead className="bg-slate-50/70 text-xs font-semibold uppercase tracking-wide text-slate-500">
                <tr><th className="px-3 py-2 text-left">Mã</th><th className="px-3 py-2 text-left">Tên</th><th className="px-3 py-2 text-left">Kiểu đọc</th><th className="px-3 py-2 text-right">Tối thiểu</th><th className="px-3 py-2 text-left">Gói gần nhất</th><th className="px-3 py-2" /></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.length ? rows.map((s) => (
                  <tr key={s.id} className={s.is_active ? "" : "text-slate-400"}>
                    <td className="px-3 py-2 font-mono text-xs">{s.code}</td>
                    <td className="px-3 py-2">{s.name}{!s.is_active && " (tắt)"}</td>
                    <td className="px-3 py-2">{MODES.find(([v]) => v === (s.parser_config?.mode || "STANDARD"))?.[1]}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{kg(s.min_weight_kg)}</td>
                    <td className="px-3 py-2">{s.last_packet_at ? fmtDateTime(s.last_packet_at) : <span className="text-slate-400">—</span>}</td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      <button type="button" className="btn-ghost py-1 px-2 text-xs" onClick={() => startEdit(s)}>Sửa</button>
                      <button type="button" title="Xem chuỗi gốc từ cân" aria-label="Xem chuỗi gốc từ cân" className="p-1.5 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors ml-1" onClick={() => openRaw(s)}><FileSearch size={16} aria-hidden="true" /></button>
                      <button type="button" title="Cấp khóa thiết bị mới" aria-label="Cấp khóa thiết bị mới" className="p-1.5 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors" onClick={() => rotate(s)}><KeyRound size={16} aria-hidden="true" /></button>
                    </td>
                  </tr>
                )) : <tr><td colSpan={6} className="px-3 py-3 text-slate-500">Chưa có trạm cân nào</td></tr>}
              </tbody>
            </table>
          </div>
          {raw && (
            <div className="border border-slate-200 rounded-xl p-4 space-y-2">
              <div className="flex items-center justify-between">
                <div className="text-sm font-semibold text-slate-700">20 chuỗi gốc gần nhất — trạm {raw.code}</div>
                <button type="button" className="btn-ghost py-1 px-2 text-xs" onClick={() => setRaw(null)}>Đóng</button>
              </div>
              {raw.rows.length ? (
                <ul className="text-xs font-mono divide-y divide-slate-100 max-h-72 overflow-auto">
                  {raw.rows.map((r) => (
                    <li key={r.id} className="py-1.5 flex flex-wrap gap-x-3">
                      <span className="text-slate-400">{fmtDateTime(r.received_at)}</span>
                      <span className="text-slate-800 break-all">{JSON.stringify(r.raw_frame)}</span>
                      <span className="text-slate-500">→ {r.weight_kg == null ? "không đọc được" : kg(r.weight_kg)} · {RESULT_TEXT[r.result]}</span>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-sm text-slate-500">Chưa nhận gói nào từ trạm này.</p>}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

/* ---------- Màn chính ---------- */
export default function ScaleStation({ lookups }) {
  const { can, isAdmin } = usePerm();
  const canEdit = can("production", "edit");
  const [stationId, setStationId] = useState(() => localStorage.getItem(STATION_KEY) || "");
  const [data, setData] = useState(null); const [err, setErr] = useState("");
  const [showPending, setShowPending] = useState(false); const [showAdmin, setShowAdmin] = useState(false);
  const lastIdRef = useRef(undefined);

  const pickStation = (id) => { localStorage.setItem(STATION_KEY, id); lastIdRef.current = undefined; setData(null); setStationId(id); };
  const leaveStation = () => { localStorage.removeItem(STATION_KEY); setData(null); setStationId(""); };

  const poll = useCallback(async () => {
    if (!stationId) return;
    try {
      const d = await scales.live(stationId);
      setErr("");
      // Có lần cân MỚI (không tính lần tải đầu) → bíp nếu đã ghi cuộn
      if (lastIdRef.current !== undefined && d.last_reading_id && d.last_reading_id !== lastIdRef.current) {
        const r = d.recent[0];
        if (r?.result === "CREATED") { beep(); toast.success(`Đã ghi cuộn ${r.roll_code} — ${kg(r.weight_kg)}`); }
        else if (r) toast.error(`Lần cân ${kg(r.weight_kg)}: ${RESULT_TEXT[r.result]}${r.reject_reason ? ` — ${r.reject_reason}` : ""}`, { duration: 6000 });
      }
      lastIdRef.current = d.last_reading_id;
      setData(d);
    } catch (e) {
      if (e.status === 404) { leaveStation(); return; }
      setErr(e.message);
    }
  }, [stationId]);

  useEffect(() => {
    if (!stationId) return undefined;
    poll();
    const t = setInterval(poll, POLL_MS);
    return () => clearInterval(t);
  }, [stationId, poll]);

  const release = async () => {
    if (!(await confirmDialog(`Nhả trạm ${data.station.code} khỏi lệnh ${data.binding.order_code}? Lần bấm cân sau đó sẽ chờ tổ trưởng gán.`, { okText: "Nhả trạm", danger: true }))) return;
    try { await scales.release(stationId); toast.success("Đã nhả trạm cân"); poll(); } catch (e) { toast.error(e.message); }
  };

  return (
    <div className="space-y-4">
      <ListHeader title="Cân cuộn Thổi" subtitle={data?.station ? `${data.station.code} · ${data.station.name}` : undefined} actions={
        <div className="flex flex-wrap gap-2">
          {stationId && <button type="button" className="btn-ghost min-h-[44px]" onClick={leaveStation}><ArrowLeftRight size={16} aria-hidden="true" /> Đổi trạm</button>}
          <button type="button" className="btn-ghost min-h-[44px]" onClick={() => setShowPending(true)}><Inbox size={16} aria-hidden="true" /> Lần cân cần xử lý</button>
          {isAdmin && <button type="button" className="btn-ghost min-h-[44px]" onClick={() => setShowAdmin(true)}><Settings2 size={16} aria-hidden="true" /> Quản trị trạm</button>}
        </div>
      } />

      {!stationId ? (
        <>
          <p className="text-sm text-slate-600 flex items-center gap-2"><Scale size={16} aria-hidden="true" /> Chọn trạm cân đặt cạnh Tablet này. Lần sau mở màn sẽ vào thẳng trạm đã chọn.</p>
          <StationPicker onPick={pickStation} />
        </>
      ) : err && !data ? (
        <LoadError message={err} onRetry={poll} />
      ) : !data ? (
        <p className="text-sm text-slate-500">Đang tải…</p>
      ) : (
        <>
          {err && <div className="bg-rose-50 border border-rose-200 rounded-xl px-4 py-3 text-sm text-rose-800">Mất kết nối tới máy chủ: {err}. Đang thử lại…</div>}
          {data.binding
            ? <LivePanel data={data} canEdit={canEdit} onRelease={release} />
            : <BindForm stationId={stationId} lookups={lookups} canEdit={canEdit} onDone={poll} />}
        </>
      )}

      {showPending && <PendingModal lookups={lookups} canEdit={canEdit} onClose={() => setShowPending(false)} />}
      {showAdmin && <StationAdminModal onClose={() => setShowAdmin(false)} />}
    </div>
  );
}
