'use client';

import ReportLoadError from '@/components/reports/ReportLoadError';
import { useApiQuery, errorMessage } from '@/lib/apiQuery';
import { PageSkeleton } from '@/components/ui/skeleton';

export default function LeadConversionFunnelPage() {
  // Real SQL aggregate on the server, scoped and cached like every other report.
  const funnelQuery = useApiQuery<{ data?: { stages?: Array<{ label: string; count: number; rate: number }> } }>('/api/reports?type=funnel');
  const stages = funnelQuery.data?.data?.stages ?? [];
  const loading = funnelQuery.isPending;
  const error = funnelQuery.error ? errorMessage(funnelQuery.error, 'Request failed') : '';

  if (loading) return <PageSkeleton variant="dashboard" label="Loading conversion funnel" />;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-bold text-gray-900">Conversion Funnel</h1>
        <p className="mt-1 text-gray-600">Live progression from new leads to enrolled clients, by lead status.</p>
      </div>
      {error && <ReportLoadError message={error} />}
      <div className="space-y-4 rounded-lg bg-white p-6 shadow">
        {stages.map((stage) => (
          <div key={stage.label}>
            <div className="mb-2 flex items-center justify-between text-sm">
              <span className="font-medium text-gray-900">{stage.label}</span>
              <span className="text-gray-600">{stage.count} ({stage.rate.toFixed(1)}%)</span>
            </div>
            <div className="h-4 overflow-hidden rounded bg-gray-100">
              <div className="h-full bg-blue-600" style={{ width: `${Math.min(stage.rate, 100)}%` }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
