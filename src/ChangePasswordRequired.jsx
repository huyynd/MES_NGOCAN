// S1-26 — Màn BẮT đổi mật khẩu, hiện ngay sau khi đăng nhập và không cho bỏ qua.
// Chốt chặn thật nằm ở backend (requireAuth trả 403 PASSWORD_CHANGE_REQUIRED cho mọi API khác),
// màn này chỉ là cửa để người dùng đổi. Đổi xong backend thu hồi phiên cũ → phải đăng nhập lại.
import React, { useState } from "react";
import { auth, setToken } from "./mesApi.js";
import { inputCls, toast } from "./ui.js";
import { Logo } from "./components.jsx";

// Quy tắc phải trùng backend (authController.passwordRuleError) — chủ dự án chốt 2026-12-02.
const MIN = 8;
function ruleError(pw, cu) {
  if (pw.length < MIN) return `Mật khẩu mới phải có ít nhất ${MIN} ký tự`;
  if (!/[A-Za-zÀ-ỹ]/.test(pw) || !/[0-9]/.test(pw)) return "Mật khẩu mới phải có cả chữ và số";
  if (pw === cu) return "Mật khẩu mới phải khác mật khẩu hiện tại";
  return "";
}

export default function ChangePasswordRequired({ user, onDone }) {
  const [cu, setCu] = useState("");
  const [p1, setP1] = useState("");
  const [p2, setP2] = useState("");
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    if (p1 !== p2) return setErr("Hai lần nhập mật khẩu mới không giống nhau");
    const r = ruleError(p1, cu);
    if (r) return setErr(r);

    setErr(""); setLoading(true);
    try {
      await auth.changePassword({ old_password: cu, new_password: p1 });
      // Backend tăng token_version → phiên hiện tại đã hết hiệu lực, buộc đăng nhập lại bằng mật khẩu mới.
      setToken("");
      toast.success("Đã đổi mật khẩu. Vui lòng đăng nhập lại.");
      onDone();
    } catch (e) { setErr(e.message || "Không đổi được mật khẩu"); }
    finally { setLoading(false); }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-100 p-4">
      <form onSubmit={submit} className="bg-white rounded-xl border border-slate-200 shadow-sm w-full max-w-sm p-8 space-y-5">
        <div className="text-center">
          <Logo className="h-20 w-auto mx-auto" />
          <h1 className="text-lg font-bold text-slate-800 mt-3">Đổi mật khẩu</h1>
          <p className="text-xs text-slate-500 mt-1">
            Tài khoản <b>{user?.username}</b> đang dùng mật khẩu mặc định. Phải đổi mật khẩu mới dùng được hệ thống.
          </p>
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-600 mb-1.5">Mật khẩu hiện tại</label>
          <input type="password" className={inputCls} value={cu} onChange={(e) => setCu(e.target.value)} autoFocus autoComplete="current-password" />
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-600 mb-1.5">Mật khẩu mới</label>
          <input type="password" className={inputCls} value={p1} onChange={(e) => setP1(e.target.value)} autoComplete="new-password" />
          <p className="text-xs text-slate-400 mt-1">Ít nhất {MIN} ký tự, phải có cả chữ và số.</p>
        </div>
        <div>
          <label className="block text-sm font-medium text-slate-600 mb-1.5">Nhập lại mật khẩu mới</label>
          <input type="password" className={inputCls} value={p2} onChange={(e) => setP2(e.target.value)} autoComplete="new-password" />
        </div>
        {err && <div className="text-sm text-rose-600 bg-rose-50 rounded-lg px-3 py-2">{err}</div>}
        <button className="btn-primary w-full justify-center" disabled={loading}>{loading ? "Đang đổi…" : "Đổi mật khẩu"}</button>
      </form>
    </div>
  );
}
