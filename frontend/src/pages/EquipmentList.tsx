import React, { useMemo, useState } from 'react';
import { Search, Plus, Edit, Trash2, Eye, Shield, ChevronLeft, ChevronRight } from 'lucide-react';
import toast from 'react-hot-toast';
import { NavLink, useOutletContext, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import api from '../lib/api';
import { EQUIPMENT_TYPE_MAP } from '../lib/constants';
import type { AuthUser, Equipment } from '../lib/types';
import { equipmentWorkbookImportId, readEquipmentWorkbook, exportEquipmentWorkbook } from '../lib/equipmentWorkbook';
import { getErrorMessage } from '../lib/errors';
import { isHcthRole } from '../lib/access';
import QueryErrorState from '../components/QueryErrorState';
import EquipmentStatusBadge from '../components/EquipmentStatusBadge';
import InventoryConditionValue from '../components/InventoryConditionValue';
import EquipmentFormPrintAction from '../components/EquipmentFormPrintAction';
import AssetLocationDirectory from '../components/AssetLocationDirectory';
import AssetSiteSelector from '../components/AssetSiteSelector';
import { getDepartmentSite, readAssetSite, type AssetSite } from '../lib/assetSites';
import PendingCatalog2025 from '../components/PendingCatalog2025';
import EquipmentTypeSummary from '../components/EquipmentTypeSummary';
import { getEquipmentStatisticsType } from '../lib/equipmentStatisticsType';
import EquipmentDepartmentCodes, { departmentCodesPath, type EquipmentDepartmentOption } from '../components/EquipmentDepartmentCodes';
import { canSubmitEquipmentInfo } from '../lib/equipmentSubmissions';

interface OutletCtx {
  user: AuthUser;
}

interface CreateEquipmentPayload {
  name: string;
  specs: string;
  department: string;
  typeCode: string;
}

const ITEMS_PER_PAGE = 20;
const EMPTY_EQUIPMENT: Equipment[] = [];
const defaultFilters = { searchTerm: '', deptFilter: 'all', statusFilter: 'all', selectedType: null as string | null, currentPage: 1 };

export default function EquipmentList() {
  const { user } = useOutletContext<OutletCtx>();
  const [params, setParams] = useSearchParams();
  const site = readAssetSite(params.get('site'));
  const [savedFilters, setSavedFilters] = useState({ ...defaultFilters, site });
  const filters = savedFilters.site === site ? savedFilters : defaultFilters;
  const { searchTerm, deptFilter, statusFilter, selectedType, currentPage } = filters;
  function updateFilters(changes: Partial<typeof defaultFilters>) {
    setSavedFilters({ ...filters, currentPage: 1, ...changes, site });
  }
  function selectSite(next: AssetSite | null) {
    if (next === site) return;
    setSavedFilters({ ...defaultFilters, site: next });
    setParams(previous => {
      const updated = new URLSearchParams(previous);
      if (next) updated.set('site', next);
      else updated.delete('site');
      return updated;
    });
  }
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);

  // Form state
  const [formName, setFormName] = useState('');
  const [formSpecs, setFormSpecs] = useState('');
  const [formDept, setFormDept] = useState('');
  const [formType, setFormType] = useState('MT');
  const [formSubmitting, setFormSubmitting] = useState(false);
  const [editEquip, setEditEquip] = useState<Equipment | null>(null);

  // Edit form state
  const [editName, setEditName] = useState('');
  const [editSpecs, setEditSpecs] = useState('');
  const [editStatus, setEditStatus] = useState<Equipment['status']>(null);



  const queryClient = useQueryClient();
  const codeDirectory = useQuery({
    queryKey: ['equipment-department-codes'],
    queryFn: () => api.get<EquipmentDepartmentOption[]>(departmentCodesPath),
    enabled: isHcthRole(user.role),
  });
  const issuingDepartments = codeDirectory.data?.filter(row => row.prefix).map(row => row.department) ?? [];

  const equipmentQuery = useQuery({
    queryKey: ['equipments'],
    queryFn: () => api.get<Equipment[]>('/api/equipments')
  });
  const { data: equipments = EMPTY_EQUIPMENT, isLoading } = equipmentQuery;

  // --- Departments list (dynamic) ---
  const siteEquipment = useMemo(() => site ? equipments.filter(item => getDepartmentSite(item.department) === site) : equipments,
    [equipments, site]);
  const departments = Array.from(new Set(siteEquipment.map(e => e.department).filter(Boolean))).sort();

  // --- Search + Filter + Pagination ---
  const filtered = useMemo(() => siteEquipment.filter((item) => {
    const identity = item.assetProfile?.values;
    const matchSearch = [item.name, item.code, item.legacyCode, item.importedCode, item.department, identity?.localName, identity?.serial,
      identity?.model, identity?.manufacturer].some(value => value?.toLocaleLowerCase('vi').includes(searchTerm.trim().toLocaleLowerCase('vi')));
    const matchDept = deptFilter === 'all' || item.department === deptFilter;
    const matchStatus = statusFilter === 'all' || (item.status ?? 'unknown') === statusFilter;
    return matchSearch && matchDept && matchStatus;
  }), [siteEquipment, deptFilter, statusFilter, searchTerm]);
  const groups = useMemo(() => {
    const byType = new Map<string, Equipment[]>();
    for (const item of filtered) {
      const type = getEquipmentStatisticsType(item);
      const group = byType.get(type);
      if (group) group.push(item);
      else byType.set(type, [item]);
    }
    return byType;
  }, [filtered]);
  const searched = selectedType === null ? filtered : (groups.get(selectedType) ?? EMPTY_EQUIPMENT);
  const totalPages = Math.ceil(searched.length / ITEMS_PER_PAGE);
  const safePage = Math.min(currentPage, totalPages || 1);
  const paged = searched.slice((safePage - 1) * ITEMS_PER_PAGE, safePage * ITEMS_PER_PAGE);

  // --- Add Equipment ---
  const addMutation = useMutation({
    mutationFn: (newEquip: CreateEquipmentPayload) => api.post<Equipment, CreateEquipmentPayload>('/api/equipments', newEquip),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['equipments'] });
      setIsAddModalOpen(false);
      setFormName(''); setFormSpecs('');
      toast.success(`Đã thêm thiết bị ${data.code} thành công!`);
    },
    onError: (error: unknown) => toast.error(getErrorMessage(error, 'Lỗi khi thêm thiết bị.')),
    onSettled: () => setFormSubmitting(false)
  });

  const handleAddEquipment = async () => {
    if (!formName || !issuingDepartments.includes(formDept)) return;
    setFormSubmitting(true);
    const newEquip = {
      name: formName,
      specs: formSpecs,
      department: formDept,
      typeCode: formType,
    } satisfies CreateEquipmentPayload;
    addMutation.mutate(newEquip);
  };

  // --- Edit Equipment ---
  const openEdit = (equip: Equipment) => {
    setEditEquip(equip);
    setEditName(equip.name);
    setEditSpecs(equip.specs || '');
    setEditStatus(equip.status);
  };

  const editMutation = useMutation({
    mutationFn: ({ code, data }: { code: string, data: Partial<Equipment> }) => api.put<Equipment, Partial<Equipment>>(`/api/equipments/${code}`, data),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['equipments'] });
      setEditEquip(null);
      toast.success(`Đã cập nhật ${data.code} thành công!`);
    },
    onError: () => toast.error('Lỗi khi cập nhật.'),
    onSettled: () => setFormSubmitting(false)
  });

  const handleSaveEdit = async () => {
    if (!editEquip) return;
    setFormSubmitting(true);
    const data: Partial<Equipment> = { name: editName, specs: editSpecs };
    if (editStatus !== editEquip.status && (editStatus === 'Tốt' || editStatus === 'Kém phẩm chất')) {
      data.status = editStatus;
    }
    editMutation.mutate({
      code: editEquip.code,
      data,
    });
  };

  // --- Delete Equipment ---
  const deleteMutation = useMutation({
    mutationFn: (code: string) => api.delete(`/api/equipments/${code}`),
    onSuccess: (_, code) => {
      queryClient.invalidateQueries({ queryKey: ['equipments'] });
      toast.success(`Đã lưu trữ tài sản ${code} thành công.`);
    },
    onError: (error: unknown) => toast.error(getErrorMessage(error, 'Không thể lưu trữ tài sản.'))
  });

  const handleDelete = async (equip: Equipment) => {
    if (!confirm(`Chuyển tài sản đã thanh lý "${equip.name}" (${equip.code}) vào kho lưu trữ?`)) return;
    deleteMutation.mutate(equip.code);
  };

  const exportToExcel = async () => {
    try {
      await exportEquipmentWorkbook(siteEquipment);
    } catch (err: unknown) {
      toast.error(getErrorMessage(err, 'Không thể xuất danh mục thiết bị.'));
    }
  };

  const handleImportExcel = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const importFile = async () => {
      try {
        const itemsToImport = await readEquipmentWorkbook(file);

        const payload = itemsToImport.some(item => !item.code)
          ? { items: itemsToImport, importId: await equipmentWorkbookImportId(file) }
          : itemsToImport;
        const res = await api.post<{ message?: string; count?: number }, typeof payload>('/api/equipments/bulk', payload);
        toast.success(res.message || `Đã nhập thành công ${res.count || itemsToImport.length} thiết bị!`);
        queryClient.invalidateQueries({ queryKey: ['equipments'] });
      } catch (err: unknown) {
        toast.error(getErrorMessage(err, 'Lỗi khi nhập dữ liệu.'));
      }
    };

    importFile();
    e.target.value = '';
  };

  if (equipmentQuery.isError) {
    return (
      <QueryErrorState
        message="Không thể tải danh mục thiết bị. Hệ thống không hiển thị danh sách trống thay cho lỗi kết nối."
        onRetry={() => { void equipmentQuery.refetch(); }}
        isRetrying={equipmentQuery.isFetching}
      />
    );
  }

  return (
    <div className="space-y-6">

      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
            <h1 className="text-3xl font-bold tracking-tight">Quản lý Thiết bị</h1>
            <div className="flex items-center gap-2 mt-1">
              <p className="text-muted-foreground">
                {isLoading ? 'Đang tải...' : `${searched.length} thiết bị`}
                {selectedType && ` · ${selectedType}`}
                {searchTerm && ` (lọc từ ${siteEquipment.length})`}
              </p>
              {user.role !== 'ADMIN' && !isHcthRole(user.role) && equipments.every(eq => eq.department === user.department) && (
                <span className="inline-flex items-center gap-1 text-xs bg-blue-100 text-blue-700 px-2 py-0.5 rounded-full font-medium">
                  <Shield className="w-3 h-3" /> {user.department}
                </span>
              )}
            </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {(canSubmitEquipmentInfo(user) || isHcthRole(user.role)) && (
            <NavLink to="/equipment-supplements" className="inline-flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm font-medium hover:bg-accent">
              <Edit className="h-4 w-4" aria-hidden="true" /> Thiết bị cần bổ sung
            </NavLink>
          )}
          <EquipmentFormPrintAction kind="list" rows={deptFilter === 'all' ? siteEquipment : siteEquipment.filter(item => item.department === deptFilter)} />
          {isHcthRole(user.role) && (
            <div className="relative">
              <input
                type="file"
                accept=".xlsx"
                onChange={handleImportExcel}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                title="Nhập thiết bị mới từ Excel. Có thể để trống mã. Mỗi đợt nhập thiết bị chưa có mã dùng một tệp riêng."
              />
              <button className="inline-flex items-center justify-center rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring border border-input bg-background hover:bg-accent hover:text-accent-foreground h-10 px-4 py-2">
                Nhập Excel
              </button>
            </div>
          )}
          <button
              onClick={exportToExcel}
              className="inline-flex items-center justify-center rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring border border-input bg-background hover:bg-accent hover:text-accent-foreground h-10 px-4 py-2"
          >
            Xuất Excel
          </button>
          {isHcthRole(user.role) && (
            <button
                onClick={() => { setFormDept(''); setIsAddModalOpen(true); }}
                className="inline-flex items-center justify-center rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring bg-primary text-primary-foreground hover:bg-primary/90 h-10 px-4 py-2"
            >
              <Plus className="mr-2 h-4 w-4" /> Thêm Thiết bị
            </button>
          )}
        </div>
      </div>

      <AssetLocationDirectory editable={isHcthRole(user.role)} />
      {(user.role === 'ADMIN' || isHcthRole(user.role)) && <PendingCatalog2025 />}
      {isHcthRole(user.role) && <EquipmentDepartmentCodes rows={codeDirectory.data ?? []} unavailable={codeDirectory.isError}
        onRetry={() => { void codeDirectory.refetch(); }} />}
      <AssetSiteSelector label="Lọc danh mục thiết bị theo cơ sở" site={site} onChange={selectSite} />
      <div className="flex flex-col sm:flex-row gap-4 items-center justify-between">
         <div className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row sm:flex-wrap">
            <div className="relative w-full sm:max-w-xs">
               <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
               <input
                   type="text"
                   placeholder="Tìm mã, tên, model, serial..."
                   aria-label="Tìm thiết bị theo mã, tên, model hoặc serial"
                   className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm pl-9 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                   value={searchTerm}
                   onChange={e => updateFilters({ searchTerm: e.target.value })}
               />
            </div>
            <select
               aria-label="Lọc theo đơn vị quản lý"
               value={deptFilter}
               onChange={e => updateFilters({ deptFilter: e.target.value })}
               className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-w-[180px] sm:w-auto"
            >
               <option value="all">Tất cả đơn vị ({siteEquipment.length})</option>
               {departments.map(d => (
                 <option key={d} value={d}>{d} ({siteEquipment.filter(e => e.department === d).length})</option>
               ))}
            </select>
            <select
               aria-label="Lọc theo tình trạng thiết bị"
               value={statusFilter}
               onChange={e => updateFilters({ statusFilter: e.target.value })}
               className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-w-[150px] sm:w-auto"
            >
               <option value="all">Tất cả trạng thái</option>
               <option value="Tốt">✅ Tốt</option>
               <option value="Đang sửa chữa">🔧 Đang sửa chữa</option>
               <option value="Kém phẩm chất">⚠️ Kém phẩm chất</option>
               <option value="Thanh lý">🗑️ Thanh lý</option>
               <option value="unknown">Chưa xác định</option>
            </select>
         </div>
         <p className="text-sm text-muted-foreground whitespace-nowrap">
           Trang {safePage}/{totalPages || 1} • Hiển thị {paged.length}/{searched.length}
         </p>
      </div>

      <EquipmentTypeSummary groups={groups} total={filtered.length} loading={isLoading} selected={selectedType}
        hasFilters={site !== null || Boolean(searchTerm.trim()) || deptFilter !== 'all' || statusFilter !== 'all'}
        onSelect={type => updateFilters({ selectedType: type })} />

      <div className="rounded-md border bg-card">
        <div className="w-full overflow-auto">
            <table className="w-full caption-bottom text-sm">
                <thead className="[&_tr]:border-b">
                    <tr className="border-b transition-colors hover:bg-muted/50">
                        <th className="h-12 px-4 text-left align-middle font-medium text-muted-foreground">Mã Thiết Bị</th>
                        <th className="h-12 px-4 text-left align-middle font-medium text-muted-foreground">Tên Thiết Bị</th>
                        <th className="h-12 px-4 text-left align-middle font-medium text-muted-foreground hidden md:table-cell">Đặc tính kỹ thuật</th>
                        <th className="h-12 px-4 text-left align-middle font-medium text-muted-foreground hidden lg:table-cell">Đơn vị sử dụng</th>
                        <th className="h-12 px-4 text-left align-middle font-medium text-muted-foreground">Tình trạng hồ sơ</th>
                        <th className="hidden h-12 px-4 text-left align-middle font-medium text-muted-foreground md:table-cell">Tỷ lệ kiểm kê 2026</th>
                        <th className="h-12 px-4 text-right align-middle font-medium text-muted-foreground">Thao tác</th>
                    </tr>
                </thead>
                <tbody className="[&_tr:last-child]:border-0">
                    {isLoading ? (
                        <tr>
                            <td colSpan={7} className="p-8 text-center text-muted-foreground">
                              <div className="flex items-center justify-center gap-2">
                                <div className="w-5 h-5 border-2 border-primary/30 border-t-primary rounded-full animate-spin" />
                                Đang tải dữ liệu từ máy chủ...
                              </div>
                            </td>
                        </tr>
                    ) : paged.map((item) => (
                        <tr key={item._id || item.id} className="border-b transition-colors hover:bg-muted/50">
                            <td className="p-4 align-middle font-mono font-medium text-sm">
                              {item.code}
                              {item.legacyCode && <span className="block text-xs text-muted-foreground">M? c? {item.legacyCode}</span>}
                              {item.importedCode && <span className="block text-xs text-muted-foreground">Mã nguồn {item.importedCode}</span>}
                            </td>
                            <td className="p-4 align-middle">
                              {item.name}
                              <div className="mt-2 space-y-0.5 md:hidden">
                                <p className="text-xs text-muted-foreground">Tỷ lệ kiểm kê 2026</p>
                                <InventoryConditionValue condition={item.inventoryCondition} />
                              </div>
                            </td>
                            <td className="p-4 align-middle text-muted-foreground hidden md:table-cell text-sm">{item.specs || '—'}</td>
                            <td className="p-4 align-middle hidden lg:table-cell text-sm">{item.department}</td>
                            <td className="p-4 align-middle">
                                <EquipmentStatusBadge equipment={item} />
                            </td>
                            <td className="hidden p-4 align-middle md:table-cell"><InventoryConditionValue condition={item.inventoryCondition} /></td>
                            <td className="p-4 align-middle text-right">
                                <div className="flex justify-end gap-1">
                                    <NavLink to={`/equipment/${item.code}`} aria-label={`Xem lý lịch ${item.code}`} className="inline-flex min-h-11 min-w-11 items-center justify-center p-2 hover:bg-slate-100 rounded-md text-slate-500 transition-colors" title="Xem Lý lịch">
                                        <Eye className="w-4 h-4" aria-hidden="true" />
                                    </NavLink>
                                    {isHcthRole(user.role) && item.status !== 'Thanh lý' && (
                                      <button onClick={() => openEdit(item)} aria-label={`Sửa ${item.code}`} className="inline-flex min-h-11 min-w-11 items-center justify-center p-2 hover:bg-slate-100 rounded-md text-blue-600 transition-colors" title="Sửa">
                                          <Edit className="w-4 h-4" aria-hidden="true" />
                                      </button>
                                    )}
                                    {isHcthRole(user.role) && item.status === 'Thanh lý' && (
                                      <button onClick={() => handleDelete(item)} disabled={deleteMutation.isPending} aria-label={`Lưu trữ ${item.code}`} className="inline-flex min-h-11 min-w-11 items-center justify-center p-2 hover:bg-red-50 rounded-md text-red-600 transition-colors disabled:cursor-not-allowed disabled:opacity-50" title="Lưu trữ tài sản đã thanh lý">
                                          <Trash2 className="w-4 h-4" aria-hidden="true" />
                                      </button>
                                    )}
                                </div>
                            </td>
                        </tr>
                    ))}
                    {!isLoading && paged.length === 0 && (
                        <tr>
                            <td colSpan={7} className="p-8 text-center text-muted-foreground">Không tìm thấy thiết bị nào.</td>
                        </tr>
                    )}
                </tbody>
            </table>
        </div>

        {/* Pagination */}
        <div className="flex items-center justify-between px-4 py-3 border-t">
           <p className="text-sm text-muted-foreground">
             {searched.length > 0 ? `${(safePage - 1) * ITEMS_PER_PAGE + 1}–${Math.min(safePage * ITEMS_PER_PAGE, searched.length)} / ${searched.length} thiết bị` : 'Không có dữ liệu'}
           </p>
           <div className="flex items-center gap-1">
              <button
                onClick={() => updateFilters({ currentPage: Math.max(1, safePage - 1) })}
                disabled={safePage <= 1}
                className="inline-flex items-center justify-center rounded-md text-sm font-medium border border-input bg-background hover:bg-accent hover:text-accent-foreground h-8 px-3 disabled:opacity-50 disabled:pointer-events-none transition-colors"
              >
                <ChevronLeft className="w-4 h-4 mr-1" /> Trước
              </button>
              {Array.from({ length: Math.min(totalPages, 7) }, (_, i) => {
                let pageNum: number;
                if (totalPages <= 7) {
                  pageNum = i + 1;
                } else if (safePage <= 4) {
                  pageNum = i + 1;
                } else if (safePage >= totalPages - 3) {
                  pageNum = totalPages - 6 + i;
                } else {
                  pageNum = safePage - 3 + i;
                }
                return (
                  <button
                    key={pageNum}
                    onClick={() => updateFilters({ currentPage: pageNum })}
                    className={`inline-flex items-center justify-center rounded-md text-sm font-medium h-8 w-8 transition-colors ${safePage === pageNum ? 'bg-primary text-primary-foreground' : 'border border-input bg-background hover:bg-accent'}`}
                  >
                    {pageNum}
                  </button>
                );
              })}
              <button
                onClick={() => updateFilters({ currentPage: Math.min(totalPages, safePage + 1) })}
                disabled={safePage >= totalPages}
                className="inline-flex items-center justify-center rounded-md text-sm font-medium border border-input bg-background hover:bg-accent hover:text-accent-foreground h-8 px-3 disabled:opacity-50 disabled:pointer-events-none transition-colors"
              >
                Tiếp <ChevronRight className="w-4 h-4 ml-1" />
              </button>
           </div>
        </div>
      </div>

      {/* Add Equipment Modal */}
      {isAddModalOpen && (
          <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
             <div className="bg-card w-full max-w-lg rounded-xl border shadow-lg overflow-hidden animate-in zoom-in-95 duration-200">
                <div className="p-6 border-b">
                   <h2 className="text-xl font-bold">Thêm thiết bị mới</h2>
                   <p className="text-sm text-muted-foreground mt-1">Khi lưu, hệ thống cấp mã theo số thứ tự riêng của phòng ban đã chọn.</p>
                </div>
                <div className="p-6 space-y-4">
                   <div className="grid grid-cols-2 gap-4">
                      <div className="space-y-2">
                         <label htmlFor="issuing-department" className="text-sm font-medium leading-none">Đơn vị / Phòng ban</label>
                         <select id="issuing-department" value={formDept} onChange={e => setFormDept(e.target.value)} className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                            <option value="">{codeDirectory.isLoading ? 'Đang tải phòng ban…' : 'Chọn phòng ban cấp mã'}</option>
                            {issuingDepartments.map(d => <option key={d} value={d}>{d}</option>)}
                         </select>
                         {codeDirectory.isError && <button type="button" className="min-h-11 text-sm underline"
                           onClick={() => { void codeDirectory.refetch(); }}>Tải lại danh mục phòng ban</button>}
                      </div>
                      <div className="space-y-2">
                         <label className="text-sm font-medium leading-none">Loại thiết bị</label>
                         <select value={formType} onChange={e => setFormType(e.target.value)} className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                            {Object.entries(EQUIPMENT_TYPE_MAP).map(([k, v]) => <option key={k} value={k}>{v} ({k})</option>)}
                         </select>
                      </div>
                   </div>

                   <div className="space-y-2">
                      <label className="text-sm font-medium leading-none">Tên thiết bị</label>
                      <input type="text" value={formName} onChange={e => setFormName(e.target.value)} className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm" placeholder="Nhập tên..." />
                   </div>

                   <div className="space-y-2">
                      <label className="text-sm font-medium leading-none">Đặc tính kỹ thuật</label>
                      <textarea value={formSpecs} onChange={e => setFormSpecs(e.target.value)} className="flex min-h-[80px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm" placeholder="Cấu hình, công suất..."></textarea>
                   </div>
                </div>
                <div className="p-6 border-t bg-slate-50/50 flex justify-end gap-2">
                   <button onClick={() => setIsAddModalOpen(false)} className="inline-flex items-center justify-center rounded-md text-sm font-medium border border-input bg-background hover:bg-accent hover:text-accent-foreground h-10 px-4 py-2">
                      Hủy bỏ
                   </button>
                   <button onClick={handleAddEquipment} disabled={formSubmitting || !formName || !issuingDepartments.includes(formDept)} className="inline-flex items-center justify-center rounded-md text-sm font-medium bg-primary text-primary-foreground hover:bg-primary/90 h-10 px-4 py-2 disabled:opacity-50">
                      {formSubmitting ? 'Đang lưu...' : 'Lưu Thiết bị'}
                   </button>
                </div>
             </div>
          </div>
      )}

      {/* Edit Equipment Modal */}
      {editEquip && (
          <div className="fixed inset-0 z-50 bg-background/80 backdrop-blur-sm flex items-center justify-center p-4">
             <div className="bg-card w-full max-w-lg rounded-xl border shadow-lg overflow-hidden animate-in zoom-in-95 duration-200">
                <div className="p-6 border-b">
                   <h2 className="text-xl font-bold">Chỉnh sửa thiết bị</h2>
                   <p className="text-sm text-muted-foreground mt-1 font-mono">{editEquip.code}</p>
                </div>
                <div className="p-6 space-y-4">
                   <div className="space-y-2">
                      <label className="text-sm font-medium">Tên thiết bị</label>
                      <input type="text" value={editName} onChange={e => setEditName(e.target.value)} className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm" />
                   </div>
                   <div className="space-y-2">
                      <label className="text-sm font-medium">Đặc tính kỹ thuật</label>
                      <textarea value={editSpecs} onChange={e => setEditSpecs(e.target.value)} className="flex min-h-[80px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm"></textarea>
                   </div>
                   <div className="grid grid-cols-2 gap-4">
                      <div className="space-y-2">
                         <label htmlFor="edit-equipment-status" className="text-sm font-medium">Tình trạng</label>
                         <select id="edit-equipment-status" value={editStatus ?? ''} onChange={e => setEditStatus((e.target.value || null) as Equipment['status'])} className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm">
                            {editEquip.status == null && <option value="">Chưa xác định</option>}
                            {editStatus === 'Đang sửa chữa' && <option value="Đang sửa chữa" disabled>Đang sửa chữa (theo hồ sơ sửa chữa)</option>}
                            {editStatus === 'Thanh lý' && <option value="Thanh lý" disabled>Thanh lý (theo hồ sơ thanh lý)</option>}
                            <option value="Tốt">Tốt</option>
                            <option value="Kém phẩm chất">Kém phẩm chất</option>
                         </select>
                         <p className="text-xs text-muted-foreground">Trạng thái sửa chữa và thanh lý chỉ được cập nhật qua hồ sơ nghiệp vụ tương ứng.</p>
                      </div>
                      <div className="space-y-2">
                         <p className="text-sm font-medium">Đơn vị quản lý</p>
                         <p className="text-sm">{editEquip.department || 'Chưa xác định'}</p>
                         <NavLink className="inline-flex min-h-11 items-center text-sm text-primary underline" to={`/movements?code=${encodeURIComponent(editEquip.code)}`}>Lập phiếu điều chuyển</NavLink>
                      </div>
                   </div>
                </div>
                <div className="p-6 border-t bg-slate-50/50 flex justify-end gap-2">
                   <button onClick={() => setEditEquip(null)} className="inline-flex items-center justify-center rounded-md text-sm font-medium border border-input bg-background hover:bg-accent h-10 px-4 py-2">
                      Hủy bỏ
                   </button>
                   <button onClick={handleSaveEdit} disabled={formSubmitting || !editName} className="inline-flex items-center justify-center rounded-md text-sm font-medium bg-blue-600 text-white hover:bg-blue-700 h-10 px-4 py-2 disabled:opacity-50">
                      {formSubmitting ? 'Đang lưu...' : 'Lưu thay đổi'}
                   </button>
                </div>
             </div>
          </div>
      )}
    </div>
  );
}
