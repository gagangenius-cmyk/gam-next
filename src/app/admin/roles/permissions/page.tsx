'use client';

import { useMemo, useState } from 'react';
import { useApiQuery, useInvalidateApi, apiSend, errorMessage } from '@/lib/apiQuery';
import { ListSkeleton, PanelLoader } from '@/components/ui/skeleton';
import { useAuth } from '@/contexts/AuthContext';
import { isCeo } from '@/lib/roleChecks';

type RoleOption = {
  id: number;
  name: string;
  type: string;
  hierarchy: number;
  status: number;
};

type PermissionRow = {
  id: number;
  permission_key: string;
  module: string;
  action: string;
  label: string;
  granted: boolean;
};

const EMPTY_PERMISSIONS: PermissionRow[] = [];

export default function RolePermissionsPage() {
  const { user } = useAuth();
  const canEdit = isCeo(user as any) || Boolean((user as any)?.permissions?.includes('all'));
  const [newKey, setNewKey] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [creating, setCreating] = useState(false);
  const [pickedRoleId, setSelectedRoleId] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const invalidate = useInvalidateApi();

  const rolesQuery = useApiQuery<{ data?: RoleOption[] }>('/api/admin/roles?limit=100&status=1');
  const roles = useMemo(
    () => [...(rolesQuery.data?.data ?? [])].sort((a, b) => a.hierarchy - b.hierarchy),
    [rolesQuery.data],
  );
  const loadingRoles = rolesQuery.isPending && !rolesQuery.isError;
  // The first role is selected until the user picks one.
  const selectedRoleId = pickedRoleId ?? roles[0]?.id ?? null;

  const permissionsUrl = selectedRoleId != null ? `/api/admin/roles/${selectedRoleId}/permissions` : null;
  const permissionsQuery = useApiQuery<{ permissions?: PermissionRow[] }>(permissionsUrl);
  const permissions = permissionsQuery.data?.permissions ?? EMPTY_PERMISSIONS;
  const loadingPermissions = permissionsQuery.isPending && !permissionsQuery.isError;
  const loadError = permissionsQuery.isError ? errorMessage(permissionsQuery.error, 'Failed to load permissions') : '';

  // Ticks are local edits, seeded from the server when a role's permissions
  // load and again after a save. Creating a permission only adds a row, so
  // unsaved ticks are kept (the seed key does not change).
  const [saveCount, setSaveCount] = useState(0);
  const seedKey = permissionsQuery.data ? `${selectedRoleId}:${saveCount}` : '';
  const [seed, setSeed] = useState<{ key: string; checked: Set<string> }>({ key: '', checked: new Set() });
  if (seedKey && seed.key !== seedKey) {
    setSeed({ key: seedKey, checked: new Set(permissions.filter((p) => p.granted).map((p) => p.permission_key)) });
  }
  const checked = seed.checked;
  const setChecked = (update: (prev: Set<string>) => Set<string>) =>
    setSeed((prev) => ({ ...prev, checked: update(prev.checked) }));

  const grouped = useMemo(() => {
    const map = new Map<string, PermissionRow[]>();
    for (const permission of permissions) {
      if (!map.has(permission.module)) map.set(permission.module, []);
      map.get(permission.module)!.push(permission);
    }
    return Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [permissions]);

  const togglePermission = (key: string) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleModule = (module: string, allChecked: boolean) => {
    setChecked((prev) => {
      const next = new Set(prev);
      const keys = permissions.filter((p) => p.module === module).map((p) => p.permission_key);
      if (allChecked) {
        keys.forEach((key) => next.delete(key));
      } else {
        keys.forEach((key) => next.add(key));
      }
      return next;
    });
  };

  const handleSave = async () => {
    if (selectedRoleId == null) return;
    try {
      setSaving(true);
      setMessage(null);
      const result = await apiSend<{ grantedCount?: number }>(`/api/admin/roles/${selectedRoleId}/permissions`, 'PUT', {
        permissionKeys: Array.from(checked),
      });
      setMessage({ type: 'success', text: `Saved ${result.grantedCount} permissions for this role.` });
      await invalidate('/api/admin/roles');
      setSaveCount((n) => n + 1);
    } catch (error) {
      setMessage({ type: 'error', text: errorMessage(error, 'Failed to save permissions') });
    } finally {
      setSaving(false);
    }
  };

  const handleCreatePermission = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setCreating(true);
      setMessage(null);
      const result = await apiSend<{ permission_key?: string }>('/api/admin/permissions', 'POST', {
        permission_key: newKey, label: newLabel, description: newDescription,
      });
      setMessage({ type: 'success', text: `Permission "${result.permission_key}" created. Tick it below and save to grant it to this role.` });
      setNewKey('');
      setNewLabel('');
      setNewDescription('');
      // Keep unsaved ticks: the refetch only adds the new row to the list.
      void invalidate('/api/admin/roles');
    } catch (error) {
      setMessage({ type: 'error', text: errorMessage(error, 'Failed to create permission') });
    } finally {
      setCreating(false);
    }
  };

  const selectedRole = roles.find((role) => role.id === selectedRoleId) || null;

  return (
    <div className="space-y-6">
      <div>
        <p className="text-sm font-medium text-slate-500">User Roles & Permissions</p>
        <h1 className="text-3xl font-bold text-slate-950">Role Access Matrix</h1>
        <p className="mt-2 max-w-3xl text-sm text-slate-600">
          Pick a role and check the permissions it should have. Changes apply immediately to
          every employee assigned that role/designation the next time they log in.
        </p>
      </div>

      {canEdit ? (
        <form onSubmit={handleCreatePermission} className="rounded-lg border border-slate-200 bg-white p-4">
          <p className="text-sm font-semibold text-slate-900">Create a new permission</p>
          <p className="mt-1 text-xs text-slate-500">
            Key format is module.action (e.g. visa.approve). A new key only protects something once a page or API
            checks for it; creating it here makes it assignable to roles.
          </p>
          <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-[1fr_1fr_1.4fr_auto]">
            <input
              required
              value={newKey}
              onChange={(e) => setNewKey(e.target.value)}
              placeholder="visa.approve"
              className="rounded-md border border-slate-300 px-3 py-2 font-mono text-sm"
            />
            <input
              required
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
              placeholder="Label, e.g. Approve visa files"
              className="rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              value={newDescription}
              onChange={(e) => setNewDescription(e.target.value)}
              placeholder="Description (optional)"
              className="rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
            <button
              type="submit"
              disabled={creating}
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-50"
            >
              {creating ? 'Creating…' : 'Create'}
            </button>
          </div>
        </form>
      ) : (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800">
          View only: only the CEO can create permissions or change what a role can access.
        </p>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[280px_1fr]">
        <div className="rounded-lg border border-slate-200 bg-white">
          <div className="border-b border-slate-200 px-4 py-3">
            <p className="text-xs font-semibold uppercase text-slate-500">Roles</p>
          </div>
          {loadingRoles ? (
            <ListSkeleton rows={8} label="Loading roles" />
          ) : (
            <ul className="max-h-[70vh] divide-y divide-slate-100 overflow-y-auto">
              {roles.map((role) => (
                <li key={role.id}>
                  <button
                    type="button"
                    onClick={() => { setSelectedRoleId(role.id); setMessage(null); }}
                    className={`block w-full px-4 py-3 text-left text-sm transition-colors ${
                      role.id === selectedRoleId ? 'bg-blue-50 font-semibold text-blue-700' : 'text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {role.name}
                    <span className="ml-2 font-mono text-xs text-slate-400">{role.type}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-lg border border-slate-200 bg-white">
          {!selectedRole ? (
            <div className="p-6 text-sm text-slate-500">Select a role to view its permissions.</div>
          ) : (
            <>
              <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
                <div>
                  <h2 className="text-lg font-semibold text-slate-950">{selectedRole.name}</h2>
                  <p className="text-xs text-slate-500">type: {selectedRole.type} &middot; hierarchy: {selectedRole.hierarchy}</p>
                </div>
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={!canEdit || saving || loadingPermissions}
                  className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  {saving ? 'Saving…' : 'Save Changes'}
                </button>
              </div>

              {message && (
                <div className={`mx-6 mt-4 rounded-md px-3 py-2 text-sm ${
                  message.type === 'success' ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
                }`}>
                  {message.text}
                </div>
              )}

              {loadingPermissions ? (
                <PanelLoader label="Loading permissions" />
              ) : loadError ? (
                <div className="mx-6 my-4 rounded-md bg-rose-50 px-3 py-2 text-sm text-rose-700">{loadError}</div>
              ) : (
                <div className="max-h-[65vh] space-y-6 overflow-y-auto px-6 py-4">
                  {grouped.map(([module, items]) => {
                    const allChecked = items.every((item) => checked.has(item.permission_key));
                    return (
                      <div key={module}>
                        <div className="mb-2 flex items-center justify-between">
                          <h3 className="text-sm font-semibold uppercase tracking-wide text-slate-600">{module}</h3>
                          <button
                            type="button"
                            onClick={() => toggleModule(module, allChecked)}
                            className="text-xs font-medium text-blue-600 hover:text-blue-800"
                          >
                            {allChecked ? 'Clear all' : 'Select all'}
                          </button>
                        </div>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                          {items.map((item) => (
                            <label key={item.permission_key} className="flex items-start gap-2 rounded-md border border-slate-200 px-3 py-2 text-sm hover:bg-slate-50">
                              <input
                                type="checkbox"
                                checked={checked.has(item.permission_key)}
                                onChange={() => togglePermission(item.permission_key)}
                                className="mt-0.5"
                              />
                              <span>
                                <span className="block text-slate-800">{item.label}</span>
                                <span className="block font-mono text-xs text-slate-400">{item.permission_key}</span>
                              </span>
                            </label>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
