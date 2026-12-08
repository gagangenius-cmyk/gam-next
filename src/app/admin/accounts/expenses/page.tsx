'use client';

import { localToday } from '@/lib/dubaiDate';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSortableData } from '@/components/ui/sortable-th';
import { RecordCard, RecordList, SortButtonRow } from '@/components/shared/ResponsiveRecordList';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { useAuth } from '@/contexts/AuthContext';
import { isCeo, isFinanceOrAccounts } from '@/lib/roleChecks';
import { uploadFileToBlob } from '@/lib/uploadToBlob';
import TotalsBar from '@/components/shared/TotalsBar';
import { Receipt, CheckCircle, RotateCcw, Trash2, Percent, FileSpreadsheet } from 'lucide-react';
import { apiClient } from '@/lib/apiClient';
import { accountsQueryKeys } from '../queryKeys';
import { DateInput } from '@/components/ui/date-input';

interface ExpenseRow {
  id: number; date: string; particular: string; amount: number; vat: number; total: number;
  branchId: number; branch: string; coaAccountId: number | null; coaCode: string | null; coaName: string | null;
  addedBy: string; receipt: string; approved: boolean;
}
interface CoaAccount { id: number; code: string; name: string; group_name: string; status: number; }
interface BranchOption { id: number; name: string; }

