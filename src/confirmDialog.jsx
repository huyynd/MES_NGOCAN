// P2-11: hộp xác nhận dùng chung, thay cho window.confirm (hộp xấu của trình duyệt, không tiếng Việt ở nút,
// chặn cả trang). Cách dùng:   if (!(await confirmDialog("Xóa phiếu X?"))) return;
// Gắn <ConfirmHost /> MỘT lần ở gốc app (src/main.jsx). Câu hỏi nhiều dòng dùng "\n" như cũ.
import React, { useEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

// Câu bắt đầu bằng các chữ này là thao tác phá/huỷ → nút đỏ (có thể ép bằng opts.danger)
const DANGER = /^\s*(xóa|xoá|hủy|huỷ|đảo|bỏ|gỡ)/i;

let queue = [];            // các câu hỏi đang chờ (hiện lần lượt từng câu)
const subs = new Set();
const emit = () => subs.forEach((fn) => fn());

/** Hỏi xác nhận; trả về Promise<boolean>. opts: { title, okText, cancelText, danger } */
export function confirmDialog(message, opts = {}) {
  return new Promise((resolve) => {
    queue = [...queue, { message: String(message ?? ""), ...opts, resolve }];
    emit();
  });
}

function answer(ok) {
  const [cur, ...rest] = queue;
  if (!cur) return;
  queue = rest; emit();
  cur.resolve(ok);
}

export function ConfirmHost() {
  const q = useSyncExternalStore((fn) => { subs.add(fn); return () => subs.delete(fn); }, () => queue);
  const cur = q[0];
  const okRef = useRef(null);
  const prevFocus = useRef(null);

  useEffect(() => {
    if (!cur) return;
    prevFocus.current = document.activeElement;
    setTimeout(() => okRef.current?.focus(), 0);
    // Bắt ở pha capture trên window → chạy TRƯỚC Esc của Modal/DialogBehavior bên dưới,
    // preventDefault để các hộp đó (đều kiểm e.defaultPrevented) không tự đóng theo.
    const onKey = (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); answer(false); }
      else if (e.key === "Enter" && document.activeElement === okRef.current) { e.preventDefault(); e.stopImmediatePropagation(); answer(true); }
      else if (e.key === "Tab") {   // giữ focus trong hộp (2 nút)
        const btns = document.querySelectorAll("[data-confirm-btn]");
        if (btns.length) { e.preventDefault(); const i = [...btns].indexOf(document.activeElement); btns[(i + (e.shiftKey ? -1 : 1) + btns.length) % btns.length].focus(); }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      const p = prevFocus.current;
      if (p && document.contains(p)) p.focus?.({ preventScroll: true });
    };
  }, [cur]);

  if (!cur) return null;
  const danger = cur.danger ?? DANGER.test(cur.message);
  const okCls = danger
    ? "inline-flex items-center justify-center gap-2 bg-rose-600 hover:bg-rose-700 text-white text-sm font-medium px-4 py-2 rounded-lg shadow-sm active:scale-[0.97]"
    : "btn-primary";
  return createPortal(
    <div className="fixed inset-0 z-[1000] bg-slate-900/50 flex items-center justify-center p-4">
      <div role="alertdialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-msg"
        className="bg-white rounded-xl shadow-xl w-full max-w-md">
        <div className="px-5 pt-5 pb-4">
          <h3 id="confirm-title" className="font-semibold text-slate-800 mb-2">{cur.title || "Xác nhận"}</h3>
          <p id="confirm-msg" className="text-sm text-slate-600 whitespace-pre-line break-words">{cur.message}</p>
        </div>
        <div className="px-5 py-3 border-t border-slate-100 flex justify-end gap-2">
          <button type="button" data-confirm-btn className="btn-ghost" onClick={() => answer(false)}>{cur.cancelText || "Hủy"}</button>
          <button type="button" data-confirm-btn ref={okRef} className={okCls} onClick={() => answer(true)}>{cur.okText || "Đồng ý"}</button>
        </div>
      </div>
    </div>,
    document.body
  );
}
