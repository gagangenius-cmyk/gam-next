'use client';

import { useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ApiRequestError } from '@/lib/apiClient';
import { useApiQuery, useInvalidateApi, apiSend, withParams, errorMessage } from '@/lib/apiQuery';
import { PageSkeleton } from '@/components/ui/skeleton';
import { CalendarDays } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { uploadFileToBlob } from '@/lib/uploadToBlob';
import { DateInput } from '@/components/ui/date-input';

interface LeaveBalance {
  leave_type: string;
  entitlement_days: number;
  used_days: number;
  pending_days: number;
  remaining_days: number;
}

interface LeaveRequest {
  leave_id: string;
  leave_type: string;
  start_date: string;
  end_date: string;
  days_requested: number;
  status: string;
  reason: string | null;
  applied_at: string;
}

interface EmployeeOption {
  id: number;
  name: string;
}

const statusClass = (status: string) => {
  if (status === 'Approved') return 'bg-emerald-50 text-emerald-700 border-emerald-200';
  if (status === 'Rejected') return 'bg-red-50 text-red-700 border-red-200';
  if (status === 'Cancelled') return 'bg-slate-100 text-slate-600 border-slate-200';
  return 'bg-amber-50 text-amber-700 border-amber-200';
};

export default function MyLeavePage() {
  const { user, hasPermission } = useAuth();
  const canApplyForOthers = hasPermission('hr.view') || hasPermission('hr.create') || hasPermission('hr.update');
  // HR can apply for anyone (including themselves); everyone else only ever
  // sees/applies for their own record - the picker defaults to "self" either way.
  const [pickedEmployeeId, setSelectedEmployeeId] = useState<number | null>(null);
  const selectedEmployeeId = pickedEmployeeId ?? (user?.id ? Number(user.id) : null);
  const employeesQuery = useApiQuery<{ data?: Array<{ id: number; name: string }> }>(
    canApplyForOthers ? '/api/admin/employees?limit=500' : null,
  );
  const employees = useMemo<EmployeeOption[]>(
    () => (employeesQuery.data?.data ?? []).map((e) => ({ id: e.id, name: e.name })),
    [employeesQuery.data],
  );
  const [actionMessage, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [form, setForm] = useState({
    leave_type: '',
    start_date: '',
    end_date: '',
    reason: '',
  });
  const [documentFile, setDocumentFile] = useState<File | null>(null);
  const [isUploadingDocument, setIsUploadingDocument] = useState(false);
  const [editingLeaveId, setEditingLeaveId] = useState<string | null>(null);
  const employeeParam = canApplyForOthers && selectedEmployeeId ? selectedEmployeeId : undefined;

  const leaveQuery = useApiQuery<{ balances?: LeaveBalance[]; requests?: LeaveRequest[]; leaveTypes?: string[] }>(
    canApplyForOthers && !selectedEmployeeId ? null : withParams('/api/hr/self/leave', { employee_id: employeeParam }),
  );
  const balances = useMemo(() => leaveQuery.data?.balances ?? [], [leaveQuery.data]);
  const requests = useMemo(() => leaveQuery.data?.requests ?? [], [leaveQuery.data]);
  const leaveTypes = useMemo(() => leaveQuery.data?.leaveTypes ?? [], [leaveQuery.data]);
  const isLoading = leaveQuery.isPending && !leaveQuery.isError;
  const loadError = leaveQuery.error ? errorMessage(leaveQuery.error, 'Failed to load leave data') : '';
  // Default the leave type to the first one offered.
  if (!form.leave_type && leaveTypes.length) setForm((f) => ({ ...f, leave_type: leaveTypes[0] }));

  const previewQuery = useApiQuery<{ daysRequested?: number }>(
    form.start_date && form.end_date
      ? withParams('/api/hr/self/leave/preview', { start_date: form.start_date, end_date: form.end_date, employee_id: employeeParam })
      : null,
  );
  const daysRequested = form.start_date && form.end_date ? previewQuery.data?.daysRequested ?? 0 : 0;
  const invalidate = useInvalidateApi();

  const submitMutation = useMutation({
    mutationFn: async () => {
      let documentUrl = '';
      if (documentFile) {
        setIsUploadingDocument(true);
        try {
          const safeName = documentFile.name.replace(/[^a-zA-Z0-9._-]/g, '_');
          const employeeIdForPath = canApplyForOthers && selectedEmployeeId ? selectedEmployeeId : user?.id;
          const blob = await uploadFileToBlob(documentFile, `leave-documents/${employeeIdForPath}/${Date.now()}_${safeName}`);
          documentUrl = blob.url;
        } finally {
          setIsUploadingDocument(false);
        }
      }
      return apiSend('/api/hr/self/leave', editingLeaveId ? 'PATCH' : 'POST', {
        ...form,
        ...(editingLeaveId ? { leave_id: editingLeaveId } : {}),
        ...(documentUrl ? { document_url: documentUrl } : {}),
        ...(canApplyForOthers && selectedEmployeeId ? { employee_id: String(selectedEmployeeId) } : {}),
      });
    },
    onMutate: () => setMessage(null),
    onSuccess: () => {
      setMessage({ type: 'success', text: editingLeaveId ? 'Leave application updated.' : 'Leave application submitted.' });
      setForm({ leave_type: leaveTypes[0], start_date: '', end_date: '', reason: '' });
      setDocumentFile(null);
      setEditingLeaveId(null);
      // Balances and requests also feed HR's leave management screens.
      return invalidate('/api/hr');
    },
    onError: (error) => setMessage({
      type: 'error',
      text: error instanceof ApiRequestError ? error.message : `Failed to ${editingLeaveId ? 'update' : 'submit'} leave application`,
    }),
  });
  const isSubmitting = submitMutation.isPending;
  const message = actionMessage ?? (loadError ? { type: 'error' as const, text: loadError } : null);

  const handleSubmit = () => {
    if (!form.start_date || !form.end_date) {
      setMessage({ type: 'error', text: 'Start date and end date are required' });
      return;
    }
    submitMutation.mutate();
  };

  const startEditingRequest = (request: LeaveRequest) => {
    setEditingLeaveId(request.leave_id);
    setForm({
      leave_type: request.leave_type,
      start_date: request.start_date,
      end_date: request.end_date,
      reason: request.reason || '',
    });
    setDocumentFile(null);
    setMessage(null);
  };

  const cancelEditing = () => {
    setEditingLeaveId(null);
    setForm({ leave_type: leaveTypes[0] || '', start_date: '', end_date: '', reason: '' });
    setDocumentFile(null);
  };

  const relevantBalances = balances.filter((balance) => leaveTypes.includes(balance.leave_type));

  if (isLoading) {
    return <PageSkeleton variant="form" label="Loading leave application" />;
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Leave Application</h1>
        <p className="mt-1 text-sm text-slate-500">Submit a new leave request for your manager&apos;s approval.</p>
      </div>

      {message && (
        <div className={`rounded-md border px-4 py-3 text-sm ${message.type === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-red-200 bg-red-50 text-red-700'}`}>
          {message.text}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
        {relevantBalances.map((balance) => (
          <div key={balance.leave_type} className="rounded-lg border border-slate-200 bg-white p-4">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{balance.leave_type}</p>
            <p className="mt-1 text-lg font-semibold text-slate-900">{balance.remaining_days} days</p>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-lg border border-slate-200 bg-white p-6">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">{editingLeaveId ? 'Edit Leave Application' : 'Apply for Leave'}</h2>
            {editingLeaveId && (
              <button onClick={cancelEditing} className="text-xs font-medium text-slate-500 hover:text-slate-700">
                Cancel edit
              </button>
            )}
          </div>
          <div className="mt-4 space-y-4">
            {canApplyForOthers && (
              <div>
                <label className="block text-sm font-medium text-slate-700">Applying For</label>
                <SearchableSelect
                  value={selectedEmployeeId ? String(selectedEmployeeId) : ''}
                  onChange={(e) => setSelectedEmployeeId(Number(e.target.value))}
                  className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-blue-500"
                >
                  {user?.id && !employees.some((employee) => employee.id === Number(user.id)) && (
                    <option value={String(user.id)}>{user.name} (You)</option>
                  )}
                  {employees.map((employee) => (
                    <option key={employee.id} value={String(employee.id)}>
                      {employee.id === Number(user?.id) ? `${employee.name} (You)` : employee.name}
                    </option>
                  ))}
                </SearchableSelect>
                <p className="mt-1 text-xs text-slate-500">HR can apply for any employee, including themselves.</p>
              </div>
            )}
            <div>
              <label className="block text-sm font-medium text-slate-700">Leave Type</label>
              <select
                value={form.leave_type}
                onChange={(e) => setForm((f) => ({ ...f, leave_type: e.target.value }))}
                className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-blue-500"
              >
                {leaveTypes.map((type) => <option key={type} value={type}>{type}</option>)}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-slate-700">Start Date</label>
                <DateInput
                 
                  value={form.start_date}
                  onChange={(e) => setForm((f) => ({ ...f, start_date: e.target.value }))}
                  className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-blue-500"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700">End Date</label>
                <DateInput
                 
                  value={form.end_date}
                  onChange={(e) => setForm((f) => ({ ...f, end_date: e.target.value }))}
                  className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-blue-500"
                />
              </div>
            </div>
            {daysRequested > 0 && (
              <p className="text-xs text-slate-500">{daysRequested} day(s) requested</p>
            )}
            {form.leave_type === 'Sick Leave' && (
              <div>
                <label className="block text-sm font-medium text-slate-700">
                  Medical Certificate {daysRequested > 3 && <span className="text-red-500">*</span>}
                </label>
                <input
                  type="file"
                  accept="image/*,.pdf"
                  onChange={(e) => setDocumentFile(e.target.files?.[0] || null)}
                  className="mt-1 block w-full text-sm text-slate-700 file:mr-3 file:rounded-md file:border-0 file:bg-blue-50 file:px-3 file:py-2 file:text-sm file:font-medium file:text-blue-700 hover:file:bg-blue-100"
                />
                <p className="mt-1 text-xs text-slate-500">
                  {daysRequested > 3
                    ? 'Required for sick leave longer than 3 days — attach a doctor\'s note or medical certificate.'
                    : 'Optional for sick leave of 3 days or less.'}
                </p>
              </div>
            )}
            <div>
              <label className="block text-sm font-medium text-slate-700">Reason</label>
              <textarea
                value={form.reason}
                onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))}
                rows={3}
                placeholder="Briefly describe the reason for your leave"
                className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-blue-500"
              />
            </div>
            <button
              onClick={handleSubmit}
              disabled={isSubmitting}
              className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {isUploadingDocument
                ? 'Uploading document…'
                : isSubmitting
                  ? (editingLeaveId ? 'Updating…' : 'Submitting…')
                  : (editingLeaveId ? 'Update Application' : 'Submit Application')}
            </button>
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-6">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <CalendarDays className="h-4 w-4 text-slate-400" />
            {canApplyForOthers && selectedEmployeeId && selectedEmployeeId !== Number(user?.id)
              ? `${employees.find((employee) => employee.id === selectedEmployeeId)?.name || 'Employee'}'s Leave Applications`
              : 'My Leave Applications'}
          </h2>
          <p className="mt-1 text-xs text-slate-500">Track the status of everything submitted for this person.</p>
          <div className="mt-3 space-y-3">
            {requests.length === 0 && <p className="text-sm text-slate-400">No leave applications yet.</p>}
            {requests.map((request) => (
              <div key={request.leave_id} className="rounded-md border border-slate-100 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium text-slate-900">{request.leave_type}</span>
                  <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${statusClass(request.status)}`}>{request.status}</span>
                </div>
                <p className="mt-1 text-xs text-slate-500">{request.start_date} – {request.end_date} ({request.days_requested} days)</p>
                {request.reason && <p className="mt-1 text-xs text-slate-500">{request.reason}</p>}
                {request.status === 'Pending' && (
                  <button
                    onClick={() => startEditingRequest(request)}
                    className="mt-2 text-xs font-medium text-blue-600 hover:text-blue-800"
                  >
                    Edit
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
