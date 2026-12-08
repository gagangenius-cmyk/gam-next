'use client';

import { localToday } from '@/lib/dubaiDate';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { useMemo, useState, Suspense } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useApiQuery, useInvalidateApi, apiSend, withParams, errorMessage } from '@/lib/apiQuery';
import { PageSkeleton } from '@/components/ui/skeleton';
import { useRouter, useSearchParams } from 'next/navigation';
import { uploadFileToBlob } from '@/lib/uploadToBlob';
import { BANK_PAYMENT_OPTIONS, CARD_PAYMENT_OPTIONS } from '@/lib/paymentOptions';
import { ArrowLeft, DollarSign, CheckCircle, Upload, AlertCircle, RefreshCw } from 'lucide-react';
import { DateInput } from '@/components/ui/date-input';

interface LeadInfo {
  id: number;
  fname: string;
  lname: string;
  email: string;
  phone: string;
  payTotal: number;
  paidYet: number;
  payBalance: number;
  service_interest_label?: string;
  branch?: number | null;
  dmBranch?: { id: number } | null;
}

function AddPaymentContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const leadId = searchParams.get('leadId');
  const opportunityId = searchParams.get('opportunityId');

  const [validationError, setError] = useState('');
  const [receipt, setReceipt] = useState<any>(null);
  const [balanceAfter, setBalanceAfter] = useState<number | null>(null);
  const invalidate = useInvalidateApi();

  const [form, setForm] = useState({
    paymentStructure: 'full' as 'full' | 'installment',
    paidAmount: 0,
    paymentMethod: 'cash',
    transactionId: '',
    paymentDate: localToday(),
    dueDate: '',
    remark: '',
    proofOfPayment: null as File | null,
  });

  const leadQuery = useApiQuery<LeadInfo>(leadId ? `/api/leads/${leadId}` : null);
  const lead = leadQuery.data ?? null;
  // Pre-fill the amount with the outstanding balance once the lead loads.
  const [seededFrom, setSeededFrom] = useState<LeadInfo | null>(null);
  if (lead && lead !== seededFrom) {
    setSeededFrom(lead);
    setForm((prev) => ({ ...prev, paidAmount: Number(lead.payBalance || 0) }));
  }
  const branchId = lead?.branch || lead?.dmBranch?.id;
  const currencyQuery = useApiQuery<{ currencyCode?: string }>(branchId ? withParams('/api/branch-currency', { branchId }) : null);
  const currencyCode = currencyQuery.data?.currencyCode || 'AED';

  // History is informational only - the form works without it.
  const historyQuery = useApiQuery<any[]>(opportunityId ? withParams('/api/opportunity-payments', { opportunityId }) : null);
  const history = useMemo(
    () => (Array.isArray(historyQuery.data) ? historyQuery.data : [])
      .filter((r) => r.accountantStatus !== 'rejected')
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()),
    [historyQuery.data],
  );

  const loading = Boolean(leadId) && leadQuery.isPending && !leadQuery.isError;

  const paymentMutation = useMutation({
    mutationFn: async ({ lead, values }: { lead: LeadInfo; values: typeof form }) => {
      let proofOfPaymentUrl: string | null = null;
      if (values.proofOfPayment instanceof File) {
        const safeName = values.proofOfPayment.name.replace(/[^a-zA-Z0-9._-]/g, '_');
        const blob = await uploadFileToBlob(values.proofOfPayment, `opportunity-payments/${opportunityId}/proof/${Date.now()}_${safeName}`);
        proofOfPaymentUrl = blob.url;
      }
      return apiSend<any>('/api/receipts', 'POST', {
        leadId: Number(leadId),
        opportunityId: Number(opportunityId),
        // Distinct from the wizard's initial 'P1' deposit tag — a balance
        // payment is always a new installment, not a re-edit of the first
        // receipt, so it must never collide with the P1 edit-lock check.
        paymentTag: `BAL${Date.now()}`,
        paymentData: {
          paymentStructure: values.paymentStructure,
          paymentMethod: values.paymentMethod,
          transactionId: values.transactionId,
          paymentDate: values.paymentDate,
          paidAmount: values.paidAmount,
          totalAmount: lead.payTotal,
          amount: values.paidAmount,
          dueDate: values.dueDate || undefined,
          remark: values.remark || undefined,
          proofOfPaymentUrl,
        },
        receiptData: {
          description: `Balance payment for ${lead.fname} ${lead.lname}`,
          receiptType: 'payment',
          taxAmount: 0,
          discountAmount: 0,
          notes: '',
        },
      });
    },
    onMutate: () => setError(''),
    onSuccess: (json, { lead, values }) => {
      setBalanceAfter(Number(json.data?.lead?.payBalance ?? Math.max(Number(lead.payBalance || 0) - values.paidAmount, 0)));
      setReceipt(json.data?.receipt || json.data || json);
      // Balances, receipts and payment lists all change.
      return invalidate('/api/leads', '/api/opportunity-payments', '/api/admin/balance-payments', '/api/receipts', '/api/admin/clients');
    },
  });
  const saving = paymentMutation.isPending;
  const error = validationError || (paymentMutation.error ? errorMessage(paymentMutation.error, 'Failed to record payment') : '')
    || (leadQuery.error ? errorMessage(leadQuery.error, 'Failed to load lead') : '');

  if (!leadId || !opportunityId) {
    return (
      <div className="p-6">
        <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <AlertCircle className="h-4 w-4" /> Missing leadId or opportunityId. Go back to Balance Payments and click Make Payment again.
        </div>
      </div>
    );
  }

  const remainingAfter = Math.max(Number(lead?.payBalance || 0) - (form.paidAmount || 0), 0);

  const handleSubmit = async () => {
    if (!lead) return;
    if (!form.paidAmount || form.paidAmount <= 0) {
      setError('Enter a valid amount to pay.');
      return;
    }
    if (form.paidAmount > Number(lead.payBalance || 0)) {
      setError(`Amount cannot exceed the outstanding balance (${currencyCode} ${Number(lead.payBalance || 0).toLocaleString()}).`);
      return;
    }
    if (!(form.proofOfPayment instanceof File)) {
      setError('Upload proof of payment before recording the payment.');
      return;
    }
    paymentMutation.mutate({ lead, values: form });
  };

  if (loading) {
    return (
      <PageSkeleton variant="form" label="Loading payment details" />
    );
  }

  if (receipt) {
    return (
      <div className="p-6 max-w-2xl mx-auto">
        <div className="rounded-lg border border-green-200 bg-green-50 p-6 text-center">
          <CheckCircle className="mx-auto mb-3 h-12 w-12 text-green-600" />
          <h2 className="text-xl font-bold text-green-900">Payment Recorded</h2>
          <p className="mt-1 text-sm text-green-700">
            Receipt <span className="font-semibold">{receipt.receiptNumber || receipt.paymentNumber}</span> has been created
            and submitted to Accounts for verification.
          </p>
          {balanceAfter !== null && (
            <p className={`mt-3 text-sm font-semibold ${balanceAfter > 0 ? 'text-amber-700' : 'text-green-800'}`}>
              {balanceAfter > 0
                ? `Remaining balance: ${currencyCode} ${balanceAfter.toLocaleString()} — you can collect it again from Balance Payments.`
                : 'Fully paid — no balance remaining.'}
            </p>
          )}
          <p className="mt-1 text-xs text-green-600">
            It will show as "Pending" in Payments (Lead Management) until an accountant verifies it in Payment Verification.
          </p>
          <div className="mt-5 flex justify-center gap-3">
            <button
              onClick={() => router.push('/admin/balance-payments')}
              className="rounded-lg border border-gray-300 px-4 py-2 text-sm text-gray-700 hover:bg-gray-50"
            >
              Back to Balance Payments
            </button>
            <button
              onClick={() => router.push('/admin/payments')}
              className="rounded-lg bg-green-600 px-4 py-2 text-sm font-medium text-white hover:bg-green-700"
            >
              View in Payments
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="p-6 max-w-3xl mx-auto">
      <button
        onClick={() => router.push('/admin/balance-payments')}
        className="mb-4 inline-flex items-center gap-1.5 text-sm text-gray-600 hover:text-gray-900"
      >
        <ArrowLeft className="h-4 w-4" /> Back to Balance Payments
      </button>

      <div className="mb-6 flex items-center gap-2">
        <DollarSign className="h-7 w-7 text-blue-600" />
        <h1 className="text-2xl font-bold text-gray-900">Add Payment</h1>
      </div>

      {lead && (
        <div className="mb-6 rounded-lg border border-blue-200 bg-blue-50 p-4">
          <div className="font-semibold text-blue-900">{lead.fname} {lead.lname}</div>
          <div className="text-sm text-blue-700">{lead.email} · {lead.phone}</div>
          <div className="mt-3 grid grid-cols-3 gap-3 text-sm">
            <div><span className="text-blue-600">Total</span><div className="font-semibold text-blue-900">{currencyCode} {Number(lead.payTotal || 0).toLocaleString()}</div></div>
            <div><span className="text-blue-600">Paid</span><div className="font-semibold text-green-700">{currencyCode} {Number(lead.paidYet || 0).toLocaleString()}</div></div>
            <div><span className="text-blue-600">Balance</span><div className="font-semibold text-red-600">{currencyCode} {Number(lead.payBalance || 0).toLocaleString()}</div></div>
          </div>
        </div>
      )}

      {history.length > 0 && (
        <div className="mb-6 overflow-x-auto rounded-lg border border-gray-200 bg-white">
          <div className="border-b border-gray-200 px-4 py-2 text-sm font-semibold text-gray-900">
            Payment history ({history.length} receipt{history.length === 1 ? '' : 's'} so far)
          </div>
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-left text-xs uppercase text-gray-500">
              <tr><th className="px-4 py-2">#</th><th className="px-4 py-2">Receipt</th><th className="px-4 py-2">Date</th><th className="px-4 py-2">Paid</th><th className="px-4 py-2">Status</th></tr>
            </thead>
            <tbody>
              {history.map((h, i) => (
                <tr key={h.id} className="border-t border-gray-100">
                  <td className="px-4 py-2">{i + 1}</td>
                  <td className="px-4 py-2">{h.receiptNumber || h.paymentNumber}</td>
                  <td className="px-4 py-2">{h.paymentDate ? new Date(h.paymentDate).toLocaleDateString('en-GB') : '—'}</td>
                  <td className="px-4 py-2 font-medium">{currencyCode} {Number(h.paidAmount || 0).toLocaleString()}</td>
                  <td className="px-4 py-2 capitalize">{h.accountantStatus === 'verified' ? 'Approved' : 'Pending approval'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {error && (
        <div className="mb-4 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <AlertCircle className="h-4 w-4" /> {error}
        </div>
      )}

      <div className="grid grid-cols-2 gap-6">
        <div className="bg-white border border-gray-200 rounded-lg p-6 space-y-4">
          <h4 className="font-semibold text-gray-900">Payment</h4>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Payment Type</label>
            <SearchableSelect
              value={form.paymentStructure}
              onChange={(e) => setForm({ ...form, paymentStructure: e.target.value as 'full' | 'installment' })}
              className="w-full p-3 border rounded-lg"
            >
              <option value="full">Full Payment</option>
              <option value="installment">Installment</option>
            </SearchableSelect>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Amount to Pay</label>
            <input
              type="number"
              value={form.paidAmount}
              onChange={(e) => setForm({ ...form, paidAmount: parseFloat(e.target.value) || 0 })}
              className="w-full p-3 border rounded-lg"
            />
          </div>
          <div className="rounded-lg bg-gray-50 px-3 py-2 text-sm">
            <span className="text-gray-600">Balance after this payment: </span>
            <span className={`font-semibold ${remainingAfter > 0 ? 'text-amber-700' : 'text-green-700'}`}>
              {currencyCode} {remainingAfter.toLocaleString()}
            </span>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Payment Method</label>
            <SearchableSelect
              value={form.paymentMethod}
              onChange={(e) => setForm({ ...form, paymentMethod: e.target.value })}
              className="w-full p-3 border rounded-lg"
            >
              <option value="cash">Cash</option>
              <option value="credit_card">Credit Card</option>
              <option value="bank_transfer">Bank Transfer</option>
              <option value="cheque">Cheque</option>
              <optgroup label="Bank">
                {BANK_PAYMENT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </optgroup>
              <optgroup label="Card / POS">
                {CARD_PAYMENT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </optgroup>
            </SearchableSelect>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Transaction ID</label>
            <input
              type="text"
              value={form.transactionId}
              onChange={(e) => setForm({ ...form, transactionId: e.target.value })}
              className="w-full p-3 border rounded-lg"
              placeholder="Enter transaction reference"
            />
          </div>
        </div>

        <div className="bg-white border border-gray-200 rounded-lg p-6 space-y-4">
          <h4 className="font-semibold text-gray-900">Details</h4>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Payment Date</label>
            <DateInput
             
              value={form.paymentDate}
              onChange={(e) => setForm({ ...form, paymentDate: e.target.value })}
              className="w-full p-3 border rounded-lg"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Balance Due Date</label>
            <DateInput
             
              value={form.dueDate}
              onChange={(e) => setForm({ ...form, dueDate: e.target.value })}
              className="w-full p-3 border rounded-lg"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              Proof of Payment <span className="text-red-500">*</span>
            </label>
            {form.proofOfPayment instanceof File ? (
              <div className="flex items-center gap-2 px-3 py-2 bg-green-50 border border-green-200 rounded-lg">
                <CheckCircle className="w-4 h-4 text-green-600 shrink-0" />
                <span className="text-sm text-green-800 truncate flex-1">{form.proofOfPayment.name}</span>
                <button type="button" onClick={() => setForm({ ...form, proofOfPayment: null })} className="text-red-500 hover:text-red-700 text-xs shrink-0">Remove</button>
              </div>
            ) : (
              <label className="flex items-center justify-center gap-2 px-4 py-3 border-2 border-dashed border-gray-300 rounded-lg cursor-pointer hover:border-blue-400 hover:bg-blue-50 transition-colors">
                <Upload className="w-4 h-4 text-gray-500" />
                <span className="text-sm text-gray-600">Choose file</span>
                <input
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png,.doc,.docx"
                  className="hidden"
                  onChange={(e) => setForm({ ...form, proofOfPayment: e.target.files?.[0] || null })}
                />
              </label>
            )}
          </div>
        </div>
      </div>

      <div className="mt-6 bg-white border border-gray-200 rounded-lg p-6">
        <label className="block text-sm font-medium text-gray-700 mb-2">Remark</label>
        <textarea
          value={form.remark}
          onChange={(e) => setForm({ ...form, remark: e.target.value })}
          rows={3}
          className="w-full p-3 border rounded-lg"
          placeholder="Notes about this payment or the remaining balance..."
        />
      </div>

      <div className="mt-6 flex justify-end">
        <button
          onClick={handleSubmit}
          disabled={saving || !(form.proofOfPayment instanceof File)}
          title={!(form.proofOfPayment instanceof File) ? 'Upload proof of payment before recording the payment.' : undefined}
          className="px-6 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-400 font-medium"
        >
          {saving ? 'Recording Payment…' : 'Record Payment & Send for Approval'}
        </button>
      </div>
    </div>
  );
}

export default function AddPaymentPage() {
  return (
    <Suspense fallback={<PageSkeleton variant="form" label="Loading payment details" />}>
      <AddPaymentContent />
    </Suspense>
  );
}
