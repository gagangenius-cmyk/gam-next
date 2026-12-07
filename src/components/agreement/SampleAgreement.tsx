'use client';

import { useRef, useState } from 'react';
import { apiClient } from '@/lib/apiClient';
import { errorMessage, useApiQuery, withParams } from '@/lib/apiQuery';
import { FileText, Loader2, Printer, AlertCircle, Globe2 } from 'lucide-react';
import { SearchableSelect } from '@/components/ui/searchable-select';
import { useAuth } from '@/contexts/AuthContext';
import { renderAgreementForBranch } from '@/lib/renderAgreementForBranch';

interface LookupItem {
  id: number;
  name: string;
  validity?: string | null;
}

interface FeeRow {
  upfront: number | string;
  prof_fee: number | string;
  firstMonth: number | string;
  secondMonth: number | string;
  thirdMonth: number | string;
  firstStage: number | string;
  secondStage: number | string;
  thirdStage: number | string;
  forthStage: number | string;
  fifthStage: number | string;
  currencyCode: string | null;
}

interface BranchInfo {
  name: string;
  address: string;
  nameAr: string;
  licenseNumber: string | null;
  abbrv: string | null;
}

// Wraps the real agreement HTML with a repeating "SAMPLE" overlay so this
// preview can never be mistaken for a signable document. `position: fixed`
// repeats per printed page here the same way the template's own
// `.print-footer` already does (see bilingualAgreementTemplate.ts), so the
// watermark survives "Print / Save PDF" across every page, not just the first.
function withSampleWatermark(html: string): string {
  const style = `<style>
    .sample-watermark {
      position: fixed;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%) rotate(-35deg);
      font-size: 130px;
      font-weight: 800;
      letter-spacing: 10px;
      color: rgba(220, 38, 38, .16);
      text-transform: uppercase;
      pointer-events: none;
      user-select: none;
      z-index: 9999;
      white-space: nowrap;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
  </style>`;
  return html
    .replace('</head>', `${style}</head>`)
    .replace('<body>', '<body>\n  <div class="sample-watermark">SAMPLE</div>');
}

const EMPTY_ITEMS: LookupItem[] = [];

