'use client'

import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { apiQueryKey, apiSend, ensureSuccess, errorMessage, useApiQuery, withParams } from '@/lib/apiQuery'
import { ListSkeleton } from '@/components/ui/skeleton'
import Link from 'next/link'
import { useAuth } from '@/contexts/AuthContext'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { SearchableSelect } from '@/components/ui/searchable-select'
import { RecordCard, RecordList } from '@/components/shared/ResponsiveRecordList'
import { Phone, CheckSquare, Calendar, Plus, Loader2, Trash2, ListChecks, PlayCircle, MessageSquare, X } from 'lucide-react'

type AssignmentType = 'call' | 'task' | 'appointment'
type AssignmentStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled'

interface AssignmentRecord {
  id: number
  type: AssignmentType
  title: string
  notes: string | null
  outcome_remark: string | null
  due_at: string | null
  status: AssignmentStatus
  lead_id: number | null
  assignedToEmployee?: { id: number; name: string; email: string } | null
  assignedByEmployee?: { id: number; name: string; email: string } | null
  lead?: { id: number; fname: string; lname: string } | null
}

const STATUS_OPTIONS: Array<{ value: AssignmentStatus; label: string }> = [
  { value: 'pending', label: 'Pending' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'completed', label: 'Completed' },
  { value: 'cancelled', label: 'Cancelled' },
]

const TYPE_META: Record<AssignmentType, { label: string; icon: typeof Phone }> = {
  call: { label: 'Call', icon: Phone },
  task: { label: 'Task', icon: CheckSquare },
  appointment: { label: 'Appointment', icon: Calendar },
}

const statusBadge = (status: AssignmentStatus) => {
  switch (status) {
    case 'completed':
      return <Badge className="bg-green-100 text-green-800">Completed</Badge>
    case 'in_progress':
      return <Badge className="bg-blue-100 text-blue-800">In Progress</Badge>
    case 'cancelled':
      return <Badge className="bg-red-100 text-red-800">Cancelled</Badge>
    default:
      return <Badge className="bg-yellow-100 text-yellow-800">Pending</Badge>
  }
}

