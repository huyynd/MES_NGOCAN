// Chốt & đóng LSX / đơn hàng giao thiếu cuối tháng — phần DÙNG CHUNG cho module Sản xuất và Kinh doanh.
// Quyết định 14 của spec: CHỈ MỘT thao tác "Đóng" cho cả lệnh và đơn → một hộp thoại duy nhất (CloseDialog).
// Khoảng ngày + quyền close_period cho thao tác Đóng; "Hủy hoàn thành" chỉ cần quyền (không giới hạn ngày).
import React, { useState, useEffect, useCallback } from "react";
import { createPortal } from "react-dom";
import { Lock, AlertTriangle, History } from "lucide-react";
import { production, salesOrders } from "../../mesApi.js";
import { usePerm } from "../../perm.jsx";
import { inputCls, fmt, fmtDate, fmtDateTime, toast } from "../../ui.js";
import { DialogBehavior, confirmClose, useSaving, LoadError } from "../../components.jsx";
import { confirmDialog } from "../../confirmDialog.jsx";

/* ---- Nhãn tiếng Việt của mã lưu ở DB (quy ước Đội A — không đổi mã) ---- */
export const CLOSE_REASONS = [
  { value: "du_dung_sai", label: "Dư dung sai" },
  { value: "khach_khong_lay", label: "Khách không lấy" },
  { value: "khac", label: "Khác" },
];
export const closeReasonLabel = (v) => CLOSE_REASONS.find((r) => r.value === v)?.label || v || "—";

// Không còn "Làm tiếp" / "Chờ": chỉ MỘT thao tác "Đóng" — không đóng tức là còn làm tiếp.
// Đợt chốt vẫn được ghi, nhưng do chính luồng POST /production-orders/:id/close ghi, không nhập tay.

// Thời điểm (timestamptz) → ngày dd/MM/yyyy theo GIỜ MÁY (VN). fmtDate cắt chuỗi nên ra ngày UTC — lệch buổi tối.
export const vnDate = (ts) => (ts ? fmtDateTime(ts).slice(0, 10) : "—");

// Tháng 'YYYY-MM' / 'YYYY-MM-DD' → 'MM/YYYY' (cảnh báo đổi số báo cáo sản lượng)
export const monthVi = (s) => {
  const m = /^(\d{4})-(\d{2})/.exec(String(s || ""));
  return m ? `${m[2]}/${m[1]}` : String(s || "");
};

/* ---- Khoảng ngày mở chốt (nguồn duy nhất: GET /production/closing/window, lấy giờ VN trên server) ----
   Trả { win, N, loading, reload }. win = null khi thiếu quyền hoặc lỗi → ẩn hết bộ lọc / nút Đóng. */
export function useCloseWindow() {
  const { can } = usePerm();
  const allowed = can("production", "close_period");
  const [state, setState] = useState({ win: null, N: 0, loading: allowed });
  const reload = useCallback(() => {
    if (!allowed) { setState({ win: null, N: 0, loading: false }); return; }
    setState((s) => ({ ...s, loading: true }));
    production.closeWindow()
      .then((r) => setState({ win: r.window || null, N: Number(r.N) || 0, loading: false }))
      .catch(() => setState({ win: null, N: 0, loading: false })); // 403 / lỗi → coi như không được chốt
  }, [allowed]);
  useEffect(() => { reload(); }, [reload]);
  return { ...state, allowed, reload };
}

/* ---- Khung hộp thoại chung (cùng mẫu với các hộp thoại sẵn có của màn LSX) ---- */
export function Dialog({ title, onClose, dirty, locked, wide, children, footer }) {
  return createPortal(
    <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center p-4 z-50">
      <div className={`bg-white rounded-xl shadow-xl w-full ${wide ? "max-w-3xl" : "max-w-lg"} max-h-[90vh] flex flex-col`}>
        <DialogBehavior onClose={onClose} dirty={dirty} locked={locked} />
        <div className="px-5 py-4 border-b border-slate-100"><h3 className="font-semibold text-slate-800">{title}</h3></div>
        <div className="p-5 overflow-auto space-y-4 text-sm text-slate-700">{children}</div>
        <div className="px-5 py-4 border-t border-slate-100 flex justify-end gap-2 flex-wrap">{footer}</div>
      </div>
    </div>,
    document.body
  );
}