const fmtAed = (v: number) => `AED ${Number(v || 0).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const emptyFilters = { dateFrom: '', dateTo: '', branchId: '', coaAccountId: '', approved: '' };
const emptyForm = { branch: '', coa_account_id: '', amount: '', date: localToday(), particular: '', remark: '', includeVat: true };

export default function ExpensesPage() {
  const { user } = useAuth();
  const canExport = isCeo(user as any);
  const canManage = canExport || isFinanceOrAccounts(user as any);

  const [filters, setFilters] = useState(emptyFilters);
  const [pagination, setPagination] = useState({ page: 1, limit: 25 });
  const expensesQuery = useQuery({
    queryKey: accountsQueryKeys.expenseList({
      page: pagination.page,
      limit: pagination.limit,
      ...filters,
    }),
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({
        page: String(pagination.page),
        limit: String(pagination.limit),
        ...(filters.dateFrom && { dateFrom: filters.dateFrom }),
        ...(filters.dateTo && { dateTo: filters.dateTo }),
        ...(filters.branchId && { branchId: filters.branchId }),
        ...(filters.coaAccountId && { coaAccountId: filters.coaAccountId }),
        ...(filters.approved && { approved: filters.approved }),
      });
      return apiClient<{
        data: ExpenseRow[];
        summary?: { amount: number; vat: number; total: number; count: number } | null;
        pagination: { total: number; totalPages: number };
      }>(`/api/admin/accounts/expenses?${params}`, { signal });
    },
  });
  const rows = expensesQuery.data?.data ?? [];
  const summary = expensesQuery.data?.summary ?? null;
  const resultPagination = expensesQuery.data?.pagination ?? { total: 0, totalPages: 1 };
  const loading = expensesQuery.isPending;
  const { sorted: sortedRows, sortKey: expenseSortKey, sortDirection: expenseSortDirection, toggleSort: toggleExpenseSort } = useSortableData(
    rows,
    {
      date: (r) => r.date,
      particular: (r) => r.particular,
      account: (r) => (r.coaCode ? `${r.coaCode} - ${r.coaName}` : ''),
      branch: (r) => r.branch,
      amount: (r) => r.amount,
      vat: (r) => r.vat,
      total: (r) => r.total,
      status: (r) => (r.approved ? 'Approved' : 'Pending'),
    },
  );
  const [exporting, setExporting] = useState(false);
  const [actionError, setActionError] = useState('');
  const error = actionError || (expensesQuery.error instanceof Error ? expensesQuery.error.message : '');
  const [showAddModal, setShowAddModal] = useState(false);
  const [formData, setFormData] = useState(emptyForm);
  const [formError, setFormError] = useState('');
  const [attachment, setAttachment] = useState<{ url: string; name: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const branchesQuery = useQuery({
    queryKey: accountsQueryKeys.leadFilterOptions(),
    queryFn: async ({ signal }) => {
      const result = await apiClient<{ branches?: Array<{ value: string | number; label: string }> }>(
        '/api/lead-filter-options',
        { signal },
      );
      return result.branches?.map((branch) => ({ id: Number(branch.value), name: branch.label })) ?? [];
    },
  });
  const coaQuery = useQuery({
    queryKey: accountsQueryKeys.chartOfAccounts(),
    queryFn: async ({ signal }) => {
      const result = await apiClient<{ data?: CoaAccount[] }>('/api/admin/accounts/coa', { signal });
      return result.data ?? [];
    },
  });
  const branches = branchesQuery.data ?? [];
  const coaAccounts = coaQuery.data?.filter((account) => account.status === 1) ?? [];
  const currencyQuery = useQuery({
    queryKey: accountsQueryKeys.branchCurrency(formData.branch),
    queryFn: async ({ signal }) => {
      const result = await apiClient<{ currencyCode?: string }>(
        `/api/branch-currency?branchId=${formData.branch}`,
        { signal },
      );
      return result.currencyCode || 'AED';
    },
    enabled: !!formData.branch,
  });
  const amountCurrency = currencyQuery.data || 'AED';
  const queryClient = useQueryClient();
  const invalidateExpenses = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: accountsQueryKeys.expenses() }),
      queryClient.invalidateQueries({ queryKey: accountsQueryKeys.pnl() }),
    ]);
  };
  const saveMutation = useMutation({
    mutationFn: (body: Record<string, unknown>) => apiClient('/api/admin/accounts/expenses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    onSuccess: async () => {
      closeForm();
      await invalidateExpenses();
    },
  });
  const approvalMutation = useMutation({
    mutationFn: ({ id, approve }: { id: number; approve: boolean }) => apiClient('/api/admin/accounts/expenses', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, is_approval: approve ? 1 : 0, mgmt_approval: approve ? 1 : 0 }),
    }),
    onSuccess: invalidateExpenses,
  });
  const vatMutation = useMutation({
    mutationFn: ({ id, includeVat }: { id: number; includeVat: boolean }) => apiClient(
      '/api/admin/accounts/expenses',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, includeVat }),
      },
    ),
    onSuccess: invalidateExpenses,
  });
  const deleteMutation = useMutation({
    mutationFn: (id: number) => apiClient(`/api/admin/accounts/expenses?id=${id}`, { method: 'DELETE' }),
    onSuccess: invalidateExpenses,
  });

  const openAdd = () => { setFormData(emptyForm); setFormError(''); setAttachment(null); setShowAddModal(true); };
  const closeForm = () => setShowAddModal(false);

  const handleFileChange = async (file: File | null) => {
    if (!file) return;
    setUploading(true);
    try {
      const blob = await uploadFileToBlob(file, `expenses/${Date.now()}-${file.name}`);
      setAttachment({ url: blob.url, name: file.name });
    } catch {
      setFormError('Failed to upload attachment');
    } finally {
      setUploading(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    try {
      await saveMutation.mutateAsync({
        ...formData,
        amount: Number(formData.amount),
        coa_account_id: formData.coa_account_id || null,
        receipt: attachment?.url || '',
      });
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Network error');
    }
  };

  const handleApprove = (id: number, approve: boolean) => approvalMutation.mutate({ id, approve });

  const handleToggleVat = async (row: ExpenseRow) => {
    const removing = row.vat > 0;
    if (!confirm(removing ? 'Remove VAT from this expense?' : "Add VAT to this expense at the branch's VAT rate?")) return;
    try {
      await vatMutation.mutateAsync({ id: row.id, includeVat: !removing });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Failed to update VAT');
    }
  };

  const handleDelete = (id: number) => {
    if (!confirm('Delete this expense?')) return;
    deleteMutation.mutate(id);
  };

  const handleExport = async () => {
    if (!canExport) return;

    setExporting(true);
    setActionError('');
    try {
      const exportLimit = 200;
      const filterParams = {
        ...(filters.dateFrom && { dateFrom: filters.dateFrom }),
        ...(filters.dateTo && { dateTo: filters.dateTo }),
        ...(filters.branchId && { branchId: filters.branchId }),
        ...(filters.coaAccountId && { coaAccountId: filters.coaAccountId }),
        ...(filters.approved && { approved: filters.approved }),
      };
      const allRows: ExpenseRow[] = [];
      let page = 1;
      let totalPages = 1;

      do {
        const params = new URLSearchParams({
          ...filterParams,
          page: String(page),
          limit: String(exportLimit),
        });
        const res = await fetch(`/api/admin/accounts/expenses?${params}`);
        const result = await res.json();
        if (!res.ok) throw new Error(result.error || 'Failed to load expenses for export');
        allRows.push(...result.data);
        totalPages = result.pagination.totalPages || 1;
        page += 1;
      } while (page <= totalPages);

      const { downloadJsonAsExcel } = await import('@/lib/excelClientExport');
      await downloadJsonAsExcel(
        allRows.map((row) => ({
          'Date': row.date,
          'Description / Vendor': row.particular,
          'Account Code': row.coaCode || '',
          'Account Name': row.coaName || 'Uncategorized',
          'Branch': row.branch,
          'Amount (AED)': row.amount,
          'VAT (AED)': row.vat,
          'Total (AED)': row.total,
          'Added By': row.addedBy,
          'Status': row.approved ? 'Approved' : 'Pending',
          'Receipt': row.receipt || '',
        })),
        'Expenses',
        `expenses-${localToday()}.xlsx`,
      );
    } catch (e: any) {
      setActionError(e.message || 'Failed to export expenses');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">Expenses</h1>
          <p className="text-gray-600 mt-1">Branch expenses tagged to the Chart of Accounts, with auto-calculated VAT</p>
        </div>
        <div className="flex items-center gap-2">
          {canExport && (
            <button
              type="button"
              onClick={handleExport}
              disabled={exporting || resultPagination.total === 0}
              className="inline-flex items-center gap-2 bg-green-600 text-white px-4 py-2 rounded-lg text-sm hover:bg-green-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <FileSpreadsheet className="h-4 w-4" />
              {exporting ? 'Exporting…' : 'Export Excel'}
            </button>
          )}
          <button onClick={openAdd} className="bg-blue-600 text-white px-4 py-2 rounded-lg text-sm hover:bg-blue-700 transition-colors">
            + Add Expense
          </button>
        </div>
      </div>

      <div className="bg-white rounded-lg shadow p-4">
        <div className="flex flex-wrap gap-3">
          <div className="flex items-center gap-2 text-sm text-gray-500">
            <span>From</span>
            <DateInput value={filters.dateFrom} onChange={(e) => setFilters((f) => ({ ...f, dateFrom: e.target.value }))}
              className="border border-gray-300 rounded-lg px-3 py-2 text-sm" />
            <span>To</span>
            <DateInput value={filters.dateTo} onChange={(e) => setFilters((f) => ({ ...f, dateTo: e.target.value }))}
              className="border border-gray-300 rounded-lg px-3 py-2 text-sm" />
          </div>
          <SearchableSelect value={filters.branchId} onChange={(e) => setFilters((f) => ({ ...f, branchId: e.target.value }))}
            className="border border-gray-300 rounded-lg px-3 py-2 text-sm">
            <option value="">All Branches</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </SearchableSelect>
          <SearchableSelect value={filters.coaAccountId} onChange={(e) => setFilters((f) => ({ ...f, coaAccountId: e.target.value }))}
            className="border border-gray-300 rounded-lg px-3 py-2 text-sm">
            <option value="">All Accounts</option>
            {coaAccounts.map((a) => <option key={a.id} value={a.id}>{a.code} - {a.name}</option>)}
          </SearchableSelect>
          <SearchableSelect value={filters.approved} onChange={(e) => setFilters((f) => ({ ...f, approved: e.target.value }))}
            className="border border-gray-300 rounded-lg px-3 py-2 text-sm">
            <option value="">All Status</option>
            <option value="yes">Approved</option>
            <option value="no">Pending</option>
          </SearchableSelect>
        </div>
      </div>

      {error && <div className="bg-red-50 border border-red-200 text-red-700 rounded-lg px-4 py-3 text-sm">{error}</div>}

      <div className="bg-white rounded-lg shadow overflow-hidden">
        {loading ? (
          <div className="flex justify-center py-12"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" /></div>
        ) : (
          <div className="p-4">
            <SortButtonRow
              options={[
                ['date', 'Date'],
                ['particular', 'Particular'],
                ['account', 'Account'],
                ['branch', 'Branch'],
                ['amount', 'Amount'],
                ['vat', 'VAT'],
                ['total', 'Total'],
                ['status', 'Status'],
              ] as const}
              activeKey={expenseSortKey}
              direction={expenseSortDirection}
              onSort={toggleExpenseSort}
            />
            <RecordList isEmpty={sortedRows.length === 0} emptyIcon={Receipt} emptyTitle="No expenses found">
              {sortedRows.map((r) => (
                <RecordCard
                  key={r.id}
                  avatar={<Receipt className="h-4 w-4" />}
                  avatarColorClass="from-slate-600 to-gray-400"
                  title={<span className="min-w-0 break-words text-base font-bold text-gray-950">{r.particular}</span>}
                  titleBadges={
                    <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${r.approved ? 'bg-green-100 text-green-700' : 'bg-yellow-100 text-yellow-700'}`}>
                      {r.approved ? 'Approved' : 'Pending'}
                    </span>
                  }
                  stats={[
                    { label: 'Date', value: r.date },
                    { label: 'Account', value: r.coaCode ? `${r.coaCode} - ${r.coaName}` : '—' },
                    { label: 'Branch', value: r.branch },
                    { label: 'Amount', value: fmtAed(r.amount) },
                    { label: 'VAT', value: <span className="text-orange-600">{fmtAed(r.vat)}</span> },
                    { label: 'Total', value: <span className="font-bold">{fmtAed(r.total)}</span> },
                  ]}
                  actions={[
                    { key: 'approve', icon: CheckCircle, label: 'Approve', onClick: () => handleApprove(r.id, true), colorClass: 'bg-green-50 text-green-700 hover:bg-green-100', hidden: !(canManage && !r.approved) },
                    { key: 'vat', icon: Percent, label: r.vat > 0 ? 'Remove VAT' : 'Add VAT', onClick: () => handleToggleVat(r), colorClass: 'bg-orange-50 text-orange-700 hover:bg-orange-100', hidden: !(canManage && !r.approved) },
                    { key: 'revoke', icon: RotateCcw, label: 'Revoke', onClick: () => handleApprove(r.id, false), colorClass: 'bg-yellow-50 text-yellow-700 hover:bg-yellow-100', hidden: !(canManage && r.approved) },
                    { key: 'delete', icon: Trash2, label: 'Delete', onClick: () => handleDelete(r.id), colorClass: 'bg-red-50 text-red-700 hover:bg-red-100', hidden: !isCeo(user as any) },
                  ]}
                />
              ))}
            </RecordList>
          </div>
        )}
      </div>

      {summary && (
        <>
          <TotalsBar
            title={`Total - all ${summary.count} matching expense${summary.count === 1 ? '' : 's'}`}
            items={[
              { label: 'Amount', value: fmtAed(summary.amount) },
              { label: 'VAT', value: fmtAed(summary.vat) },
              { label: 'Total', value: fmtAed(summary.total), tone: 'bad' },
            ]}
          />
          {rows.length > 0 && rows.length < summary.count && (
            <TotalsBar
              title={`This page (${rows.length})`}
              items={[
                { label: 'Amount', value: fmtAed(rows.reduce((s, r) => s + r.amount, 0)) },
                { label: 'VAT', value: fmtAed(rows.reduce((s, r) => s + r.vat, 0)) },
                { label: 'Total', value: fmtAed(rows.reduce((s, r) => s + r.total, 0)) },
              ]}
            />
          )}
        </>
      )}

      <div className="bg-white rounded-lg shadow p-4">
        <div className="flex items-center justify-between text-sm text-gray-600">
          <div>{resultPagination.total} total</div>
          <div className="flex items-center gap-2">
            <button onClick={() => setPagination((p) => ({ ...p, page: Math.max(1, p.page - 1) }))} disabled={pagination.page === 1}
              className="px-3 py-1 border border-gray-300 rounded disabled:opacity-40 hover:bg-gray-50">Previous</button>
            <span>Page {pagination.page} of {resultPagination.totalPages || 1}</span>
            <button onClick={() => setPagination((p) => ({ ...p, page: Math.min(resultPagination.totalPages, p.page + 1) }))} disabled={pagination.page >= resultPagination.totalPages}
              className="px-3 py-1 border border-gray-300 rounded disabled:opacity-40 hover:bg-gray-50">Next</button>
          </div>
        </div>
      </div>

      {showAddModal && (
        <div className="fixed inset-0 bg-black bg-opacity-40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-md max-h-[85vh] overflow-y-auto p-6">
            <div className="flex justify-between items-center mb-5">
              <h3 className="text-lg font-semibold text-gray-900">Add Expense</h3>
              <button onClick={closeForm} className="text-gray-400 hover:text-gray-600 text-2xl leading-none">&times;</button>
            </div>
            <form onSubmit={handleSave} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Branch *</label>
                <SearchableSelect value={formData.branch} onChange={(e) => setFormData((p) => ({ ...p, branch: e.target.value }))}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" required>
                  <option value="">Select branch</option>
                  {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </SearchableSelect>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Account (COA)</label>
                <SearchableSelect value={formData.coa_account_id} onChange={(e) => setFormData((p) => ({ ...p, coa_account_id: e.target.value }))}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm">
                  <option value="">Uncategorized</option>
                  {coaAccounts.map((a) => <option key={a.id} value={a.id}>{a.code} - {a.name} ({a.group_name})</option>)}
                </SearchableSelect>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Amount ({amountCurrency}) *</label>
                <input type="number" required min="0" step="0.01" value={formData.amount}
                  onChange={(e) => setFormData((p) => ({ ...p, amount: e.target.value }))}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" />
                <p className="text-xs text-gray-400 mt-1">Currency follows the selected branch. VAT is calculated automatically from the branch's tax rate.</p>
                <label className="flex items-center gap-2 text-sm text-gray-700 mt-2 cursor-pointer">
                  <input type="checkbox" checked={formData.includeVat}
                    onChange={(e) => setFormData((p) => ({ ...p, includeVat: e.target.checked }))}
                    className="w-4 h-4" />
                  Include VAT
                </label>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Date *</label>
                <DateInput required value={formData.date}
                  onChange={(e) => setFormData((p) => ({ ...p, date: e.target.value }))}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Description / Vendor *</label>
                <input type="text" required value={formData.particular}
                  onChange={(e) => setFormData((p) => ({ ...p, particular: e.target.value }))}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Attachment</label>
                <input type="file" onChange={(e) => handleFileChange(e.target.files?.[0] || null)}
                  className="w-full text-sm" />
                {uploading && <p className="text-xs text-gray-400 mt-1">Uploading…</p>}
                {attachment && <p className="text-xs text-green-600 mt-1">Uploaded: {attachment.name}</p>}
              </div>
              {formError && <p className="text-sm text-red-600">{formError}</p>}
              <div className="flex justify-end gap-3 pt-2">
                <button type="button" onClick={closeForm} className="px-4 py-2 border border-gray-300 rounded-lg text-sm hover:bg-gray-50">Cancel</button>
                <button type="submit" disabled={saveMutation.isPending || uploading} className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700 disabled:opacity-50">
                  {saveMutation.isPending ? 'Saving…' : 'Add Expense'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