export default function OpsMyAssignmentsPage() {
  const { user, hasPermission } = useAuth()
  const canManage = hasPermission('operations.manage')
  const [scope, setScope] = useState<'mine' | 'assignedByMe' | 'all'>('mine')
  const [typeFilter, setTypeFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [remarkModal, setRemarkModal] = useState<AssignmentRecord | null>(null)
  const [remarkText, setRemarkText] = useState('')
  const [remarkStatus, setRemarkStatus] = useState<AssignmentStatus>('pending')

  const queryClient = useQueryClient()
  const listUrl = withParams('/api/admin/ops-assignments', { scope, limit: 200, type: typeFilter, status: statusFilter })
  const assignmentsQuery = useApiQuery<{ data?: AssignmentRecord[] }>(listUrl, { keepPrevious: true })
  const assignments = useMemo(() => assignmentsQuery.data?.data ?? [], [assignmentsQuery.data])
  const loading = assignmentsQuery.isPending && !assignmentsQuery.isError
  // Patch the visible list straight away; other scopes refetch when opened.
  const setAssignments = (update: (prev: AssignmentRecord[]) => AssignmentRecord[]) => {
    queryClient.setQueryData<{ data?: AssignmentRecord[] }>(apiQueryKey(listUrl), (prev) => (prev ? { ...prev, data: update(prev.data ?? []) } : prev))
    queryClient.invalidateQueries({ predicate: (q) => q.queryKey[1] === '/api/admin/ops-assignments' && q.queryKey[2] !== apiQueryKey(listUrl)[2] })
  }

  const statusMutation = useMutation({
    mutationFn: ({ id, status }: { id: number; status: AssignmentStatus }) =>
      apiSend(`/api/admin/ops-assignments/${id}`, 'PUT', { status }).then((r) => ensureSuccess(r, 'Failed to update')),
    onSuccess: (_r, { id, status }) => setAssignments((prev) => prev.map((a) => (a.id === id ? { ...a, status } : a))),
    onError: (error) => window.toast?.error(errorMessage(error, 'Failed to update assignment')),
  })

  const deleteMutation = useMutation({
    mutationFn: (id: number) =>
      apiSend(`/api/admin/ops-assignments/${id}`, 'DELETE').then((r) => ensureSuccess(r, 'Failed to delete')),
    onSuccess: (_r, id) => setAssignments((prev) => prev.filter((a) => a.id !== id)),
    onError: (error) => window.toast?.error(errorMessage(error, 'Failed to delete assignment')),
  })

  const busyId = statusMutation.isPending
    ? statusMutation.variables?.id ?? null
    : deleteMutation.isPending ? deleteMutation.variables ?? null : null

  const updateStatus = (id: number, status: AssignmentStatus) => statusMutation.mutate({ id, status })

  const handleDelete = (id: number) => {
    if (!confirm('Delete this assignment?')) return
    deleteMutation.mutate(id)
  }

  const openRemarkModal = (assignment: AssignmentRecord) => {
    setRemarkModal(assignment)
    setRemarkStatus(assignment.status)
    setRemarkText('')
  }

  const remarkMutation = useMutation({
    mutationFn: ({ id, status, remark }: { id: number; status: AssignmentStatus; remark: string }) =>
      apiSend<{ success?: boolean; error?: string; data?: Partial<AssignmentRecord> }>(`/api/admin/ops-assignments/${id}`, 'PUT', { status, remark })
        .then((r) => ensureSuccess(r, 'Failed to save remark')),
    onSuccess: (result, { id }) => {
      setAssignments((prev) => prev.map((a) => (a.id === id ? { ...a, ...result.data } : a)))
      setRemarkModal(null)
      window.toast?.success('Remark saved')
    },
    onError: (error) => window.toast?.error(errorMessage(error, 'Failed to save remark')),
  })
  const savingRemark = remarkMutation.isPending

  const submitRemark = () => {
    if (!remarkModal) return
    if (!remarkText.trim()) {
      window.toast?.error('Enter a remark before saving')
      return
    }
    remarkMutation.mutate({ id: remarkModal.id, status: remarkStatus, remark: remarkText.trim() })
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">My Assignments</h1>
          <p className="text-gray-600">Calls, tasks, and appointments assigned to and by you.</p>
        </div>
        <Link href="/admin/ops-assign">
          <Button>
            <Plus className="mr-2 h-4 w-4" />
            Assign New
          </Button>
        </Link>
      </div>

      <Card>
        <CardContent className="flex flex-wrap items-center gap-2 p-4">
          <div className="flex rounded-md bg-gray-100 p-1">
            {(
              [
                ['mine', 'Assigned to Me'],
                ['assignedByMe', 'Assigned by Me'],
                ...(canManage ? ([['all', 'All']] as const) : []),
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                onClick={() => setScope(value)}
                className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                  scope === value ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <SearchableSelect
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="h-9 rounded-md border border-gray-200 bg-gray-50 px-3 text-sm font-medium"
          >
            <option value="">Type: All</option>
            <option value="call">Call</option>
            <option value="task">Task</option>
            <option value="appointment">Appointment</option>
          </SearchableSelect>
          <SearchableSelect
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-9 rounded-md border border-gray-200 bg-gray-50 px-3 text-sm font-medium"
          >
            <option value="">Status: All</option>
            <option value="pending">Pending</option>
            <option value="in_progress">In Progress</option>
            <option value="completed">Completed</option>
            <option value="cancelled">Cancelled</option>
          </SearchableSelect>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-4">
          {loading ? (
            <ListSkeleton rows={6} label="Loading assignments" />
          ) : (
            <RecordList isEmpty={assignments.length === 0} emptyIcon={ListChecks} emptyTitle="No assignments found">
              {assignments.map((assignment) => {
                const meta = TYPE_META[assignment.type]
                const Icon = meta.icon
                const isMine = user?.id === assignment.assignedToEmployee?.id
                const canDelete = canManage || user?.id === assignment.assignedByEmployee?.id
                return (
                  <RecordCard
                    key={assignment.id}
                    avatar={<Icon className="h-4 w-4" />}
                    avatarColorClass="from-blue-600 to-cyan-400"
                    title={<span className="min-w-0 break-words text-base font-bold text-gray-950">{assignment.title}</span>}
                    titleBadges={
                      <>
                        <Badge className="bg-gray-100 text-gray-700">{meta.label}</Badge>
                        {statusBadge(assignment.status)}
                      </>
                    }
                    metaItems={[
                      ...(assignment.notes ? [{ icon: CheckSquare, text: assignment.notes, key: 'notes' }] : []),
                      ...(assignment.outcome_remark ? [{ icon: MessageSquare, text: assignment.outcome_remark, key: 'outcome' }] : []),
                    ]}
                    stats={[
                      { label: 'Assigned To', value: assignment.assignedToEmployee?.name || 'Unknown' },
                      { label: 'Assigned By', value: assignment.assignedByEmployee?.name || 'Unknown' },
                      { label: 'Due', value: assignment.due_at ? new Date(assignment.due_at).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short', hour12: true }) : 'No due date' },
                      ...(assignment.lead
                        ? [{ label: 'Lead', value: `${assignment.lead.fname} ${assignment.lead.lname}`.trim(), sub: `ID: ${assignment.lead.id}` }]
                        : []),
                    ]}
                    actions={[
                      ...(isMine && assignment.status === 'pending'
                        ? [{ key: 'start', icon: PlayCircle, label: 'Start', onClick: () => updateStatus(assignment.id, 'in_progress'), colorClass: 'bg-blue-50 text-blue-700 hover:bg-blue-100' }]
                        : []),
                      ...(isMine && assignment.status !== 'completed' && assignment.status !== 'cancelled'
                        ? [{ key: 'complete', icon: CheckSquare, label: 'Mark completed', onClick: () => updateStatus(assignment.id, 'completed'), colorClass: 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100' }]
                        : []),
                      ...(isMine
                        ? [{ key: 'remark', icon: MessageSquare, label: 'Add Remark', onClick: () => openRemarkModal(assignment), colorClass: 'bg-amber-50 text-amber-700 hover:bg-amber-100' }]
                        : []),
                      ...(canDelete
                        ? [{ key: 'delete', icon: Trash2, label: 'Delete', onClick: () => handleDelete(assignment.id), colorClass: 'bg-red-50 text-red-700 hover:bg-red-100' }]
                        : []),
                    ].map((action) => ({ ...action, disabled: busyId === assignment.id }))}
                  />
                )
              })}
            </RecordList>
          )}
        </CardContent>
      </Card>

      {remarkModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b px-5 py-4">
              <h2 className="text-lg font-bold text-gray-900">Add Remark</h2>
              <button onClick={() => setRemarkModal(null)} className="text-gray-400 hover:text-gray-600">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="space-y-4 px-5 py-4">
              <p className="text-sm text-gray-500">{remarkModal.title}</p>
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-700">Status</label>
                <select
                  value={remarkStatus}
                  onChange={(e) => setRemarkStatus(e.target.value as AssignmentStatus)}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                >
                  {STATUS_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-700">Remark *</label>
                <textarea
                  value={remarkText}
                  onChange={(e) => setRemarkText(e.target.value)}
                  rows={3}
                  placeholder="e.g. Not reachable, client didn't respond, callback requested for tomorrow…"
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                  autoFocus
                />
              </div>
              {remarkModal.outcome_remark && (
                <div>
                  <p className="mb-1 text-xs font-medium uppercase text-gray-500">Previous remarks</p>
                  <div className="max-h-32 overflow-y-auto whitespace-pre-wrap rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-600">
                    {remarkModal.outcome_remark}
                  </div>
                </div>
              )}
            </div>
            <div className="flex justify-end gap-3 border-t px-5 py-4">
              <button onClick={() => setRemarkModal(null)} className="rounded-lg border border-gray-300 px-4 py-2 text-sm text-gray-700 hover:bg-gray-50">
                Cancel
              </button>
              <button
                onClick={submitRemark}
                disabled={savingRemark}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {savingRemark && <Loader2 className="h-4 w-4 animate-spin" />}
                {savingRemark ? 'Saving…' : 'Save Remark'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
