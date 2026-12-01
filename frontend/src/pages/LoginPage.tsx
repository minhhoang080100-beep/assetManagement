import React, { useState } from 'react';
import { Ship, LogIn, Eye, EyeOff } from 'lucide-react';
import api, { isReleaseMaintenance } from '../lib/api';
import { getErrorMessage } from '../lib/errors';

interface LoginPageProps {
  onLogin: (token: string) => void;
  onMaintenance: (error: unknown) => void;
}

export default function LoginPage({ onLogin, onMaintenance }: LoginPageProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [loading, setLoading] = useState(false);
  const [passwordChangeToken, setPasswordChangeToken] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    setLoading(true);

    try {
      const data = await api.login(username, password);
      if (data.user.mustChangePassword) {
        setPasswordChangeToken(data.token);
        setLoading(false);
        return;
      }
      onLogin(data.token);
    } catch (err: unknown) {
      if (isReleaseMaintenance(err)) { onMaintenance(err); return; }
      setError(getErrorMessage(err, 'Không thể kết nối tới máy chủ. Vui lòng thử lại.'));
      setLoading(false);
    }
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    if (!passwordChangeToken) return;
    if (newPassword !== confirmPassword) {
      setError('Mật khẩu xác nhận không khớp.');
      return;
    }
    if (newPassword.length < 12
      || new TextEncoder().encode(newPassword).length > 72
      || !/[A-Za-zÀ-ỹ]/u.test(newPassword)
      || !/\d/.test(newPassword)
      || !/[^\p{L}\p{N}\s]/u.test(newPassword)) {
      setError('Mật khẩu mới cần ít nhất 12 ký tự, không quá 72 byte UTF-8, gồm chữ, số và ký tự đặc biệt.');
      return;
    }

    setLoading(true);
    try {
      await api.changePassword(password, newPassword, passwordChangeToken);
      setPasswordChangeToken(null);
      setPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setSuccess('Đã đổi mật khẩu. Vui lòng đăng nhập lại bằng mật khẩu mới.');
    } catch (err: unknown) {
      if (isReleaseMaintenance(err)) { onMaintenance(err); return; }
      setError(getErrorMessage(err, 'Không thể đổi mật khẩu. Vui lòng thử lại.'));
    } finally {
      setLoading(false);
    }
  };

  const cancelPasswordChange = () => {
    setPasswordChangeToken(null);
    setPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setError('');
  };

  return (
    <div className="min-h-screen flex items-center justify-center relative overflow-hidden" style={{ background: 'linear-gradient(135deg, #0f172a 0%, #1e3a5f 50%, #0f172a 100%)' }}>
      {/* Animated background elements */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        <div className="absolute -top-40 -right-40 w-80 h-80 bg-blue-500/10 rounded-full blur-3xl animate-pulse" />
        <div className="absolute -bottom-40 -left-40 w-96 h-96 bg-cyan-500/10 rounded-full blur-3xl animate-pulse" style={{ animationDelay: '1s' }} />
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[600px] h-[600px] bg-blue-400/5 rounded-full blur-3xl" />
      </div>

      <div className="relative z-10 w-full max-w-md mx-4">
        {/* Logo & Title */}
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-20 h-20 rounded-2xl bg-gradient-to-br from-blue-500 to-cyan-400 shadow-lg shadow-blue-500/25 mb-6">
            <Ship className="w-10 h-10 text-white" aria-hidden="true" />
          </div>
          <h1 className="text-3xl font-bold text-white tracking-tight">Quản lý Tài sản</h1>
          <p className="text-blue-200/70 mt-2 text-sm">Công ty Cổ phần Cảng Nghệ Tĩnh</p>
        </div>

        {/* Login Card */}
        <div className="backdrop-blur-xl bg-white/10 border border-white/20 rounded-2xl shadow-2xl p-8">
          <form onSubmit={passwordChangeToken ? handlePasswordChange : handleSubmit} className="space-y-5">
            {passwordChangeToken && (
              <div className="rounded-lg border border-amber-300/30 bg-amber-400/10 px-4 py-3 text-sm text-amber-100">
                Tài khoản <span className="font-semibold">{username}</span> đang dùng mật khẩu tạm thời. Hãy đặt mật khẩu riêng trước khi tiếp tục.
              </div>
            )}
            {!passwordChangeToken && (
              <>
            <div className="space-y-2">
              <label htmlFor="login-username" className="text-sm font-medium text-blue-100">Tên đăng nhập</label>
              <input
                id="login-username"
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Nhập tên đăng nhập..."
                required
                autoComplete="username"
                className="w-full h-11 rounded-lg border border-white/20 bg-white/10 text-white placeholder:text-blue-200/40 px-4 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400/50 focus:border-blue-400/50 transition-all"
              />
            </div>

            <div className="space-y-2">
              <label htmlFor="login-password" className="text-sm font-medium text-blue-100">Mật khẩu</label>
              <div className="relative">
                <input
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Nhập mật khẩu..."
                  required
                  autoComplete="current-password"
                  className="w-full h-11 rounded-lg border border-white/20 bg-white/10 text-white placeholder:text-blue-200/40 px-4 pr-11 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400/50 focus:border-blue-400/50 transition-all"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  aria-label={showPassword ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                  aria-pressed={showPassword}
                  className="absolute right-0 top-1/2 inline-flex min-h-11 min-w-11 -translate-y-1/2 items-center justify-center text-blue-200/70 hover:text-blue-100 transition-colors"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" aria-hidden="true" /> : <Eye className="w-4 h-4" aria-hidden="true" />}
                </button>
              </div>
            </div>
              </>
            )}

            {passwordChangeToken && (
              <>
                <div className="space-y-2">
                  <label htmlFor="new-password" className="text-sm font-medium text-blue-100">Mật khẩu mới</label>
                  <div className="relative">
                    <input
                      id="new-password"
                      type={showNewPassword ? 'text' : 'password'}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      autoComplete="new-password"
                      required
                      aria-describedby="new-password-help"
                      className="w-full h-11 rounded-lg border border-white/20 bg-white/10 text-white px-4 pr-11 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400/50"
                    />
                    <button type="button" onClick={() => setShowNewPassword(!showNewPassword)} aria-label={showNewPassword ? 'Ẩn mật khẩu mới' : 'Hiện mật khẩu mới'} aria-pressed={showNewPassword} className="absolute right-0 top-1/2 inline-flex min-h-11 min-w-11 -translate-y-1/2 items-center justify-center text-blue-200/70 hover:text-blue-100">
                      {showNewPassword ? <EyeOff className="w-4 h-4" aria-hidden="true" /> : <Eye className="w-4 h-4" aria-hidden="true" />}
                    </button>
                  </div>
                </div>
                <div className="space-y-2">
                  <label htmlFor="confirm-password" className="text-sm font-medium text-blue-100">Nhập lại mật khẩu mới</label>
                  <input
                    id="confirm-password"
                    type={showNewPassword ? 'text' : 'password'}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    autoComplete="new-password"
                    required
                    aria-describedby="new-password-help"
                    className="w-full h-11 rounded-lg border border-white/20 bg-white/10 text-white px-4 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400/50"
                  />
                  <p id="new-password-help" className="text-xs text-blue-100/70">Ít nhất 12 ký tự, có chữ, số và ký tự đặc biệt.</p>
                </div>
              </>
            )}

            {error && (
              <div role="alert" aria-live="assertive" className="bg-red-500/20 border border-red-400/30 text-red-200 text-sm px-4 py-3 rounded-lg">
                {error}
              </div>
            )}

            {success && (
              <div role="status" aria-live="polite" className="bg-emerald-500/20 border border-emerald-400/30 text-emerald-100 text-sm px-4 py-3 rounded-lg">
                {success}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full h-11 rounded-lg bg-gradient-to-r from-blue-500 to-cyan-500 text-white font-medium text-sm hover:from-blue-600 hover:to-cyan-600 transition-all shadow-lg shadow-blue-500/25 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
            >
              {loading ? (
                <><div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" aria-hidden="true" /><span className="sr-only">Đang xử lý</span></>
              ) : (
                <>
                  <LogIn className="w-4 h-4" aria-hidden="true" />
                  {passwordChangeToken ? 'Đổi mật khẩu' : 'Đăng nhập'}
                </>
              )}
            </button>
            {passwordChangeToken && (
              <button type="button" onClick={cancelPasswordChange} disabled={loading} className="w-full text-sm text-blue-100/70 hover:text-white disabled:opacity-50">
                Quay lại đăng nhập
              </button>
            )}
          </form>
        </div>

        <p className="text-center text-blue-200/30 text-xs mt-6">© 2026 Cảng Nghệ Tĩnh. Phần mềm Quản lý Tài sản v2.0</p>
      </div>
    </div>
  );
}
