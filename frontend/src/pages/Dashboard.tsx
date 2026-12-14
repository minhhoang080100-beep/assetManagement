import { useEffect, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Package,
  RefreshCw,
  ShoppingCart,
  WifiOff,
  Wrench,
} from 'lucide-react';
import { useOutletContext } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import api from '../lib/api';
import { equipmentOperatingWell } from '../lib/equipmentCondition';
import AssetTrackingPanel from '../components/AssetTrackingPanel';
import { formatStoredDate } from '../lib/storedDate';
import type { AuthUser, Equipment, Procurement, Repair } from '../lib/types';

interface OutletCtx {
  user: AuthUser;
}

type DataState = 'loading' | 'unavailable' | 'ready';

interface StatCardProps {
  title: string;
  description: string;
  icon: ReactNode;
  iconClassName: string;
  state: DataState;
  value: ReactNode;
}

const DEPARTMENT_COLORS = [
  'bg-blue-500',
  'bg-purple-500',
  'bg-orange-500',
  'bg-emerald-500',
  'bg-pink-500',
  'bg-cyan-500',
  'bg-slate-500',
];

function useOnlineStatus(): boolean {
  const [isOnline, setIsOnline] = useState(() => navigator.onLine);

  useEffect(() => {
    const markOnline = () => setIsOnline(true);
    const markOffline = () => setIsOnline(false);

    window.addEventListener('online', markOnline);
    window.addEventListener('offline', markOffline);
    return () => {
      window.removeEventListener('online', markOnline);
      window.removeEventListener('offline', markOffline);
    };
  }, []);

  return isOnline;
}

function getDataState(
  data: unknown,
  isPending: boolean,
  isError: boolean,
  isOnline: boolean,
): DataState {
  if (isError) return 'unavailable';
  if (data !== undefined) return 'ready';
  if (!isOnline) return 'unavailable';
  if (isPending) return 'loading';
  return 'unavailable';
}

function StatValue({ state, value }: Pick<StatCardProps, 'state' | 'value'>) {
  if (state === 'loading') {
    return (
      <div className="mt-2 min-h-9" role="status" aria-label="Đang tải số liệu">
        <span className="block h-9 w-24 animate-pulse rounded-md bg-slate-200 motion-reduce:animate-none" aria-hidden="true" />
        <span className="sr-only">Đang tải số liệu</span>
      </div>
    );
  }

  if (state === 'unavailable') {
    return <p className="mt-2 min-h-9 text-base font-semibold text-amber-700">Chưa tải được</p>;
  }

  return <p className="mt-2 min-h-9 text-3xl font-bold">{value}</p>;
}

function StatCard({ title, description, icon, iconClassName, state, value }: StatCardProps) {
  return (
    <section className="group flex min-w-0 flex-col justify-between rounded-xl border bg-card p-5 text-card-foreground shadow-sm motion-safe:transition-shadow motion-safe:hover:shadow-md sm:p-6">
      <div className="flex items-center justify-between gap-3 pb-2">
        <h2 className="text-sm font-medium tracking-tight text-muted-foreground">{title}</h2>
        <span className={`shrink-0 rounded-lg p-2 ${iconClassName}`} aria-hidden="true">
          {icon}
        </span>
      </div>
      <StatValue state={state} value={value} />
      <p className="mt-1 text-xs leading-5 text-muted-foreground">{description}</p>
    </section>
  );
}

function SectionLoading() {
  return (
    <div className="space-y-4" role="status" aria-label="Đang tải dữ liệu">
      {[0, 1, 2].map((item) => (
        <div key={item} className="h-14 animate-pulse rounded-lg bg-slate-100 motion-reduce:animate-none" aria-hidden="true" />
      ))}
      <span className="sr-only">Đang tải dữ liệu</span>
    </div>
  );
}

function SectionUnavailable({ message }: { message: string }) {
  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
      <div className="flex items-start gap-3">
        <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
        <p>{message}</p>
      </div>
    </div>
  );
}