/* ---- Chọn lý do đóng + ghi chú (phần chung của lệnh và đơn) ---- */
function ReasonPicker({ reason, setReason, note, setNote, disabled }) {
  return (
    <>
      <fieldset disabled={disabled}>
        <legend className="text-slate-700 mb-1.5">Lý do đóng <span className="text-rose-500">*</span></legend>
        <div className="space-y-1.5">
          {CLOSE_REASONS.map((r) => (
            <label key={r.value} className="flex items-center gap-2 cursor-pointer">
              <input type="radio" name="close-reason" value={r.value} checked={reason === r.value}
                onChange={() => setReason(r.value)} className="accent-blue-600" />
              <span>{r.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <label className="block">
        <span className="text-slate-700">Ghi chú</span>
        <input className={inputCls + " mt-1"} value={note} disabled={disabled} autoComplete="off"
          placeholder="Ví dụ: khách chốt dừng ở 92 cuộn…" onChange={(e) => setNote(e.target.value)} />
      </label>
    </>
  );
}

/**
 * Hộp thoại "Đóng" DÙNG CHUNG cho lệnh sản xuất và đơn hàng (quyết định 14).
 * kind: 'order' (LSX — gọi close-preview, có phiếu trả NVL) | 'sales' (đơn hàng — chỉ lý do + ghi chú)
 * onSubmit(payload) do màn gọi truyền vào; payload gồm close_reason, close_note và (LSX) return_items, loss_reason.
 */
export function CloseDialog({ kind, id, code, onClose, onDone }) {
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [lossReason, setLossReason] = useState("");
  const [qty, setQty] = useState({});          // trx_id → số thực trả (điền sẵn số gợi ý)
  const [pre, setPre] = useState(null);        // close-preview (chỉ LSX)
  const [preErr, setPreErr] = useState("");
  const [err, setErr] = useState(null);        // { message, detail } — lỗi backend (gồm 403 hao hụt)
  const [saving, guard] = useSaving();
  const isOrder = kind === "order";

  const loadPre = useCallback(() => {
    if (!isOrder) return;
    setPreErr("");
    production.closePreview(id)
      .then((r) => {
        setPre(r);
        setQty(Object.fromEntries((r.suggested_items || []).map((s) => [s.trx_id, String(s.suggested_qty ?? 0)])));
      })
      .catch((e) => setPreErr(e.message || "Lỗi máy chủ"));
  }, [id, isOrder]);
  useEffect(() => { loadPre(); }, [loadPre]);

  const items = pre?.suggested_items || [];
  const sumSuggested = items.reduce((s, it) => s + (Number(it.suggested_qty) || 0), 0);
  const sumReturn = items.reduce((s, it) => s + (Number(qty[it.trx_id]) || 0), 0);
  const underReturn = isOrder && sumSuggested - sumReturn > 1e-6; // trả ÍT hơn gợi ý → bắt buộc lý do hao hụt
  const lossPercent = sumSuggested > 1e-6 ? (sumSuggested - sumReturn) / sumSuggested * 100 : null;
  const threshold = Number(pre?.loss_threshold_percent);
  const overThreshold = underReturn && (lossPercent == null || !Number.isFinite(threshold) || lossPercent > threshold);
  const dirty = !!reason || !!note || !!lossReason;

  const submit = () => guard(async () => {
    if (!reason) { setErr(null); return toast.error("Chọn lý do đóng rồi bấm lại."); }
    if (underReturn && !lossReason.trim()) { setErr(null); return toast.error("Nhập lý do hao hụt NVL (số thực trả ít hơn số đề xuất)."); }
    setErr(null);
    try {
      if (isOrder) {
        const return_items = items
          .filter((it) => qty[it.trx_id] !== "" && qty[it.trx_id] != null)
          .map((it) => ({ trx_id: it.trx_id, quantity: Number(qty[it.trx_id]) }));
        const r = await production.close(id, {
          close_reason: reason, close_note: note.trim() || undefined,
          return_items, loss_reason: lossReason.trim() || undefined,
        });
        toast.success(r.message || `Đã đóng lệnh ${code || ""}`.trim());
        onDone?.(r);
      } else {
        const r = await salesOrders.close(id, { close_reason: reason, close_note: note.trim() || undefined });
        toast.success(r.message || `Đã đóng đơn ${code || ""}`.trim());
        onDone?.(r);
      }
    } catch (e) {
      setErr({ message: e.message, detail: e.data?.detail || null, orders: e.data?.production_orders || null });
    }
  });

  const title = isOrder ? `Đóng lệnh sản xuất ${code || ""}`.trim() : `Đóng đơn hàng ${code || ""}`.trim();

  // LSX: lỗi tải xem trước (gồm 400 ngoài khoảng ngày) → chỉ hiện lỗi + nút thử lại
  if (isOrder && preErr) return (
    <Dialog title={title} onClose={onClose} footer={<button type="button" onClick={onClose} className="btn-ghost">Đóng</button>}>
      <LoadError message={preErr} onRetry={loadPre} />
    </Dialog>
  );
  if (isOrder && !pre) return (
    <Dialog title={title} onClose={onClose} footer={<button type="button" onClick={onClose} className="btn-ghost">Đóng</button>}>
      <p className="text-slate-400">Đang tải…</p>
    </Dialog>
  );

  // LSX bị chặn (còn dòng phân công đang chạy / trạng thái không cần đóng) — nêu rõ dòng
  if (isOrder && !pre.closable) return (
    <Dialog title={title} onClose={onClose} wide footer={<button type="button" onClick={onClose} className="btn-ghost">Đóng</button>}>
      <p className="flex items-start gap-1.5 text-amber-800">
        <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
        <span className="whitespace-pre-line">{pre.blocked_reason || "Lệnh này chưa đóng được."}</span>
      </p>
      {pre.running_tasks?.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-slate-500 border-b border-slate-200">
              <th className="py-2 pr-3">Công đoạn</th><th className="py-2 pr-3">Trạng thái</th>
              <th className="py-2 pr-3">Công nhân</th><th className="py-2 pr-3">Máy</th><th className="py-2 pr-3">Ngày</th>
            </tr></thead>
            <tbody>{pre.running_tasks.map((t, i) => (
              <tr key={i} className="border-b border-slate-100 last:border-0">
                <td className="py-2 pr-3">{t.stage || "—"}</td>
                <td className="py-2 pr-3 text-slate-500">{t.status || "—"}</td>
                <td className="py-2 pr-3 text-slate-500">{t.assigned_worker || "—"}</td>
                <td className="py-2 pr-3 text-slate-500 font-mono text-xs">{t.machine_code || "—"}</td>
                <td className="py-2 pr-3 text-slate-500 whitespace-nowrap">{t.planned_date ? fmtDate(t.planned_date) : "—"}</td>
              </tr>))}</tbody>
          </table>
        </div>
      )}
      <p className="text-slate-500">Kết thúc hoặc hủy các dòng trên rồi đóng lệnh lại.</p>
    </Dialog>
  );

  return (
    <Dialog title={title} onClose={onClose} dirty={dirty} locked={saving} wide={isOrder && items.length > 0}
      footer={<>
        <button type="button" onClick={(e) => confirmClose(e, onClose)} disabled={saving} className="btn-ghost">Hủy</button>
        <button type="button" onClick={submit} disabled={saving || !reason} className="btn-primary disabled:opacity-60">
          <Lock size={16} aria-hidden="true" /> {saving ? "Đang đóng…" : isOrder ? "Đóng lệnh" : "Đóng đơn"}
        </button>
      </>}>
      <ReasonPicker reason={reason} setReason={setReason} note={note} setNote={setNote} disabled={saving} />

      {isOrder && items.length > 0 && (<>
        <div className="border-t border-slate-100 pt-4">
          <p className="font-medium text-slate-800">Trả NVL còn lại về kho</p>
          <p className="text-xs text-slate-500 mt-0.5">
            Số đề xuất tính theo tỉ lệ tiêu hao. Sửa thành số cân thực tế rồi bấm “Đóng lệnh” — tồn kho chỉ cộng sau khi bấm.
          </p>
          {!pre.can_approve_loss && (
            <p className="mt-2 flex items-start gap-1.5 text-xs text-amber-800">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
              Bạn không có quyền duyệt hao hụt NVL: nếu trả ít hơn số đề xuất quá {fmt(pre.loss_threshold_percent)}% thì phải nhờ người có quyền đóng lệnh này.
            </p>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-slate-500 border-b border-slate-200">
              <th className="py-2 pr-3">NVL</th><th className="py-2 pr-3">Phiếu · Lô</th><th className="py-2 pr-3">Vị trí</th>
              <th className="py-2 pr-3 text-right">Đề xuất</th><th className="py-2 pr-3 text-right">Còn trả được</th><th className="py-2 w-28">Thực trả</th>
            </tr></thead>
            <tbody>{items.map((it) => (
              <tr key={it.trx_id} className="border-b border-slate-100 last:border-0">
                <td className="py-2 pr-3"><span className="font-mono text-xs text-slate-500">{it.product_code}</span> {it.product_name}</td>
                <td className="py-2 pr-3 text-slate-500">{it.slip_code}{it.lot_code ? ` · ${it.lot_code}` : ""}</td>
                <td className="py-2 pr-3 text-slate-500">{it.location_name || "—"}</td>
                <td className="py-2 pr-3 text-right tabular-nums">{fmt(it.suggested_qty)} <span className="text-xs text-slate-400">{it.unit || ""}</span></td>
                <td className="py-2 pr-3 text-right tabular-nums text-slate-500">{fmt(it.remaining)}</td>
                <td className="py-2">
                  <input type="number" min="0" max={it.remaining} step="any" className={inputCls + " no-spin"} disabled={saving}
                    aria-label={`Số thực trả ${it.product_name}`} value={qty[it.trx_id] ?? ""}
                    onChange={(e) => setQty((q) => ({ ...q, [it.trx_id]: e.target.value }))} />
                </td>
              </tr>))}</tbody>
          </table>
        </div>
        {underReturn && (
          <div className={`rounded-lg border px-3 py-2.5 ${overThreshold ? "border-rose-200 bg-rose-50" : "border-amber-200 bg-amber-50"}`}>
            <p className={`text-xs ${overThreshold ? "text-rose-700" : "text-amber-800"}`}>
              Thực trả ít hơn đề xuất {fmt(Number((sumSuggested - sumReturn).toFixed(2)))}
              {lossPercent != null ? ` (${fmt(Number(lossPercent.toFixed(2)))}%)` : ""} → ghi hao hụt.
              {overThreshold && ` Vượt ngưỡng ${fmt(pre.loss_threshold_percent)}% nên cần quyền duyệt hao hụt NVL.`}
            </p>
            <label className="block mt-2">
              <span className="text-slate-700 text-xs">Lý do hao hụt <span className="text-rose-500">*</span></span>
              <input className={inputCls + " mt-1"} value={lossReason} disabled={saving} autoComplete="off"
                placeholder="Ví dụ: hạt dính máy, cân hụt…" onChange={(e) => setLossReason(e.target.value)} />
            </label>
          </div>
        )}
        {sumReturn - sumSuggested > 1e-6 && (
          <p className="text-xs text-slate-500">Thực trả nhiều hơn đề xuất {fmt(Number((sumReturn - sumSuggested).toFixed(2)))} — không cần lý do.</p>
        )}
      </>)}

      {isOrder && items.length === 0 && <p className="text-xs text-slate-500">Lệnh này không còn NVL phải trả.</p>}

      {err && (
        <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-sm text-rose-700">
          <p>{err.message}</p>
          {err.detail && <p className="text-xs mt-1">{err.detail}</p>}
          {err.orders?.length > 0 && <p className="text-xs mt-1">Lệnh còn dở: {err.orders.join(", ")}</p>}
        </div>
      )}
    </Dialog>
  );
}

/**
 * "Hủy hoàn thành" lệnh / đơn — chỉ cần quyền close_period, KHÔNG giới hạn khoảng ngày.
 * closedAt thuộc tháng khác tháng hiện tại → cảnh báo đổi số báo cáo sản lượng + XÁC NHẬN LẦN HAI
 * TRƯỚC khi gọi API (R5). Kết quả trả về có `note` = lệnh đã TỰ "Hoàn thành" lại (không phải mở ra làm tiếp).
 */
export async function runReopen({ kind, id, code, closedAt }) {
  const what = kind === "order" ? `lệnh sản xuất ${code || ""}`.trim() : `đơn hàng ${code || ""}`.trim();
  if (!(await confirmDialog(`Hủy hoàn thành ${what}? Sản lượng / số đã giao được giữ nguyên.`))) return null;
  // Tháng hiện tại theo giờ VN (chỉ để hỏi xác nhận; backend vẫn là nguồn quyết định)
  const curMonth = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 7);
  const closedMonth = closedAt ? new Date(new Date(closedAt).getTime() + 7 * 3600e3).toISOString().slice(0, 7) : null;
  if (closedMonth && closedMonth !== curMonth) {
    if (!(await confirmDialog(`Việc này sẽ làm đổi số báo cáo sản lượng tháng ${monthVi(closedMonth)}.\n\nVẫn hủy hoàn thành ${what}?`))) return null;
  }
  try {
    const r = kind === "order" ? await production.reopen(id) : await salesOrders.reopen(id);
    if (r?.note) toast.success(r.note, { duration: 8000 });   // đã tự "Hoàn thành" lại — KHÔNG nói "mở lại để làm tiếp"
    else toast.success(r?.message || `Đã hủy hoàn thành ${what}.`);
    if (r?.warning) toast(r.warning, { duration: 8000 });
    return r;
  } catch (e) { toast.error("Lỗi hủy hoàn thành: " + e.message); return null; }
}

/* ---- Badge "Đã đóng · lý do" dùng chung cho chi tiết lệnh và chi tiết đơn ---- */
export function ClosedBadge({ reason, note, byName, at }) {
  if (!reason) return null;
  const tip = [note, byName ? `Người đóng: ${byName}` : null, at ? fmtDateTime(at) : null].filter(Boolean).join(" · ");
  return (
    <span title={tip || undefined}
      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium bg-slate-100 text-slate-600 border border-slate-200">
      <Lock size={12} aria-hidden="true" /> Đã đóng · {closeReasonLabel(reason)}{at ? ` · ${vnDate(at)}` : ""}
    </span>
  );
}

/* ---- Hộp thoại nhỏ: lý do cho kết quả duyệt trên dòng (lưu nháp được — lý do trống vẫn lưu) ---- */
/* ---- Hộp thoại "Lệnh đã đóng": chọn tháng → các lệnh đã đóng trong tháng đó (R3) ----
   Chỉ còn MỘT thao tác "Đóng" (không đóng = còn làm tiếp) nên mọi dòng ở đây đều là lệnh đã đóng. */
export function PeriodHistoryDialog({ onClose }) {
  const [periods, setPeriods] = useState(null);
  const [month, setMonth] = useState("");
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    production.closingPeriods()
      .then((r) => {
        const list = r.data || [];
        setPeriods(list);
        const first = list[0]?.period_month ? String(list[0].period_month).slice(0, 7) : "";
        setMonth(first);
      })
      .catch((e) => setErr(e.message || "Lỗi máy chủ"));
  }, []);

  const loadMonth = useCallback(() => {
    if (!month) { setRows([]); return; }
    setRows(null); setErr("");
    production.closingPeriod(month).then((r) => setRows(r.data || [])).catch((e) => setErr(e.message || "Lỗi máy chủ"));
  }, [month]);
  useEffect(() => { loadMonth(); }, [loadMonth]);

  return (
    <Dialog title="Lệnh đã đóng" onClose={onClose} wide
      footer={<button type="button" onClick={onClose} className="btn-ghost">Đóng</button>}>
      {err && <LoadError message={err} onRetry={loadMonth} />}
      {!periods && !err && <p className="text-slate-400">Đang tải…</p>}
      {periods?.length === 0 && <p className="text-slate-400">Chưa có lệnh nào được đóng.</p>}
      {periods?.length > 0 && (<>
        <label className="flex items-center gap-2">
          <span className="text-slate-700">Tháng</span>
          <select className={inputCls + " w-40"} value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Tháng đóng lệnh">
            {periods.map((p) => {
              const m = String(p.period_month).slice(0, 7);
              return <option key={m} value={m}>{monthVi(m)}</option>;
            })}
          </select>
        </label>
        {rows == null ? <p className="text-slate-400">Đang tải…</p> : rows.length === 0 ? (
          <p className="text-slate-400">Tháng này chưa có lệnh nào được đóng.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-slate-500 border-b border-slate-200">
                <th className="py-2 pr-3">Mã lệnh</th><th className="py-2 pr-3">Sản phẩm</th>
                <th className="py-2 pr-3">Lý do đóng</th><th className="py-2 pr-3">Người đóng</th><th className="py-2 pr-3">Lúc</th>
              </tr></thead>
              <tbody>{rows.map((r) => (
                <tr key={r.id} className="border-b border-slate-100 last:border-0">
                  <td className="py-2 pr-3 font-mono text-xs">{r.order_code || "—"}</td>
                  <td className="py-2 pr-3">{r.product_name || "—"}</td>
                  <td className="py-2 pr-3 text-slate-600 max-w-[18rem] truncate" title={r.reason || ""}>
                    {r.close_reason ? closeReasonLabel(r.close_reason) : "—"}{r.reason ? ` · ${r.reason}` : ""}
                  </td>
                  <td className="py-2 pr-3 text-slate-500">{r.decided_by_name || "—"}</td>
                  <td className="py-2 pr-3 text-slate-500 whitespace-nowrap">{r.decided_at ? fmtDateTime(r.decided_at) : "—"}</td>
                </tr>))}</tbody>
            </table>
          </div>
        )}
      </>)}
    </Dialog>
  );
}

/* ---- Q3 / S1-22 — Hộp thoại "Nhật ký đóng lệnh" của MỘT lệnh ----
   Vì sao cần: "Hủy hoàn thành" đưa 5 cột cờ đóng trên lệnh về NULL và xoá dòng duyệt của tháng,
   nên nhìn vào lệnh thì KHÔNG còn thấy nó từng bị đóng. Mà việc hủy đóng làm ĐỔI SỐ báo cáo sản
   lượng của tháng đã chốt. Đây là chỗ duy nhất tra được: ai đóng, lúc nào, lý do gì, ai hủy. */
const LOG_ACTIONS = {
  dong: { label: "Đóng lệnh", cls: "bg-slate-100 text-slate-600 border-slate-200" },
  huy_dong: { label: "Hủy hoàn thành", cls: "bg-amber-50 text-amber-700 border-amber-200" },
};

/* Phần hiển thị DÙNG CHUNG cho nhật ký đóng của LỆNH SẢN XUẤT và của ĐƠN HÀNG (D9).
   Hai bảng nhật ký khác nhau và tên cột khác nhau, nên mỗi bên tự chuẩn hoá dòng về đúng hình dạng
   dưới đây rồi truyền vào — không nhân bản phần hiển thị (luật 10).
   Mỗi dòng: { id, action, at, by, reason_label, note, status_before, status_after,
               closed_at_before, closed_by_name_before, extra } */
function CloseLogDialogBase({ title, emptyText, actions, load, undoLabel, onClose }) {
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState(null);
  const run = useCallback(async () => {
    setErr(null);
    try { setRows(await load()); }
    catch (e) { setErr(e.message || "Không tải được nhật ký"); setRows(null); }
  }, [load]);
  useEffect(() => { run(); }, [run]);

  return (
    <Dialog title={title} onClose={onClose} wide
      footer={<button type="button" onClick={onClose} className="btn-ghost">Đóng</button>}>
      {err && <LoadError message={err} onRetry={run} />}
      {!rows && !err && <p className="text-slate-400">Đang tải…</p>}
      {rows?.length === 0 && <p className="text-slate-400">{emptyText}</p>}
      {rows?.length > 0 && (
        <ul className="space-y-3">
          {rows.map((r) => {
            const a = actions[r.action] || { label: r.action, cls: "bg-slate-100 text-slate-600 border-slate-200" };
            return (
              <li key={r.id} className="border-l-2 border-slate-200 pl-3">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border ${a.cls}`}>{a.label}</span>
                  <span className="text-xs text-slate-500 tabular-nums">{fmtDateTime(r.at)}</span>
                  {r.by && <span className="text-xs text-slate-500">· {r.by}</span>}
                </div>
                <div className="mt-1 text-sm text-slate-700">
                  {r.reason_label && <>Lý do: <span className="font-medium">{r.reason_label}</span></>}
                  {r.note ? <span className="text-slate-500"> · {r.note}</span> : null}
                </div>
                {r.status_before && r.status_after && r.status_before !== r.status_after && (
                  <div className="mt-0.5 text-xs text-slate-500">Trạng thái: {r.status_before} → {r.status_after}</div>
                )}
                {r.action === undoLabel && (
                  <div className="mt-0.5 text-xs text-slate-500">
                    Lần đóng bị hủy: {r.closed_by_name_before || "—"}
                    {r.closed_at_before ? ` · ${fmtDateTime(r.closed_at_before)}` : ""}
                    {r.extra || null}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Dialog>
  );
}

export function ClosingLogDialog({ orderId, orderCode, onClose }) {
  const load = useCallback(async () => ((await production.closingLog(orderId)).data || []).map((r) => ({
    id: r.id, action: r.action, at: r.created_at, by: r.created_by_name,
    reason_label: r.reason_label, note: r.close_note,
    status_before: r.status_before, status_after: r.status_after,
    closed_at_before: r.closed_at_before, closed_by_name_before: r.closed_by_name_before,
    // Chỉ LỆNH SẢN XUẤT mới có: hủy đóng lệnh làm đổi số báo cáo sản lượng tháng đã chốt.
    extra: r.affected_month
      ? <> · <span className="font-medium text-amber-700">đổi số báo cáo tháng {monthVi(r.affected_month)}</span></>
      : null,
  })), [orderId]);
  return (
    <CloseLogDialogBase
      title={`Nhật ký đóng lệnh${orderCode ? " · " + orderCode : ""}`}
      emptyText="Lệnh này chưa từng được đóng hay hủy đóng."
      actions={LOG_ACTIONS} undoLabel="huy_dong" load={load} onClose={onClose} />
  );
}

export function ClosingLogButton({ orderId, orderCode }) {
  const [open, setOpen] = useState(false);
  return (<>
    <button type="button" onClick={() => setOpen(true)} className="btn-ghost" title="Ai đã đóng / hủy đóng lệnh này, lúc nào, lý do gì">
      <History size={16} aria-hidden="true" /> Nhật ký đóng
    </button>
    {open && <ClosingLogDialog orderId={orderId} orderCode={orderCode} onClose={() => setOpen(false)} />}
  </>);
}

/* ---- Nút nhỏ mở lịch sử đợt chốt (dùng trong vùng bộ lọc màn LSX) ---- */
export function PeriodHistoryButton() {
  const [open, setOpen] = useState(false);
  return (<>
    <button type="button" onClick={() => setOpen(true)} className="btn-ghost text-sm" title="Tra cứu lệnh đã đóng theo tháng">
      <History size={15} aria-hidden="true" /> Lệnh đã đóng
    </button>
    {open && <PeriodHistoryDialog onClose={() => setOpen(false)} />}
  </>);
}


/* ---- D9 — Nhật ký đóng / "Hủy hoàn thành" của MỘT ĐƠN HÀNG ----
   Vì sao cần: "Hủy hoàn thành" đơn đưa close_reason / close_note / closed_by / closed_by_name /
   closed_at / unshipped_amount trên đơn về NULL, nên nhìn vào đơn thì KHÔNG còn thấy nó từng bị
   đóng, cũng không biết AI đóng và ĐÓNG LÚC NÀO. Bảng sales_order_close_log vẫn giữ, nhưng trước
   bản này không có đường nào xem từ app — phải mở CSDL mới tra được. Đây là đường đó.
   KHÔNG có mục "đổi số báo cáo tháng" như nhật ký lệnh: đã dò 2026-12-05, hủy hoàn thành đơn không
   làm đổi số báo cáo nào (báo cáo đơn lọc theo ngày ĐẶT đơn). */
const SO_LOG_ACTIONS = {
  close: { label: "Đóng đơn", cls: "bg-slate-100 text-slate-600 border-slate-200" },
  reopen: { label: "Hủy hoàn thành", cls: "bg-amber-50 text-amber-700 border-amber-200" },
};

export function SalesOrderCloseLogDialog({ orderId, orderCode, onClose }) {
  const load = useCallback(async () => ((await salesOrders.closeLog(orderId)).data || []).map((r) => ({
    id: r.id, action: r.action, at: r.acted_at, by: r.acted_by_name,
    reason_label: r.reason_label, note: r.note,
    status_before: r.status_before, status_after: r.status_after,
    closed_at_before: r.closed_at_before, closed_by_name_before: r.closed_by_name_before,
  })), [orderId]);
  return (
    <CloseLogDialogBase
      title={`Nhật ký đóng đơn${orderCode ? " · " + orderCode : ""}`}
      emptyText="Đơn này chưa từng được đóng hay hủy hoàn thành."
      actions={SO_LOG_ACTIONS} undoLabel="reopen" load={load} onClose={onClose} />
  );
}

/* Nút hiện cho MỌI đơn, không chỉ đơn đang đóng — vì đơn ĐÃ bị hủy hoàn thành mới là lúc cần tra
   nhất, mà lúc đó mọi cờ đóng trên đơn đã NULL (cùng lý lẽ với nhật ký lệnh, D8). */
export function SalesOrderCloseLogButton({ orderId, orderCode }) {
  const [open, setOpen] = useState(false);
  return (<>
    <button type="button" onClick={() => setOpen(true)} className="btn-ghost" title="Ai đã đóng / hủy hoàn thành đơn này, lúc nào, lý do gì">
      <History size={16} aria-hidden="true" /> Nhật ký đóng
    </button>
    {open && <SalesOrderCloseLogDialog orderId={orderId} orderCode={orderCode} onClose={() => setOpen(false)} />}
  </>);
}