export default function SampleAgreement() {
  const { token, isLoading: authLoading } = useAuth();

  const [countryId, setCountryId] = useState('');
  const [programId, setProgramId] = useState('');
  const [generatedCurrencyCode, setBranchCurrencyCode] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [actionError, setError] = useState('');
  const [html, setHtml] = useState('');

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const authHeaders = token ? { Authorization: `Bearer ${token}` } : undefined;

  const optionsQuery = useApiQuery<{ countries?: LookupItem[]; programs?: LookupItem[]; branchCurrencyCode?: string | null }>(
    '/api/sample-agreement',
    { enabled: !authLoading, headers: authHeaders },
  );
  const countries = optionsQuery.data?.countries ?? EMPTY_ITEMS;
  // Unfiltered program catalogue, shown as-is only while "Any country" is
  // selected. Once a country is picked the dropdown shows that country's
  // scoped list instead, so it never offers programs from another country.
  const allPrograms = optionsQuery.data?.programs ?? EMPTY_ITEMS;
  const loadingOptions = authLoading || (optionsQuery.isPending && !optionsQuery.isError);
  const branchCurrencyCode = generatedCurrencyCode ?? optionsQuery.data?.branchCurrencyCode ?? null;

  // Re-scope the Program dropdown to the selected country, the same way the
  // opportunity wizard does via /api/country-programs.
  const countryProgramsQuery = useApiQuery<LookupItem[]>(
    countryId ? withParams('/api/country-programs', { countryId }) : null,
    { enabled: !authLoading, headers: authHeaders },
  );
  const programs = countryId ? (Array.isArray(countryProgramsQuery.data) ? countryProgramsQuery.data : EMPTY_ITEMS) : allPrograms;
  const loadingPrograms = Boolean(countryId) && countryProgramsQuery.isFetching;
  const error = actionError || (optionsQuery.error ? errorMessage(optionsQuery.error, 'Failed to load countries/programs') : '');

  const handleGenerate = async () => {
    if (!programId) { setError('Please select a program'); return; }

    setGenerating(true);
    setError('');
    setHtml('');
    try {
      const params = new URLSearchParams({ programId });
      if (countryId) params.set('countryId', countryId);

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const json = await apiClient<any>(`/api/sample-agreement?${params}`, { headers: authHeaders });

      const fee: FeeRow | null = json.fee;
      const branch: BranchInfo | null = json.branch;
      if (json.branchCurrencyCode) setBranchCurrencyCode(json.branchCurrencyCode);

      const upfrontTotal = Number(fee?.upfront || 0);
      const monthlyTotal = Number(fee?.firstMonth || 0) + Number(fee?.secondMonth || 0) + Number(fee?.thirdMonth || 0);
      const stageTotal = Number(fee?.firstStage || 0) + Number(fee?.secondStage || 0) + Number(fee?.thirdStage || 0)
        + Number(fee?.forthStage || 0) + Number(fee?.fifthStage || 0);
      const profFee = Number(fee?.prof_fee || 0);

      const totalAmount = profFee || Math.max(upfrontTotal, monthlyTotal, stageTotal);
      const initialPayment = upfrontTotal || Number(fee?.firstMonth || 0) || Number(fee?.firstStage || 0);
      const secondPayment = Number(fee?.secondMonth || 0) || Number(fee?.secondStage || 0);

      const money = (amount: number) => (amount > 0 ? amount.toLocaleString() : '');

      const countryName = countries.find(c => String(c.id) === countryId)?.name || '';
      const program = programs.find(p => String(p.id) === programId);
      const programName = program?.name || '';

      const rendered = renderAgreementForBranch(branch?.abbrv, {
        agreementNumber: `SAMPLE-${programId}${countryId ? `-${countryId}` : ''}`,
        agreementDate: new Date().toLocaleDateString('en-GB'),
        clientName: '',
        clientEmail: '',
        clientPhone: '',
        clientAddress: '',
        nationality: '',
        passportNumber: '',
        idNumber: '',
        serviceProgram: programName,
        programCode: programId,
        programTermSchedule: program?.validity || '',
        destinationCountry: countryName,
        totalAmount: money(totalAmount),
        initialPayment: money(initialPayment),
        secondPayment: money(secondPayment),
      });

      setHtml(withSampleWatermark(rendered));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate sample agreement');
    } finally {
      setGenerating(false);
    }
  };

  const handlePrint = () => {
    iframeRef.current?.contentWindow?.print();
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
          <FileText className="w-6 h-6 text-neutral-700" /> Sample Agreement
        </h1>
        <p className="text-sm text-gray-600 mt-1">
          Pick a country and program to preview a watermarked, non-binding copy of the client service agreement — including its clauses and fee schedule.
        </p>
      </div>

      <div className="bg-white border border-neutral-300 p-4 flex flex-wrap items-end gap-3">
        <div className="min-w-56">
          <label className="block text-xs font-medium text-gray-600 mb-1">Country</label>
          <SearchableSelect
            value={countryId}
            onChange={(e) => { setCountryId(e.target.value); setProgramId(''); }}
            disabled={loadingOptions}
            className="w-full text-sm border border-neutral-300 rounded px-3 py-2 focus:outline-none focus:ring-2 focus:ring-neutral-500"
          >
            <option value="">Any country</option>
            {countries.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </SearchableSelect>
        </div>

        <div className="min-w-56">
          <label className="block text-xs font-medium text-gray-600 mb-1">Program *</label>
          <SearchableSelect
            value={programId}
            onChange={(e) => setProgramId(e.target.value)}
            disabled={loadingOptions || loadingPrograms}
            className="w-full text-sm border border-neutral-300 rounded px-3 py-2 focus:outline-none focus:ring-2 focus:ring-neutral-500"
          >
            <option value="">{loadingPrograms ? 'Loading programs…' : 'Select a program'}</option>
            {programs.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </SearchableSelect>
        </div>

        <button
          onClick={handleGenerate}
          disabled={generating || loadingOptions || !programId}
          className="inline-flex items-center gap-2 px-4 py-2 bg-neutral-900 text-white rounded text-sm font-medium hover:bg-neutral-700 disabled:opacity-50"
        >
          {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Globe2 className="w-4 h-4" />}
          Generate Sample Agreement
        </button>

        {html && (
          <button
            onClick={handlePrint}
            className="inline-flex items-center gap-2 px-4 py-2 border border-neutral-300 rounded text-sm font-medium text-neutral-700 hover:bg-neutral-50"
          >
            <Printer className="w-4 h-4" /> Print / Save PDF
          </button>
        )}
      </div>

      {error && (
        <div className="flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <AlertCircle className="w-5 h-5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {html && (
        <iframe
          ref={iframeRef}
          title="Sample Agreement"
          // No allow-scripts: the document holds lead/client data, so any script that slipped past template escaping
          // must not run with app privileges. allow-same-origin + allow-modals keep contentWindow.print() working.
          sandbox="allow-same-origin allow-modals"
          srcDoc={html}
          className="w-full bg-white shadow border-0 mx-auto block"
          style={{ height: 'calc(100vh - 260px)', maxWidth: 900 }}
        />
      )}
    </div>
  );
}
