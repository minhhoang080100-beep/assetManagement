import { lazy, Suspense, useState, useEffect, useRef } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import Layout from './components/Layout';
import LoginPage from './pages/LoginPage';
import type { AuthUser } from './lib/types';
import api, { isReleaseMaintenance } from './lib/api';
import { pageToken, replaceSession, sessionChanged } from './lib/pageSession';
import { getErrorMessage } from './lib/errors';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const Dashboard = lazy(() => import('./pages/Dashboard'));
const EquipmentList = lazy(() => import('./pages/EquipmentList'));
const EquipmentSupplementsPage = lazy(() => import('./pages/EquipmentSupplementsPage'));
const AssetMovementPage = lazy(() => import('./pages/AssetMovementPage'));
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

function PageFallback({ message = 'Đang tải chức năng...' }: { message?: string }) {
  return (
    <div className="flex min-h-64 items-center justify-center" role="status" aria-live="polite">
      <div className="text-center text-sm text-muted-foreground">
        <div className="mx-auto mb-3 h-8 w-8 animate-spin rounded-full border-2 border-primary/30 border-t-primary" />
        {message}
      </div>
    </div>
  );
}

function identityFingerprint(user: AuthUser | null): string {
  return user ? JSON.stringify([user.username, user.fullName, user.role, user.department, user.isNamedAccount, user.approvalDelegation]) : '';
}

function describeAccessError(error: unknown) {
  if (isReleaseMaintenance(error)) {
    return { title: 'Hệ thống đang bảo trì', message: 'Vui lòng quay lại sau để tiếp tục sử dụng phần mềm.', maintenance: true };
  }
  const title = pageToken ? 'Chưa thể xác minh phiên đăng nhập' : 'Chưa thể kết nối để đăng nhập';
  const message = error instanceof TypeError
    ? 'Vui lòng kiểm tra kết nối mạng và thử lại.'
    : getErrorMessage(error, 'Máy chủ chưa sẵn sàng. Vui lòng thử lại sau.');
  return { title, message, maintenance: false };
}

function App() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isRestoringSession, setIsRestoringSession] = useState(true);
  const [sessionError, setSessionError] = useState<ReturnType<typeof describeAccessError> | null>(null);
  const [sessionCheckVersion, setSessionCheckVersion] = useState(0);
  const identityFingerprintRef = useRef(identityFingerprint(user));

  useEffect(() => {
    const synchronize = () => {
      if (sessionChanged()) window.location.reload();
    };
    window.addEventListener('storage', synchronize);
    window.addEventListener('pageshow', synchronize);
    window.addEventListener('focus', synchronize);
    synchronize();
    return () => {
      window.removeEventListener('storage', synchronize);
      window.removeEventListener('pageshow', synchronize);
      window.removeEventListener('focus', synchronize);
    };
  }, []);

  // Authorize the initial route against the current database identity.
  useEffect(() => {
    let cancelled = false;
    const check = pageToken ? api.get<AuthUser>('/api/auth/me')
      .then(async (currentUser) => {
        if (cancelled || sessionChanged()) return;
        const currentFingerprint = identityFingerprint(currentUser);
        if (identityFingerprintRef.current && identityFingerprintRef.current !== currentFingerprint) queryClient.clear();
        identityFingerprintRef.current = currentFingerprint;
        setUser(currentUser);
        await api.refreshAttachmentSession();
      }) : api.checkLoginAvailability();
    void check
      .catch((error: unknown) => {
        if (cancelled || sessionChanged()) return;
        setSessionError(describeAccessError(error));
      })
      .finally(() => {
        if (!cancelled && !sessionChanged()) setIsRestoringSession(false);
      });
    return () => { cancelled = true; };
  }, [sessionCheckVersion]);

  const activeUsername = user?.username;
  useEffect(() => {
    if (!activeUsername || isRestoringSession || sessionError) return undefined;
    let latestRequest = 0;
    const refreshIdentity = () => {
      const requestId = ++latestRequest;
      void api.get<AuthUser>('/api/auth/me')
        .then((currentUser) => {
          if (requestId !== latestRequest || sessionChanged()) return;
          const currentFingerprint = identityFingerprint(currentUser);
          if (identityFingerprintRef.current !== currentFingerprint) queryClient.clear();
          identityFingerprintRef.current = currentFingerprint;
          setUser(currentUser);
        })
        .catch((error: unknown) => {
          if (requestId === latestRequest && !sessionChanged() && isReleaseMaintenance(error)) {
            setSessionError(describeAccessError(error));
          }
        });
    };
    const timer = window.setInterval(refreshIdentity, 30_000);
    window.addEventListener('focus', refreshIdentity);
    return () => {
      latestRequest++;
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshIdentity);
    };
  }, [activeUsername, isRestoringSession, sessionError]);

  const handleLogout = () => {
    if (sessionChanged()) {
      window.location.reload();
      return;
    }
    void api.logout().catch(() => undefined);
    replaceSession(null);
  };

  if (isRestoringSession) return <PageFallback message="Đang kết nối máy chủ..." />;

  if (sessionError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4">
        <div role="alert" className="w-full max-w-md rounded-xl border border-amber-200 bg-white p-6 text-center shadow-sm">
          <h1 className="text-lg font-semibold text-slate-900">{sessionError.title}</h1>
          <p className="mt-2 text-sm text-slate-600">{sessionError.message}</p>
          <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-center">
            <button type="button" onClick={() => { setSessionError(null); setIsRestoringSession(true); setSessionCheckVersion((value) => value + 1); }} className="min-h-11 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">
              {sessionError.maintenance ? 'Kiểm tra lại' : 'Thử lại'}
            </button>
            {pageToken && !sessionError.maintenance && <button type="button" onClick={handleLogout} className="min-h-11 rounded-md border px-4 py-2 text-sm font-medium">
              Đăng xuất
            </button>}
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
          <Route path="*" element={<LoginPage onLogin={replaceSession} onMaintenance={(error) => setSessionError(describeAccessError(error))} />} />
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
            <Route path="/" element={<Layout key={identityFingerprint(user)} user={user} onLogout={handleLogout} />}>
              <Route index element={<Dashboard />} />
              <Route path="equipment" element={<EquipmentList />} />
              <Route path="equipment-supplements" element={<EquipmentSupplementsPage />} />
              <Route path="movements" element={<AssetMovementPage user={user} />} />
              <Route path="equipment/:id" element={<EquipmentDetail />} />
              <Route path="maintenance" element={<RepairRequest />} />
              <Route path="procurement" element={<ProcurementRequest />} />
              <Route path="maintenance-plan" element={<MaintenancePlanPage />} />
              <Route path="inventory" element={<InventoryDisposalPage />} />
              <Route path="users" element={user.role === 'ADMIN' ? <UserManagementPage /> : <Navigate to="/" replace />} />
              <Route path="audit" element={user.role === 'ADMIN' ? <AuditLogPage /> : <Navigate to="/" replace />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </QueryClientProvider>
  );
}

export default App;
