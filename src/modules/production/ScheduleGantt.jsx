import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, RotateCcw } from "lucide-react";
import { LoadError } from "../../components.jsx";
import { planning } from "../../mesApi.js";
import { usePerm } from "../../perm.jsx";
import { fmt, fmtDate, toast } from "../../ui.js";
import ScheduleTaskModal from "./ScheduleTaskModal.jsx";

/* Lịch sản xuất theo máy (docs/specs/lich-san-xuat-theo-may.md): ngang là ngày, dọc là máy.
   Máy chủ đã lọc theo đội: tổ trưởng chỉ nhận máy và việc của công đoạn mình. */
const D = (ymd) => new Date(`${ymd}T00:00:00`);
const toYMD = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const add = (ymd, n) => { const x = D(ymd); x.setDate(x.getDate() + n); return toYMD(x); };
const diff = (a, b) => Math.round((D(b) - D(a)) / 864e5);
const dm = (ymd) => `${D(ymd).getDate()}/${D(ymd).getMonth() + 1}`;
const WD = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];
const LANE = 30; // px mỗi tầng thanh
const TOP = 28;  // px dành cho thanh tổng "máy bận"
const FOLD = 4;  // máy có nhiều tầng hơn → thu gọn, bấm để xem hết

/** Khung ngày: tuần (T2 → CN) hoặc trọn tháng dương lịch chứa ngày `at`. */
function rangeOf(mode, at) {
  const d = D(at);
  if (mode === "month") return { from: toYMD(new Date(d.getFullYear(), d.getMonth(), 1)), to: toYMD(new Date(d.getFullYear(), d.getMonth() + 1, 0)) };
  const from = add(at, -((d.getDay() + 6) % 7));
  return { from, to: add(from, 6) };
}
const move = (mode, at, k) => (mode === "week" ? add(at, 7 * k) : toYMD(new Date(D(at).getFullYear(), D(at).getMonth() + k, 1)));

const REASONS = [
  { key: "late", label: "Trễ ngày", card: "border-rose-200 bg-rose-50 text-rose-800" },
  { key: "missing", label: "Chưa có ngày / máy", card: "border-slate-200 bg-white text-slate-700" },
  { key: "running_late", label: "Đang làm quá ngày", card: "border-amber-200 bg-amber-50 text-amber-800" },
];
const barStyle = (t, today) => (t.status === "Hoàn thành" ? "bg-emerald-600 text-white"
  : t.status !== "Chờ" ? "bg-amber-300 text-amber-950"
  : t.end < today ? "bg-rose-600 text-white" : "bg-blue-600 text-white");
const LEGEND = [["bg-slate-700", "Khoảng ngày máy bận"], ["bg-blue-600", "Chờ"], ["bg-amber-300", "Đang làm"], ["bg-rose-600", "Trễ, chưa làm"], ["bg-emerald-600", "Hoàn thành"]];

/** Xếp các thanh chồng ngày của 1 máy thành nhiều tầng; spans = các khoảng ngày liền nhau máy bận trong khung. */
function layout(tasks, from, n) {
  const ends = [], busy = new Set();
  const bars = tasks.map((t) => {
    const s = Math.max(0, diff(from, t.start)), e = Math.min(n - 1, diff(from, t.end));
    let lane = ends.findIndex((x) => x < s);
    if (lane < 0) lane = ends.length;
    ends[lane] = e;
    for (let i = s; i <= e; i++) busy.add(i);
    return { t, s, e, lane };
  });
  const spans = [];
  for (let i = 0; i < n; i++) {
    if (!busy.has(i)) continue;
    const last = spans[spans.length - 1];
    if (last && last.e === i - 1) last.e = i; else spans.push({ s: i, e: i });
  }
  spans.forEach((x) => { x.count = bars.filter((b) => b.s <= x.e && b.e >= x.s).length; });
  return { bars, lanes: ends.length, busy: busy.size, spans };
}

