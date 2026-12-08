'use client';

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/lib/apiClient';
import { apiQueryKey, apiSend, errorMessage, useApiQuery, useInvalidateApi } from '@/lib/apiQuery';
import { CheckCircle, AlertTriangle, XCircle, RefreshCw, Facebook, Loader2 } from 'lucide-react';
import { loadFacebookSdk } from '@/lib/facebookSdk';

interface TokenSummary {
  present: boolean;
  valid: boolean | null;
  type: string | null;
  expiresAt: string | null;
  dataAccessExpiresAt: string | null;
  missingScopes: string[];
  error: string | null;
}

interface MetaTokenHealth {
  checkedAt: string;
  ok: boolean;
  page: TokenSummary;
  user: TokenSummary;
  renewed: string[];
  problems: string[];
  warnings: string[];
  reconnectBy: string | null;
}

interface ConnectionResponse {
  health?: MetaTokenHealth;
  sdk?: { appId: string; graphApiVersion: string };
  error?: string;
}

// Everything lead ads + campaign sync need. Must match REQUIRED_PAGE_SCOPES
// (src/lib/meta/reliability.ts) plus the ads/business scopes for campaigns.
const LOGIN_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_metadata',
  'pages_manage_ads',
  'leads_retrieval',
  'ads_read',
  'ads_management',
  'business_management',
].join(',');

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-GB', { year: 'numeric', month: 'short', day: 'numeric' }) : 'Never');

function TokenRow({ label, t }: { label: string; t: TokenSummary }) {
  const icon = !t.present
    ? <XCircle className="h-4 w-4 shrink-0 text-gray-300" />
    : t.valid === null
      ? <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" />
      : t.valid && !t.missingScopes.length
        ? <CheckCircle className="h-4 w-4 shrink-0 text-green-500" />
        : <XCircle className="h-4 w-4 shrink-0 text-red-500" />;
  return (
    <div className="flex items-start gap-2 text-sm">
      {icon}
      <div className="min-w-0">
        <div className="font-medium text-gray-800">{label}</div>
        {!t.present ? (
          <div className="text-xs text-gray-500">Not stored</div>
        ) : (
          <div className="text-xs text-gray-500">
            {t.valid === null ? 'Could not be checked' : t.valid ? 'Valid' : `Invalid${t.error ? `: ${t.error}` : ''}`}
            {t.valid && <> · expires {fmt(t.expiresAt)} · data access until {fmt(t.dataAccessExpiresAt)}</>}
            {t.missingScopes.length > 0 && <div className="text-red-600">Missing: {t.missingScopes.join(', ')}</div>}
          </div>
        )}
      </div>
    </div>
  );
}

export default function MetaConnectionCard() {
  const queryClient = useQueryClient();
  const invalidate = useInvalidateApi();
  const connectionKey = apiQueryKey('/api/admin/meta-leads/connection');
  const connectionQuery = useApiQuery<ConnectionResponse>('/api/admin/meta-leads/connection');
  const data = connectionQuery.data ?? null;
  const [actionError, setError] = useState('');
  const [notice, setNotice] = useState('');
  const error = actionError || (connectionQuery.error ? errorMessage(connectionQuery.error) : '');

  // "Check now" asks the server to re-inspect (and renew) the tokens with Meta.
  const checkMutation = useMutation({
    mutationFn: () => apiClient<ConnectionResponse>('/api/admin/meta-leads/connection?refresh=1'),
    onMutate: () => { setError(''); setNotice(''); },
    onSuccess: (json) => {
      queryClient.setQueryData(connectionKey, json);
      const renewed = json.health?.renewed ?? [];
      setNotice(renewed.length ? `Renewed: ${renewed.join(', ')}.` : 'Checked with Meta.');
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const connectMutation = useMutation({
    mutationFn: async (sdk: NonNullable<ConnectionResponse['sdk']>) => {
      const fb = await loadFacebookSdk(sdk.appId, sdk.graphApiVersion);
      const accessToken = await new Promise<string>((resolve, reject) => {
        fb.login((response) => {
          const token = response.authResponse?.accessToken;
          if (token) resolve(token);
          else reject(new Error('Facebook login was cancelled.'));
        }, { scope: LOGIN_SCOPES, auth_type: 'rerequest', return_scopes: true });
      });
      const json = await apiSend<{ success?: boolean; error?: string; health?: MetaTokenHealth }>(
        '/api/admin/meta-leads/connection', 'POST', { accessToken },
      );
      if (!json.success) throw new Error(json.error || 'Connection failed');
      return json;
    },
    onMutate: () => { setError(''); setNotice(''); },
    onSuccess: (json) => {
      queryClient.setQueryData<ConnectionResponse>(connectionKey, (d) => ({ ...d, health: json.health }));
      // Token health feeds the settings form and the sync panel too.
      invalidate('/api/admin/meta-leads/settings', '/api/admin/meta-leads/sync');
      setNotice('Connected. Tokens are stored encrypted and will be renewed automatically.');
    },
    onError: (e) => setError(errorMessage(e)),
  });

  const busy: '' | 'check' | 'connect' = checkMutation.isPending ? 'check' : connectMutation.isPending ? 'connect' : '';
  const checkNow = () => checkMutation.mutate();

  const reconnect = () => {
    if (!data?.sdk?.appId) { setError('META_APP_ID is not configured on the server.'); return; }
    connectMutation.mutate(data.sdk);
  };

  const h = data?.health;

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-medium text-gray-900">Facebook Connection</h2>
          <p className="text-xs text-gray-500">
            Checked automatically every few hours; tokens are renewed before they expire. If Meta needs a new login,
            admins are alerted 14 days ahead.
          </p>
        </div>
        <div className="flex gap-2">
          <button onClick={checkNow} disabled={!!busy}
            className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-60">
            <RefreshCw className={`h-4 w-4 ${busy === 'check' ? 'animate-spin' : ''}`} /> Check now
          </button>
          <button onClick={reconnect} disabled={!!busy}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#1877F2] px-3 py-1.5 text-sm font-medium text-white hover:bg-[#166fe5] disabled:opacity-60">
            {busy === 'connect' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Facebook className="h-4 w-4" />}
            Reconnect with Facebook
          </button>
        </div>
      </div>

      {error && <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}
      {notice && <div className="rounded-lg bg-green-50 px-3 py-2 text-sm text-green-700">{notice}</div>}

      {!h ? (
        !error && <div className="text-sm text-gray-400">Checking…</div>
      ) : (
        <>
          <div className={`rounded-lg px-3 py-2 text-sm ${h.ok ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-800'}`}>
            {h.ok ? 'Connected - leads can be fetched from Meta.' : 'Needs attention - new leads are queued until this is fixed.'}
            {h.reconnectBy && <> Reconnect before <strong>{fmt(h.reconnectBy)}</strong>.</>}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <TokenRow label="Page access token (lead ads)" t={h.page} />
            <TokenRow label="Facebook login (enables auto-renewal)" t={h.user} />
          </div>
          {h.problems.length > 0 && (
            <ul className="list-disc space-y-1 pl-5 text-sm text-red-700">{h.problems.map((p) => <li key={p}>{p}</li>)}</ul>
          )}
          {h.warnings.length > 0 && (
            <ul className="list-disc space-y-1 pl-5 text-xs text-amber-700">{h.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
          )}
          <p className="text-xs text-gray-400">Last checked {new Date(h.checkedAt).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short', hour12: true })}</p>
        </>
      )}
    </div>
  );
}
