import { useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { Package, Wrench, CalendarCheck, Home, Bell, LogOut, ChevronDown, User, History, ClipboardList, Clock, ClipboardCheck, Users, Menu, X, AlertTriangle } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import api from '../lib/api';
import { canApproveScope, getRoleName, isHcthRole } from '../lib/access';
import { countOverdue } from '../lib/sla';
import { getCommercialStage } from '../lib/procurementCommercial';
import { getAnnualProcurementDeadlines, isAnnualProcurement } from '../lib/procurementTimeline';
import type { AuthUser, MaintenancePlan, NotificationItem, Procurement, ProcurementNotice, ProcurementPlan, Repair } from '../lib/types';

interface TopNavProps {
  user: AuthUser;
  onLogout: () => void;
}

export default function TopNav({ user, onLogout }: TopNavProps) {
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [showNotifMenu, setShowNotifMenu] = useState(false);
  const [showMobileMenu, setShowMobileMenu] = useState(false);
  const navigate = useNavigate();
  const isHcth = isHcthRole(user.role);
  const canApproveRepair = canApproveScope(user, 'REPAIR');
  const canApproveProcurement = canApproveScope(user, 'PROCUREMENT');
  const canApproveMaintenance = canApproveScope(user, 'MAINTENANCE');

  const notificationQuery = useQuery({
    queryKey: ['notifications', user.username, user.role, canApproveRepair, canApproveProcurement, canApproveMaintenance],
    enabled: isHcth || canApproveRepair || canApproveProcurement || canApproveMaintenance,
    queryFn: async () => {
        const [repairs, procs, plans, procurementPlans, notices] = await Promise.all([
          isHcth || canApproveRepair ? api.get<Repair[]>('/api/repairs') : [],
          isHcth || canApproveProcurement ? api.get<Procurement[]>('/api/procurements') : [],
          canApproveMaintenance ? api.get<MaintenancePlan[]>('/api/maintenance-plans') : [],
          canApproveProcurement || isHcth
            ? api.get<ProcurementPlan[]>('/api/procurement-plans')
            : Promise.resolve([] as ProcurementPlan[]),
          isHcth ? api.get<ProcurementNotice[]>('/api/procurement-notices') : Promise.resolve([]),
        ]);
        
        const notifs: NotificationItem[] = [];
        let idCounter = 1;
        const currentYear = new Date().getFullYear();
        const annualDeadlines = getAnnualProcurementDeadlines(currentYear);
        const annualRequests = procs.filter(p => isAnnualProcurement(p.procurementType) && (p.targetYear || currentYear) === currentYear);
        const annualPlans = procurementPlans.filter(p => isAnnualProcurement(p.planType) && (p.targetYear || currentYear) === currentYear);
        
        if (isHcth) {
          const now = Date.now();
          const notice = notices.find(item => item.targetYear === currentYear && item.status === 'Đã ban hành');
          const requestDeadline = notice ? new Date(notice.requestExtension?.deadline || notice.requestDeadline) : annualDeadlines.requestDeadline;
          const planDeadline = notice ? new Date(notice.planExtension?.deadline || notice.planDeadline) : annualDeadlines.planDeadline;
          const annualPending = annualRequests.filter(p => p.status === 'Chờ duyệt').length;
          if (annualPending > 0 && now > requestDeadline.getTime()) {
            notifs.push({ id: idCounter++, title: 'Mua sắm', desc: `Đã hết hạn nhận đề nghị năm. Còn ${annualPending} phiếu chờ HCTH rà soát.`, link: '/procurement' });
          }
          const planSubmitted = annualPlans.some(p => ['Chờ duyệt', 'TGĐ phê duyệt'].includes(p.status));
          if (annualRequests.length > 0 && !planSubmitted && now > planDeadline.getTime()) {
            notifs.push({ id: idCounter++, title: 'Quá hạn', desc: `Đã hết hạn trình kế hoạch mua sắm năm ${currentYear}.`, link: '/procurement' });
          }

          const rCount = repairs.filter(r => r.status === 'Chờ duyệt').length;
          if (rCount > 0) notifs.push({ id: idCounter++, title: 'Sửa chữa', desc: `Có ${rCount} yêu cầu báo hỏng cần tiếp nhận.`, link: '/maintenance' });
          
          const pCount = procs.filter(p => p.status === 'Chờ duyệt').length;
          if (pCount > 0) notifs.push({ id: idCounter++, title: 'Mua sắm', desc: `Có ${pCount} đề nghị cần lập kế hoạch mua sắm.`, link: '/procurement' });
          
          const awaitingDocuments = procs.filter(p => ['collect', 'returned'].includes(getCommercialStage(p) ?? '')).length;
          if (awaitingDocuments > 0) notifs.push({ id: idCounter++, title: 'Mua sắm', desc: `Có ${awaitingDocuments} phiếu cần hoàn thiện báo giá hoặc hợp đồng.`, link: '/procurement' });
          const ready = procs.filter(p => p.status === 'TGĐ phê duyệt' && getCommercialStage(p) === 'ready').length;
          if (ready > 0) notifs.push({ id: idCounter++, title: 'Mua sắm', desc: `Có ${ready} phiếu đủ hồ sơ để tiến hành mua sắm.`, link: '/procurement' });
        } else {
          const overdueRepairs = canApproveRepair ? countOverdue(repairs, 'Đã tiếp nhận') : 0;
          if (overdueRepairs > 0) notifs.push({ id: idCounter++, title: 'Quá hạn', desc: `${overdueRepairs} phiếu sửa chữa quá hạn phê duyệt theo KPI 02 ngày.`, link: '/maintenance' });

          const directRequests = procs.filter(p => !p.procurementPlanId && !isAnnualProcurement(p.procurementType));
          const overdueProcs = canApproveProcurement ? countOverdue(directRequests, 'Đã lập kế hoạch') : 0;
          if (overdueProcs > 0) notifs.push({ id: idCounter++, title: 'Quá hạn', desc: `${overdueProcs} đề nghị mua sắm quá hạn phê duyệt theo KPI 03 ngày.`, link: '/procurement' });

          const overdueProcPlans = canApproveProcurement ? countOverdue(procurementPlans, 'Chờ duyệt') : 0;
          if (overdueProcPlans > 0) notifs.push({ id: idCounter++, title: 'Quá hạn', desc: `${overdueProcPlans} kế hoạch mua sắm BM.05.02 quá hạn phê duyệt.`, link: '/procurement' });

          const overdueMaintenance = canApproveMaintenance ? countOverdue(plans, 'Chờ duyệt') : 0;
          if (overdueMaintenance > 0) notifs.push({ id: idCounter++, title: 'Quá hạn', desc: `${overdueMaintenance} kế hoạch bảo dưỡng quá hạn phê duyệt.`, link: '/maintenance-plan' });

          const rCount = canApproveRepair ? repairs.filter(r => r.status === 'Đã tiếp nhận').length : 0;
          if (rCount > 0) notifs.push({ id: idCounter++, title: 'Phê duyệt', desc: `Có ${rCount} phiếu sửa chữa đang chờ phê duyệt.`, link: '/maintenance' });
          
          const pCount = canApproveProcurement ? directRequests.filter(p => p.status === 'Đã lập kế hoạch').length : 0;
          if (pCount > 0) notifs.push({ id: idCounter++, title: 'Phê duyệt', desc: `Có ${pCount} đề nghị mua sắm đang chờ phê duyệt.`, link: '/procurement' });
          const contracts = user.role === 'DIRECTOR' ? procs.filter(p => getCommercialStage(p) === 'pending').length : 0;
          if (contracts > 0) notifs.push({ id: idCounter++, title: 'Duyệt hợp đồng', desc: `Có ${contracts} hợp đồng mua sắm chờ Tổng giám đốc duyệt.`, link: '/procurement' });

          const planCount = canApproveProcurement ? procurementPlans.filter(p => p.status === 'Chờ duyệt').length : 0;
          if (planCount > 0) notifs.push({ id: idCounter++, title: 'Phê duyệt', desc: `Có ${planCount} kế hoạch mua sắm BM.05.02 đang chờ phê duyệt.`, link: '/procurement' });
          
          const mCount = canApproveMaintenance ? plans.filter(p => p.status === 'Chờ duyệt').length : 0;
          if (mCount > 0) notifs.push({ id: idCounter++, title: 'Phê duyệt', desc: `Có ${mCount} kế hoạch bảo dưỡng đang chờ phê duyệt.`, link: '/maintenance-plan' });
        }
        return notifs;
    },
    refetchInterval: 30000 // Refresh every 30s
  });
  const notifications = notificationQuery.data ?? [];

  const getInitials = (name: string) => {
    return name.split(' ').map(w => w[0]).join('').substring(0, 2).toUpperCase();
  };

  const navigationItems = [
    { to: '/', label: 'Tổng quan', icon: Home, end: true },
    { to: '/equipment', label: 'Thiết bị', icon: Package, end: false },
    { to: '/movements', label: 'Bàn giao', icon: ClipboardList, end: false },
    { to: '/maintenance', label: 'Sửa chữa', icon: Wrench, end: false },
    { to: '/procurement', label: 'Mua sắm', icon: CalendarCheck, end: false },
    { to: '/maintenance-plan', label: 'Bảo dưỡng', icon: ClipboardList, end: false },
    { to: '/inventory', label: 'Kiểm kê', icon: ClipboardCheck, end: false },
    ...(user.role === 'ADMIN'
      ? [
          { to: '/users', label: 'Tài khoản', icon: Users, end: false },
          { to: '/audit', label: 'Nhật ký', icon: History, end: false },
        ]
      : []),
  ];

  return (
    <nav className="sticky top-0 z-50 w-full border-b bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60">
      <div className="container flex h-16 items-center px-4 max-w-7xl mx-auto">
        <div className="mr-2 flex min-w-0 items-center xl:mr-4">
          <NavLink className="mr-2 flex min-h-11 min-w-0 items-center space-x-2 rounded-md px-1 sm:mr-6" to="/" onClick={() => setShowMobileMenu(false)} aria-label="Về trang Tổng quan">
            <Package className="h-6 w-6 text-primary" aria-hidden="true" />
            <span className="hidden truncate font-bold sm:inline-block">
              Quản Lý Tài Sản
            </span>
          </NavLink>
          <div className="hidden items-center gap-5 text-sm font-medium xl:flex">
            {navigationItems.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) => `inline-flex min-h-11 items-center gap-1 whitespace-nowrap transition-colors ${isActive ? 'text-primary' : 'text-foreground/60 hover:text-foreground/80'}`}
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                  {item.label}
                </NavLink>
              );
            })}
          </div>
        </div>
        <div className="flex flex-1 items-center justify-end gap-1 sm:gap-2">
          <button
            type="button"
            onClick={() => {
              setShowMobileMenu((open) => !open);
              setShowNotifMenu(false);
              setShowUserMenu(false);
            }}
            className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-foreground/70 transition-colors hover:bg-slate-100 hover:text-foreground xl:hidden"
            aria-label={showMobileMenu ? 'Đóng menu điều hướng' : 'Mở menu điều hướng'}
            aria-expanded={showMobileMenu}
            aria-controls="mobile-primary-navigation"
          >
            {showMobileMenu ? <X className="h-5 w-5" aria-hidden="true" /> : <Menu className="h-5 w-5" aria-hidden="true" />}
          </button>
          {/* Notification dropdown */}
          <div className="relative">
            <button 
              onClick={() => { setShowNotifMenu(!showNotifMenu); setShowUserMenu(false); setShowMobileMenu(false); }}
              className="relative inline-flex h-11 w-11 items-center justify-center rounded-full text-foreground/60 transition-colors hover:bg-slate-100 hover:text-foreground"
              aria-label={notificationQuery.isError ? 'Thông báo, không thể cập nhật dữ liệu' : notifications.length > 0 ? `Thông báo, ${notifications.length} mục mới` : 'Thông báo'}
              aria-expanded={showNotifMenu}
              aria-haspopup="dialog"
            >
               <Bell className="w-5 h-5" aria-hidden="true" />
               {(notifications.length > 0 || notificationQuery.isError) && (
                 <span className={`absolute top-1 right-1 flex h-2 w-2 rounded-full ${notificationQuery.isError ? 'bg-amber-500' : 'bg-destructive'}`} aria-hidden="true"></span>
               )}
            </button>

            {showNotifMenu && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setShowNotifMenu(false)} />
                <div className="absolute right-0 mt-2 w-[min(20rem,calc(100vw-2rem))] bg-card rounded-xl border shadow-lg z-50 overflow-hidden animate-in fade-in slide-in-from-top-2 duration-200" role="dialog" aria-label="Danh sách thông báo">
                  <div className="p-3 border-b bg-slate-50/50 flex justify-between items-center">
                     <h3 className="font-semibold text-sm">Thông báo</h3>
                      {!notificationQuery.isError && notifications.length > 0 && <span className="bg-primary/10 text-primary text-xs px-2 py-0.5 rounded-full font-medium">{notifications.length} mới</span>}
                  </div>
                  <div className="max-h-[300px] overflow-y-auto">
                     {notificationQuery.isError ? (
                       <div role="alert" className="p-5 text-center text-sm text-amber-900 flex flex-col items-center">
                         <AlertTriangle className="mb-2 h-8 w-8 text-amber-600" aria-hidden="true" />
                         <p className="font-medium">Không thể cập nhật thông báo.</p>
                         <p className="mt-1 text-xs text-amber-800">Không dùng trạng thái này để kết luận rằng không có hồ sơ chờ xử lý.</p>
                         <button type="button" onClick={() => void notificationQuery.refetch()} disabled={notificationQuery.isFetching} className="mt-3 min-h-11 rounded-md border border-amber-300 px-3 py-2 font-medium disabled:opacity-50">
                           {notificationQuery.isFetching ? 'Đang thử lại...' : 'Thử lại'}
                         </button>
                       </div>
                     ) : notificationQuery.isLoading ? (
                       <div role="status" className="p-6 text-center text-sm text-muted-foreground">Đang tải thông báo...</div>
                     ) : notifications.length === 0 ? (
                       <div className="p-6 text-center text-muted-foreground text-sm flex flex-col items-center">
                          <Bell className="w-8 h-8 opacity-20 mb-2" />
                          <p>Không có thông báo mới.</p>
                       </div>
                     ) : (
                       <div className="flex flex-col">
                         {notifications.map((notif) => (
                           <button 
                             key={notif.id}
                             onClick={() => { setShowNotifMenu(false); navigate(notif.link); }}
                             className="text-left p-3 hover:bg-slate-50 border-b last:border-0 transition-colors flex gap-3 items-start"
                           >
                             <div className="mt-0.5 bg-blue-100 text-blue-600 p-1.5 rounded-full">
                               <Clock className="w-3.5 h-3.5" />
                             </div>
                             <div>
                               <p className="text-sm font-medium">{notif.title}</p>
                               <p className="text-xs text-muted-foreground mt-0.5">{notif.desc}</p>
                             </div>
                           </button>
                         ))}
                       </div>
                     )}
                  </div>
                </div>
              </>
            )}
          </div>

          {/* User dropdown */}
          <div className="relative">
            <button 
              onClick={() => { setShowUserMenu(!showUserMenu); setShowNotifMenu(false); setShowMobileMenu(false); }}
              className="flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg px-1.5 transition-colors hover:bg-slate-100 sm:px-3"
              aria-label={`Tài khoản ${user.fullName}`}
              aria-expanded={showUserMenu}
              aria-haspopup="dialog"
            >
              <div className="h-8 w-8 rounded-full bg-primary/20 flex items-center justify-center text-primary font-bold text-xs">
                {getInitials(user.fullName)}
              </div>
              <div className="hidden md:block text-left">
                <p className="text-sm font-medium leading-tight">{user.fullName}</p>
                <p className="text-xs text-muted-foreground leading-tight">{getRoleName(user.role)}</p>
              </div>
              <ChevronDown className="w-4 h-4 text-muted-foreground hidden md:block" />
            </button>

            {showUserMenu && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setShowUserMenu(false)} />
                <div className="absolute right-0 mt-2 w-64 max-w-[calc(100vw-2rem)] bg-card rounded-xl border shadow-lg z-50 overflow-hidden animate-in fade-in slide-in-from-top-2 duration-200" role="dialog" aria-label="Thông tin tài khoản">
                  <div className="p-4 border-b bg-slate-50/50">
                    <div className="flex items-center gap-3">
                      <div className="h-10 w-10 rounded-full bg-primary/20 flex items-center justify-center text-primary font-bold">
                        {getInitials(user.fullName)}
                      </div>
                      <div>
                        <p className="font-medium text-sm">{user.fullName}</p>
                        <p className="text-xs text-muted-foreground">{user.department}</p>
                      </div>
                    </div>
                  </div>
                  <div className="p-2">
                    <div className="flex items-center gap-2 px-3 py-2 text-sm text-muted-foreground">
                      <User className="w-4 h-4" />
                      <span>Vai trò: <span className="font-medium text-foreground">{getRoleName(user.role)}</span></span>
                    </div>
                    <button
                      onClick={onLogout}
                      className="w-full flex items-center gap-2 px-3 py-2 text-sm text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                    >
                      <LogOut className="w-4 h-4" />
                      Đăng xuất
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
      {showMobileMenu && (
        <div id="mobile-primary-navigation" className="max-h-[calc(100dvh-4rem)] overflow-y-auto border-t bg-background xl:hidden">
          <div className="container mx-auto grid max-w-7xl gap-2 px-4 py-3 text-sm font-medium">
            {navigationItems.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  onClick={() => setShowMobileMenu(false)}
                  className={({ isActive }) => `flex min-h-11 items-center gap-3 rounded-lg px-3 transition-colors ${isActive ? 'bg-primary/10 text-primary' : 'text-foreground/80 hover:bg-slate-100 hover:text-foreground'}`}
                >
                  <Icon className="h-5 w-5" aria-hidden="true" />
                  {item.label}
                </NavLink>
              );
            })}
          </div>
        </div>
      )}
    </nav>
  );
}
