import React, { useState, useEffect, useCallback } from "react";
import { createPortal } from "react-dom";
import { Save, RotateCcw, History } from "lucide-react";
import { ListHeader, Section, LoadError, useSaving, DialogBehavior } from "../../components.jsx";
import { fmtDateTime } from "../../ui.js";
import { appSettingsApi } from "../../mesApi.js";
import { inputCls, fmt, toast } from "../../ui.js";
import { usePerm } from "../../perm.jsx";
import { setAppSettings } from "../../appSettings.js";
import ConflictNotice, { toastSaved } from "../../ConflictNotice.jsx";

/* Cài đặt hệ thống (chỉ Admin) — sửa các giá trị nghiệp vụ trong app_settings.
   Danh sách mục do backend khai báo (core/lib/settings.js); màn này chỉ hiện + kiểm + lưu. */
export default function SettingsScreen() {
  const { isAdmin } = usePerm();
  if (!isAdmin) return <div className="flex items-center justify-center h-64 text-slate-400 text-sm">Chỉ Admin được xem / sửa cài đặt hệ thống.</div>;
  return <SettingsBody />;
}

// Kiểm ở trình duyệt (giống backend) để báo ngay dưới ô
function checkValue(it, v) {
  if (it.type === "text") {
    if (!String(v ?? "").trim()) return "Không được để trống";
    if (String(v).length > it.max) return `Tối đa ${it.max} ký tự`;
    return "";
  }
  if (v === "" || v == null || !Number.isFinite(Number(v))) return "Phải là số";
  const n = Number(v);
  if (it.type === "int" && !Number.isInteger(n)) return "Phải là số nguyên";
  if (n < it.min || n > it.max) return `Trong khoảng ${fmt(it.min)}–${fmt(it.max)}`;
  return "";
}

// Giá trị jsonb của log → chữ đọc được (số / chuỗi / null)
const logValue = (v) => (v === null || v === undefined ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v));

/* Lịch sử thay đổi cài đặt (R1) — nút + hộp thoại, không thêm khu vực mới trên màn */
function SettingsLogDialog({ items, onClose }) {
  const PAGE = 50;
  const [key, setKey] = useState("");
  const [page, setPage] = useState(0);
  const [res, setRes] = useState(null);
  const [err, setErr] = useState("");

  const load = useCallback(() => {
    setRes(null); setErr("");
    appSettingsApi.log({ key: key || undefined, limit: PAGE, offset: page * PAGE })
      .then(setRes).catch((e) => setErr(e.message || "Lỗi máy chủ"));
  }, [key, page]);
  useEffect(() => { load(); }, [load]);

  const total = res?.total ?? 0;
  const rows = res?.data || [];

  return createPortal(
    <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-3xl max-h-[90vh] flex flex-col">
        <DialogBehavior onClose={onClose} />
        <div className="px-5 py-4 border-b border-slate-100"><h3 className="font-semibold text-slate-800">Lịch sử thay đổi cài đặt</h3></div>
        <div className="p-5 overflow-auto space-y-3 text-sm text-slate-700">
          <label className="flex items-center gap-2">
            <span className="text-slate-700">Tham số</span>
            <select className={inputCls + " w-72"} value={key} aria-label="Lọc theo tham số"
              onChange={(e) => { setKey(e.target.value); setPage(0); }}>
              <option value="">Tất cả tham số</option>
              {items.map((it) => <option key={it.key} value={it.key}>{it.label}</option>)}
            </select>
          </label>
          {err && <LoadError message={err} onRetry={load} />}
          {!res && !err && <p className="text-slate-400">Đang tải…</p>}
          {res && rows.length === 0 && <p className="text-slate-400">Chưa có thay đổi nào được ghi lại.</p>}
          {rows.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-slate-500 border-b border-slate-200">
                  <th className="py-2 pr-3">Lúc</th><th className="py-2 pr-3">Tham số</th>
                  <th className="py-2 pr-3">Cũ → Mới</th><th className="py-2 pr-3">Người đổi</th>
                </tr></thead>
                <tbody>{rows.map((r) => (
                  <tr key={r.id} className="border-b border-slate-100 last:border-0">
                    <td className="py-2 pr-3 text-slate-500 whitespace-nowrap">{fmtDateTime(r.changed_at)}</td>
                    <td className="py-2 pr-3">{r.label}</td>
                    <td className="py-2 pr-3 tabular-nums">
                      <span className="text-slate-500">{logValue(r.old_value)}</span>
                      {r.was_default && <span className="text-xs text-slate-400"> (mặc định)</span>}
                      <span className="text-slate-400"> → </span>
                      <span className="font-medium text-slate-800">{logValue(r.new_value)}</span>
                    </td>
                    <td className="py-2 pr-3 text-slate-500">{r.changed_by_name || "—"}</td>
                  </tr>))}</tbody>
              </table>
            </div>
          )}
          {total > PAGE && (
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>{page * PAGE + 1}–{Math.min((page + 1) * PAGE, total)} / {total} thay đổi</span>
              <span className="flex gap-2">
                <button type="button" disabled={page === 0} onClick={() => setPage((p) => p - 1)} className="btn-ghost py-1 text-xs disabled:opacity-50">Trước</button>
                <button type="button" disabled={(page + 1) * PAGE >= total} onClick={() => setPage((p) => p + 1)} className="btn-ghost py-1 text-xs disabled:opacity-50">Sau</button>
              </span>
            </div>
          )}
        </div>
        <div className="px-5 py-4 border-t border-slate-100 flex justify-end">
          <button type="button" onClick={onClose} className="btn-ghost">Đóng</button>
        </div>
      </div>
    </div>,
    document.body
  );
}