export default function ScheduleGantt({ onOpenOrder }) {
  const { can } = usePerm();
  const today = toYMD(new Date());
  const [mode, setMode] = useState("week");
  const [at, setAt] = useState(today);
  const [data, setData] = useState(null);
  const [err, setErr] = useState("");
  const [open, setOpen] = useState(null);
  const [reason, setReason] = useState(null);
  const [more, setMore] = useState(false);
  const [over, setOver] = useState(null);
  const [saving, setSaving] = useState(false);
  const [full, setFull] = useState({}); // máy đang mở xem hết việc
  const drag = useRef(null);
  const reqNo = useRef(0);
  const { from, to } = rangeOf(mode, at);
  const n = diff(from, to) + 1;
  const days = useMemo(() => Array.from({ length: n }, (_, i) => add(from, i)), [from, n]);

  const load = useCallback(async () => {
    const no = ++reqNo.current; // bấm chuyển tuần nhanh: chỉ nhận kết quả của lần gọi cuối
    try { const r = await planning.schedule(from, to); if (no === reqNo.current) { setData(r); setErr(""); } }
    catch (e) { if (no === reqNo.current) setErr(e.message || "Lỗi máy chủ"); }
  }, [from, to]);
  useEffect(() => { load(); }, [load]);

  const save = async (t, body) => {
    setSaving(true);
    try {
      const r = await planning.saveSchedule(t.id, body);
      toast.success(`${t.order_code}: ${r.message}`);
      if (r.warning) toast(r.warning, { icon: "⚠️", duration: 6000 });
      await load();
      return true;
    } catch (e) { toast.error(e.message, { duration: 6000 }); return false; }
    finally { setSaving(false); }
  };

  const rows = useMemo(() => (data?.machines || []).map((m) => ({ m, ...layout(data.tasks.filter((t) => t.machine_id === m.id), from, n) })), [data, from, n]);

  if (!data) return err ? <LoadError message={`Không tải được lịch sản xuất (${err})`} onRetry={load} /> : <div className="py-10 text-sm text-slate-400">Đang tải lịch…</div>;

  const canDrag = (t) => data.can_edit && t.status === "Chờ" && !saving;
  const dragProps = (t) => (canDrag(t) ? { draggable: true,
    onDragStart: (e) => { drag.current = t; e.dataTransfer.setData("text/plain", t.id); e.dataTransfer.effectAllowed = "move"; },
    onDragEnd: () => { drag.current = null; setOver(null); } } : {});
  const dayAt = (e) => { const r = e.currentTarget.getBoundingClientRect(); return Math.min(n - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * n))); };
  const drop = (e, m) => {
    e.preventDefault();
    const t = drag.current, start = days[dayAt(e)];
    drag.current = null; setOver(null);
    if (!t || (t.machine_id === m.id && t.start === start)) return;
    save(t, { machine_id: m.id, start, end: add(start, t.start ? diff(t.start, t.end) : 0) }); // giữ nguyên số ngày làm
  };

  const count = (k) => data.pending.filter((t) => t.reason === k).length;
  const active = reason || REASONS.find((r) => count(r.key))?.key || "late";
  const list = data.pending.filter((t) => t.reason === active);
  const shown = more ? list : list.slice(0, 8);
  const cols = { gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` };
  const shade = (dy) => (dy === today ? "bg-blue-50" : D(dy).getDay() === 0 ? "bg-slate-50" : "");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className="flex overflow-hidden rounded-lg border border-slate-200 text-sm">
            {[["week", "Tuần"], ["month", "Tháng"]].map(([k, lb]) => (
              <button key={k} aria-pressed={mode === k} onClick={() => setMode(k)} className={`px-4 py-1.5 ${mode === k ? "bg-blue-600 text-white" : "bg-white text-slate-600 hover:bg-slate-50"}`}>{lb}</button>
            ))}
          </div>
          <button aria-label="Trước" onClick={() => setAt(move(mode, at, -1))} className="btn-ghost px-2"><ChevronLeft size={16} /></button>
          <span className="min-w-[130px] text-center text-sm font-semibold text-slate-700">{mode === "month" ? `Tháng ${D(from).getMonth() + 1}/${D(from).getFullYear()}` : `${dm(from)} – ${fmtDate(to)}`}</span>
          <button aria-label="Sau" onClick={() => setAt(move(mode, at, 1))} className="btn-ghost px-2"><ChevronRight size={16} /></button>
          <button onClick={() => setAt(today)} className="btn-ghost">Hôm nay</button>
        </div>
        <div className="flex items-center gap-3">
          {data.stages && <span className="text-sm text-slate-500">Công đoạn <b className="text-slate-700">{data.stages.join(", ")}</b></span>}
          <button onClick={load} className="btn-ghost"><RotateCcw size={16} /> Làm mới</button>
        </div>
      </div>
      {err && <LoadError message={`Không tải lại được lịch (${err})`} onRetry={load} />}

      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 font-semibold text-slate-800">Cần xếp</span>
          {REASONS.map((r) => (
            <button key={r.key} aria-pressed={active === r.key} onClick={() => { setReason(r.key); setMore(false); }}
              className={`rounded-full border px-3 py-1 text-xs font-medium ${active === r.key ? "border-blue-600 bg-blue-600 text-white" : "border-slate-200 text-slate-600 hover:bg-slate-50"}`}>{r.label} ({count(r.key)})</button>
          ))}
          {data.can_edit && <span className="text-xs text-slate-500">{active === "running_late" ? "Bấm vào việc để sửa ngày xong dự kiến." : "Kéo việc vào máy và ngày, hoặc bấm vào việc để chọn."}</span>}
        </div>
        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {shown.map((t) => (
            <button key={t.id} {...dragProps(t)} onClick={() => setOpen(t)} className={`rounded-lg border px-3 py-2 text-left text-xs hover:border-blue-400 ${REASONS.find((r) => r.key === active).card}`}>
              <div className="flex justify-between gap-2 text-sm font-semibold"><span>{t.order_code}</span><span className="whitespace-nowrap">{fmt(t.quantity)} {t.unit}</span></div>
              <div className="truncate">{t.product_name}{t.attr_size ? ` · ${t.attr_size}` : ""}</div>
              <div className="truncate">{!data.stages && `${t.stage} · `}{t.start ? `${dm(t.start)} – ${dm(t.end)}` : "Chưa có ngày"} · {data.machines.find((m) => m.id === t.machine_id)?.name || "Chưa có máy"}{t.blow_pending ? " · Chờ Thổi" : ""}</div>
            </button>
          ))}
        </div>
        {!list.length && <div className="mt-2 text-sm text-slate-400">Không có việc nào.</div>}
        {list.length > 8 && <button onClick={() => setMore(!more)} className="mt-3 text-sm font-medium text-blue-600 hover:underline">{more ? "Thu gọn" : `Xem cả ${list.length} việc`}</button>}
      </div>

      <div className="flex flex-wrap gap-4 text-xs text-slate-600">
        {LEGEND.map(([c, l]) => <span key={l} className="flex items-center gap-1.5"><span className={`h-3 w-3 rounded ${c}`} />{l}</span>)}
      </div>

      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <div style={{ minWidth: 160 + n * (mode === "month" ? 38 : 100) }}>
          <div className="flex border-b border-slate-200 bg-slate-50 text-xs">
            <div className="sticky left-0 z-20 w-40 shrink-0 border-r border-slate-200 bg-slate-50 px-3 py-2 font-semibold text-slate-600">Máy</div>
            <div className="grid flex-1" style={cols}>
              {days.map((dy) => (
                <div key={dy} className={`border-r border-slate-100 py-1.5 text-center ${dy === today ? "bg-blue-600 text-white" : "text-slate-600"}`}>
                  <div>{WD[D(dy).getDay()]}</div><div className="font-semibold">{mode === "month" ? D(dy).getDate() : dm(dy)}</div>
                </div>
              ))}
            </div>
          </div>
          {!rows.length && <div className="p-8 text-center text-sm text-slate-400">Chưa có máy nào của công đoạn này.</div>}
          {rows.map(({ m, bars, lanes, busy, spans }) => {
            const vis = full[m.id] ? lanes : Math.min(lanes, FOLD);
            const hidden = bars.filter((b) => b.lane >= vis).length;
            return (
            <div key={m.id} className="flex border-b border-slate-100">
              <div className="sticky left-0 z-20 w-40 shrink-0 border-r border-slate-200 bg-white px-3 py-2">
                <div className="text-sm font-semibold text-slate-800">{m.name}</div>
                <div className={`text-xs ${m.status === "Bảo trì" ? "text-rose-600" : "text-slate-500"}`}>{m.status === "Bảo trì" ? "Bảo trì" : busy ? `Bận ${busy}/${n} ngày` : "Trống"}</div>
                {lanes > FOLD && <button onClick={() => setFull({ ...full, [m.id]: !full[m.id] })} className="mt-1 text-xs font-medium text-blue-600 hover:underline">{full[m.id] ? "Thu gọn" : `Xem thêm ${hidden} việc`}</button>}
              </div>
              <div className="relative flex-1" style={{ height: Math.max(lanes > FOLD ? 72 : 52, vis ? TOP + vis * LANE + 6 : 0) }}
                onDragOver={(e) => { if (drag.current) { e.preventDefault(); const k = `${m.id}|${dayAt(e)}`; if (k !== over) setOver(k); } }}
                onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(null); }} onDrop={(e) => drop(e, m)}>
                <div className="absolute inset-0 grid" style={cols}>
                  {days.map((dy, i) => <div key={dy} className={`border-r border-slate-100 ${over === `${m.id}|${i}` ? "bg-blue-200" : shade(dy)}`} />)}
                </div>
                {spans.map((x) => {
                  const text = `Bận ${x.s === x.e ? dm(days[x.s]) : `${dm(days[x.s])} – ${dm(days[x.e])}`} · ${x.count} việc`;
                  return <div key={x.s} title={text} className="pointer-events-none absolute overflow-hidden whitespace-nowrap rounded bg-slate-700 px-1.5 text-xs font-semibold text-white"
                    style={{ left: `calc(${(x.s / n) * 100}% + 2px)`, width: `calc(${((x.e - x.s + 1) / n) * 100}% - 4px)`, top: 6, height: 18, lineHeight: "18px" }}>{x.e - x.s + 1 < (mode === "month" ? 4 : 1) ? x.count : text}</div>;
                })}
                {bars.filter((b) => b.lane < vis).map(({ t, s, e, lane }) => (
                  <button key={t.id} {...dragProps(t)} onClick={() => setOpen(t)}
                    title={`${t.order_code} · ${t.product_name} · ${fmt(t.quantity)} ${t.unit || ""}\n${fmtDate(t.start)} → ${fmtDate(t.end)}${t.shift ? ` · ${t.shift}` : ""}\n${t.assigned_worker || "Chưa giao ai"} · ${t.status}`}
                    className={`absolute overflow-hidden whitespace-nowrap rounded px-1.5 text-left text-xs font-medium hover:brightness-95 ${barStyle(t, today)}`}
                    style={{ left: `calc(${(s / n) * 100}% + 2px)`, width: `calc(${((e - s + 1) / n) * 100}% - 4px)`, top: TOP + lane * LANE, height: LANE - 4 }}>
                    {mode === "month" && s === e ? t.order_code.replace(/^LSX0*/, "") : `${t.order_code} · ${fmt(t.quantity)}${t.shift ? ` · ${t.shift}` : ""}`}
                  </button>
                ))}
              </div>
            </div>
            );
          })}
        </div>
      </div>
      {open && <ScheduleTaskModal key={open.id} task={open} machines={data.machines} today={today} canEdit={data.can_edit} onSave={save} onClose={() => setOpen(null)}
        onOpenOrder={onOpenOrder && can("production", "view") ? onOpenOrder : null} />}
    </div>
  );
}
