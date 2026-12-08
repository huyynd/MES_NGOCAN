import React, { useState, useEffect, useCallback, useRef } from "react";
import { createPortal } from "react-dom";
import { Plus, Trash2, ArrowLeft, Save, CalendarClock, Factory, List, GanttChartSquare, Pencil, Printer, GitBranch, Copy, ChevronDown, ChevronRight, CalendarCheck, Download } from "lucide-react";
import * as XLSX from "xlsx";
import { production } from "../../mesApi.js";
import { DEFAULT_STAGES, stageFactory, machinesForStage } from "../../productionDefaults.js";
import { usePerm } from "../../perm.jsx";
import { inputCls, fmt, fmtDate, statusClass, toast, todayYmd } from "../../ui.js";
import { PageHeader, Section, ListHeader, DataTable, UnitSelect, SearchSelect, DialogBehavior, confirmClose, useRemembered, DateInput, LoadError } from "../../components.jsx";
import { useCloseWindow, CloseDialog, PeriodHistoryButton, ClosingLogButton, ClosedBadge, runReopen, closeReasonLabel, monthVi, vnDate } from "./closing.jsx";
import { PackageCheck, CheckCircle2, Lock, RotateCcw, AlertTriangle, Flag } from "lucide-react";
import Qr from "../../Qr.jsx";
import { SpecFields } from "../../SpecFields.jsx";
import ProductionGantt from "./ProductionGantt.jsx";

// Trả NVL thừa về kho: liệt kê từng phần đã xuất (NVL · lô · vị trí), không trả vượt phần còn lại
// progress: materials_progress của lệnh mới (spec 10.13: tổng trả mỗi NVL ≤ Còn lại); lệnh cũ = null.
function MaterialReturnDialog({ orderId, progress, onClose, onSaved }) {
  const [data, setData] = useState(null);
  const [qty, setQty] = useState({});
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { production.materialReturns(orderId).then(setData).catch((e) => { toast.error(e.message); onClose(); }); }, [orderId]); // eslint-disable-line react-hooks/exhaustive-deps
  const left = (l) => Number(l.issued_qty) - Number(l.returned_qty);
  const lines = (data?.lines || []).filter((l) => left(l) > 1e-6);
  const dirty = Object.values(qty).some(Boolean);
  const canOf = (pid) => { const p = Array.isArray(progress) ? progress.find((x) => x.product_id === pid) : null; return p && p.remaining != null ? Number(p.remaining) : null; };
  const submit = async () => {
    const items = lines.filter((l) => Number(qty[l.trx_id]) > 0).map((l) => ({ trx_id: l.trx_id, quantity: Number(qty[l.trx_id]) }));
    if (!items.length) return toast.error("Nhập số lượng trả cho ít nhất 1 dòng.");
    setBusy(true);
    try { const r = await production.createMaterialReturn(orderId, { note, items }); toast.success(r.message); onSaved(); }
    catch (e) { toast.error(e.message); }
    finally { setBusy(false); }
  };
  // Portal: màn chi tiết bọc form bằng <fieldset disabled> khi đang xem — hộp thoại phải nằm ngoài vùng đó
  return createPortal(
    <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-3xl max-h-[90vh] flex flex-col">
        <DialogBehavior onClose={onClose} dirty={dirty} locked={busy} />
        <div className="px-5 py-4 border-b border-slate-100"><h3 className="font-semibold text-slate-800">Trả NVL về kho</h3></div>
        <div className="p-5 overflow-auto space-y-4">
          {!data ? <p className="text-sm text-slate-400">Đang tải…</p> : lines.length === 0 ? <p className="text-sm text-slate-400">Không còn NVL đã xuất để trả.</p> : (
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-slate-500 border-b border-slate-200">
                <th className="py-2 pr-3">NVL</th><th className="py-2 pr-3">Phiếu · Lô</th><th className="py-2 pr-3">Vị trí</th><th className="py-2 pr-3 text-right">Còn trả được</th><th className="py-2 w-28">SL trả</th>
              </tr></thead>
              <tbody>{lines.map((l) => (
                <tr key={l.trx_id} className="border-b border-slate-100 last:border-0">
                  <td className="py-2 pr-3">{l.product_name}</td>
                  <td className="py-2 pr-3 text-slate-500">{l.slip_code}{l.lot_code ? ` · ${l.lot_code}` : ""}</td>
                  <td className="py-2 pr-3 text-slate-500">{l.location_name || "—"}</td>
                  <td className="py-2 pr-3 text-right">{fmt(left(l))} {l.unit || ""}{canOf(l.product_id) != null && <div className="text-xs text-amber-600">Còn lại theo tiêu hao: {fmt(canOf(l.product_id))}</div>}</td>
                  <td className="py-2"><input type="number" min="0" max={canOf(l.product_id) != null ? Math.min(left(l), canOf(l.product_id)) : left(l)} step="any" aria-label={`Số lượng trả ${l.product_name}`} className={inputCls} value={qty[l.trx_id] ?? ""} onChange={(e) => setQty((q) => ({ ...q, [l.trx_id]: e.target.value }))} /></td>
                </tr>))}</tbody>
            </table>)}
          {lines.length > 0 && <input className={inputCls} placeholder="Ghi chú" aria-label="Ghi chú" value={note} onChange={(e) => setNote(e.target.value)} />}
          {data?.returns?.length > 0 && <p className="text-xs text-slate-500">Đã trả: {data.returns.map((r) => `${r.return_code} (${fmt(r.total_qty)})`).join(", ")}</p>}
        </div>
        <div className="px-5 py-4 border-t border-slate-100 flex justify-end gap-2">
          <button type="button" onClick={(e) => confirmClose(e, onClose)} disabled={busy} className="btn-ghost">Đóng</button>
          {lines.length > 0 && <button type="button" onClick={submit} disabled={busy} className="btn-primary disabled:opacity-60"><RotateCcw size={16} /> {busy ? "Đang lưu…" : "Trả về kho"}</button>}
        </div>
      </div>
    </div>,
    document.body
  );
}

// Hộp thoại danh sách NVL dùng chung: thiếu tồn khi Yêu cầu NVL, NVL còn lại khi Kết thúc lệnh.
// cols: [{ label, render(row), num }]; rows rỗng → không vẽ bảng. children: nút ở chân hộp thoại.
function MaterialListDialog({ title, message, note, cols, rows, onClose, locked, children }) {
  return createPortal(
    <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-2xl max-h-[90vh] flex flex-col">
        <DialogBehavior onClose={onClose} locked={locked} />
        <div className="px-5 py-4 border-b border-slate-100"><h3 className="font-semibold text-slate-800">{title}</h3></div>
        <div className="p-5 overflow-auto space-y-3 text-sm text-slate-700">
          {message && <p className="whitespace-pre-line">{message}</p>}
          {rows?.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-slate-500 border-b border-slate-200">
                  {cols.map((c) => <th key={c.label} className={`py-2 pr-3${c.num ? " text-right" : ""}`}>{c.label}</th>)}
                </tr></thead>
                <tbody>{rows.map((r, i) => (
                  <tr key={i} className="border-b border-slate-100 last:border-0">
                    {cols.map((c) => <td key={c.label} className={`py-2 pr-3${c.num ? " text-right tabular-nums" : ""}`}>{c.render(r)}</td>)}
                  </tr>))}</tbody>
              </table>
            </div>)}
          {note && <p className="text-slate-500">{note}</p>}
        </div>
        <div className="px-5 py-4 border-t border-slate-100 flex justify-end gap-2 flex-wrap">{children}</div>
      </div>
    </div>,
    document.body
  );
}

// Mã cuộn = {mã LSX}_{công đoạn}_{số thứ tự} → ô hẹp chỉ hiện đuôi phân biệt "…_1_001" (mã lạ thì giữ nguyên)
const rollTail = (code) => { const m = /_\d+_\d+$/.exec(code || ""); return m && m.index > 0 ? "…" + m[0] : code; };

const STATUSES = ["Chờ duyệt", "Đã lên kế hoạch", "Chờ nguyên vật liệu", "Đang sản xuất", "Hoàn thành", "Đã hủy"];

// Ô CHỈ HIỂN THỊ (khóa) — thông tin LSX kế thừa từ đơn hàng, không sửa ở LSX
const ReadOnly = ({ children }) => (
  <div className={inputCls + " bg-slate-50 text-slate-700 flex items-center gap-2 cursor-default"}>
    <Lock size={13} className="text-slate-400 shrink-0" />
    <span className="truncate">{children}</span>
  </div>
);