function SettingsBody() {
  const [items, setItems] = useState(null);
  const [vals, setVals] = useState({});
  const [loadErr, setLoadErr] = useState("");
  const [conflicts, setConflicts] = useState([]); // mục chưa lưu vì người khác vừa đổi
  const [saving, guard] = useSaving();
  const [logOpen, setLogOpen] = useState(false);

  const load = useCallback(async () => {
    setLoadErr("");
    try {
      const list = await appSettingsApi.list();
      setItems(list);
      setVals(Object.fromEntries(list.map((it) => [it.key, it.value])));
    } catch (e) { setLoadErr(e.message || "Lỗi máy chủ"); }
  }, []);
  useEffect(() => { load(); }, [load]);

  if (loadErr) return <LoadError className="mt-6" message={`Không tải được cài đặt (${loadErr})`} onRetry={load} />;
  if (!items) return <div className="text-slate-400 text-sm py-10">Đang tải…</div>;

  const errors = Object.fromEntries(items.map((it) => [it.key, checkValue(it, vals[it.key])]));
  const changed = items.filter((it) => String(vals[it.key]) !== String(it.value));
  const groups = [...new Set(items.map((it) => it.group))];

  const save = async () => {
    const bad = changed.filter((it) => errors[it.key]);
    if (bad.length) return toast.error(`Kiểm tra lại: ${bad.map((it) => it.label).join(", ")}`);
    if (!changed.length) return toast("Không có thay đổi");
    try {
      const r = await appSettingsApi.save(Object.fromEntries(changed.map((it) => [it.key, vals[it.key]])), Object.fromEntries(changed.map((it) => [it.key, it.value])));
      setAppSettings(r.values); // có hiệu lực ngay cho các màn khác
      setConflicts(r.conflicts);
      toastSaved(changed.length, r.conflicts, r.message || "Đã lưu cài đặt");
      await load();
    } catch (e) { toast.error("Lỗi lưu cài đặt: " + e.message); }
  };

  return (
    <div className="space-y-5">
      <ListHeader title="Cài đặt hệ thống" subtitle="Giá trị dùng chung cho toàn app · chỉ Admin"
        actions={<>
          <button type="button" onClick={() => setLogOpen(true)} className="btn-ghost"><History size={16} aria-hidden="true" /> Lịch sử thay đổi</button>
          <button onClick={() => setVals(Object.fromEntries(items.map((it) => [it.key, it.value])))} disabled={!changed.length || saving} className="btn-ghost"><RotateCcw size={16} /> Hoàn tác</button>
          <button onClick={() => guard(save)} disabled={saving || !changed.length} className="btn-primary disabled:opacity-60"><Save size={16} /> {saving ? "Đang lưu…" : changed.length ? `Lưu (${changed.length} thay đổi)` : "Lưu"}</button>
        </>} />
      <ConflictNotice lines={conflicts.map((c) => `${c.label}: ${c.by || "người khác"} vừa đổi thành “${c.value}”`)} onClose={() => setConflicts([])} />
      <Section title="Thông số" bodyClass="p-0">
        <table className="w-full text-sm">
          <tbody className="divide-y divide-slate-100">
            {groups.map((g) => (
              <React.Fragment key={g}>
                <tr className="bg-slate-50/70"><td colSpan={3} className="px-4 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{g}</td></tr>
                {items.filter((it) => it.group === g).map((it) => {
                  const err = errors[it.key], isChanged = String(vals[it.key]) !== String(it.value);
                  return (
                    <tr key={it.key}>
                      <td className="px-4 py-2.5 w-1/2 align-top">
                        <label htmlFor={`st-${it.key}`} className="text-slate-700">{it.label}</label>
                        {it.hint && <div className="text-xs text-slate-400 mt-0.5">{it.hint}</div>}
                      </td>
                      <td className="px-4 py-2 align-top">
                        <input id={`st-${it.key}`} className={inputCls + (err ? " border-rose-300" : isChanged ? " border-blue-300" : "")}
                          type={it.type === "text" ? "text" : "number"} step={it.type === "int" ? 1 : "any"}
                          min={it.type === "text" ? undefined : it.min} max={it.type === "text" ? undefined : it.max}
                          value={vals[it.key] ?? ""} onChange={(e) => setVals((s) => ({ ...s, [it.key]: e.target.value }))} />
                        {err && <div className="text-xs text-rose-600 mt-1">{err}</div>}
                      </td>
                      <td className="px-4 py-2.5 align-top text-xs text-slate-400 whitespace-nowrap w-40">
                        Mặc định: {it.type === "text" ? "—" : fmt(it.default)}
                      </td>
                    </tr>
                  );
                })}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      </Section>
      {logOpen && <SettingsLogDialog items={items} onClose={() => setLogOpen(false)} />}
    </div>
  );
}