export default function Dashboard() {
  const { user } = useOutletContext<OutletCtx>();
  const isOnline = useOnlineStatus();

  const equipmentQuery = useQuery({
    queryKey: ['equipments'],
    queryFn: () => api.get<Equipment[]>('/api/equipments'),
  });

  const repairQuery = useQuery({
    queryKey: ['repairs'],
    queryFn: () => api.get<Repair[]>('/api/repairs'),
  });

  const procurementQuery = useQuery({
    queryKey: ['procurements'],
    queryFn: () => api.get<Procurement[]>('/api/procurements'),
  });

  const equipmentState = getDataState(
    equipmentQuery.data,
    equipmentQuery.isPending,
    equipmentQuery.isError,
    isOnline,
  );
  const repairState = getDataState(
    repairQuery.data,
    repairQuery.isPending,
    repairQuery.isError,
    isOnline,
  );
  const procurementState = getDataState(
    procurementQuery.data,
    procurementQuery.isPending,
    procurementQuery.isError,
    isOnline,
  );

  const equipments = equipmentQuery.data ?? [];
  const repairs = repairQuery.data ?? [];
  const procurements = procurementQuery.data ?? [];

  const total = equipments.length;
  const good = equipments.filter(equipmentOperatingWell).length;
  const repairing = repairs.filter((repair) => ['Đang sửa chữa', 'TGĐ phê duyệt'].includes(repair.status)).length;
  const goodPercent = total > 0 ? ((good / total) * 100).toFixed(1) : '0';

  const departmentCounts: Record<string, number> = {};
  equipments.forEach((equipment) => {
    const department = (equipment.department || 'Khác').split(' - ')[0].trim();
    let shortName = department;

    if (department.toLowerCase().includes('cửa lò')) shortName = 'Cửa Lò (CL)';
    else if (department.toLowerCase().includes('bến thủy')) shortName = 'Bến Thủy (BT)';
    else if (department.toLowerCase().includes('văn phòng cảng') || department.toLowerCase().includes('văn phòng')) shortName = 'Văn Phòng Cảng (VP)';

    departmentCounts[shortName] = (departmentCounts[shortName] || 0) + 1;
  });

  const departmentStats = Object.entries(departmentCounts)
    .sort((a, b) => b[1] - a[1])
    .map(([name, count], index) => ({
      name,
      count,
      percent: total > 0 ? Math.round((count / total) * 100) : 0,
      color: DEPARTMENT_COLORS[index % DEPARTMENT_COLORS.length],
    }));

  const recentRepairs = repairs.slice(0, 3);
  const failedSections = [
    equipmentQuery.isError ? 'thiết bị' : null,
    repairQuery.isError ? 'sửa chữa' : null,
    procurementQuery.isError ? 'mua sắm' : null,
  ].filter((section): section is string => Boolean(section));
  const hasQueryError = failedSections.length > 0;
  const isRefreshing = equipmentQuery.isFetching || repairQuery.isFetching || procurementQuery.isFetching;
  const isEmpty = equipmentQuery.isSuccess
    && repairQuery.isSuccess
    && procurementQuery.isSuccess
    && total === 0
    && repairs.length === 0
    && procurements.length === 0;

  const retryDashboard = () => {
    if (!isOnline || isRefreshing) return;
    void Promise.all([
      equipmentQuery.refetch(),
      repairQuery.refetch(),
      procurementQuery.refetch(),
    ]);
  };

  return (
    <div className="space-y-6 sm:space-y-8">
      <header>
        <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Tổng quan hệ thống</h1>
        <p className="mt-1 text-muted-foreground">
          Xin chào, <span className="font-medium text-foreground">{user.fullName}</span>
        </p>
      </header>

      {!isOnline && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950" role="status" aria-live="polite">
          <div className="flex items-start gap-3">
            <WifiOff className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <div>
              <p className="font-semibold">Bạn đang ngoại tuyến</p>
              <p className="mt-1 text-sm leading-5">
                Không thể cập nhật số liệu từ máy chủ. Dữ liệu chưa từng tải sẽ được ghi rõ là “Chưa tải được”.
              </p>
            </div>
          </div>
        </div>
      )}

      {hasQueryError && (
        <div className="rounded-xl border border-red-300 bg-red-50 p-4 text-red-950" role="alert">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-start gap-3">
              <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
              <div>
                <p className="font-semibold">Không thể cập nhật đầy đủ dashboard</p>
                <p className="mt-1 text-sm leading-5">
                  Lỗi tải dữ liệu {failedSections.join(', ')}. Các mục bị lỗi được ghi rõ là “Chưa tải được”, không hiển thị số 0 thay thế.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={retryDashboard}
              disabled={!isOnline || isRefreshing}
              className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-md bg-red-700 px-4 py-2 text-sm font-semibold text-white motion-safe:transition-colors hover:bg-red-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
            >
              <RefreshCw className={`h-4 w-4 ${isRefreshing ? 'motion-safe:animate-spin' : ''}`} aria-hidden="true" />
              {isRefreshing ? 'Đang thử lại…' : 'Thử tải lại'}
            </button>
          </div>
        </div>
      )}

      {['HCTH', 'DIRECTOR'].includes(user.role) && <AssetTrackingPanel />}
      {isEmpty && (
        <section className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center" aria-labelledby="dashboard-empty-title">
          <Package className="mx-auto h-8 w-8 text-slate-500" aria-hidden="true" />
          <h2 id="dashboard-empty-title" className="mt-3 font-semibold">Hệ thống chưa có dữ liệu</h2>
          <p className="mx-auto mt-1 max-w-xl text-sm leading-6 text-muted-foreground">
            Hãy nhập thiết bị hoặc tạo phiếu mua sắm, sửa chữa đầu tiên. Các số 0 bên dưới phản ánh kết quả tải thành công, không phải lỗi kết nối.
          </p>
        </section>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 lg:gap-6">
        <StatCard
          title="Tổng thiết bị"
          description="Tổng tài sản trong hệ thống"
          icon={<Package className="h-5 w-5" />}
          iconClassName="bg-blue-50 text-blue-700"
          state={equipmentState}
          value={total.toLocaleString('vi-VN')}
        />
        <StatCard
          title="Đang sửa chữa"
          description="Phiếu yêu cầu chưa hoàn thành"
          icon={<Wrench className="h-5 w-5" />}
          iconClassName="bg-orange-50 text-orange-700"
          state={repairState}
          value={repairing.toLocaleString('vi-VN')}
        />
        <StatCard
          title="Đề xuất mua sắm"
          description="Phiếu đề nghị mua sắm"
          icon={<ShoppingCart className="h-5 w-5" />}
          iconClassName="bg-purple-50 text-purple-700"
          state={procurementState}
          value={procurements.length.toLocaleString('vi-VN')}
        />
        <StatCard
          title="Tình trạng tốt"
          description="Tài sản đang hoạt động tốt"
          icon={<CheckCircle2 className="h-5 w-5" />}
          iconClassName="bg-emerald-50 text-emerald-700"
          state={equipmentState}
          value={`${goodPercent}%`}
        />
      </div>

      <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-7">
        <section className="rounded-xl border bg-card p-5 text-card-foreground shadow-sm md:col-span-2 lg:col-span-4 sm:p-6" aria-labelledby="recent-repairs-title">
          <h2 id="recent-repairs-title" className="mb-6 font-semibold leading-none tracking-tight">Hoạt động gần đây</h2>

          {repairState === 'loading' && <SectionLoading />}
          {repairState === 'unavailable' && (
            <SectionUnavailable message="Chưa thể tải hoạt động sửa chữa. Hãy kiểm tra kết nối rồi thử lại." />
          )}
          {repairState === 'ready' && recentRepairs.length === 0 && (
            <div className="py-8 text-center text-muted-foreground">
              <CheckCircle2 className="mx-auto mb-2 h-8 w-8 text-slate-400" aria-hidden="true" />
              <p className="text-sm font-medium text-foreground">Chưa có hoạt động sửa chữa</p>
              <p className="mt-1 text-sm">Vào mục “Sửa chữa” để tạo phiếu báo hỏng đầu tiên.</p>
            </div>
          )}
          {repairState === 'ready' && recentRepairs.length > 0 && (
            <ul className="space-y-5">
              {recentRepairs.map((repair, index) => (
                <li key={repair._id || index} className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:gap-4">
                  <span
                    className={`mt-0.5 hidden shrink-0 rounded-full p-2.5 sm:block ${
                      repair.status === 'Đã hoàn thành'
                        ? 'bg-green-100'
                        : repair.status === 'Đang sửa chữa'
                          ? 'bg-orange-100'
                          : 'bg-yellow-100'
                    }`}
                    aria-hidden="true"
                  >
                    {repair.status === 'Đã hoàn thành'
                      ? <CheckCircle2 className="h-4 w-4 text-green-700" />
                      : repair.status === 'Đang sửa chữa'
                        ? <Wrench className="h-4 w-4 text-orange-700" />
                        : <AlertTriangle className="h-4 w-4 text-yellow-700" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm font-medium">
                      {repair.status === 'Chờ duyệt' ? 'Yêu cầu sửa chữa' : repair.status} {repair.equipmentName}
                      <span className="ml-2 text-xs text-muted-foreground">({repair.equipmentCode})</span>
                    </p>
                    <p className="mt-1 break-words text-sm leading-5 text-muted-foreground">
                      {repair.issue}. Đơn vị: {repair.department}
                    </p>
                  </div>
                  <time
                    className="w-fit shrink-0 whitespace-nowrap rounded-full bg-slate-100 px-2 py-1 text-xs font-medium text-muted-foreground"
                    dateTime={repair.requestedDate}
                  >
                    {formatStoredDate(repair.requestedDate, 'Chưa có ngày')}
                  </time>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="flex flex-col rounded-xl border bg-card p-5 text-card-foreground shadow-sm md:col-span-2 lg:col-span-3 sm:p-6" aria-labelledby="department-distribution-title">
          <h2 id="department-distribution-title" className="mb-6 font-semibold leading-none tracking-tight">Phân bổ thiết bị theo đơn vị</h2>

          {equipmentState === 'loading' && <SectionLoading />}
          {equipmentState === 'unavailable' && (
            <SectionUnavailable message="Chưa thể tải phân bổ thiết bị. Hãy kiểm tra kết nối rồi thử lại." />
          )}
          {equipmentState === 'ready' && departmentStats.length === 0 && (
            <div className="flex flex-1 flex-col items-center justify-center py-8 text-center">
              <Package className="h-8 w-8 text-slate-400" aria-hidden="true" />
              <p className="mt-3 text-sm font-medium">Chưa có thiết bị để phân bổ</p>
              <p className="mt-1 text-sm text-muted-foreground">Biểu đồ sẽ xuất hiện sau khi có dữ liệu thiết bị.</p>
            </div>
          )}
          {equipmentState === 'ready' && departmentStats.length > 0 && (
            <div className="flex flex-1 flex-col justify-center gap-4">
              {departmentStats.map((department) => (
                <div key={department.name} className="space-y-1.5">
                  <div className="flex items-start justify-between gap-3 text-sm">
                    <span className="min-w-0 break-words font-medium">{department.name}</span>
                    <span className="shrink-0 text-muted-foreground">{department.count} ({department.percent}%)</span>
                  </div>
                  <div
                    className="h-2 w-full overflow-hidden rounded-full bg-slate-100"
                    role="progressbar"
                    aria-label={`${department.name}: ${department.count} thiết bị, ${department.percent}%`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={department.percent}
                  >
                    <div
                      className={`h-full rounded-full ${department.color} motion-safe:transition-[width] motion-safe:duration-500`}
                      style={{ width: `${department.percent}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
