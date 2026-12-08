'use client';

import { useState } from 'react';
import { useApiQuery, withParams, errorMessage, usePageReset, apiSend, useInvalidateApi } from '@/lib/apiQuery';
import { useDebounce } from '@/hooks/useDebounce';
import { TableRowsSkeleton } from '@/components/ui/skeleton';
import { RefreshCw, LogOut, Ban, ShieldOff } from 'lucide-react';
import { DateInput } from '@/components/ui/date-input';

interface LogRow {
  id: number;
  employee_id: number | null;
  employee_name: string | null;
  username: string | null;
  role_name: string | null;
  event: string;
  success: number;
  ip_address: string | null;
  device_type: string | null;
  browser: string | null;
  os: string | null;
  reason: string | null;
  created_at: string;
}

const EVENT_LABEL: Record<string, string> = {
  login: 'Signed in',
  logout: 'Signed out',
  login_failed: 'Failed sign-in',
  blocked_network: 'Blocked (not office network)',
  blocked_ip: 'Blocked IP',
  forced_logout: 'Logged out by admin',
};

interface SessionRow {
  employee_id: number;
  employee_name: string | null;
  role_name: string | null;
  ip_address: string | null;
  device_type: string | null;
  browser: string | null;
  os: string | null;
  signed_in_at: string;
}

interface BlockedIp {
  id: number;
  ip: string;
  reason: string | null;
  blocked_by_name: string | null;
  created_at: string;
  expires_at: string | null;
}

const DURATIONS: Array<{ value: string; label: string }> = [
  { value: '1', label: '1 hour' },
  { value: '24', label: '24 hours' },
  { value: '168', label: '7 days' },
  { value: '720', label: '30 days' },
  { value: '', label: 'Permanently' },
];

const PAGE_SIZE = 50;