/* ---- Form tạo / sửa lệnh sản xuất ---- */
function ProductionForm({ lookups, editId, copyId, onBack, onSaved, onOpenSalesOrder }) {
  const { can, fperm, isAdmin } = usePerm();
  const fhid = (k) => fperm("production", k) === "hidden";
  const fdis = (k) => fperm("production", k) !== "edit";
  const [f, setF] = useState({
    specs: {}, due_date: "", note: "", priority: "Trung bình", material_type: null, mix_ratio: [], status: ""
  });
  const [finishing, setFinishing] = useState(
    (lookups.finishingOptions || []).map((name) => ({ name, checked: false }))
  );
  const set = (k, v) => setF((s) => ({ ...s, [k]: v }));
  const toggleFin = (i) => setFinishing((a) => a.map((x, k) => (k === i ? { ...x, checked: !x.checked } : x)));

  // Phân công (lệnh nhỏ): công đoạn + sản lượng + máy + ca + đội
  const [tasks, setTasks] = useState([]);
  const [taskSeq, setTaskSeq] = useState(1);
  const [collapsed, setCollapsed] = useState({}); // { [stage]: true } = đang thu gọn
  const toggleStage = (s) => setCollapsed((c) => ({ ...c, [s]: !c[s] }));
  // ===== Sản phẩm đầu ra (tự điền, vẫn sửa được bằng dropdown) =====
  //  - Lệnh 2 công đoạn (Thổi + Cắt): Cắt = SP của lệnh; Thổi = mã cuộn mặc định (app_settings).
  //  - Lệnh 1 công đoạn, hoặc SP là Bán thành phẩm: đầu ra = chính SP của lệnh.
  // Dòng được điền tự động mang cờ _auto: đổi SP lệnh / thêm-bớt công đoạn sẽ tính lại.
  // Người dùng chọn tay trong dropdown → _auto = false, không bị ghi đè nữa.
  const productById = (id) => (lookups.products || []).find((p) => p.id === id);
  const typesOf = (p) => (p?.product_types?.length ? p.product_types : (p?.product_type ? [p.product_type] : []));
  const computeOutput = (stage, pid, hasCut) => {
    if (stage === "Cắt") return pid || "";
    if (productById(pid)?.product_type === "Bán thành phẩm" || !hasCut) return pid || "";
    return lookups.default_roll_product_id || "";
  };
  const withAutoOutputs = (rows, pid) => {
    const hasCut = rows.some((r) => r.stage === "Cắt");
    return rows.map((r) => (r.status === "Hoàn thành" || r._auto === false)
      ? r : { ...r, output_product_id: computeOutput(r.stage, pid, hasCut), _auto: true });
  };
  // Dropdown: Thổi chỉ hiện SP có loại BTP; Cắt chỉ hiện SP có loại Thành phẩm.
  // Luôn giữ giá trị đang chọn trong danh sách (dữ liệu cũ ngoài loại vẫn hiển thị được).
  const outputOptions = (stage, current) => {
    const want = stage === "Thổi" ? "Bán thành phẩm" : "Thành phẩm";
    const list = (lookups.products || []).filter((p) => typesOf(p).includes(want));
    const cur = current && !list.some((p) => p.id === current) ? productById(current) : null;
    return cur ? [cur, ...list] : list;
  };
  // Thêm 1 "lần làm" (task con) cho một công đoạn (cha)
  // Công đoạn đã có dòng → dòng mới KẾ THỪA toàn bộ thông tin của dòng cuối cùng cùng công đoạn
  // (SL, máy, ca, ngày, đội, công nhân, sản phẩm đầu ra...). Chỉ bỏ những gì thuộc riêng dòng cũ:
  // mã dòng/id, trạng thái (về "Chờ"), SL thực tế và phế — là kết quả, không phải kế hoạch.
  const addTaskFor = (stage) => {
    setCollapsed((c) => ({ ...c, [stage]: false })); // mở nhóm khi thêm lần mới
    setTasks((a) => {
      const prev = [...a].reverse().find((x) => x.stage === stage);
      let row;
      if (prev) {
        const { id, task_code, roll_code, ...rest } = prev; // eslint-disable-line no-unused-vars -- mã cuộn do server cấp cho dòng mới
        row = { ...rest, _k: taskSeq, status: "Chờ", actual_qty: "", scrap_qty: "" };
      } else {
        row = { _k: taskSeq, stage, quantity: "", actual_qty: "", scrap_qty: "", machine_id: "", shift: "", planned_date: "", planned_end_date: "", assigned_team: "", assigned_worker: "", assigned_worker_id: "", status: "Chờ", output_product_id: "", _auto: true };
      }
      return withAutoOutputs([...a, row], f.product_id);
    });
    setTaskSeq((s) => s + 1);
  };
  // P-07: dòng đã lưu (có mã) / đã có SL thực → hỏi trước khi xóa
  const rmTask = (k) => {
    const t = tasks.find((x) => x._k === k);
    if (t && (t.task_code || Number(t.actual_qty) > 0)
      && !confirm(`Xóa lần ${t.stage}${t.task_code ? ` ${t.task_code}` : ""}${Number(t.actual_qty) > 0 ? ` (đã có SL thực ${fmt(Number(t.actual_qty))})` : ""}?`)) return;
    setTasks((a) => withAutoOutputs(a.filter((x) => x._k !== k), f.product_id));
  };
  const upTask = (k, field, v) => setTasks((a) => a.map((x) => (x._k === k
    ? { ...x, [field]: v, ...(field === "output_product_id" ? { _auto: false } : {}) } : x)));
  // Đổi SP của lệnh → tính lại đầu ra cho các dòng đang tự động
  useEffect(() => { setTasks((a) => (a.length ? withAutoOutputs(a, f.product_id) : a)); }, [f.product_id]); // eslint-disable-line react-hooks/exhaustive-deps
  // Ô nhập gọn cho bảng phân công (bớt đệm ngang/dọc so với inputCls chuẩn) — để bảng vừa 1 màn hình
  const cellCls = inputCls.replace("px-3 py-2", "px-2 py-1.5");
  // Công nhân (chọn theo ID; lưu kèm tên để hiển thị)
  const emps = lookups.employees || [];
  // Cột Đội đã ẩn → đội tự lấy theo nhà máy của công nhân vừa chọn (giữ dữ liệu cho báo cáo theo đội).
  // Bỏ chọn công nhân thì giữ nguyên đội cũ.
  const setTaskWorker = (k, empId) => setTasks((a) => a.map((x) => {
    if (x._k !== k) return x;
    const emp = emps.find((e) => e.id === empId);
    return { ...x, assigned_worker_id: empId, assigned_worker: emp?.name || "", assigned_team: emp?.factory || x.assigned_team };
  }));

  // Sinh phân công mặc định Thổi + Cắt (silent = tự động, không báo). Không dùng Quy trình công nghệ
  // (chủ dự án chốt 2026-10-09). Chỉ là gợi ý — thừa công đoạn nào người dùng xóa, đổi máy/ca/đội rồi mới Lưu.
  const genFromProcess = async (productId, quantity, { silent = false, defaults = {} } = {}) => {
    if (!productId) { if (!silent) toast.error("Hãy chọn Sản phẩm trước."); return; }
    try {
      const proc = { steps: DEFAULT_STAGES.map((stage) => ({ name: stage, workshop: stageFactory(stage) })) };
      let avail = [];
      try { avail = await production.machineAvailability(); } catch { /* không chặn nếu lỗi */ }
      const mapStage = (s) => /c[ắa]t/i.test(`${s.name || ""} ${s.workshop || ""} ${s.machine_name || ""} ${s.machine_type || ""}`) ? "Cắt" : "Thổi";
      // Gợi ý máy: ưu tiên máy đang rảnh (Hoạt động + tải thấp nhất) và DÙNG 1 MÁY xuyên suốt cho cùng công đoạn
      const chosen = {}; // xưởng/công đoạn -> machine_id đã chọn
      
      const newTasks = [];
      let seq = 1;
      const baseQty = Number(quantity) || 0;
      
      for (const s of proc.steps) {
        const stage = mapStage(s);
        const mids = (s.machine_ids && s.machine_ids.length > 0) ? s.machine_ids : (s.machine_id ? [s.machine_id] : [null]);
        
        // Chia số lượng nếu 1 công đoạn làm trên nhiều máy
        const qtyPerTask = baseQty > 0 ? Math.round(baseQty / mids.length) : "";

        mids.forEach((mId, i) => {
          let chosenMId = mId;
          if (!chosenMId) {
             const wantWs = s.workshop || stageFactory(stage);
             if (chosen[wantWs]) chosenMId = chosen[wantWs];
             else {
               let pool = avail.filter((m) => m.status === "Hoạt động" && m.factory === wantWs);
               if (!pool.length) pool = avail.filter((m) => m.status === "Hoạt động" && (stage === "Cắt" ? /c[ắa]t/i.test(`${m.factory} ${m.machine_type}`) : /th[ổô]i/i.test(`${m.factory} ${m.machine_type}`)));
               if (pool.length) { 
                 pool = [...pool].sort((a, b) => (a.load || 0) - (b.load || 0));
                 chosenMId = pool[0].id; chosen[wantWs] = chosenMId; 
               }
             }
          } else {
             chosen[s.workshop || stage] = chosenMId;
          }

          // Máy cuối cùng sẽ ôm phần dư do làm tròn
          const taskQty = (i === mids.length - 1 && baseQty > 0) ? (baseQty - qtyPerTask * (mids.length - 1)) : qtyPerTask;

          // Kế thừa đội/công nhân CHỈ khi cùng nhà máy với công đoạn (1 công nhân chỉ thuộc 1 nhà máy)
          const stageTeam = stageFactory(stage);
          const teamMatch = defaults.assigned_team && defaults.assigned_team === stageTeam;
          newTasks.push({
            _k: Date.now() + seq, stage, quantity: taskQty, actual_qty: "", scrap_qty: "",
            machine_id: chosenMId || "", shift: defaults.shift || "",
            planned_date: defaults.planned_date || "", planned_end_date: "",
            assigned_team: teamMatch ? defaults.assigned_team : "", assigned_worker: teamMatch ? defaults.assigned_worker : "",
            assigned_worker_id: teamMatch ? (defaults.assigned_worker_id || "") : "",
            status: "Chờ", note: s.name || "", output_product_id: "", _auto: true
          });
          seq++;
        });
      }
      // Dùng productId truyền vào (không đọc f.product_id — lúc nạp lệnh state chưa kịp cập nhật,
      // trước đây làm ô "Sản phẩm đầu ra" rỗng → hiện "-- Cuộn mặc định --" thay vì mã thật)
      setTasks(withAutoOutputs(newTasks, productId)); setTaskSeq(Date.now() + seq + 1);
      if (!silent) {
        const nMc = newTasks.filter((t) => t.machine_id).length;
        toast.success(`Đã tạo ${newTasks.length} công đoạn mặc định (Thổi + Cắt). Gợi ý máy rảnh cho ${nMc}/${newTasks.length} công đoạn. Thừa công đoạn nào hãy xóa, kiểm tra ca/ngày rồi Lưu.`);
      }
    } catch (e) { if (!silent) toast.error("Lỗi: " + e.message); }
  };
  const applyProcess = () => genFromProcess(f.product_id, f.quantity, meta ? {
    defaults: { shift: meta.shift, assigned_team: meta.assigned_team, assigned_worker: meta.assigned_worker, assigned_worker_id: meta.assigned_worker_id, machine_id: meta.machine_id, planned_date: meta.planned_date?.slice(0, 10) },
  } : {});

  // NVL cần cung cấp (kế hoạch cấp NVL) + trạng thái đã yêu cầu (xuất kho)
  // Bảng NVL trống → gợi ý sẵn 1 dòng NVL mặc định (app_settings.default_material_product_id, vd hạt nguyên sinh).
  // Chỉ là gợi ý: đổi / xóa / thêm dòng bình thường. Bảng đã có NVL (từ đơn hàng / đã lưu) thì không đụng.
  const defaultMatRows = () => {
    const id = lookups.default_material_product_id;
    return id ? [{ _k: 1, material_id: id, ratio: "", qty: "", unit: productById(id)?.unit || "", note: "", on_hand: null }] : [];
  };
  const [plannedMats, setPlannedMats] = useState(() => (editId || copyId ? [] : defaultMatRows()));
  const plannedMatsNeed = () => plannedMats.some((m) => m.material_id && Number(m.qty) > Number(m.issued_qty || 0) + 1e-6);
  const [matsIssued, setMatsIssued] = useState(false);
  const [slip, setSlip] = useState(null); // phiếu xuất kho mới nhất {id, slip_code, status}
  const [canReturn, setCanReturn] = useState(false); // còn NVL đã xuất chưa trả
  const [returning, setReturning] = useState(false); // hộp thoại Trả NVL
  const slipPending = slip?.status === 'Chờ xuất';
  // Còn thiếu so với danh sách, chưa có phiếu chờ → cho yêu cầu (lần đầu hoặc bổ sung)
  const matsNeeded = !slipPending && plannedMatsNeed();
  const [pmSeq, setPmSeq] = useState(2); // 2: chừa _k = 1 cho dòng NVL gợi ý mặc định
  const [pmBusy, setPmBusy] = useState(false);
  const nvlOptions = (lookups.products || []).filter((p) => p.product_type === 'Nguyên vật liệu')
    .map((p) => ({ value: p.id, label: `${p.product_name}${p.product_code ? ` (${p.product_code})` : ''}` }));
  const addMat = () => { setPlannedMats((a) => [...a, { _k: pmSeq, material_id: "", ratio: "", qty: "", unit: "", note: "", on_hand: null }]); setPmSeq((s) => s + 1); };
  const rmMat = (k) => setPlannedMats((a) => a.filter((x) => x._k !== k));
  const upMat = (k, field, v) => setPlannedMats((a) => a.map((x) => {
    if (x._k !== k) return x;
    const nx = { ...x, [field]: v };
    if (field === 'material_id') { const p = (lookups.products || []).find((pp) => pp.id === v); nx.unit = p?.unit || x.unit; nx.on_hand = null; }
    return nx;
  }));
  const suggestFromBom = async () => {
    try {
      const d = await production.materials(editId);
      if (!d.has_bom || !d.lines?.length) return toast.error('Sản phẩm chưa có BOM để gợi ý.');
      setPlannedMats(d.lines.map((l, i) => ({ _k: i + 1, material_id: l.material_id, ratio: "", qty: Math.round((l.suggested_qty || 0) * 100) / 100, unit: l.unit || '', note: '', on_hand: l.on_hand, held: l.held, available: l.available })));
      setPmSeq(d.lines.length + 1);
      toast.success(`Đã đổ ${d.lines.length} NVL gợi ý từ BOM. Hãy chỉnh/xóa theo thực tế rồi Lưu.`);
    } catch (e) { toast.error('Lỗi lấy gợi ý BOM: ' + e.message); }
  };
  // Đổi số lượng lệnh khi đã có phiếu NVL: KHÔNG tự đổi NVL — hiện đề xuất theo BOM, người dùng bấm mới áp dụng
  const suggestAfterQtyChange = async (matLines) => {
    const d = await production.materials(editId).catch(() => null);
    if (!d?.has_bom || !d.lines?.length) { toast.error("Số lượng lệnh đã đổi — hãy kiểm tra lại danh sách NVL."); return; }
    const issuedOf = (id) => Number(plannedMats.find((m) => m.material_id === id)?.issued_qty || 0);
    // BOM có thể lặp 1 NVL ở nhiều dòng → gộp, vì danh sách NVL mỗi loại chỉ 1 dòng
    const byMat = new Map();
    d.lines.forEach((l) => {
      const cur = byMat.get(l.material_id);
      if (cur) cur.suggested_qty = (cur.suggested_qty || 0) + (l.suggested_qty || 0);
      else byMat.set(l.material_id, { ...l });
    });
    const rows = [...byMat.values()].map((l) => ({ ...l, qty: Math.round((l.suggested_qty || 0) * 100) / 100 }));
    const msg = rows.map((l) => {
      const diff = l.qty - issuedOf(l.material_id);
      return `• ${l.material_name || l.material_code || 'NVL'}: đề xuất ${fmt(l.qty)}, đã xuất ${fmt(issuedOf(l.material_id))}${diff > 0 ? ` → thiếu ${fmt(diff)}` : diff < 0 ? ` → thừa ${fmt(-diff)}` : ''}`;
    }).join('\n');
    if (!confirm(`Số lượng lệnh đã đổi. NVL theo BOM:\n${msg}\n\nCập nhật danh sách NVL theo đề xuất? (Phiếu chờ xuất tự cập nhật; phần thiếu bấm "Yêu cầu NVL", phần thừa bấm "Trả NVL".)`)) return;
    const others = matLines.filter((m) => !rows.some((l) => l.material_id === m.material_id));
    await production.savePlannedMaterials(editId, [...rows.map((l) => ({ material_id: l.material_id, qty: l.qty, unit: l.unit })), ...others]);
  };
  const requestMats = async () => {
    const lines = plannedMats.filter((m) => m.material_id && Number(m.qty) > 0);
    if (!lines.length) return toast.error('Chưa có NVL cần cung cấp (số kg > 0) để yêu cầu.');
    if (!confirm(isNewFlow
      ? `Xuất kho ngay phần NVL còn thiếu?\nTồn kho sẽ bị trừ ngay, không cần Kho xác nhận.`
      : `Tạo phiếu xuất kho (Chờ xuất) cho phần NVL còn thiếu?\nPhiếu sẽ gửi sang app Xuất kho để xác nhận trừ kho.`)) return;
    setPmBusy(true);
    try {
      const r = await production.requestMaterials(editId, lines);
      toast.success(isNewFlow ? `${r.message || 'Đã xuất NVL.'} Tồn kho đã được trừ.` : (r.message || 'Đã tạo phiếu xuất kho.'));
      setMatsIssued(true);
      loadData();
    } catch (e) {
      // Thiếu tồn (lệnh mới): hiện bảng khả dụng / cần / thiếu thay cho toast dài
      if (e.data?.shortages?.length) setShortDlg(e.data.shortages);
      else toast.error(e.message);
    }
    finally { setPmBusy(false); }
  };
  // Kết thúc lệnh (lệnh mới): xác nhận + liệt kê NVL còn lại; lỗi 400 hiện message + danh sách backend trả
  const [finishDlg, setFinishDlg] = useState(null); // { error?, materials? }
  const [finishing2, setFinishing2] = useState(false);
  const doFinish = async () => {
    setFinishing2(true);
    try {
      const r = await production.finish(editId);
      toast.success(r.message || 'Đã kết thúc lệnh.');
      setFinishDlg(null);
      loadData();
    } catch (e) {
      setFinishDlg({ error: e.message, materials: e.data?.materials || null, running: e.data?.code === 'RUNNING_TASKS' });
    } finally { setFinishing2(false); }
  };

  const [editing, setEditing] = useState(!editId); // tạo mới = sửa ngay; mở sẵn = xem
  const [meta, setMeta] = useState(null); // dữ liệu lệnh đã nạp (mã lệnh, SP, đơn...) cho tem QR
  // LSX tạo từ dòng đơn hàng → SP / KH / SL cần SX / Đơn vị kế thừa, chỉ hiển thị (không sửa ở LSX)
  const fromOrder = !!meta?.sales_order_item_id;
  // Lệnh mới (xuất NVL ngay): backend trả materials_progress là mảng; lệnh cũ = null → giữ giao diện cũ
  const isNewFlow = Array.isArray(meta?.materials_progress);
  const progressOf = (id) => (isNewFlow ? meta.materials_progress.find((p) => p.product_id === id) : null);
  // Spec 10.10: lệnh mới đã xuất NVL (còn NVL đã xuất ròng) → khóa ô Số lượng (backend cũng chặn)
  const qtyLockedByNvl = isNewFlow && meta.materials_progress.some((p) => Number(p.issued) - Number(p.returned) > 1e-6);
  const gateMsg = meta?.gate_message || null; // khác null → khóa ghi SL thực / hoàn thành dòng
  const [shortDlg, setShortDlg] = useState(null); // danh sách thiếu tồn khi Yêu cầu NVL
  // M40: khoá nút Lưu trong lúc đang gửi (chống bấm 2 lần). Ref chặn ngay lập tức — state chỉ cập nhật
  // sau lần render, 2 cú bấm sát nhau vẫn lọt nếu chỉ dựa vào state.
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  // Danh sách NVL lúc nạp (khóa so sánh) — chỉ kiểm trần NVL khi SL / đơn vị / danh sách thật sự đổi
  const matsKey = (ls) => JSON.stringify((ls || []).filter((m) => m.material_id).map((m) => [m.material_id, Number(m.qty) || 0, String(m.unit || '').toUpperCase()]).sort());
  const loadedMatsKeyRef = useRef(null);
  // Chỉ lệnh Đã hủy mới khóa toàn bộ form. Dòng ĐÃ Hoàn thành khóa riêng từng dòng (bất biến).
  const locked = meta?.status === 'Đã hủy';
  const [rollAvail, setRollAvail] = useState(null);       // tồn cuộn khả dụng ở BTP cho công đoạn Cắt
  const [selCodes, setSelCodes] = useState(() => new Set()); // task_code các dòng đang tích chọn để hoàn thành
  const [completing, setCompleting] = useState(false);
  const [cutModal, setCutModal] = useState(null);         // hộp xác nhận lô cuộn khi hoàn thành dòng Cắt
  const toggleSel = (code) => setSelCodes((s) => { const n = new Set(s); n.has(code) ? n.delete(code) : n.add(code); return n; });

  // Nạp dữ liệu khi sửa
  const loadData = useCallback(() => {
    if (!editId) return;
    production.rollAvailability(editId).then(setRollAvail).catch(() => setRollAvail(null));
    production.get(editId).then((d) => {
      setMeta(d);
      setF({
        product_id: d.product_id, customer_id: d.customer_id || "", quantity: d.quantity, unit: d.unit || "",
        specs: d.specs || {},
        due_date: d.due_date?.slice(0, 10) || "", note: d.note || "", priority: d.priority || "Trung bình",
        material_type: d.material_type || null, mix_ratio: d.mix_ratio || [], status: d.status || ""
      });
      const saved = new Map((d.finishing || []).map((x) => [x.name, !!x.checked]));
      const names = [...new Set([...(lookups.finishingOptions || []), ...saved.keys()])];
      setFinishing(names.map((name) => ({ name, checked: saved.get(name) || false })));
      production.getTasks(editId).then((rows) => {
        if (rows && rows.length) {
          const hasCut = rows.some((t) => t.stage === "Cắt");
          setTasks(withAutoOutputs(rows.map((t, i) => ({
            _k: i + 1, id: t.id, task_code: t.task_code, roll_code: t.roll_code || "", stage: t.stage, quantity: t.quantity, actual_qty: t.actual_qty ?? "", scrap_qty: t.scrap_qty ?? "",
            machine_id: t.machine_id || "", shift: t.shift || "",
            planned_date: t.planned_date?.slice(0, 10) || "", planned_end_date: t.planned_end_date?.slice(0, 10) || "",
            assigned_team: t.assigned_team || "", assigned_worker: t.assigned_worker || "", assigned_worker_id: t.assigned_worker_id || "", status: t.status,
            output_product_id: t.output_product_id || "",
            // Trống hoặc trùng giá trị mặc định → coi là tự động; khác → người dùng đã chọn tay, giữ nguyên
            _auto: !t.output_product_id || t.output_product_id === computeOutput(t.stage, d.product_id, hasCut),
          })), d.product_id));
          setTaskSeq(rows.length + 1);
        } else {
          // Mặc định: chưa có phân công → tự dựng công đoạn theo loại SP, SL = SL lệnh
          // Kế thừa ca/đội/công nhân/máy đã phân bổ ở màn Kế hoạch (lưu ở cấp lệnh)
          genFromProcess(d.product_id, d.quantity, {
            silent: true,
            defaults: { shift: d.shift, assigned_team: d.assigned_team, assigned_worker: d.assigned_worker, assigned_worker_id: d.assigned_worker_id, machine_id: d.machine_id, planned_date: d.planned_date?.slice(0, 10) },
          });
        }
      }).catch((e) => toast.error("Không tải được phân công của lệnh — bấm Làm mới: " + e.message));
      // NVL cần cung cấp + trạng thái đã xuất kho
      production.plannedMaterials(editId).then((pm) => {
        setMatsIssued(!!pm.materials_issued);
        setSlip(pm.slip || null);
        setCanReturn(!!pm.can_return);
        const lines = pm.lines || [];
        loadedMatsKeyRef.current = matsKey(lines);
        const mix = (d.mix_ratio || []).filter((r) => r.material_id);
        if (lines.length) {
          // Đã có NVL cấp → ghép tỷ lệ (%) từ mix_ratio theo material_id
          const ratioBy = {};
          mix.forEach((r) => { ratioBy[r.material_id] = r.ratio; });
          setPlannedMats(lines.map((l, i) => ({ _k: i + 1, material_id: l.material_id, ratio: ratioBy[l.material_id] ?? '', qty: Number(l.qty), unit: l.unit || '', note: l.note || '', on_hand: Number(l.on_hand), pending: Number(l.pending) || 0, blocked: Number(l.blocked) || 0, held: Number(l.held) || 0, available: Number(l.available) || 0, own_pending: Number(l.own_pending) || 0, issued_qty: Number(l.issued_qty) || 0 })));
          setPmSeq(lines.length + 1);
        } else if (mix.length) {
          // THỪA HƯỞNG từ đơn hàng: chưa có NVL cấp nhưng LSX đã định NVL (mix_ratio từ dòng đơn)
          // → dựng sẵn dòng NVL, điền tỷ lệ, số kg để trống cho người dùng nhập.
          const rows = mix.map((r, i) => {
            const p = (lookups.products || []).find((pp) => pp.id === r.material_id);
            return { _k: i + 1, material_id: r.material_id, ratio: r.ratio ?? '', qty: '', unit: p?.unit || '', note: '', on_hand: null };
          });
          setPlannedMats(rows);
          setPmSeq(rows.length + 1);
        } else {
          setPlannedMats([]); // dòng NVL gợi ý chỉ thêm khi bấm Sửa (xem effect bên dưới), không hiện ở chế độ xem
          setPmSeq(2);
        }
      }).catch((e) => toast.error("Không tải được NVL của lệnh — bấm Làm mới: " + e.message));
    }).catch((e) => toast.error("Lỗi tải lệnh sản xuất: " + e.message));
  }, [editId]); // eslint-disable-line
  useEffect(() => { loadData(); }, [loadData]);
  // Đang Sửa mà bảng NVL trống (và chưa xuất kho NVL) → gợi ý sẵn dòng NVL mặc định
  useEffect(() => {
    if (editing && !matsIssued) setPlannedMats((a) => (a.length ? a : defaultMatRows()));
  }, [editing, matsIssued]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sao chép từ lệnh nguồn → lệnh mới (không copy phân công; sẽ tự dựng theo loại SP khi mở sửa)
  useEffect(() => {
    if (editId || !copyId) return;
    production.get(copyId).then((d) => {
      setF({
        product_id: d.product_id, customer_id: d.customer_id || "", quantity: d.quantity, unit: d.unit || "",
        specs: d.specs || {},
        due_date: d.due_date?.slice(0, 10) || "", note: d.note || "", priority: d.priority || "Trung bình",
        material_type: d.material_type || null, mix_ratio: d.mix_ratio || [], status: ""
      });
      const saved = new Map((d.finishing || []).map((x) => [x.name, !!x.checked]));
      const names = [...new Set([...(lookups.finishingOptions || []), ...saved.keys()])];
      setFinishing(names.map((name) => ({ name, checked: saved.get(name) || false })));
      // Sao chép danh sách NVL + tỷ lệ từ lệnh nguồn (số kg copy theo để chỉnh lại)
      production.plannedMaterials(copyId).then((pm) => {
        const ratioBy = {}; (d.mix_ratio || []).forEach((r) => { if (r.material_id) ratioBy[r.material_id] = r.ratio; });
        const lines = pm.lines || [];
        const rows = lines.length
          ? lines.map((l, i) => ({ _k: i + 1, material_id: l.material_id, ratio: ratioBy[l.material_id] ?? '', qty: Number(l.qty) || '', unit: l.unit || '', note: l.note || '', on_hand: null }))
          : (d.mix_ratio || []).filter((r) => r.material_id).map((r, i) => {
              const p = (lookups.products || []).find((pp) => pp.id === r.material_id);
              return { _k: i + 1, material_id: r.material_id, ratio: r.ratio ?? '', qty: '', unit: p?.unit || '', note: '', on_hand: null };
            });
        const finalRows = rows.length ? rows : defaultMatRows();
        setPlannedMats(finalRows); setPmSeq(finalRows.length + 1);
      }).catch((e) => toast.error("Không tải được NVL của lệnh nguồn — bấm Làm mới: " + e.message));
    }).catch((e) => toast.error("Lỗi tải lệnh nguồn: " + e.message));
  }, [copyId, editId]); // eslint-disable-line

  // auto đổ đơn vị theo sản phẩm + tự dựng phân công theo loại SP (khi tạo mới)
  const onProduct = (id) => {
    const p = lookups.products.find((x) => x.id === id);
    setF((s) => ({ ...s, product_id: id, unit: p?.unit || s.unit }));
    if (!editId && id) genFromProcess(id, f.quantity, { silent: true });
  };
  // đổi SL lệnh → đồng bộ vào các phân công chưa có sản lượng thực tế
  const onQuantity = (v) => {
    setF((s) => ({ ...s, quantity: v }));
    setTasks((a) => a.map((t) => (t.actual_qty === "" || t.actual_qty == null ? { ...t, quantity: v } : t)));
  };

  const save = async () => {
    if (!f.product_id) return toast.error("Vui lòng chọn Sản phẩm");
    if (!f.quantity || Number(f.quantity) <= 0) return toast.error("Vui lòng nhập Số lượng hợp lệ");
    const capQty = Number(f.quantity) * 1.5;
    // Ràng buộc 1: SẢN LƯỢNG (kế hoạch) của TỪNG LẦN không được vượt 150% Số lượng cần sản xuất.
    const overPlan = tasks.filter((t) => t.stage && (Number(t.quantity) || 0) > capQty + 1e-6);
    if (overPlan.length) {
      return toast.error(`Sản lượng một lần không được vượt 150% Số lượng cần sản xuất (${fmt(f.quantity)} → tối đa ${fmt(capQty)}). Có lần vượt: ${overPlan.map((t) => `${t.stage} (${fmt(Number(t.quantity))})`).join(", ")}. Vui lòng xem xét lại sản lượng.`);
    }
    // Ràng buộc 2: Σ SỐ LƯỢNG THỰC TẾ cộng dồn tại dòng cha (mỗi công đoạn) chỉ được vượt
    // tối đa 50% Số lượng cần sản xuất.
    const actualByStage = {};
    tasks.forEach((t) => { if (t.stage) actualByStage[t.stage] = (actualByStage[t.stage] || 0) + (Number(t.actual_qty) || 0); });
    const over = Object.entries(actualByStage).filter(([, s]) => s > capQty + 1e-6);
    if (over.length) {
      return toast.error(`Số lượng thực tế cộng dồn của công đoạn ${over.map(([stg, s]) => `${stg} (${fmt(s)})`).join(", ")} vượt quá 150% Số lượng cần sản xuất (${fmt(f.quantity)} → tối đa ${fmt(capQty)}). Vui lòng xem xét lại số lượng thực tế.`);
    }
    // Ràng buộc 3: khi CHỦ ĐỘNG chọn "Hoàn thành" → tất cả công đoạn phải có đủ máy, công nhân, SL thực tế
    // (bỏ yêu cầu ca, đội — 2 cột đã ẩn). Không áp khi đang lưu bổ sung thông tin vào lệnh đã Hoàn thành.
    const isSettingCompletion = f.status === 'Hoàn thành' && f.status !== meta?.status;
    if (isSettingCompletion && tasks.length > 0) {
      const missing = tasks.filter((t) => t.stage && (
        !t.machine_id || !t.assigned_worker_id ||
        (t.actual_qty === '' || t.actual_qty == null || Number(t.actual_qty) <= 0)
      ));
      if (missing.length > 0) {
        const details = missing.map((t) => {
          const lacks = [];
          if (!t.machine_id) lacks.push('máy');
          if (!t.assigned_worker_id) lacks.push('công nhân');
          if (!t.actual_qty || Number(t.actual_qty) <= 0) lacks.push('SL thực tế');
          return `${t.stage} (thiếu: ${lacks.join(', ')})`;
        }).join('; ');
        return toast.error(`Không thể xác nhận Hoàn thành — các công đoạn sau chưa đủ thông tin: ${details}. Vui lòng gán đủ máy, công nhân và nhập sản lượng thực tế.`);
      }
    }
    // Tỷ lệ (%) ở bảng NVL gộp → đồng bộ về mix_ratio (cấp lệnh); Số KG lưu riêng ở savePlannedMaterials.
    const mixRatio = plannedMats.filter((m) => m.material_id).map((m) => ({ material_id: m.material_id, ratio: m.ratio === '' || m.ratio == null ? null : Number(m.ratio) }));
    const matLines = plannedMats.filter((m) => m.material_id);
    if (new Set(matLines.map((m) => m.material_id)).size < matLines.length) return toast.error("Danh sách có NVL bị trùng — mỗi NVL chỉ nhập 1 dòng.");
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    // Lưu NVL sau lệnh → nếu danh sách NVL bị từ chối thì lệnh đã lưu mà NVL chưa: báo rõ, giữ danh sách trên form
    const saveMats = async (id) => {
      try { await production.savePlannedMaterials(id, matLines); return true; }
      catch (e) { toast.error(`Lệnh đã lưu nhưng danh sách NVL chưa lưu: ${e.message}`, { duration: 8000 }); return false; }
    };
    try {
      // Kiểm trần NVL đầu vào TRƯỚC khi lưu gì (lệnh mới / lệnh xuất NVL ngay) — vượt thì không lưu, giữ nguyên form
      const qtyChanged = !!editId && (Number(f.quantity) !== Number(meta?.quantity) || String(f.unit || '').toUpperCase() !== String(meta?.unit || '').toUpperCase());
      const matsChanged = !editId || matsKey(matLines) !== loadedMatsKeyRef.current;
      if (matLines.length && f.status !== 'Đã hủy' && (!editId || isNewFlow) && (qtyChanged || matsChanged)) {
        const chk = await production.checkMaterialCap({ id: editId || null, quantity: f.quantity, unit: f.unit, lines: matLines.map((m) => ({ material_id: m.material_id, qty: m.qty, unit: m.unit })) });
        if (chk?.message) { toast.error(chk.message); return; }
      }
      if (editId) {
        // Status: chỉ áp khi người dùng CHỦ ĐỘNG đổi (khác trạng thái đã nạp).
        const statusChanged = f.status && f.status !== meta?.status;
        const { status, ...rest } = f;
        // Giảm SL kèm giảm NVL: lưu danh sách NVL TRƯỚC (trần còn theo SL cũ) rồi mới đổi SL — tránh bị chặn oan theo NVL cũ
        const matsFirst = status !== 'Đã hủy' && matLines.length > 0 && Number(f.quantity) < Number(meta?.quantity);
        if (matsFirst) {
          try { await production.savePlannedMaterials(editId, matLines); }
          catch (e) { toast.error(`Chưa lưu gì — danh sách NVL bị từ chối: ${e.message}`, { duration: 8000 }); return; }
        }
        await production.update(editId, { ...rest, mix_ratio: mixRatio, finishing }); // các trường (kể cả SL mới), chưa đụng status
        await production.saveTasks(editId, tasks.filter((t) => t.stage)); // recompute status theo tiến độ + SL mới
        const updated = statusChanged ? await production.update(editId, { status }) : null; // áp status thủ công cuối cùng → thắng recompute
        // Lệnh vừa hủy: danh sách NVL do hệ thống xử lý (phiếu chờ hủy / phiếu trả), không ghi đè
        if (status !== 'Đã hủy' && !matsFirst && !(await saveMats(editId))) { setEditing(true); return; } // giữ form + danh sách NVL để sửa
        if (matsIssued && status !== 'Đã hủy' && Number(f.quantity) !== Number(meta?.quantity)) await suggestAfterQtyChange(matLines);
        toast.success(updated?.material_return_code
          ? `Đã hủy lệnh và trả NVL về kho (phiếu ${updated.material_return_code})`
          : "Lưu lệnh sản xuất thành công");
        setEditing(false); // Ở LẠI màn chi tiết (không thoát ra list)
        loadData();        // nạp lại dữ liệu vừa lưu
      } else {
        // Tạo mới: lưu NVL (mix_ratio + material_type) cùng lệnh, rồi lưu số kg NVL cấp
        const created = await production.create({ ...f, mix_ratio: mixRatio, finishing });
        if (created?.id && matLines.length && !(await saveMats(created.id))) { onSaved(created?.id); return; } // lệnh đã tạo → mở chi tiết để nhập lại NVL
        toast.success("Tạo lệnh sản xuất mới thành công");
        onSaved(created?.id); // tạo mới → ở lại màn chi tiết của bản ghi vừa tạo
      }
    } catch (e) { toast.error("Lỗi lưu lệnh sản xuất: " + e.message); }
    finally { savingRef.current = false; setSaving(false); }
  };

  // ===== Hoàn thành dòng phân công (thiết kế cuộn BTP) =====
  // Kiểm tra các dòng (theo task_code) đã đủ máy / công nhân / SL thực chưa.
  const validateForComplete = (codes) => {
    const rows = tasks.filter((t) => codes.includes(t.task_code));
    const missing = rows.filter((t) => !t.machine_id || !(t.assigned_worker_id || t.assigned_worker) || !(Number(t.actual_qty) > 0));
    if (missing.length) {
      const details = missing.map((t) => {
        const lacks = [];
        if (!t.machine_id) lacks.push('máy');
        if (!(t.assigned_worker_id || t.assigned_worker)) lacks.push('công nhân');
        if (!(Number(t.actual_qty) > 0)) lacks.push('SL thực');
        return `${t.stage} (${lacks.join(', ')})`;
      }).join('; ');
      toast.error(`Chưa đủ điều kiện hoàn thành: ${details}. Vui lòng điền đủ rồi thử lại.`);
      return false;
    }
    return true;
  };

  // Bắt đầu hoàn thành: nếu có dòng Cắt → mở hộp xác nhận lô cuộn; nếu không → hoàn thành ngay.
  const startComplete = async (codes) => {
    codes = codes.filter((c) => c); // bỏ dòng chưa lưu (chưa có task_code)
    if (!codes.length) return toast.error('Chưa chọn dòng nào đã lưu để hoàn thành. Hãy "Lưu phân công" trước.');
    if (!validateForComplete(codes)) return;
    const hasCut = tasks.some((t) => codes.includes(t.task_code) && t.stage === 'Cắt');
    if (hasCut) {
      try {
        const info = await production.rollAvailability(editId);
        setCutModal({ codes, lots: info.lots || [], finish: new Set(), spec_label: info.spec_label, total_kg: info.total_kg });
      } catch (e) { toast.error('Lỗi tải tồn cuộn: ' + e.message); }
    } else {
      finishComplete(codes, []);
    }
  };

  // Gọi API: lưu nháp (giữ task_code) rồi hoàn thành. Lô "đã hết cuộn" gắn vào dòng Cắt cuối cùng.
  const finishComplete = async (codes, finishLots) => {
    if (completing) return;
    setCompleting(true);
    try {
      await production.saveTasks(editId, tasks.filter((t) => t.stage));
      const cutCodes = tasks.filter((t) => codes.includes(t.task_code) && t.stage === 'Cắt').map((t) => t.task_code);
      const blowCodes = codes.filter((c) => !cutCodes.includes(c));
      const items = [
        ...blowCodes.map((c) => ({ task_code: c })),
        ...cutCodes.map((c, i) => ({ task_code: c, roll_finish_lots: i === cutCodes.length - 1 ? finishLots : [] })),
      ];
      await production.completeTasks(editId, items);
      toast.success(`Đã hoàn thành ${codes.length} dòng phân công`);
      setSelCodes(new Set()); setCutModal(null); loadData();
    } catch (e) { toast.error('Lỗi hoàn thành: ' + e.message); }
    finally { setCompleting(false); }
  };

  // Admin hủy hoàn thành 1 dòng
  const reopenRow = async (taskId) => {
    if (!taskId) return;
    if (!confirm('Hủy hoàn thành dòng này và hoàn kho về đúng như đã ghi?')) return;
    try { await production.reopenTask(taskId); toast.success('Đã hủy hoàn thành dòng'); loadData(); }
    catch (e) { toast.error('Lỗi hủy hoàn thành: ' + e.message); }
  };

  // ── Chốt cuối tháng (R5): "Đóng" lệnh + "Hủy hoàn thành" lệnh đã đóng thủ công ──
  const { win: closeWin, allowed: mayClose } = useCloseWindow();
  const [closeDlg, setCloseDlg] = useState(false);
  const closedManually = meta?.close_reason != null; // close_reason IS NULL = lệnh tự Hoàn thành theo logic cũ
  // Đóng: cần quyền + trong khoảng ngày (ẩn ngoài khoảng ngày — tiêu chí 1); "Hủy hoàn thành": chỉ cần quyền
  const canShowClose = !!editId && mayClose && !!closeWin?.open && !closedManually && !["Hoàn thành", "Đã hủy"].includes(meta?.status);
  const doReopen = async () => {
    const r = await runReopen({ kind: "order", id: editId, code: meta?.order_code, closedAt: meta?.closed_at });
    if (r) loadData();
  };

  const del = async () => {
    if (!confirm(`Xóa lệnh sản xuất ${meta?.order_code || ""}?`)) return;
    try { await production.remove(editId); toast.success("Đã xóa lệnh sản xuất thành công"); onSaved(); } catch (e) { toast.error("Lỗi xóa: " + e.message); }
  };

  return (
    <div className="space-y-5">
      <PageHeader title={<span className="inline-flex items-center gap-2 flex-wrap">
          {!editId ? (copyId ? "Tạo lệnh sản xuất (sao chép)" : "Tạo lệnh sản xuất") : editing ? "Sửa lệnh sản xuất" : "Chi tiết lệnh sản xuất"}
          {meta?.order_code && <span className="text-slate-400 font-normal">· {meta.order_code}</span>}
          {editId && meta?.status && <span className={`inline-flex px-2.5 py-0.5 rounded-full text-sm font-medium ${statusClass(meta.status)}`}>{meta.status}</span>}
          {editId && meta?.sales_order_code && (onOpenSalesOrder
            ? <button type="button" onClick={() => onOpenSalesOrder(meta.sales_order_id)} className="text-sm font-normal text-blue-600 hover:underline" title="Mở đơn hàng">Đơn {meta.sales_order_code}</button>
            : <span className="text-sm font-normal text-slate-500">Đơn {meta.sales_order_code}</span>)}
        </span>} onBack={onBack}
        actions={editId && !editing ? (<>
          {locked && <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-slate-100 text-slate-500 border border-slate-200"><Lock size={12} aria-hidden="true" /> Đã {meta?.status} · không thể sửa</span>}
          {meta?.status === 'Hoàn thành' && !locked && <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-amber-50 text-amber-700 border border-amber-200">⚠ Hoàn thành · cần bổ sung phân công</span>}
          {can("production", "edit") && matsNeeded && !locked && meta?.status !== 'Hoàn thành' && <button onClick={requestMats} disabled={pmBusy} className="btn-ghost text-amber-700 border-amber-300 hover:bg-amber-50"><PackageCheck size={16} /> Yêu cầu NVL</button>}
          {can("production", "edit") && canReturn && !locked && <button onClick={() => setReturning(true)} className="btn-ghost"><RotateCcw size={16} /> Trả NVL</button>}
          {can("production", "edit") && isNewFlow && !locked && meta?.status === 'Đang sản xuất' && <button type="button" onClick={() => setFinishDlg({})} className="btn-ghost"><Flag size={16} /> Kết thúc lệnh</button>}
          {closedManually && <ClosedBadge reason={meta.close_reason} note={meta.close_note} byName={meta.closed_by_name} at={meta.closed_at} />}
          {canShowClose && <button type="button" onClick={() => setCloseDlg(true)} className="btn-ghost"><Lock size={16} aria-hidden="true" /> Đóng</button>}
          {closedManually && mayClose && <button type="button" onClick={doReopen} className="btn-ghost"><RotateCcw size={16} aria-hidden="true" /> Hủy hoàn thành</button>}
          {mayClose && <ClosingLogButton orderId={editId} orderCode={meta?.order_code} />}
          {can("production", "edit") && !locked && <button onClick={() => setEditing(true)} className="btn-ghost"><Pencil size={16} /> Sửa</button>}
          {can("production", "delete") && ["Chờ duyệt", "Đã hủy"].includes(f.status) && <button onClick={del} className="btn-ghost" style={{ color: "#e11d48" }}><Trash2 size={16} /> Xóa</button>}
        </>) : (<>
          {editId && <button onClick={() => { setEditing(false); loadData(); }} className="btn-ghost">Hủy</button>}
          <button onClick={save} disabled={saving} className="btn-primary disabled:opacity-60 disabled:cursor-not-allowed"><Save size={16} /> {saving ? "Đang lưu…" : "Lưu lệnh sản xuất"}</button>
        </>)} />

      <fieldset disabled={!editing} className="space-y-5">
      <Section title="Thông tin sản xuất cơ bản">
        {/* LSX tạo từ dòng đơn hàng: Sản phẩm / Khách hàng / SL cần SX / Đơn vị KẾ THỪA từ đơn → chỉ hiển thị.
            Sửa ở LSX sẽ lệch ngược lại đơn hàng (backend cũng chặn). LSX tạo tay (không gắn đơn) vẫn nhập bình thường. */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-4">
          {!fhid("product_id") && <Field label="Sản phẩm" required>
            {fromOrder ? (
              <ReadOnly>{(() => { const p = productById(f.product_id); return p ? `${p.product_code} · ${p.product_name}` : "—"; })()}</ReadOnly>
            ) : (
              <SearchSelect
                value={f.product_id}
                onChange={onProduct}
                options={lookups.products.map((p) => ({ value: p.id, label: `${p.product_code} · ${p.product_name}` }))}
                placeholder="-- Chọn sản phẩm --"
                disabled={fdis("product_id")}
              />
            )}
          </Field>}
          {!fhid("customer_id") && <Field label="Khách hàng">
            {fromOrder ? (
              <ReadOnly>{lookups.customers.find((c) => c.id === f.customer_id)?.name || "— Khách lẻ —"}</ReadOnly>
            ) : (
              <select className={inputCls} disabled={fdis("customer_id")} value={f.customer_id} onChange={(e) => set("customer_id", e.target.value)}>
                <option value="">-- Không / Khách lẻ --</option>
                {lookups.customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            )}
          </Field>}
          {!fhid("quantity") && <Field label="Số lượng cần sản xuất" required>
            {fromOrder ? (
              <ReadOnly>{fmt(f.quantity)}</ReadOnly>
            ) : (
              <>
                <input type="number" min="0" className={inputCls} disabled={fdis("quantity") || qtyLockedByNvl} value={f.quantity} onChange={(e) => onQuantity(e.target.value)} />
                {qtyLockedByNvl && <p className="mt-1 text-xs text-slate-500">Lệnh đã xuất NVL nên không sửa số lượng được. Muốn làm thêm, hãy tạo lệnh sản xuất mới.</p>}
              </>
            )}
          </Field>}
          <Field label="Đơn vị">
            {fromOrder ? (
              <ReadOnly>{f.unit || productById(f.product_id)?.unit || "—"}</ReadOnly>
            ) : (
              <UnitSelect value={f.unit} onChange={(v) => set("unit", v)} />
            )}
          </Field>
          <Field label="Ngày giao (deadline)">
            <DateInput className={inputCls} value={f.due_date} onChange={(e) => set("due_date", e.target.value)} />
          </Field>
          {!fhid("priority") && <Field label="Độ ưu tiên">
            <select className={inputCls} disabled={fdis("priority")} value={f.priority} onChange={(e) => set("priority", e.target.value)}>
              <option value="Cao">Cao (Gấp)</option>
              <option value="Trung bình">Trung bình</option>
              <option value="Thấp">Thấp</option>
            </select>
          </Field>}
          {editId && <Field label="Trạng thái">
            {/* 'Hoàn thành' được suy ra tự động khi hoàn thành các dòng phân công — không đặt tay ở đây. */}
            <select className={inputCls} value={f.status} onChange={(e) => set("status", e.target.value)}>
              {!f.status && <option value="">-- Chọn trạng thái --</option>}
              {STATUSES.filter((s) => (s !== 'Hoàn thành' || f.status === 'Hoàn thành') && !(s === 'Đã hủy' && meta?.status === 'Hoàn thành')).map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            {f.status === 'Hoàn thành' && <p className="text-xs text-slate-400 mt-1">Lệnh đã Hoàn thành (tự động theo sản lượng). Dùng "Hủy hoàn thành" trên từng dòng nếu cần sửa.</p>}
          </Field>}
          <Field label="Ghi chú">
            <input className={inputCls} value={f.note} onChange={(e) => set("note", e.target.value)} />
          </Field>
        </div>
        
      </Section>

      {editId && meta && (() => {
        const target = Number(f.quantity) || 0;
        const produced = Number(meta.produced_qty) || 0;
        const pctDone = target > 0 ? Math.min(100, Math.round((produced / target) * 100)) : 0;
        const remain = Math.max(0, target - produced);
        const stat = (label, value, sub, cls = "text-slate-800") => (
          <div className="bg-white rounded-xl border border-slate-200 px-4 py-3">
            <div className="text-xs text-slate-500 mb-1">{label}</div>
            <div className={`text-2xl font-bold ${cls}`}>{value}</div>
            {sub && <div className="text-[11px] text-slate-400 mt-0.5">{sub}</div>}
          </div>
        );
        return (
          <Section title="Kết quả thực tế">
            {/* Phế không ghi theo lệnh — chỉ thống kê ở màn Phế phẩm (Áp phế). */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              {stat("Trạng thái", <span className={`inline-flex px-2.5 py-0.5 rounded-full text-sm font-medium ${statusClass(meta.status)}`}>{meta.status}</span>, `${meta.task_done || 0}/${meta.task_count || 0} việc xong`)}
              {stat("Số lượng cần SX", fmt(target), f.unit)}
              {stat("Đã sản xuất", fmt(produced), `Còn lại ${fmt(remain)} ${f.unit || ""}`, pctDone >= 100 ? "text-emerald-600" : "text-blue-600")}
              {stat("% đã sản xuất", pctDone + "%", null, pctDone >= 100 ? "text-emerald-600" : "text-blue-600")}
            </div>
            <div className="mt-3">
              <div className="flex justify-between text-xs text-slate-500 mb-1">
                <span>Tiến độ sản xuất</span><span>{fmt(produced)}/{fmt(target)} {f.unit}</span>
              </div>
              <div className="h-2.5 rounded-full bg-slate-100 overflow-hidden">
                <div className={`h-full rounded-full ${pctDone >= 100 ? "bg-emerald-500" : "bg-blue-500"}`} style={{ width: `${Math.max(pctDone, 2)}%` }} />
              </div>
            </div>
          </Section>
        );
      })()}

      {!fhid("attributes") && (
      <Section title={<>Thông số đặc thù <span className="text-slate-400 font-normal">(kế thừa xuyên suốt)</span></>}>
        {/* Cùng bộ 5 thông số với Đơn hàng (lưu dạng specs) — trước đây form gộp "Rộng × Dài" vào 1 ô và
            không có Số lớp → thông số lệnh lệch với đơn, hàng nhập kho không giao được.
            Lệnh tạo từ dòng đơn: thông số kế thừa từ đơn, chỉ xem (sửa ở đơn hàng). */}
        {(() => {
          const fromOrder = !!(editId && meta?.sales_order_item_id);
          return (<>
            <SpecFields specs={f.specs} disabled={fdis("attributes") || fromOrder} onChange={(sp) => set("specs", sp)} />
            {fromOrder && <p className="text-xs text-slate-400 mt-2">Lệnh tạo từ đơn hàng — thông số kế thừa từ dòng đơn; muốn đổi hãy sửa ở đơn hàng.</p>}
          </>);
        })()}
      </Section>
      )}

      <Section title="Nguyên vật liệu cần cung cấp"
        action={<div className="flex items-center gap-2">
          {matsIssued
            ? (slip?.status === 'Đã xuất'
                ? <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200"><PackageCheck size={14} /> Đã xuất kho{slip?.slip_code ? ` · ${slip.slip_code}` : ''}</span>
                : <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-amber-50 text-amber-700 border border-amber-200"><PackageCheck size={14} /> Chờ xuất kho{slip?.slip_code ? ` · ${slip.slip_code}` : ''}</span>)
            : null}
          {editing && <>
                {editId && <button type="button" onClick={suggestFromBom} className="btn-ghost text-blue-600 border-blue-200 hover:bg-blue-50"><GitBranch size={16} /> Lấy gợi ý từ BOM</button>}
                <button type="button" onClick={addMat} className="btn-ghost text-blue-600 border-blue-200 hover:bg-blue-50"><Plus size={16} /> Thêm NVL</button>
              </>}
        </div>}>
        {/* Loại nguyên liệu (gộp vào mục NVL) */}
        <div className="mb-4">
          <p className="text-xs font-semibold text-slate-500 uppercase mb-2">Loại nguyên liệu</p>
          <div className="flex gap-4 flex-wrap">
            <label className={`flex items-center gap-2.5 px-4 py-2.5 rounded-xl border-2 cursor-pointer transition-colors select-none ${
              f.material_type === 'zin'
                ? 'border-emerald-500 bg-emerald-50 text-emerald-800'
                : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
            } ${editing ? '' : 'cursor-default pointer-events-none'}`}>
              <input type="checkbox" className="hidden" disabled={!editing}
                checked={f.material_type === 'zin'}
                onChange={() => set("material_type", f.material_type === 'zin' ? null : 'zin')} />
              <span className={`w-4 h-4 rounded border-2 flex items-center justify-center flex-shrink-0 ${
                f.material_type === 'zin' ? 'border-emerald-500 bg-emerald-500' : 'border-slate-300'
              }`}>
                {f.material_type === 'zin' && <svg className="w-2.5 h-2.5 text-white" fill="currentColor" viewBox="0 0 16 16"><path d="M13.485 1.431a1.473 1.473 0 0 1 2.104 2.062l-7.84 9.801a1.473 1.473 0 0 1-2.12.04L.431 8.138a1.473 1.473 0 0 1 2.084-2.083l4.111 4.112 6.82-8.69a.486.486 0 0 1 .04-.046z"/></svg>}
              </span>
              <span className="text-sm font-medium">Hàng zin</span>
              <span className="text-xs text-slate-400">(100% nhựa nguyên sinh)</span>
            </label>
            <label className={`flex items-center gap-2.5 px-4 py-2.5 rounded-xl border-2 cursor-pointer transition-colors select-none ${
              f.material_type === 'pha'
                ? 'border-amber-500 bg-amber-50 text-amber-800'
                : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
            } ${editing ? '' : 'cursor-default pointer-events-none'}`}>
              <input type="checkbox" className="hidden" disabled={!editing}
                checked={f.material_type === 'pha'}
                onChange={() => set("material_type", f.material_type === 'pha' ? null : 'pha')} />
              <span className={`w-4 h-4 rounded border-2 flex items-center justify-center flex-shrink-0 ${
                f.material_type === 'pha' ? 'border-amber-500 bg-amber-500' : 'border-slate-300'
              }`}>
                {f.material_type === 'pha' && <svg className="w-2.5 h-2.5 text-white" fill="currentColor" viewBox="0 0 16 16"><path d="M13.485 1.431a1.473 1.473 0 0 1 2.104 2.062l-7.84 9.801a1.473 1.473 0 0 1-2.12.04L.431 8.138a1.473 1.473 0 0 1 2.084-2.083l4.111 4.112 6.82-8.69a.486.486 0 0 1 .04-.046z"/></svg>}
              </span>
              <span className="text-sm font-medium">Hàng pha</span>
              <span className="text-xs text-slate-400">(tái chế)</span>
            </label>
            {f.material_type && editing && (
              <button type="button" onClick={() => set("material_type", null)}
                className="text-xs text-slate-400 hover:text-slate-600 underline self-center">
                Bỏ chọn
              </button>
            )}
          </div>
        </div>
        <div className="border border-slate-200 rounded-xl overflow-x-auto bg-slate-50/50">
          <table className="w-full min-w-[1120px] text-left text-sm whitespace-nowrap">
            <thead>
              <tr className="bg-slate-100/50 border-b border-slate-200 text-slate-600 font-semibold text-xs">
                <th className="px-3 py-2.5 w-12 text-center uppercase tracking-wider">STT</th>
                <th className="px-3 py-2.5 uppercase tracking-wider">Nguyên vật liệu</th>
                <th className="px-3 py-2.5 w-24 uppercase tracking-wider">Tỷ lệ (%)</th>
                <th className="px-3 py-2.5 w-28 uppercase tracking-wider">Số kg</th>
                <th className="px-3 py-2.5 w-24 uppercase tracking-wider">ĐVT</th>
                <th className="px-3 py-2.5 w-24 uppercase tracking-wider text-right">Đã xuất</th>
                {isNewFlow && <th className="px-3 py-2.5 w-24 uppercase tracking-wider text-right" title="Tính theo sản lượng công đoạn cuối và định mức">Tiêu hao</th>}
                {isNewFlow && <th className="px-3 py-2.5 w-24 uppercase tracking-wider text-right" title="Đã xuất − đã trả − tiêu hao">Còn lại</th>}
                <th className="px-3 py-2.5 w-24 uppercase tracking-wider">Tồn kho</th>
                <th className="px-3 py-2.5 w-32 uppercase tracking-wider">Đang giữ</th>
                <th className="px-3 py-2.5 w-28 uppercase tracking-wider">Khả dụng</th>
                <th className="px-3 py-2.5 uppercase tracking-wider">Ghi chú</th>
                {editing && <th className="px-3 py-2.5 w-10"></th>}
              </tr>
            </thead>
            <tbody>
              {plannedMats.length === 0 && (
                <tr><td colSpan={(editing ? 11 : 10) + (isNewFlow ? 2 : 0)} className="px-3 py-4 text-center text-slate-400 bg-white">Chưa có NVL. {editing ? 'Bấm “Lấy gợi ý từ BOM” hoặc “Thêm NVL”.' : ''}</td></tr>
              )}
              {plannedMats.map((r, i) => {
                // Thiếu = phần chưa xuất, chưa lên phiếu của lệnh này vượt khả dụng
                const lack = Number(r.qty) - Number(r.issued_qty || 0) - Number(r.own_pending || 0) - Number(r.available || 0);
                const short = r.on_hand != null && lack > 1e-6;
                const pg = progressOf(r.material_id); // lệnh mới: đã xuất / tiêu hao / còn lại theo backend
                return (
                <tr key={r._k} className="border-b border-slate-100 last:border-0 bg-white align-top">
                  <td className="px-3 py-2.5 text-center text-slate-500 font-medium">{i + 1}</td>
                  <td className="px-3 py-2.5">
                    {editing
                      ? <SearchSelect value={r.material_id} onChange={(v) => upMat(r._k, 'material_id', v)} options={nvlOptions} placeholder="-- Chọn NVL --" />
                      : <span className="font-medium text-slate-700">{nvlOptions.find((o) => o.value === r.material_id)?.label || '—'}</span>}
                  </td>
                  <td className="px-3 py-2.5">
                    {editing
                      ? <input type="number" min="0" step="any" className={inputCls} value={r.ratio ?? ''} onChange={(e) => upMat(r._k, 'ratio', e.target.value)} placeholder="%" style={{ minWidth: 72 }} />
                      : <span className="font-medium">{r.ratio != null && r.ratio !== '' ? `${r.ratio}%` : '—'}</span>}
                  </td>
                  <td className="px-3 py-2.5">
                    {editing
                      ? <input type="number" min="0" step="any" className={inputCls} value={r.qty} onChange={(e) => upMat(r._k, 'qty', e.target.value)} placeholder="kg" style={{ minWidth: 96 }} />
                      : <span className="font-medium">{fmt(r.qty)}</span>}
                  </td>
                  <td className="px-3 py-2.5">
                    {editing
                      ? <input className={inputCls} value={r.unit} onChange={(e) => upMat(r._k, 'unit', e.target.value)} placeholder="ĐVT" style={{ minWidth: 72 }} />
                      : <span className="text-slate-600">{r.unit || 'KG'}</span>}
                  </td>
                  <td className="px-3 py-2.5 text-right tabular-nums">
                    {pg ? <span className="text-slate-600">{fmt(pg.issued || 0)}{Number(pg.returned) > 0 && <span className="block text-[11px] text-slate-400">đã trả {fmt(pg.returned)}</span>}</span> : <>
                    <span className={Number(r.issued_qty) > Number(r.qty) + 1e-6 ? 'text-amber-700 font-semibold' : 'text-slate-600'}>{fmt(r.issued_qty || 0)}</span>
                    {Number(r.issued_qty) > Number(r.qty) + 1e-6 && <span className="block text-[11px] text-amber-700">thừa {fmt(Number(r.issued_qty) - Number(r.qty))}</span>}
                    </>}
                  </td>
                  {isNewFlow && <td className="px-3 py-2.5 text-right tabular-nums text-slate-600">{pg?.consumed != null ? fmt(pg.consumed) : '—'}</td>}
                  {isNewFlow && <td className="px-3 py-2.5 text-right tabular-nums">
                    {pg?.remaining == null ? <span className="text-slate-400">—</span>
                      : pg.over ? <span className="inline-flex items-center gap-1 text-amber-700 font-semibold" title="Tiêu hao vượt số NVL đang ở xưởng (đã xuất − đã trả)"><AlertTriangle size={14} aria-hidden="true" />{fmt(0)} (vượt {fmt(Math.max(0, Number(pg.consumed || 0) - Number(pg.issued || 0) + Number(pg.returned || 0)))} {r.unit || "kg"})</span>
                      : <span className="text-slate-700">{fmt(pg.remaining)}</span>}
                  </td>}
                  <td className="px-3 py-2.5">
                    {r.on_hand == null
                      ? <span className="text-slate-400 text-xs">— lưu để xem</span>
                      : <span className="text-slate-700">{fmt(r.on_hand)}</span>}
                  </td>
                  <td className="px-3 py-2.5">
                    {r.on_hand != null && <span className="text-slate-600">{fmt(r.held || 0)}
                      {Number(r.pending) > 0 && <span className="block text-[11px] text-slate-400">phiếu chờ {fmt(r.pending)}</span>}
                      {Number(r.blocked) > 0 && <span className="block text-[11px] text-slate-400">kho không xuất được {fmt(r.blocked)}</span>}
                    </span>}
                  </td>
                  <td className="px-3 py-2.5">
                    {r.on_hand != null && <span className={short ? 'text-rose-600 font-semibold' : 'text-emerald-700 font-medium'}>{fmt(r.available || 0)}{short && <span className="block text-[11px] font-normal">thiếu {fmt(lack)}</span>}</span>}
                  </td>
                  <td className="px-3 py-2.5">
                    {editing
                      ? <input className={inputCls} value={r.note} onChange={(e) => upMat(r._k, 'note', e.target.value)} placeholder="ghi chú" style={{ minWidth: 120 }} />
                      : <span className="text-slate-500">{r.note || ''}</span>}
                  </td>
                  {editing && (
                    <td className="px-3 py-2.5">
                      <button type="button" onClick={() => rmMat(r._k)} className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded transition-colors"><Trash2 size={15} /></button>
                    </td>
                  )}
                </tr>
              ); })}
            </tbody>
          </table>
        </div>
      </Section>

      {shortDlg && <MaterialListDialog title="Không đủ tồn kho để xuất NVL" onClose={() => setShortDlg(null)}
        message="Chưa xuất được — kho không đủ số lượng khả dụng cho các NVL dưới đây. Nhập thêm hàng vào kho hoặc giảm số kg cần cung cấp rồi bấm Yêu cầu NVL lại."
        cols={[
          { label: "NVL", render: (x) => `${x.code || ""} ${x.name || ""}${x.lot_code ? ` (lô ${x.lot_code})` : ""}`.trim() || "—" },
          { label: "Khả dụng", num: true, render: (x) => `${fmt(x.on_hand)} ${x.unit || ""}` },
          { label: "Cần", num: true, render: (x) => `${fmt(x.need)} ${x.unit || ""}` },
          { label: "Thiếu", num: true, render: (x) => <span className="text-rose-600 font-semibold">{fmt(x.buy)} {x.unit || ""}</span> },
        ]} rows={shortDlg}>
        <button type="button" onClick={() => setShortDlg(null)} className="btn-ghost">Đóng</button>
      </MaterialListDialog>}

      {finishDlg && (() => {
        // Lỗi từ backend có danh sách materials → dùng; chưa gửi → liệt kê NVL còn lại theo materials_progress
        const left = finishDlg.materials
          ? finishDlg.materials.map((m) => ({ name: `${m.product_code || ""} ${m.product_name || ""}`.trim(), unit: m.unit, remaining: Number(m.remaining) }))
          : (meta?.materials_progress || []).filter((p) => Number(p.remaining) > 1e-6).map((p) => {
              const pr = productById(p.product_id);
              return { name: pr ? `${pr.product_code || ""} ${pr.product_name}`.trim() : "—", unit: pr?.unit, remaining: Number(p.remaining) };
            });
        // R8: còn NVL → bước tiếp theo là Trả NVL (nút chính); không có quyền trả → hướng dẫn liên hệ, không bảo bấm nút
        const mayReturn = can("production", "edit") && canReturn;
        const hasLeft = left.length > 0;
        // R11: còn dòng phân công đang chạy → chỉ hiện câu lỗi + nút Đóng (không bảng NVL, không Trả NVL)
        if (finishDlg.running) return (
          <MaterialListDialog title={`Kết thúc lệnh ${meta?.order_code || ""}`.trim()} onClose={() => setFinishDlg(null)} message={finishDlg.error} rows={[]}>
            <button type="button" onClick={() => setFinishDlg(null)} className="btn-primary">Đóng</button>
          </MaterialListDialog>
        );
        return (
          <MaterialListDialog title={`Kết thúc lệnh ${meta?.order_code || ""}`.trim()} onClose={() => setFinishDlg(null)} locked={finishing2}
            message={finishDlg.error || (hasLeft
              ? (mayReturn
                ? "Lệnh còn NVL đã xuất chưa dùng hết. Lập phiếu trả NVL cho phần còn lại (nút Trả NVL) rồi kết thúc lệnh."
                : "Lệnh còn NVL đã xuất chưa dùng hết. Liên hệ người có quyền trả NVL để lập phiếu trả phần còn lại, rồi kết thúc lệnh.")
              : "Không còn NVL đã xuất chưa dùng. Xác nhận kết thúc lệnh — lệnh chuyển sang Hoàn thành.")}
            cols={[
              { label: "NVL", render: (x) => x.name || "—" },
              { label: "Còn lại", num: true, render: (x) => `${fmt(x.remaining)} ${x.unit || ""}` },
            ]} rows={left}>
            <button type="button" onClick={() => setFinishDlg(null)} disabled={finishing2} className="btn-ghost">Đóng</button>
            <button type="button" onClick={doFinish} disabled={finishing2} className={`${hasLeft ? "btn-ghost" : "btn-primary"} disabled:opacity-60`}><Flag size={16} /> {finishing2 ? "Đang kết thúc…" : "Kết thúc lệnh"}</button>
            {hasLeft && mayReturn && <button type="button" onClick={() => { setFinishDlg(null); setReturning(true); }} disabled={finishing2} className="btn-primary"><RotateCcw size={16} /> Trả NVL</button>}
          </MaterialListDialog>
        );
      })()}

      {returning && <MaterialReturnDialog orderId={editId} progress={meta?.materials_progress} onClose={() => setReturning(false)} onSaved={() => { setReturning(false); loadData(); }} />}
      {closeDlg && <CloseDialog kind="order" id={editId} code={meta?.order_code}
        onClose={() => setCloseDlg(false)} onDone={() => { setCloseDlg(false); loadData(); }} />}

      {false /* !fhid("finishing") */ && (
      <Section title="Yêu cầu gia công hoàn thiện">
        <fieldset disabled={fdis("finishing")}>
        <div className="flex flex-wrap gap-3">
          {finishing.map((x, i) => (
            <label key={x.name} className={`flex items-center gap-2 px-3 py-2 rounded-lg border cursor-pointer text-sm transition ${
              x.checked ? "border-blue-400 bg-blue-50 text-blue-700" : "border-slate-200 text-slate-600 hover:bg-slate-50"}`}>
              <input type="checkbox" checked={x.checked} onChange={() => toggleFin(i)} className="w-4 h-4 accent-blue-600" />
              {x.name}
            </label>
          ))}
        </div>
        </fieldset>
      </Section>
      )}
      </fieldset>

      {/* Phân công nằm NGOÀI fieldset chế độ xem: tích chọn + Hoàn thành dùng được ngay không cần bấm Sửa;
          các ô nhập vẫn khóa khi chưa Sửa (dis). */}
      {editId && !fhid("tasks") && (
        <Section title="Phân công sản xuất — chia lệnh nhỏ (công đoạn + sản lượng)"
          action={!fdis("tasks") && !locked && (
            <span className="inline-flex" title={gateMsg || (!selCodes.size ? "Chọn dòng cần hoàn thành" : undefined)}>{/* nút disabled không nhận hover → title đặt ở span bọc ngoài */}
            <button type="button" disabled={completing || !selCodes.size || !!gateMsg}
              onClick={() => startComplete([...selCodes])}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-700 shadow-sm disabled:opacity-50 disabled:cursor-not-allowed">
              <CheckCircle2 size={15} /> Hoàn thành các dòng đã chọn{selCodes.size ? ` (${selCodes.size})` : ''}
            </button>
            </span>
          )}>
          {gateMsg && <p role="status" className="mb-3 flex items-start gap-1.5 text-sm text-amber-800"><AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />{gateMsg}</p>}
          <fieldset disabled={fdis("tasks")}>
          <div className="overflow-x-auto">
            {/* Bảng gọn trên 1 màn hình: độ rộng CỐ ĐỊNH từng cột (table-fixed, tổng ~980px, vừa cả laptop 1366px; màn hẹp hơn
                vẫn cuộn ngang). Nội dung dài trong ô chọn tự cắt bớt, rê chuột / mở ra để xem đủ. */}
            <table className="w-full table-fixed text-sm whitespace-nowrap">
              <thead className="text-slate-400 text-xs uppercase">
                <tr>
                  <th className="text-left py-2 pr-2 font-medium w-[116px]" title="Dòng con hiện mã cuộn (Thổi LSX_1_xxx, Cắt LSX_2_xxx)">Công đoạn</th>
                  <th className="text-left py-2 pr-2 font-medium w-[80px]">Sản lượng</th>
                  <th className="text-left py-2 pr-2 font-medium w-[128px]">Sản phẩm đầu ra</th>
                  <th className="text-left py-2 pr-2 font-medium w-[124px]">Máy</th>
                  {/* Cột Ca và Đến ngày chỉ ẨN (chủ dự án yêu cầu) — dữ liệu shift / planned_end_date
                      vẫn giữ nguyên trong dòng và được lưu lại như cũ, không bị xóa hay ghi đè. */}
                  <th className="text-left py-2 pr-2 font-medium w-[120px]">Ngày</th>
                  <th className="text-left py-2 pr-2 font-medium w-[124px]">Công nhân</th>
                  <th className="text-left py-2 pr-2 font-medium w-[76px]">Thực tế</th>
                  <th className="text-left py-2 pr-2 font-medium w-[110px]">Trạng thái</th>
                  <th className="text-center py-2 pr-2 font-medium w-[76px]">Hoàn thành</th>
                  <th className="w-7" />
                </tr>
              </thead>
              <tbody>
                {(() => {
                  const order = ["Thổi", "Cắt"];
                  // P-08: đang sửa → luôn hiện dòng cha của công đoạn mặc định (kể cả 0 dòng) để còn nút "Thêm lần …"
                  const present = [...new Set([...(editing && !fdis("tasks") ? DEFAULT_STAGES : []), ...tasks.map((t) => t.stage)])].sort(
                    (a, b) => (order.indexOf(a) < 0 ? 99 : order.indexOf(a)) - (order.indexOf(b) < 0 ? 99 : order.indexOf(b))
                  );
                  return present.map((stg) => {
                    const rows = tasks.filter((t) => t.stage === stg);
                    const factory = stageFactory(stg); // nhóm công nhân theo nhà máy của công đoạn
                    const stageMachines = machinesForStage(lookups.machines, stg);
                    const sumQty = rows.reduce((s, t) => s + (Number(t.quantity) || 0), 0);
                    const sumAct = rows.reduce((s, t) => s + (Number(t.actual_qty) || 0), 0);
                    const qtyReq = Number(f.quantity);
                    const capStage = qtyReq * 1.5;             // ngưỡng 150% cho SL THỰC TẾ → chặn khi Lưu
                    const actOver = sumAct > capStage + 1e-6;  // Σ thực tế vượt 150%
                    const actMet = !actOver && qtyReq > 0 && sumAct >= qtyReq - 1e-6; // đã đạt SL cần SX
                    const isOpen = !collapsed[stg];
                    return (
                      <React.Fragment key={stg}>
                        {/* Dòng CHA: công đoạn + tổng sản lượng dồn từ các lần — bấm để gập/mở */}
                        <tr className="bg-slate-50 border-y border-slate-200">
                          <td className="py-2 pr-2 font-semibold text-slate-800 cursor-pointer select-none" onClick={() => toggleStage(stg)}>
                            <span className="inline-flex items-center gap-1.5">
                              {isOpen ? <ChevronDown size={16} className="text-slate-400" /> : <ChevronRight size={16} className="text-slate-400" />}
                              {stg}
                            </span>
                          </td>
                          {/* SẢN LƯỢNG (kế hoạch): tổng cho phép các lần — trung tính, không ràng buộc */}
                          <td className="py-2 pr-2 font-medium text-slate-500 cursor-pointer" onClick={() => toggleStage(stg)} title="Tổng sản lượng cho phép của các lần (kế hoạch)">Σ KH {fmt(sumQty)}</td>
                          <td colSpan={4} className="cursor-pointer py-2 pr-2" onClick={() => toggleStage(stg)}>
                            {stg === "Cắt" && rollAvail && (
                              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-full px-2.5 py-0.5">
                                Tồn cuộn khả dụng: {fmt(rollAvail.total_kg)} kg ({rollAvail.spec_label})
                              </span>
                            )}
                          </td>
                          {/* THỰC TẾ: total cộng dồn so với SL cần SX — ràng buộc ≤ 150% */}
                          <td className={`py-2 pr-2 font-semibold ${actOver ? "text-rose-600" : actMet ? "text-emerald-600" : "text-slate-600"}`} title={actOver ? `Vượt 150% SL cần SX (tối đa ${fmt(capStage)})` : undefined}>Σ {fmt(sumAct)} / {fmt(qtyReq)}{actOver ? " ⚠ >150%" : actMet ? " ✓" : ""}</td>
                          <td className="py-2 pr-2 text-right" colSpan={3}>
                            {!fdis("tasks") && editing && <button type="button" onClick={() => addTaskFor(stg)} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-blue-200 bg-white text-blue-600 text-xs font-medium hover:bg-blue-50 hover:border-blue-300 shadow-sm transition-colors"><Plus size={15} /> Thêm lần {stg.toLowerCase()}</button>}
                          </td>
                        </tr>
                        {/* Các dòng CON: từng lần làm (ẩn khi thu gọn) */}
                        {isOpen && rows.map((t) => {
                          const qtyOver = (Number(t.quantity) || 0) > capStage + 1e-6; // sản lượng 1 lần vượt 150%
                          const rowLocked = t.status === 'Hoàn thành'; // dòng đã hoàn thành: bất biến
                          const dis = rowLocked || !editing; // khóa mọi ô nhập (dòng đã xong / chưa bấm Sửa)
                          return (
                          <tr key={t._k} className={`border-b border-slate-100${rowLocked ? " bg-emerald-50/40" : ""}`}>
                            <td className="py-1.5 pr-2 pl-2">
                              {/* Mã cuộn của dòng (server cấp khi lưu); dòng cũ / chưa lưu không có mã → để trống */}
                              <span className="flex items-center gap-1 min-w-0">
                                {rowLocked && <Lock size={13} className="text-emerald-600 shrink-0" aria-hidden="true" />}
                                {/* Hiện ĐỦ mã cuộn (chủ dự án yêu cầu): ô hẹp thì xuống dòng ngay trước phần đuôi _1_001, không cắt "…" */}
                                {t.roll_code && (() => {
                                  const tail = rollTail(t.roll_code);
                                  const head = tail !== t.roll_code ? t.roll_code.slice(0, t.roll_code.length - tail.length + 1) : t.roll_code;
                                  const rest = tail !== t.roll_code ? tail.slice(1) : "";
                                  return (
                                    <span className="text-[11px] leading-tight tabular-nums text-slate-600 whitespace-normal break-words min-w-0" title={`Mã cuộn ${t.roll_code}`}>
                                      {head}<wbr />{rest}
                                    </span>
                                  );
                                })()}
                              </span>
                            </td>
                            <td className="py-1.5 pr-2"><input disabled={dis} type="number" min="0" className={`${cellCls} no-spin${qtyOver ? " !border-rose-400 !ring-2 !ring-rose-200" : ""}`} value={t.quantity} onChange={(e) => upTask(t._k, "quantity", e.target.value)} title={qtyOver ? `Sản lượng 1 lần vượt 150% SL cần SX (tối đa ${fmt(capStage)})` : undefined} /></td>
                            <td className="py-1.5 pr-2">
                              {(() => {
                                // Ô trống chỉ còn ở dòng đã Hoàn thành từ trước khi có tính năng này → hiện SP mặc định thật
                                const defP = productById(computeOutput(stg, f.product_id, tasks.some((x) => x.stage === "Cắt")));
                                return (
                                  <select disabled={dis} className={cellCls} value={t.output_product_id || ""} onChange={(e) => upTask(t._k, "output_product_id", e.target.value)}
                                    title={stg === "Thổi" ? "Cuộn tạo ra (nhập kho BTP) — chỉ liệt kê SP loại Bán thành phẩm" : "Bao bì thành phẩm (nhập kho TP) — chỉ liệt kê SP loại Thành phẩm"}>
                                    <option value="">{defP ? `${defP.product_code} · ${defP.product_name} (mặc định)` : "-- Chọn sản phẩm --"}</option>
                                    {outputOptions(stg, t.output_product_id).map((p) => (
                                      <option key={p.id} value={p.id}>{p.product_code} · {p.product_name}</option>
                                    ))}
                                  </select>
                                );
                              })()}
                            </td>
                            <td className="py-1.5 pr-2"><select disabled={dis} className={cellCls} value={t.machine_id} onChange={(e) => upTask(t._k, "machine_id", e.target.value)}><option value="">-- Chọn máy --</option>{stageMachines.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></td>
                            <td className="py-1.5 pr-2"><DateInput disabled={dis} className={cellCls} value={t.planned_date} onChange={(e) => upTask(t._k, "planned_date", e.target.value)} /></td>
                            {/* Cột Đội đã ẨN (dữ liệu assigned_team vẫn giữ). Công nhân: người của nhà máy theo
                                công đoạn xếp trên, người khác xếp dưới — không chặn ai. */}
                            <td className="py-1.5 pr-2">
                              <select disabled={dis} className={cellCls} value={t.assigned_worker_id || ""} onChange={(e) => setTaskWorker(t._k, e.target.value)}>
                                <option value="">-- Công nhân --</option>
                                {[[factory, emps.filter((e) => e.factory === factory)], ["Khác", emps.filter((e) => e.factory !== factory)]]
                                  .filter(([, list]) => list.length).map(([label, list]) => (
                                    <optgroup key={label} label={label}>
                                      {list.map((e) => <option key={e.id} value={e.id}>{e.employee_code ? `${e.employee_code} · ` : ""}{e.name}</option>)}
                                    </optgroup>
                                  ))}
                              </select>
                            </td>
                            <td className="py-1.5 pr-2"><input disabled={dis || !!gateMsg} type="number" min="0" className={cellCls + " no-spin"} value={t.actual_qty} onChange={(e) => upTask(t._k, "actual_qty", e.target.value)} placeholder="SL thực" aria-label={`SL thực ${stg}`} title={gateMsg || undefined} /></td>
                            <td className="py-1.5 pr-2">
                              {rowLocked
                                ? <span className="inline-flex px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-100 text-emerald-700">Hoàn thành</span>
                                : <select disabled={dis} className={cellCls} value={t.status === 'Hoàn thành' ? 'Chờ' : t.status} onChange={(e) => upTask(t._k, "status", e.target.value)}><option>Chờ</option><option>Đang sản xuất</option><option>Dừng sản xuất</option><option>Đã hủy</option></select>}
                            </td>
                            <td className="py-1.5 pr-2 text-center">
                              {rowLocked
                                ? (isAdmin && !fdis("tasks") && <button type="button" onClick={() => reopenRow(t.id)} className="inline-flex items-center gap-1 text-xs text-amber-600 hover:text-amber-800" title="Hủy hoàn thành (Admin)"><RotateCcw size={14} /> Hủy HT</button>)
                                : (!fdis("tasks") && !locked && (
                                  <div className="inline-flex items-center gap-2">
                                    <input type="checkbox" title="Chọn để hoàn thành nhiều dòng" disabled={!t.task_code}
                                      checked={selCodes.has(t.task_code)} onChange={() => t.task_code && toggleSel(t.task_code)} />
                                    <span className="inline-flex" title={t.task_code ? "Hoàn thành dòng này" : "Lưu phân công trước"}>
                                    <button type="button" disabled={completing || !t.task_code} onClick={() => startComplete([t.task_code])}
                                      className="inline-flex items-center gap-1 text-xs text-emerald-600 hover:text-emerald-800 disabled:opacity-40">
                                      <CheckCircle2 size={14} /> HT
                                    </button>
                                    </span>
                                  </div>
                                ))}
                            </td>
                            <td className="py-1.5 text-center">{!dis && <button onClick={() => rmTask(t._k)} className="text-slate-400 hover:text-rose-600 p-1"><Trash2 size={16} /></button>}</td>
                          </tr>
                          );
                        })}
                      </React.Fragment>
                    );
                  });
                })()}
                {!tasks.length && !editing && <tr><td colSpan={10} className="py-4 text-center text-slate-400 text-sm">Chưa có phân công. Bấm Sửa rồi "Thêm lần …" ở dòng công đoạn để thêm.</td></tr>}
              </tbody>
            </table>
          </div>
          <datalist id="emp-dl">{(lookups.employees || []).map((e) => <option key={e.id} value={e.name} />)}</datalist>
          </fieldset>
        </Section>
      )}

      {/* Hộp xác nhận lô cuộn khi hoàn thành công đoạn Cắt */}
      {cutModal && (() => {
        const cutQty = tasks.filter((t) => cutModal.codes.includes(t.task_code) && t.stage === 'Cắt').reduce((s, t) => s + (Number(t.actual_qty) || 0), 0);
        // Dòng Thổi hoàn thành cùng đợt được ghi kho TRƯỚC Cắt → cuộn của nó cũng dùng được để cắt
        const blowQty = tasks.filter((t) => cutModal.codes.includes(t.task_code) && t.stage === 'Thổi').reduce((s, t) => s + (Number(t.actual_qty) || 0), 0);
        const enough = cutModal.total_kg + blowQty >= cutQty - 1e-6;
        return (
        <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center p-4 z-[70]">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-lg flex flex-col max-h-[90vh]">
            <DialogBehavior onClose={() => setCutModal(null)} />
            <div className="flex items-center justify-between p-4 border-b border-slate-100">
              <h2 className="text-lg font-semibold text-slate-800">Hoàn thành Cắt — trừ cuộn BTP</h2>
              <button onClick={(e) => confirmClose(e, () => setCutModal(null))} className="text-slate-400 hover:text-slate-600">&times;</button>
            </div>
            <div className="p-4 overflow-y-auto space-y-3 text-sm">
              <p>Thông số: <b>{cutModal.spec_label}</b></p>
              <p>Cần cắt: <b>{fmt(cutQty)} kg</b> · Tồn cuộn khả dụng: <b className={enough ? "text-emerald-600" : "text-rose-600"}>{fmt(cutModal.total_kg + blowQty)} kg</b>{blowQty > 0 && <span className="text-slate-500"> (gồm {fmt(blowQty)} kg từ Thổi cùng đợt)</span>}</p>
              {!enough && <p className="text-rose-600 font-medium">⚠ Không đủ cuộn để cắt — vẫn cho xác nhận (tạm thời), chỉ trừ phần cuộn đang có.</p>}
              <p className="text-slate-500">Các lô sẽ bị trừ (ưu tiên lô của lệnh rồi FIFO). Tích <b>"Đã hết cuộn"</b> để xóa phần kg dư của lô sau khi cắt (ghi "Điều chỉnh – Hao hụt cắt"):</p>
              <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
                {cutModal.lots.length === 0 && <div className="p-3 text-slate-400">Không có lô cuộn khớp thông số.</div>}
                {cutModal.lots.map((lot) => (
                  <label key={lot.lot_code} className="flex items-center justify-between gap-3 p-2.5 cursor-pointer hover:bg-slate-50">
                    <span>
                      <b>{lot.lot_code}</b>{lot.is_own ? <span className="ml-1 text-xs text-blue-600">(lô của lệnh)</span> : ""}
                      <span className="text-slate-500"> · {lot.location} · {fmt(lot.qty)} kg</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5 text-xs">
                      <input type="checkbox" checked={cutModal.finish.has(lot.lot_code)}
                        onChange={() => setCutModal((m) => { const f = new Set(m.finish); f.has(lot.lot_code) ? f.delete(lot.lot_code) : f.add(lot.lot_code); return { ...m, finish: f }; })} />
                      Đã hết cuộn
                    </span>
                  </label>
                ))}
              </div>
            </div>
            <div className="p-4 border-t border-slate-100 flex justify-end gap-3 bg-slate-50 rounded-b-lg">
              <button onClick={(e) => confirmClose(e, () => setCutModal(null))} className="px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-200 rounded-lg">Hủy</button>
              <button onClick={() => finishComplete(cutModal.codes, [...cutModal.finish])} disabled={completing}
                className="px-4 py-2 text-sm font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg disabled:opacity-60 flex items-center gap-2">
                <CheckCircle2 size={16} /> {completing ? "Đang xử lý…" : "Xác nhận hoàn thành"}
              </button>
            </div>
          </div>
        </div>
        );
      })()}

      {false /* editId */ && (
        <Section title="Mã truy xuất các lô"
          action={tasks.some((t) => t.task_code) && <button onClick={() => window.print()} className="btn-ghost"><Printer size={16} /> In danh sách</button>}>
          <div className="po-qr-area flex flex-wrap gap-3">
            {tasks.filter((t) => t.task_code).map((t) => (
              <div key={t._k} className="label-card flex flex-col gap-2 border border-slate-300 rounded-lg p-3 bg-white" style={{ width: 220 }}>
                <div className="text-[12px] leading-snug text-slate-700 min-w-0">
                  <div className="font-semibold text-slate-800">{t.task_code}</div>
                  <div className="text-slate-400">{meta?.order_code} · {t.stage} ({t.stage === "Cắt" ? "TP" : "BTP"})</div>
                  <div className="truncate">{meta?.product_name}</div>
                  <div>{[meta?.attr_color, meta?.attr_size, meta?.attr_thickness].filter(Boolean).join(" · ") || "—"}</div>
                  <div>SL: <b>{fmt(t.quantity)} {meta?.unit}</b></div>
                  <div className="text-slate-400">{fmtDate(t.planned_date)}</div>
                </div>
              </div>
            ))}
            {!tasks.some((t) => t.task_code) && <p className="text-sm text-slate-400">Chưa có lô. Thêm phân công và Lưu để sinh tem QR cho từng lô.</p>}
          </div>
          <style>{`@media print { body * { visibility:hidden!important; } .po-qr-area, .po-qr-area * { visibility:visible!important; } .po-qr-area { position:absolute; left:0; top:0; } .label-card { break-inside:avoid; } }`}</style>
        </Section>
      )}
    </div>
  );
}

const Field = ({ label, required, children }) => (
  <div>
    <label className="block text-sm font-medium text-slate-600 mb-1.5">
      {label} {required && <span className="text-rose-500">*</span>}
    </label>
    {children}
  </div>
);

/* ---- Module chính ---- */
/* ---- Modal lập lịch (popup) ---- */
export function ScheduleModal({ lookups, order, onClose, onSaved }) {
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const onCloseRef = useRef(onClose); onCloseRef.current = onClose;

  useEffect(() => {
    production.getTasks(order.id).then((d) => {
      setTasks(d);
      setLoading(false);
    }).catch(e => { toast.error("Lỗi tải phân công: " + e.message); onCloseRef.current(); });
  }, [order.id]); // P-09: KHÔNG phụ thuộc onClose (hàm mới mỗi lần cha vẽ lại → tải lại, mất phần đang sửa)

  const [saving, setSaving] = useState(false); // M40: chống bấm "Lưu thay đổi" 2 lần
  const savingRef = useRef(false);
  const save = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await production.saveTasks(order.id, tasks.filter(t => t.stage));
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
        <div className="p-4 overflow-y-auto">
          {loading ? <p className="text-slate-500">Đang tải…</p> : (
            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-500 text-xs uppercase">
                  <tr>
                    <th className="px-3 py-2 text-left">Công đoạn</th>
                    <th className="px-3 py-2 text-left">Máy</th>
                    <th className="px-3 py-2 text-left">Ngày</th>
                    <th className="px-3 py-2 text-left">Ca</th>
                    <th className="px-3 py-2 text-left">Nhân công</th>
                    <th className="px-3 py-2 text-left">Trạng thái</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {tasks.length === 0 && <tr><td colSpan="6" className="p-4 text-center text-slate-500">Lệnh chưa được chia công đoạn. Vui lòng vào Chi tiết lệnh để Phân công.</td></tr>}
                  {tasks.map(t => {
                    const dis = t.status === "Hoàn thành" || t.status === "Đã hủy" || t.status === "Đang sản xuất";
                    return (
                      <tr key={t.id}>
                        <td className="px-3 py-2 font-medium text-slate-700">{t.stage}</td>
                        <td className="px-3 py-2">
                          <select disabled={dis} className={inputCls} value={t.machine_id || ""} onChange={e => setTask(t.id, "machine_id", e.target.value)}>
                            <option value="">- Chọn máy -</option>
                            {machinesForStage(lookups.machines, t.stage).map(m => (
                              <option key={m.id} value={m.id}>{m.name}</option>
                            ))}
                          </select>
                        </td>
                        <td className="px-3 py-2">
                          <DateInput disabled={dis} className={inputCls} value={t.planned_date?.slice(0, 10) || ""} onChange={e => setTask(t.id, "planned_date", e.target.value)} />
                        </td>
                        <td className="px-3 py-2">
                          <input disabled={dis} className={inputCls} placeholder="VD: Ca 1" value={t.shift || ""} onChange={e => setTask(t.id, "shift", e.target.value)} />
                        </td>
                        <td className="px-3 py-2">
                          <input disabled={dis} className={inputCls} placeholder="Nhân công…" value={t.assigned_worker || ""} onChange={e => setTask(t.id, "assigned_worker", e.target.value)} />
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
          <button onClick={save} disabled={loading || saving} className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors flex items-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"><Save size={16}/> {saving ? "Đang lưu…" : "Lưu thay đổi"}</button>
        </div>
      </div>
    </div>
  );
}

export default function ProductionModule({ lookups, focusId, onFocusConsumed, onExit, onOpenSalesOrder }) {
  const { can } = usePerm();
  const [view, setView] = useState("list");
  const [mode, setMode] = useState("table"); // table | gantt
  // ── Bộ lọc "Chốt cuối tháng" (R3+R4): nằm NGAY trên màn danh sách này, không có màn riêng ──
  const { win: closeWin, allowed: mayClose } = useCloseWindow();
  const closingAvailable = mayClose && !!closeWin?.open;
  const [closing, setClosing] = useState(false);
  const [modeBeforeClosing, setModeBeforeClosing] = useState(null); // trả lại chế độ Gantt khi tắt lọc
  const [cFilter, setCFilter] = useState({ ratio: "", sort: "ratio_desc" });
  const [cRows, setCRows] = useState([]);
  const [cLoading, setCLoading] = useState(false);
  const [cErr, setCErr] = useState("");
  const [closeRow, setCloseRow] = useState(null); // lệnh đang đóng (hộp thoại "Đóng" dùng chung)
  const on = closing && closingAvailable;

  const loadClosing = useCallback(async () => {
    if (!closingAvailable || !closing) return;
    setCLoading(true); setCErr("");
    try {
      const r = await production.closingOrders({ ...cFilter });
      setCRows(r.data || []);
    } catch (e) { setCErr(e.message || "Lỗi máy chủ"); setCRows([]); }
    finally { setCLoading(false); }
  }, [closingAvailable, closing, cFilter]);
  useEffect(() => { loadClosing(); }, [loadClosing]);

  const toggleClosing = () => {
    if (closing) { setClosing(false); if (modeBeforeClosing) { setMode(modeBeforeClosing); setModeBeforeClosing(null); } return; }
    setModeBeforeClosing(mode); setMode("table"); setClosing(true); // các cột chốt chỉ có nghĩa ở chế độ Bảng
  };

  const exportClosing = () => {
    if (!cRows.length) return toast.error("Danh sách đang trống, không có gì để xuất");
    const data = cRows.map((r) => ({
      "Mã lệnh": r.order_code,
      "Sản phẩm": `${r.product_code || ""} ${r.product_name || ""}`.trim(),
      "Khách hàng": r.customer_name || "",
      "Đơn hàng": r.sales_order_code || "",
      "Trạng thái": r.status,
      "SL kế hoạch": Number(r.quantity) || 0,
      "Đơn vị": r.unit || "",
      "SL đã sản xuất": Number(r.produced_qty) || 0,
      "Tỉ lệ hoàn thành (%)": r.ratio_percent == null ? "" : Number(r.ratio_percent),
      "SL đã giao": Number(r.delivered_qty) || 0,
      "SL đã giao của cả dòng đơn": r.delivered_shared ? "Có" : "",
      "NVL còn phải trả": (r.materials_left || []).map((m) => `${m.product_code} ${fmt(m.remaining)} ${m.unit || ""}`.trim()).join("; "),
      "Ngày ghi SL gần nhất": r.last_output_at ? vnDate(r.last_output_at) : "",
      "Lý do đóng": r.close_reason ? closeReasonLabel(r.close_reason) : "",
    }));
    const ws = XLSX.utils.aoa_to_sheet([[`Chốt cuối tháng ${monthVi(closeWin?.month)} · xuất ngày ${fmtDate(todayYmd())}`], []]);
    XLSX.utils.sheet_add_json(ws, data, { origin: "A3" });
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Chốt cuối tháng");
    const wbout = XLSX.write(wb, { bookType: "xlsx", type: "array" });
    const url = URL.createObjectURL(new Blob([wbout], { type: "application/octet-stream" }));
    const a = document.createElement("a");
    a.href = url; a.download = `chot-cuoi-thang-${String(closeWin?.month || "").slice(0, 7)}.xlsx`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const [editId, setEditId] = useState(null);
  const [copyId, setCopyId] = useState(null);
  const [scheduling, setScheduling] = useState(null);
  const [rows, setRows] = useState([]);
  const [cameFromFocus, setCameFromFocus] = useState(false); // mở từ module khác → back về đúng chỗ

  // Phạm vi danh sách: mặc định lệnh chưa xong + lệnh tạo trong 90 ngày (lệnh cũ đã xong ẩn bớt cho nhẹ); "Tất cả" = như cũ
  const [scope, setScope] = useRemembered("prod:list:scope", "recent");
  const [listLoading, setListLoading] = useState(true);
  const load = useCallback(async () => {
    setListLoading(true);
    try { setRows(await production.list(scope === "all" ? {} : { recent_days: 90 })); }
    catch (e) { toast.error("Lỗi tải lệnh sản xuất: " + e.message); }
    finally { setListLoading(false); }
  }, [scope]);
  useEffect(() => { load(); }, [load]);

  // Mở sẵn chi tiết lệnh khi được điều hướng từ module khác (vd: Kế hoạch)
  useEffect(() => {
    if (focusId) { setEditId(focusId); setView("form"); setCameFromFocus(true); onFocusConsumed?.(); }
  }, [focusId]);

  const openForm = ({ edit = null, copy = null } = {}) => { setEditId(edit); setCopyId(copy); setView("form"); };
  const backFromForm = () => {
    setCopyId(null);
    load(); // làm mới danh sách để phản ánh thay đổi vừa lưu ở màn chi tiết
    if (cameFromFocus && onExit) { setCameFromFocus(false); setEditId(null); onExit(); }
    else { setView("list"); setEditId(null); }
  };

  const del = async (id) => {
    const r = rows.find((x) => x.id === id);
    if (!confirm(`Xóa lệnh sản xuất ${r?.order_code || ""}${r?.product_name ? ` – ${r.product_name}` : ""}?`)) return;
    try { await production.remove(id); toast.success("Đã xóa lệnh sản xuất thành công"); load(); } catch (e) { toast.error("Lỗi xóa: " + e.message); }
  };

  if (view === "form")
    return <ProductionForm key={editId || "new"} lookups={lookups} editId={editId} copyId={copyId}
      onBack={backFromForm} onOpenSalesOrder={onOpenSalesOrder}
      onSaved={(newId) => { if (newId) { setEditId(newId); setCopyId(null); } else { setView("list"); setEditId(null); setCopyId(null); } load(); }} />;

  const columns = [
    { key: "order_code", label: "Mã lệnh", filter: "text", minWidth: "120px", render: (r) => <button onClick={() => openForm({ edit: r.id })} className="font-medium text-blue-600 hover:underline">{r.order_code}</button> },
    { key: "product_name", label: "Sản phẩm", filter: "select", minWidth: "200px", tdClass: "text-slate-800" },
    { key: "customer_name", label: "Khách hàng", filter: "select", minWidth: "200px", tdClass: "text-slate-600", render: (r) => r.customer_name || "—" },
    { key: "quantity", label: "SL", align: "right", minWidth: "100px", render: (r) => `${fmt(r.quantity)} ${r.unit || ""}` },
    { key: "status", label: "Trạng thái", filter: "select", minWidth: "160px", options: STATUSES, render: (r) => <span className={`inline-flex px-2.5 py-0.5 rounded-full text-xs font-medium ${statusClass(r.status)}`}>{r.status}</span> },
    { key: "attr_color", label: "Màu", filter: "select", minWidth: "100px", render: (r) => r.attr_color || "—" },
    { key: "attr_size", label: "Kích thước", filter: "select", minWidth: "120px", render: (r) => r.attr_size || "—" },
    { key: "machine_name", label: "Máy", filter: "select", minWidth: "120px", render: (r) => r.machine_name_display || r.machine_name || <span className="text-slate-400">Chưa xếp</span> },
    { key: "planned_date", label: "Ngày SX", filter: "date", minWidth: "130px", render: (r) => {
        const d = r.planned_date_display || r.planned_date;
        const s = r.shift_display || r.shift;
        if (!d && !s) return "—";
        return `${d ? fmtDate(d) : ""}${s ? " · " + s : ""}`.replace(/^ · | · $/, '');
      } },
    { key: "sales_order_code", label: "Đơn hàng", filter: "text", minWidth: "110px", render: (r) => r.sales_order_code
        ? (onOpenSalesOrder ? <button onClick={() => onOpenSalesOrder(r.sales_order_id)} className="text-blue-600 hover:underline">{r.sales_order_code}</button> : r.sales_order_code)
        : "—" },
    { key: "sales_order_date", label: "Ngày xuống đơn", filter: "date", minWidth: "120px", render: (r) => r.sales_order_date ? fmtDate(r.sales_order_date) : "—" },
    { key: "due_date", label: "Ngày giao", filter: "date", render: (r) => fmtDate(r.due_date) },
    { key: "_progress", label: "Tiến độ", render: (r) => r.task_count > 0 ? (
        <div className="w-28">
          <div className="flex justify-between text-xs text-slate-500 mb-0.5">
            <span>{fmt(r.produced_qty)}/{fmt(r.quantity)}</span>
            <span>{Math.min(100, Math.round((Number(r.produced_qty) / Number(r.quantity)) * 100))}%</span>
          </div>
          <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
            <div className={`h-full rounded-full ${Number(r.produced_qty) >= Number(r.quantity) ? "bg-emerald-500" : "bg-blue-500"}`}
              style={{ width: `${Math.max(Math.min(100, (Number(r.produced_qty) / Number(r.quantity)) * 100), 2)}%` }} />
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">{r.task_done}/{r.task_count} việc xong</div>
        </div>
      ) : <span className="text-slate-400 text-xs">Chưa phân công</span> },
    { key: "priority", label: "Ưu tiên", filter: "select", render: (r) => {
        if (r.priority === 'Cao') return <span className="inline-flex px-2 py-0.5 rounded text-[10px] font-medium bg-rose-100 text-rose-700 whitespace-nowrap">Cao</span>;
        if (r.priority === 'Thấp') return <span className="inline-flex px-2 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-500 whitespace-nowrap">Thấp</span>;
        return <span className="text-slate-500 text-xs whitespace-nowrap">Trung bình</span>;
      } },
    { key: "_act", label: "", align: "right", render: (r) => (<>
        <button onClick={() => setScheduling(r)} disabled={!can("production", "update")} className="text-slate-400 hover:text-blue-600 p-1" title="Lập lịch / xếp máy"><CalendarClock size={16} /></button>
        {can("production", "create") && <button onClick={() => openForm({ copy: r.id })} title="Sao chép" className="text-slate-400 hover:text-blue-600 p-1"><Copy size={16} /></button>}
        {can("production", "delete") && ["Chờ duyệt", "Đã hủy"].includes(r.status) && <button onClick={() => del(r.id)} title="Xóa" className="text-slate-400 hover:text-rose-600 p-1"><Trash2 size={16} /></button>}
      </>) },
  ];

  // Cột của bộ lọc "Chốt cuối tháng" — chỉ dùng khi bật lọc; tắt lọc thì bảng về đúng bộ cột cũ
  const closingColumns = [
    { key: "order_code", label: "Mã lệnh", filter: "text", minWidth: "120px", render: (r) => <button onClick={() => openForm({ edit: r.id })} className="font-medium text-blue-600 hover:underline">{r.order_code}</button> },
    { key: "product_name", label: "Sản phẩm", filter: "select", minWidth: "200px", tdClass: "text-slate-800" },
    { key: "customer_name", label: "Khách hàng", filter: "select", minWidth: "180px", tdClass: "text-slate-600", render: (r) => r.customer_name || "—" },
    { key: "sales_order_code", label: "Đơn hàng", filter: "text", minWidth: "110px", render: (r) => r.sales_order_code
        ? (onOpenSalesOrder ? <button onClick={() => onOpenSalesOrder(r.sales_order_id)} className="text-blue-600 hover:underline">{r.sales_order_code}</button> : r.sales_order_code)
        : "—" },
    { key: "status", label: "Trạng thái", filter: "select", minWidth: "150px", options: STATUSES, render: (r) => <span className={`inline-flex px-2.5 py-0.5 rounded-full text-xs font-medium ${statusClass(r.status)}`}>{r.status}</span> },
    { key: "quantity", label: "SL kế hoạch", align: "right", minWidth: "110px", render: (r) => <span className="tabular-nums">{fmt(r.quantity)} <span className="text-xs text-slate-400">{r.unit || ""}</span></span> },
    { key: "produced_qty", label: "SL đã SX", align: "right", minWidth: "110px", render: (r) => <span className="tabular-nums">{fmt(r.produced_qty)} <span className="text-xs text-slate-400">{r.unit || ""}</span></span> },
    { key: "ratio_percent", label: "Tỉ lệ hoàn thành", minWidth: "130px", render: (r) => {
        if (r.ratio_percent == null) return <span className="text-slate-400 text-xs">—</span>;
        const p = Math.max(0, Math.min(100, Number(r.ratio_percent)));
        const tone = p >= 95 ? "bg-emerald-500" : p >= 80 ? "bg-amber-500" : "bg-rose-500";
        return (
          <div className="w-28">
            <div className="text-xs text-slate-600 mb-0.5 tabular-nums">{fmt(Number(r.ratio_percent))}%</div>
            <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
              <div className={`h-full rounded-full ${tone}`} style={{ width: `${Math.max(p, 2)}%` }} />
            </div>
          </div>
        );
      } },
    { key: "delivered_qty", label: "SL đã giao", align: "right", minWidth: "120px", render: (r) => (
        <span className="tabular-nums">{fmt(r.delivered_qty)} <span className="text-xs text-slate-400">{r.unit || ""}</span>
          {r.delivered_shared && <span className="block text-[11px] text-slate-400" title="Dòng đơn này có nhiều lệnh sản xuất — số đã giao là của cả dòng đơn, không riêng lệnh này">của cả dòng đơn</span>}
        </span>) },
    { key: "materials_left", label: "NVL còn phải trả", minWidth: "180px", render: (r) => {
        const ms = r.materials_left || [];
        if (!ms.length) return <span className="text-slate-400 text-xs">—</span>;
        return <div className="space-y-0.5">{ms.map((m, i) => (
          <div key={i} className="text-xs text-amber-700 truncate" title={`${m.product_code} ${m.product_name}`}>
            {m.product_code}: {fmt(m.remaining)} {m.unit || ""}
          </div>))}</div>;
      } },
    { key: "last_output_at", label: "Ghi SL gần nhất", minWidth: "130px", render: (r) => r.last_output_at ? vnDate(r.last_output_at) : <span className="text-slate-400">—</span> },
    // Chỉ MỘT thao tác: "Đóng". Không đóng tức là còn làm tiếp — đóng xong lệnh rời khỏi danh sách này.
    { key: "_act", label: "", align: "right", minWidth: "90px", render: (r) => (
        <button type="button" onClick={() => setCloseRow(r)} title={`Đóng lệnh ${r.order_code}`}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium border bg-white text-slate-600 border-slate-200 hover:bg-slate-50 hover:text-blue-700 transition-colors">
          <Lock size={13} aria-hidden="true" /> Đóng
        </button>) },
  ];

  return (
    <div className="space-y-5">
      <ListHeader title="Lệnh sản xuất" actions={<>
        <select value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Phạm vi lệnh" title="Phạm vi lệnh hiển thị"
          className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm text-slate-700">
          <option value="recent">Chưa xong + 90 ngày</option>
          <option value="all">Tất cả lệnh</option>
        </select>
        <div className="flex rounded-lg border border-slate-200 overflow-hidden text-sm">
          <button onClick={() => setMode("table")} className={`flex items-center gap-1.5 px-3 py-1.5 ${mode === "table" ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-50"}`}><List size={15} /> Bảng</button>
          <button onClick={() => setMode("gantt")} className={`flex items-center gap-1.5 px-3 py-1.5 ${mode === "gantt" ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-50"}`}><GanttChartSquare size={15} /> Gantt</button>
        </div>
        {closingAvailable && (
          <button type="button" onClick={toggleClosing}
            title={`Lệnh chưa hoàn thành cần chốt trong tháng ${monthVi(closeWin?.month)} · mở chốt từ ngày ${closeWin?.open_day}`}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm transition-colors ${on
              ? "bg-blue-600 text-white border-blue-600"
              : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"}`}>
            <CalendarCheck size={15} aria-hidden="true" /> Chốt cuối tháng
          </button>
        )}
        {can("production", "create") && <button onClick={() => openForm({})} className="btn-primary"><Plus size={16} /> Tạo lệnh SX</button>}
      </>} />

      {/* Bộ lọc riêng của đợt chốt — chỉ hiện khi bật lọc, tắt thì màn LSX về y như cũ */}
      {on && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <select value={cFilter.ratio} onChange={(e) => setCFilter((s) => ({ ...s, ratio: e.target.value }))}
            aria-label="Khoảng tỉ lệ hoàn thành" className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-slate-700">
            <option value="">Mọi tỉ lệ</option>
            <option value="ge95">≥ 95%</option>
            <option value="80_95">80–95%</option>
            <option value="lt80">&lt; 80%</option>
          </select>
          <select value={cFilter.sort} onChange={(e) => setCFilter((s) => ({ ...s, sort: e.target.value }))}
            aria-label="Sắp xếp" className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-slate-700">
            <option value="ratio_desc">Tỉ lệ giảm dần</option>
            <option value="ratio_asc">Tỉ lệ tăng dần</option>
            <option value="code">Mã lệnh</option>
            <option value="last_output">Ghi SL gần nhất</option>
          </select>
          <button type="button" onClick={exportClosing} className="btn-ghost text-sm"><Download size={15} aria-hidden="true" /> Xuất Excel</button>
          <PeriodHistoryButton />
        </div>
      )}

      {mode === "gantt" && <ProductionGantt onOpenOrder={(id) => openForm({ edit: id })} />}

      {mode === "table" && on && cErr && <LoadError message={`Không tải được danh sách chốt (${cErr})`} onRetry={loadClosing} />}
      {mode === "table" && on && !cErr && (
        <DataTable loading={cLoading} dense columns={closingColumns} rows={cRows} rowKey={(r) => r.id}
          stateKey="prod:closing" emptyText="Không có lệnh nào trong phạm vi chốt" />
      )}
      {mode === "table" && !on && <DataTable loading={listLoading} dense columns={columns} rows={rows} rowKey={(r) => r.id} emptyText="Chưa có lệnh sản xuất" />}
      {scheduling && <ScheduleModal lookups={lookups} order={scheduling} onClose={() => setScheduling(null)} onSaved={() => { setScheduling(null); load(); }} />}
      {closeRow && <CloseDialog kind="order" id={closeRow.id} code={closeRow.order_code}
        onClose={() => setCloseRow(null)} onDone={() => { setCloseRow(null); loadClosing(); load(); }} />}
    </div>
  );
}
