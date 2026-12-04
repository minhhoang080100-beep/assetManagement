import { useId, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import api from '../lib/api';
import { getErrorMessage } from '../lib/errors';
import type { AuthUser, UnitConfirmation } from '../lib/types';

export function ConfirmationSummary({ value }: { value?: UnitConfirmation }) {
  if (!value) return null;
  return <div className="break-words text-sm">
    <p><strong>Trưởng đơn vị đã xác nhận</strong> · {value.fullName || value.username} ({value.username}) · {
      new Date(value.confirmedAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })
    }</p>
    <p className="whitespace-pre-wrap">{value.comment}</p>
  </div>;
}

interface RequestRecord {
  _id: string;
  department: string;
  requestedBy?: string;
  lastResubmittedBy?: string;
  revisionCount?: number;
  status: string;
  departmentConfirmation?: UnitConfirmation;
}

export default function DepartmentConfirmation({ record, user, resource }: {
  record: RequestRecord;
  user: AuthUser;
  resource: 'procurements' | 'repairs';
}) {
  const [editing, setEditing] = useState(false);
  const [comment, setComment] = useState('');
  const fieldId = useId();
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: () => api.post(`/api/${resource}/${record._id}/department-confirmation`, {
      comment: comment.trim(), expectedRevision: record.revisionCount ?? 0,
    }),
    onSettled: () => client.invalidateQueries({ queryKey: [resource] }),
  });
  if (record.departmentConfirmation) return <ConfirmationSummary value={record.departmentConfirmation} />;
  if (user.role !== 'MANAGER' || !user.isNamedAccount || !user.fullName?.trim() || !user.department?.trim()
    || user.department !== record.department || record.status !== 'Chờ duyệt'
    || !record.requestedBy || [record.requestedBy, record.lastResubmittedBy].includes(user.username)) return null;
  if (!editing) return <button type="button" className="min-h-11 text-sm font-medium text-blue-700 hover:underline"
    onClick={() => setEditing(true)}>Xác nhận của trưởng đơn vị</button>;
  return <form className="my-2 grid gap-2 text-left text-sm" onSubmit={event => {
    event.preventDefault();
    if (comment.trim() && !mutation.isPending) mutation.mutate();
  }}>
    <label htmlFor={fieldId} className="font-medium">Ý kiến của trưởng đơn vị</label>
    <textarea id={fieldId} required maxLength={1000} value={comment} rows={2} disabled={mutation.isPending}
      className="rounded-md border bg-background p-2" onChange={event => setComment(event.target.value)} />
    {mutation.isError && <p role="alert" className="text-red-700">{getErrorMessage(mutation.error, 'Không thể lưu xác nhận.')}</p>}
    <div className="flex flex-wrap gap-2">
      <button type="submit" className="min-h-11 rounded-md bg-primary px-3 font-medium text-primary-foreground disabled:opacity-50"
        disabled={!comment.trim() || mutation.isPending}>{mutation.isPending ? 'Đang lưu…' : 'Xác nhận phiếu'}</button>
      <button type="button" disabled={mutation.isPending} className="min-h-11 px-3"
        onClick={() => { setEditing(false); setComment(''); mutation.reset(); }}>Hủy</button>
    </div>
  </form>;
}
