import { lazy, Suspense, useState, useEffect, useRef } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import Layout from './components/Layout';
import LoginPage from './pages/LoginPage';
import type { AuthUser } from './lib/types';
import api from './lib/api';
import { getErrorMessage } from './lib/errors';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const Dashboard = lazy(() => import('./pages/Dashboard'));
const EquipmentList = lazy(() => import('./pages/EquipmentList'));
const EquipmentDetail = lazy(() => import('./pages/EquipmentDetail'));
const RepairRequest = lazy(() => import('./pages/RepairRequest'));
const ProcurementRequest = lazy(() => import('./pages/ProcurementRequest'));
const AuditLogPage = lazy(() => import('./pages/AuditLogPage'));
const UserManagementPage = lazy(() => import('./pages/UserManagementPage'));
const MaintenancePlanPage = lazy(() => import('./pages/MaintenancePlanPage'));
const InventoryDisposalPage = lazy(() => import('./pages/InventoryDisposalPage'));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
    },
  },
});

function PageFallback() {
  return (
    <div className="flex min-h-64 items-center justify-center" role="status" aria-live="polite">
      <div className="text-center text-sm text-muted-foreground">
        <div className="mx-auto mb-3 h-8 w-8 animate-spin rounded-full border-2 border-primary/30 border-t-primary" />
        Đang tải chức năng...
      </div>
    </div>
  );
}

function identityFingerprint(user: AuthUser | null): string {
  return user ? JSON.stringify([user.username, user.role, user.department, user.approvalDelegation]) : '';
}

function App() {
  const [user, setUser] = useState<AuthUser | null>(() => {
    const savedToken = localStorage.getItem('token');
    const savedUser = localStorage.getItem('user');
    if (savedToken && savedUser) {
      try {
        return JSON.parse(savedUser) as AuthUser;
      } catch {
        localStorage.removeItem('token');
        localStorage.removeItem('user');
      }
    }
    return null;
  });
  const [isRestoringSession, setIsRestoringSession] = useState(() => Boolean(localStorage.getItem('token')));
  const [sessionError, setSessionError] = useState('');
  const [sessionCheckVersion, setSessionCheckVersion] = useState(0);
  const identityFingerprintRef = useRef(identityFingerprint(user));

  // Lắng nghe event logout từ api.ts khi token hết hạn (401)
  useEffect(() => {
    const onForceLogout = () => {
      setUser(null);
      identityFingerprintRef.current = '';
      setIsRestoringSession(false);
      setSessionError('');
      queryClient.clear();
    };
    window.addEventListener('auth:logout', onForceLogout);
    return () => window.removeEventListener('auth:logout', onForceLogout);
  }, []);

  // Verify the local snapshot against the current database identity before
  // rendering any role-sensitive navigation or actions.
  useEffect(() => {
    const token = localStorage.getItem('token');
    if (!token) return;
    let cancelled = false;
    void api.get<AuthUser>('/api/auth/me')
      .then(async (currentUser) => {
        if (cancelled) return;
        const currentFingerprint = identityFingerprint(currentUser);
        if (identityFingerprintRef.current && identityFingerprintRef.current !== currentFingerprint) queryClient.clear();
        identityFingerprintRef.current = currentFingerprint;
        setUser(currentUser);
        localStorage.setItem('user', JSON.stringify(currentUser));
        await api.refreshAttachmentSession();
      })
      .catch((error: unknown) => {
        if (cancelled || !localStorage.getItem('token')) return;
        setSessionError(getErrorMessage(error, 'Không thể xác minh phiên đăng nhập hiện tại.'));
      })
      .finally(() => {
        if (!cancelled) setIsRestoringSession(false);
      });
    return () => { cancelled = true; };
  }, [sessionCheckVersion]);

  const activeUsername = user?.username;
  useEffect(() => {
    if (!activeUsername || isRestoringSession) return undefined;
    let cancelled = false;
    const refreshIdentity = () => {
      void api.get<AuthUser>('/api/auth/me')
        .then((currentUser) => {
          if (cancelled) return;
          const currentFingerprint = identityFingerprint(currentUser);
          if (identityFingerprintRef.current !== currentFingerprint) queryClient.clear();
          identityFingerprintRef.current = currentFingerprint;
          setUser(currentUser);
          localStorage.setItem('user', JSON.stringify(currentUser));
        })
        .catch(() => undefined);
    };
    const timer = window.setInterval(refreshIdentity, 30_000);
    window.addEventListener('focus', refreshIdentity);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshIdentity);
    };
  }, [activeUsername, isRestoringSession]);

  const handleLogin = (userData: AuthUser, jwtToken: string) => {
    identityFingerprintRef.current = identityFingerprint(userData);
    setUser(userData);
    setSessionError('');
    setIsRestoringSession(false);
    localStorage.setItem('token', jwtToken);
    localStorage.setItem('user', JSON.stringify(userData));
  };

  const handleLogout = () => {
    void api.logout().catch(() => undefined);
    setUser(null);
    identityFingerprintRef.current = '';
    setSessionError('');
    setIsRestoringSession(false);
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    queryClient.clear();
  };

  if (isRestoringSession) return <PageFallback />;

  if (sessionError && localStorage.getItem('token')) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
        <div role="alert" className="w-full max-w-md rounded-xl border border-amber-200 bg-white p-6 text-center shadow-sm">
          <h1 className="text-lg font-semibold text-slate-900">Chưa thể xác minh phiên đăng nhập</h1>
          <p className="mt-2 text-sm text-slate-600">{sessionError}</p>
          <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-center">
            <button type="button" onClick={() => { setSessionError(''); setIsRestoringSession(true); setSessionCheckVersion((value) => value + 1); }} className="min-h-11 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">
              Thử lại
            </button>
            <button type="button" onClick={handleLogout} className="min-h-11 rounded-md border px-4 py-2 text-sm font-medium">
              Đăng xuất
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Chưa đăng nhập → hiển thị trang Login
  if (!user) {
    return (
      <BrowserRouter>
        <Routes>
          <Route path="*" element={<LoginPage onLogin={handleLogin} />} />
        </Routes>
      </BrowserRouter>
    );
  }

  // Đã đăng nhập → hiển thị ứng dụng chính
  return (
    <QueryClientProvider client={queryClient}>
      <Toaster position="top-right" toastOptions={{ duration: 3000 }} />
      <BrowserRouter>
        <Suspense fallback={<PageFallback />}>
          <Routes>
            <Route path="/" element={<Layout user={user} onLogout={handleLogout} />}>
              <Route index element={<Dashboard />} />
              <Route path="equipment" element={<EquipmentList />} />
              <Route path="equipment/:id" element={<EquipmentDetail />} />
              <Route path="maintenance" element={<RepairRequest />} />
              <Route path="procurement" element={<ProcurementRequest />} />
              <Route path="maintenance-plan" element={<MaintenancePlanPage />} />
              <Route path="inventory" element={<InventoryDisposalPage />} />
              <Route path="users" element={<UserManagementPage />} />
              <Route path="audit" element={<AuditLogPage />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </QueryClientProvider>
  );
}

export default App;