// Admin report: who signed in to the CRM, from which device and network, and when.
export default function LoginActivityPage() {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [event, setEvent] = useState('');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebounce(search.trim(), 350);
  const [page, setPage] = usePageReset([from, to, event, debouncedSearch]);
  const activityQuery = useApiQuery<{ rows: LogRow[]; total: number }>(
    withParams('/api/admin/login-activity', { page, limit: PAGE_SIZE, from, to, event, search: debouncedSearch }),
    { keepPrevious: true },
  );
  const rows = activityQuery.data?.rows ?? [];
  const total = activityQuery.data?.total ?? 0;
  const loading = activityQuery.isFetching;
  const error = activityQuery.error ? errorMessage(activityQuery.error, 'Failed to load login activity') : '';
  const sessionsQuery = useApiQuery<{ rows: SessionRow[] }>('/api/admin/login-activity/sessions');
  const blockedQuery = useApiQuery<{ rows: BlockedIp[]; canManage: boolean; yourIp: string }>('/api/admin/blocked-ips');
  const sessions = sessionsQuery.data?.rows ?? [];
  const blocked = blockedQuery.data?.rows ?? [];
  const canBlock = !!blockedQuery.data?.canManage;
  const yourIp = blockedQuery.data?.yourIp || '';
  const invalidate = useInvalidateApi();
  const load = () => invalidate('/api/admin/login-activity', '/api/admin/blocked-ips');

  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [newIp, setNewIp] = useState('');
  const [newReason, setNewReason] = useState('');
  const [newHours, setNewHours] = useState('24');

  const run = async (action: () => Promise<{ message?: string } | unknown>, success: string) => {
    setBusy(true);
    setNotice(null);
    try {
      const result = (await action()) as { message?: string } | undefined;
      setNotice({ ok: true, text: result?.message || success });
      await load();
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err, 'Action failed') });
    } finally {
      setBusy(false);
    }
  };

  const forceLogout = (employeeId: number, name: string) => {
    const reason = window.prompt(`Sign ${name} out of all devices (web and mobile app)?\n\nReason (optional):`, '');
    if (reason === null) return;
    void run(() => apiSend('/api/admin/login-activity/force-logout', 'POST', { employeeId, reason }), `${name} has been signed out`);
  };

  const blockIp = (ip: string, hours: string, reasonText?: string) => {
    let reason = reasonText;
    if (reason === undefined) {
      const label = DURATIONS.find((d) => d.value === hours)?.label.toLowerCase() || '';
      const answer = window.prompt(`Block ${ip} ${label === 'permanently' ? 'permanently' : `for ${label}`}? Nobody can sign in or use the CRM from it.\n\nReason (optional):`, '');
      if (answer === null) return;
      reason = answer;
    }
    void run(() => apiSend('/api/admin/blocked-ips', 'POST', { ip, reason, hours: hours || null }), `${ip} blocked`);
  };

  const unblock = (row: BlockedIp) => {
    if (!window.confirm(`Unblock ${row.ip}?`)) return;
    void run(() => apiSend(`/api/admin/blocked-ips?id=${row.id}`, 'DELETE'), `${row.ip} unblocked`);
  };

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const field = 'rounded-md border border-slate-300 px-3 py-2 text-sm';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Login Activity</h1>
          <p className="text-sm text-slate-500">Who signed in to the CRM, from which device and network, and when.</p>
        </div>
        <button onClick={load} className="inline-flex items-center gap-2 rounded-md border border-slate-300 px-3 py-2 text-sm"><RefreshCw className="h-4 w-4" /> Refresh</button>
      </div>

      {notice && (
        <p className={`rounded-md border px-4 py-3 text-sm ${notice.ok ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-red-200 bg-red-50 text-red-700'}`}>{notice.text}</p>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <section className="rounded-lg border border-slate-200 bg-white">
          <header className="border-b border-slate-100 px-4 py-3">
            <h2 className="font-semibold text-slate-900">Signed in now</h2>
            <p className="text-xs text-slate-500">Signed in within the last 24 hours and not signed out since.</p>
          </header>
          <div className="max-h-80 overflow-y-auto">
            {sessionsQuery.isPending && <p className="px-4 py-6 text-sm text-slate-500">Loading…</p>}
            {sessionsQuery.error && <p className="px-4 py-6 text-sm text-red-600">{errorMessage(sessionsQuery.error, 'Failed to load sessions')}</p>}
            {!sessionsQuery.isPending && !sessionsQuery.error && sessions.length === 0 && <p className="px-4 py-6 text-sm text-slate-500">Nobody is signed in.</p>}
            <ul className="divide-y divide-slate-100">
              {sessions.map((s) => (
                <li key={s.employee_id} className="flex items-center justify-between gap-3 px-4 py-2 text-sm">
                  <div className="min-w-0">
                    <p className="font-medium text-slate-900">{s.employee_name || `Employee #${s.employee_id}`} <span className="font-normal text-slate-500">{s.role_name ? `· ${s.role_name}` : ''}</span></p>
                    <p className="truncate text-xs text-slate-500">
                      {new Date(s.signed_in_at).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short', hour12: true })} · {[s.device_type, s.browser, s.os].filter(Boolean).join(' / ')} · <span className="font-mono">{s.ip_address || '-'}</span>
                    </p>
                  </div>
                  <button disabled={busy} onClick={() => forceLogout(s.employee_id, s.employee_name || `Employee #${s.employee_id}`)} className="inline-flex shrink-0 items-center gap-1 rounded-md border border-red-200 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-40">
                    <LogOut className="h-3.5 w-3.5" /> Log out
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="rounded-lg border border-slate-200 bg-white">
          <header className="border-b border-slate-100 px-4 py-3">
            <h2 className="font-semibold text-slate-900">Blocked IP addresses</h2>
            <p className="text-xs text-slate-500">Blocked addresses cannot sign in or use the CRM.{yourIp ? <> Your IP: <span className="font-mono">{yourIp}</span></> : null}</p>
          </header>
          {canBlock && (
            <form
              className="flex flex-wrap gap-2 border-b border-slate-100 px-4 py-3"
              onSubmit={(e) => { e.preventDefault(); if (newIp.trim()) { blockIp(newIp.trim(), newHours, newReason); setNewIp(''); setNewReason(''); } }}
            >
              <input value={newIp} onChange={(e) => setNewIp(e.target.value)} placeholder="IP or range, e.g. 203.0.113.7" className={`${field} w-48 font-mono`} aria-label="IP address" />
              <input value={newReason} onChange={(e) => setNewReason(e.target.value)} placeholder="Reason" className={`${field} min-w-0 flex-1`} aria-label="Reason" />
              <select value={newHours} onChange={(e) => setNewHours(e.target.value)} className={field} aria-label="Duration">
                {DURATIONS.map((d) => <option key={d.label} value={d.value}>{d.label}</option>)}
              </select>
              <button type="submit" disabled={busy || !newIp.trim()} className="inline-flex items-center gap-1 rounded-md bg-red-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-40"><Ban className="h-4 w-4" /> Block</button>
            </form>
          )}
          <div className="max-h-64 overflow-y-auto">
            {!blockedQuery.isPending && blocked.length === 0 && <p className="px-4 py-6 text-sm text-slate-500">No IP addresses are blocked.</p>}
            <ul className="divide-y divide-slate-100">
              {blocked.map((b) => (
                <li key={b.id} className="flex items-center justify-between gap-3 px-4 py-2 text-sm">
                  <div className="min-w-0">
                    <p className="font-mono font-medium text-slate-900">{b.ip}</p>
                    <p className="truncate text-xs text-slate-500">
                      {b.reason || 'No reason given'} · by {b.blocked_by_name || 'unknown'} · {b.expires_at ? `until ${new Date(b.expires_at).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short', hour12: true })}` : 'permanent'}
                    </p>
                  </div>
                  {canBlock && (
                    <button disabled={busy} onClick={() => unblock(b)} className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40">
                      <ShieldOff className="h-3.5 w-3.5" /> Unblock
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </section>
      </div>

      <div className="flex flex-wrap gap-3">
        <DateInput value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} className={field} aria-label="From date" />
        <DateInput value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} className={field} aria-label="To date" />
        <select value={event} onChange={(e) => { setEvent(e.target.value); setPage(1); }} className={field} aria-label="Event">
          <option value="">All events</option>
          {Object.entries(EVENT_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <input type="search" placeholder="Search name, username or IP" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} className={`${field} min-w-[16rem]`} />
      </div>

      {error && <p className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}

      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="min-w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
            <tr>
              {['When', 'Employee', 'Role', 'Event', 'Device', 'Browser / OS', 'IP address', 'Note', 'Actions'].map((h) => <th key={h} className="px-4 py-3 font-medium">{h}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading && rows.length === 0 && <TableRowsSkeleton rows={8} columns={9} />}
            {!loading && rows.length === 0 && <tr><td colSpan={9} className="px-4 py-8 text-center text-slate-500">No login activity for these filters.</td></tr>}
            {!loading && rows.map((r) => (
              <tr key={r.id}>
                <td className="whitespace-nowrap px-4 py-2">{new Date(r.created_at).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short', hour12: true })}</td>
                <td className="px-4 py-2">{r.employee_name || r.username || 'Unknown'}</td>
                <td className="px-4 py-2">{r.role_name || '-'}</td>
                <td className="px-4 py-2">
                  <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${r.success ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}`}>{EVENT_LABEL[r.event] || r.event}</span>
                </td>
                <td className="px-4 py-2">{r.device_type || '-'}</td>
                <td className="px-4 py-2">{[r.browser, r.os].filter(Boolean).join(' / ') || '-'}</td>
                <td className="px-4 py-2 font-mono text-xs">{r.ip_address || '-'}</td>
                <td className="px-4 py-2 text-slate-500">{r.reason || ''}</td>
                <td className="whitespace-nowrap px-4 py-2">
                  <div className="flex gap-1">
                    {r.employee_id && (
                      <button disabled={busy} title="Sign this employee out of all devices" onClick={() => forceLogout(r.employee_id as number, r.employee_name || r.username || `Employee #${r.employee_id}`)} className="inline-flex items-center gap-1 rounded border border-red-200 px-2 py-0.5 text-xs text-red-700 hover:bg-red-50 disabled:opacity-40">
                        <LogOut className="h-3 w-3" /> Log out
                      </button>
                    )}
                    {canBlock && r.ip_address && r.ip_address !== yourIp && !blocked.some((b) => b.ip === r.ip_address) && (
                      <button disabled={busy} title="Block this IP address" onClick={() => blockIp(r.ip_address as string, '24')} className="inline-flex items-center gap-1 rounded border border-slate-300 px-2 py-0.5 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-40">
                        <Ban className="h-3 w-3" /> Block IP
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between text-sm text-slate-600">
        <span>{total} record{total === 1 ? '' : 's'}</span>
        <div className="flex items-center gap-2">
          <button disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="rounded-md border border-slate-300 px-3 py-1 disabled:opacity-40">Previous</button>
          <span>Page {page} of {pages}</span>
          <button disabled={page >= pages} onClick={() => setPage((p) => p + 1)} className="rounded-md border border-slate-300 px-3 py-1 disabled:opacity-40">Next</button>
        </div>
      </div>
    </div>
  );
}
