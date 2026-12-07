'use client';

import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ApiRequestError } from '@/lib/apiClient';
import { useApiQuery, useInvalidateApi, apiSend, ensureSuccess, errorMessage } from '@/lib/apiQuery';
import { PageSkeleton } from '@/components/ui/skeleton';
import dynamic from 'next/dynamic';
import { useParams, useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select-simple';
import type { WorkflowGraph, WorkflowGraphError } from '@/lib/workflowGraphValidator';

// React Flow reads window/DOM APIs at import time - client-only, matching
// the same dynamic-import-with-ssr-false pattern as EmailTemplateEditor.
const WorkflowCanvas = dynamic(
  () => import('@/components/broadcast/WorkflowCanvas').then((mod) => mod.WorkflowCanvas),
  { ssr: false, loading: () => <div className="flex h-[70vh] items-center justify-center text-sm text-[var(--cmg-muted)]">Loading canvas…</div> }
);

interface WorkflowDetail {
  id: number;
  workflowType: 'automation' | 'bot';
  name: string;
  status: string;
  currentDraftVersionId: number | null;
  currentPublishedVersionId: number | null;
}

interface WorkflowVersion {
  id: number;
  versionNumber: number;
  graphJson: WorkflowGraph;
  isPublished: boolean;
}

export default function WorkflowEditorPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const isNew = params.id === 'new';

  const [name, setName] = useState('');
  const [workflowType, setWorkflowType] = useState<'automation' | 'bot'>('automation');
  const [workflow, setWorkflow] = useState<WorkflowDetail | null>(null);
  const [versions, setVersions] = useState<WorkflowVersion[]>([]);
  const [actionError, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<WorkflowGraphError[]>([]);

  const workflowQuery = useApiQuery<{ success?: boolean; workflow: WorkflowDetail; versions: WorkflowVersion[] }>(
    isNew ? null : `/api/broadcast/workflows/${params.id}`,
    { checkSuccess: true },
  );
  const loading = !isNew && workflowQuery.isPending && !workflowQuery.isError;
  const error = actionError ?? (workflowQuery.error ? errorMessage(workflowQuery.error, 'Failed to load workflow') : null);
  // The editor works on a local copy, seeded from each fresh server copy.
  const [seededFrom, setSeededFrom] = useState<unknown>(null);
  if (workflowQuery.data && workflowQuery.data !== seededFrom) {
    setSeededFrom(workflowQuery.data);
    setWorkflow(workflowQuery.data.workflow);
    setVersions(workflowQuery.data.versions);
    setName(workflowQuery.data.workflow.name);
    setWorkflowType(workflowQuery.data.workflow.workflowType);
  }

  const draftVersion = versions.find((v) => v.id === workflow?.currentDraftVersionId) ?? versions[0] ?? null;

  // Failed saves/publishes return the graph's validation errors in the body.
  const showPayloadErrors = (err: unknown) => {
    const payload = err instanceof ApiRequestError ? (err.payload as { errors?: WorkflowGraphError[] } | null) : null;
    setValidationErrors(payload?.errors ?? []);
  };

  type VersionResult = { success?: boolean; version: WorkflowVersion & { versionNumber: number } };
  const validateMutation = useMutation({
    mutationFn: (graph: WorkflowGraph) =>
      apiSend<{ success?: boolean; valid: boolean; errors: WorkflowGraphError[] }>('/api/broadcast/workflows/validate', 'POST', { graph })
        .then((r) => ensureSuccess(r, 'Validation request failed')),
    onMutate: () => setError(null),
    onSuccess: (data) => {
      setValidationErrors(data.errors);
      setNotice(data.valid ? 'Graph is valid.' : `${data.errors.length} validation error(s) found.`);
    },
    onError: (err) => setError(errorMessage(err, 'Validation failed')),
  });

  const saveMutation = useMutation({
    mutationFn: async (graph: WorkflowGraph) => {
      if (isNew) {
        if (!name.trim()) throw new Error('Name is required');
        const data = await apiSend<{ success?: boolean; workflow: { id: number } }>('/api/broadcast/workflows', 'POST', { name, workflowType, graph })
          .then((r) => ensureSuccess(r, 'Failed to create workflow'));
        return { created: data.workflow.id } as const;
      }
      const data = await apiSend<VersionResult>(`/api/broadcast/workflows/${workflow!.id}/versions`, 'POST', { graph })
        .then((r) => ensureSuccess(r, 'Failed to save version'));
      return { version: data.version } as const;
    },
    onMutate: () => { setError(null); setNotice(null); },
    onSuccess: (result) => {
      if ('created' in result) {
        invalidate('/api/broadcast/workflows');
        router.push(`/admin/broadcast/workflows/${result.created}`);
        return;
      }
      setValidationErrors([]);
      setNotice(`Saved as version ${result.version.versionNumber}`);
      setVersions((prev) => [result.version, ...prev]);
      setWorkflow((prev) => (prev ? { ...prev, currentDraftVersionId: result.version.id } : prev));
      invalidate('/api/broadcast/workflows');
    },
    onError: (err) => {
      showPayloadErrors(err);
      setError(errorMessage(err, 'Failed to save'));
    },
  });

  const publishMutation = useMutation({
    mutationFn: ({ workflowId, versionId }: { workflowId: number; versionId: number }) =>
      apiSend<{ success?: boolean; workflow: WorkflowDetail; version: { versionNumber: number } }>(
        `/api/broadcast/workflows/${workflowId}/versions/${versionId}/publish`, 'POST',
      ).then((r) => ensureSuccess(r, 'Failed to publish')),
    onMutate: () => setError(null),
    onSuccess: (data) => {
      setWorkflow(data.workflow);
      setNotice(`Version ${data.version.versionNumber} published`);
      invalidate('/api/broadcast/workflows');
    },
    onError: (err) => {
      showPayloadErrors(err);
      setError(errorMessage(err, 'Failed to publish'));
    },
  });
  const invalidate = useInvalidateApi();
  const saving = saveMutation.isPending || publishMutation.isPending;

  const settle = () => undefined;
  async function handleValidate(graph: WorkflowGraph) {
    await validateMutation.mutateAsync(graph).then(settle, settle);
  }

  async function handleSave(graph: WorkflowGraph) {
    await saveMutation.mutateAsync(graph).then(settle, settle);
  }

  async function handlePublish(versionId: number) {
    if (!workflow) return;
    await publishMutation.mutateAsync({ workflowId: workflow.id, versionId }).then(settle, settle);
  }

  if (loading) return <PageSkeleton variant="detail" label="Loading workflow" />;

  return (
    <div className="flex flex-col gap-4 p-3 lg:p-4">
      <div>
        <h1 className="text-2xl font-semibold text-[var(--cmg-ink)]">{isNew ? 'New workflow' : name}</h1>
        <p className="text-sm text-[var(--cmg-muted)]">
          {isNew ? 'Design your automation or bot flow on the canvas below.' : `${workflowType} · ${workflow?.status}`}
        </p>
      </div>

      {error && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-[var(--cmg-red)]">{error}</p>}
      {notice && <p className="rounded-md bg-green-50 px-3 py-2 text-sm text-green-800">{notice}</p>}

      {isNew && (
        <div className="flex gap-4 rounded-lg border border-[var(--cmg-border)] bg-white p-4">
          <label className="flex flex-1 flex-col gap-1 text-sm font-medium">
            Name
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. New Lead Welcome Sequence" />
          </label>
          <label className="flex w-48 flex-col gap-1 text-sm font-medium">
            Type
            <Select value={workflowType} onValueChange={(v) => setWorkflowType(v as 'automation' | 'bot')}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="automation">Automation</SelectItem>
                <SelectItem value="bot">Bot</SelectItem>
              </SelectContent>
            </Select>
          </label>
        </div>
      )}

      <WorkflowCanvas
        initialGraph={draftVersion?.graphJson ?? null}
        onSave={handleSave}
        onValidate={handleValidate}
        saving={saving}
        validationErrors={validationErrors}
      />

      {!isNew && versions.length > 0 && (
        <div className="rounded-lg border border-[var(--cmg-border)] bg-white p-4">
          <h3 className="mb-2 text-sm font-semibold">Version history</h3>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[var(--cmg-border)] text-left text-[var(--cmg-muted)]">
                <th className="py-2 pr-4 font-medium">Version</th>
                <th className="py-2 pr-4 font-medium">Status</th>
                <th className="py-2 pr-4 font-medium" />
              </tr>
            </thead>
            <tbody>
              {versions.map((version) => (
                <tr key={version.id} className="border-b border-[var(--cmg-border)]/50 last:border-0">
                  <td className="py-2 pr-4">v{version.versionNumber}</td>
                  <td className="py-2 pr-4">{version.isPublished ? 'Published' : 'Draft'}</td>
                  <td className="py-2 pr-4">
                    {!version.isPublished && (
                      <Button size="sm" variant="outline" disabled={saving} onClick={() => handlePublish(version.id)}>Publish</Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
