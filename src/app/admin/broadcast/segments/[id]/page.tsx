'use client';

import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  SegmentFilterGroupEditor,
  emptySegmentGroup,
  type SegmentGroup,
  type SegmentFieldOptionLists,
  type SegmentOption,
} from '@/components/broadcast/SegmentFilterBuilder';
import { apiClient } from '@/lib/apiClient';

interface SegmentDetail {
  id: number;
  name: string;
  description: string | null;
  isShared: boolean;
  filterAst: SegmentGroup;
  lastEstimatedCount: number | null;
  lastEstimatedAt: string | null;
}

export default function SegmentEditorPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const queryClient = useQueryClient();
  const isNew = params.id === 'new';

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [isShared, setIsShared] = useState(false);
  const [filterAst, setFilterAst] = useState<SegmentGroup>(emptySegmentGroup());
  const [estimatedCount, setEstimatedCount] = useState<number | null>(null);
  const [lastEstimatedAt, setLastEstimatedAt] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [estimating, setEstimating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Reuses the existing Leads filter-options endpoint (branches/regions/
  // statuses - the exact same lists the main Leads page's own filter bar
  // uses) plus the active-employees list, rather than building new option
  // endpoints for fields this segment builder shares with other screens.
  const optionsQuery = useQuery({
    queryKey: ['admin', 'broadcast', 'segment-filter-options'],
    queryFn: async () => {
      try {
        const [filterData, employees] = await Promise.all([
          apiClient<{ branches?: { value: string; label: string }[]; regions?: { value: string; label: string }[]; statuses?: { value: string; label: string }[] }>('/api/lead-filter-options'),
          apiClient<Array<{ id: number; name: string }>>('/api/employees/active'),
        ]);
        const toOptions = (rows: { value: string; label: string }[] | undefined): SegmentOption[] => rows ?? [];
        return {
          branch: toOptions(filterData.branches),
          region: toOptions(filterData.regions),
          status: toOptions(filterData.statuses),
          assignTo: Array.isArray(employees)
            ? employees.map((employee) => ({ value: String(employee.id), label: employee.name }))
            : [],
        } satisfies SegmentFieldOptionLists;
      } catch {
        return {} as SegmentFieldOptionLists;
      }
    },
    retry: false,
  });
  const options = optionsQuery.data ?? {};
  const segmentQuery = useQuery({
    queryKey: ['admin', 'broadcast', 'segments', params.id],
    queryFn: async () => {
      const data = await apiClient<{ success: boolean; error?: string; segment: SegmentDetail }>(
        `/api/broadcast/segments/${params.id}`,
      );
      if (!data.success) throw new Error(data.error || 'Failed to load segment');
      return data.segment;
    },
    enabled: !isNew,
    retry: false,
  });
  useEffect(() => {
    const segment = segmentQuery.data;
    if (!segment) return;
    setName(segment.name);
    setDescription(segment.description ?? '');
    setIsShared(segment.isShared);
    setFilterAst(segment.filterAst ?? emptySegmentGroup());
    setEstimatedCount(segment.lastEstimatedCount);
    setLastEstimatedAt(segment.lastEstimatedAt);
  }, [segmentQuery.data]);
  useEffect(() => {
    if (segmentQuery.error) setError(segmentQuery.error instanceof Error ? segmentQuery.error.message : 'Failed to load segment');
  }, [segmentQuery.error]);
  const loading = !isNew && segmentQuery.isPending;
  const estimateMutation = useMutation({
    mutationFn: async (currentFilter: SegmentGroup) => {
      const data = await apiClient<{ success: boolean; error?: string; estimatedCount: number }>(
        '/api/broadcast/segments/estimate',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filterAst: currentFilter }),
        },
      );
      if (!data.success) throw new Error(data.error || 'Failed to estimate segment');
      return data;
    },
  });
  const saveMutation = useMutation({
    mutationFn: async ({ isNew: isNewSegment, id, body }: {
      isNew: boolean;
      id: string;
      body: { name: string; description: string | null; isShared: boolean; filterAst: SegmentGroup };
    }) => {
      const data = await apiClient<{ success: boolean; error?: string; segment: SegmentDetail }>(
        isNewSegment ? '/api/broadcast/segments' : `/api/broadcast/segments/${id}`,
        {
          method: isNewSegment ? 'POST' : 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
      );
      if (!data.success) throw new Error(data.error || 'Failed to save segment');
      return data;
    },
    onSuccess: async (_data, variables) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['admin', 'broadcast', 'segments'] }),
        variables.isNew ? Promise.resolve() : queryClient.invalidateQueries({ queryKey: ['admin', 'broadcast', 'segments', variables.id] }),
      ]);
    },
  });

  async function estimate() {
    setEstimating(true);
    setError(null);
    try {
      const data = await estimateMutation.mutateAsync(filterAst);
      setEstimatedCount(data.estimatedCount);
      setLastEstimatedAt(new Date().toISOString());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to estimate segment');
    } finally {
      setEstimating(false);
    }
  }

  async function save() {
    if (!name.trim()) return setError('Name is required');
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const body = { name, description: description || null, isShared, filterAst };
      const data = await saveMutation.mutateAsync({ isNew, id: params.id, body });
      if (isNew) {
        router.push(`/admin/broadcast/segments/${data.segment.id}`);
        return;
      }
      setEstimatedCount(data.segment.lastEstimatedCount);
      setLastEstimatedAt(data.segment.lastEstimatedAt);
      setNotice('Segment saved');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save segment');
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <div className="p-4 text-sm text-[var(--cmg-muted)]">Loading…</div>;

  return (
    <div className="flex flex-col gap-4 p-3 lg:p-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-[var(--cmg-ink)]">{isNew ? 'New segment' : name}</h1>
          <p className="text-sm text-[var(--cmg-muted)]">A saved lead filter used to target broadcast campaigns.</p>
        </div>
        <Button type="button" variant="outline" onClick={() => router.push('/admin/broadcast/segments')}>
          Back to segments
        </Button>
      </div>

      {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-[var(--cmg-red)]">{error}</p>}
      {notice && <p className="rounded-md bg-green-50 px-3 py-2 text-sm text-green-800">{notice}</p>}

      <Card>
        <CardHeader><CardTitle className="text-base">Segment details</CardTitle></CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-col gap-4 sm:flex-row">
            <label className="flex flex-1 flex-col gap-1 text-sm font-medium">
              Name
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Warm Canada leads, Dubai" />
            </label>
            <label className="flex flex-1 flex-col gap-1 text-sm font-medium">
              Description (optional)
              <Input value={description} onChange={(e) => setDescription(e.target.value)} />
            </label>
          </div>
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" checked={isShared} onChange={(e) => setIsShared(e.target.checked)} />
            Shared with everyone in my branch (otherwise only I can use it)
          </label>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Filter</CardTitle></CardHeader>
        <CardContent className="flex flex-col gap-4">
          <SegmentFilterGroupEditor group={filterAst} options={options} onChange={setFilterAst} />

          <div className="flex flex-wrap items-center gap-3 border-t border-[var(--cmg-border)] pt-3">
            <Button type="button" variant="outline" disabled={estimating} onClick={estimate}>
              {estimating ? 'Estimating…' : 'Estimate recipients'}
            </Button>
            {estimatedCount !== null && (
              <span className="text-sm text-[var(--cmg-muted)]">
                <span className="font-semibold text-[var(--cmg-ink)]">{estimatedCount}</span> matching lead{estimatedCount === 1 ? '' : 's'}
                {lastEstimatedAt ? ` · as of ${new Date(lastEstimatedAt).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short', hour12: true })}` : ''}
              </span>
            )}
          </div>
        </CardContent>
      </Card>

      <div className="flex justify-end">
        <Button disabled={saving} onClick={save}>
          {saving ? 'Saving…' : isNew ? 'Create segment' : 'Save changes'}
        </Button>
      </div>
    </div>
  );
}
