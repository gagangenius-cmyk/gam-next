'use client';

import ReportLoadError from '@/components/reports/ReportLoadError';
import { useMemo, useState } from 'react';
import { useApiQuery, withParams, errorMessage } from '@/lib/apiQuery';
import { PageSkeleton } from '@/components/ui/skeleton';

import { useSortableData } from '@/components/ui/sortable-th';
import { RecordCard, RecordList, SortButtonRow } from '@/components/shared/ResponsiveRecordList';
import { Clock3 } from 'lucide-react';
import { DateInput } from '@/components/ui/date-input';

type LeadRow = { id: number; fname?: string; lname?: string; created?: string; regdate?: string; status?: string; assigned_to_name?: string };

export default function LeadAgingReportPage() {
  // Custom created-date window (blank = all leads). Aging itself is always measured to today.
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  // A custom range needs both ends; until then keep showing the current view.
  const [range, setRange] = useState<{ from: string; to: string }>({ from: '', to: '' });
  const rangeError = from && to && from > to ? 'The start date must be on or before the end date.' : '';
  const complete = (!from && !to) || (from && to && !rangeError);
  if (complete && (range.from !== from || range.to !== to)) setRange({ from, to });

  // Real SQL aggregate + ORDER BY on the server (the old client-side
  // computation over the first 500 leads silently missed older leads).
  const agingQuery = useApiQuery<{ data?: { buckets?: Record<string, number>; oldLeads?: Array<LeadRow & { age: number }> } }>(
    withParams('/api/reports', {
      type: 'aging',
      startDate: range.from && range.to ? `${range.from} 00:00:00` : undefined,
      endDate: range.from && range.to ? `${range.to} 23:59:59` : undefined,
    }),
    { keepPrevious: true },
  );
  const buckets = useMemo(() => agingQuery.data?.data?.buckets ?? {}, [agingQuery.data]);
  const oldLeads = useMemo(() => agingQuery.data?.data?.oldLeads ?? [], [agingQuery.data]);
  const loading = agingQuery.isFetching;
  const error = rangeError || (agingQuery.error ? errorMessage(agingQuery.error, 'Request failed') : '');
  const { sorted: sortedOldLeads, sortKey: oldLeadSortKey, sortDirection: oldLeadSortDirection, toggleSort: toggleOldLeadSort } = useSortableData(
    oldLeads,
    {
      lead: (lead) => `${lead.fname || ''} ${lead.lname || ''}`,
      status: (lead) => lead.status,
      assigned: (lead) => lead.assigned_to_name,
      age: (lead) => lead.age,
    },
  );

  if (agingQuery.isPending) return <PageSkeleton variant="dashboard" label="Loading lead aging" />;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-gray-900">Lead Aging</h1>
        <p className="mt-1 text-gray-600">Aging buckets and oldest open leads from live CRM data.</p>
      </div>
      <div className="flex flex-wrap items-end gap-3 rounded-lg bg-white p-4 shadow">
        <label className="text-sm text-gray-600">Leads created from
          <DateInput value={from} onChange={(e) => setFrom(e.target.value)} className="ml-2 rounded-md border border-gray-300 px-3 py-2 text-sm" />
        </label>
        <label className="text-sm text-gray-600">to
          <DateInput value={to} onChange={(e) => setTo(e.target.value)} className="ml-2 rounded-md border border-gray-300 px-3 py-2 text-sm" />
        </label>
        {(from || to) && <button type="button" onClick={() => { setFrom(''); setTo(''); }} className="rounded-md border border-gray-300 px-3 py-2 text-sm">Clear dates</button>}
        {loading && <span className="text-sm text-gray-500">Updating…</span>}
      </div>
      {error && <ReportLoadError message={error} />}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
        {['0-7 days', '8-30 days', '31-60 days', '60+ days'].map((bucket) => (
          <div key={bucket} className="rounded-lg bg-white p-5 shadow">
            <p className="text-sm text-gray-500">{bucket}</p>
            <p className="mt-2 text-2xl font-bold text-gray-900">{buckets[bucket] || 0}</p>
          </div>
        ))}
      </div>
      <div className="rounded-lg bg-white p-3 shadow">
        <SortButtonRow
          options={[
            ['lead', 'Lead'],
            ['status', 'Status'],
            ['assigned', 'Assigned'],
            ['age', 'Age'],
          ] as const}
          activeKey={oldLeadSortKey}
          direction={oldLeadSortDirection}
          onSort={toggleOldLeadSort}
        />
        <RecordList
          isEmpty={sortedOldLeads.length === 0}
          emptyIcon={Clock3}
          emptyTitle="No aging leads found"
        >
          {sortedOldLeads.map((lead) => (
            <RecordCard
              key={lead.id}
              avatar={<Clock3 className="h-4 w-4" />}
              avatarColorClass="from-blue-600 to-cyan-400"
              title={<span className="min-w-0 break-words text-base font-bold text-gray-950">{lead.fname} {lead.lname}</span>}
              titleBadges={<span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-semibold text-gray-600">{lead.status || 'N/A'}</span>}
              stats={[
                { label: 'Assigned', value: lead.assigned_to_name || 'Unassigned' },
                { label: 'Age', value: `${lead.age} days` },
              ]}
            />
          ))}
        </RecordList>
      </div>
    </div>
  );
}
