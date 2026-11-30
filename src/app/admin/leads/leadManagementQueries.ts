'use client';

import { useQuery } from '@tanstack/react-query';
import { apiClient } from '@/lib/apiClient';

export const leadManagementQueryKeys = {
  operationSearch: (module: string, leadId: number) =>
    ['lead-management', 'operations-search', module, leadId] as const,
};

export function useOperationLeadSearch(module: string, leadId: number) {
  const params = new URLSearchParams({ module, leadId: String(leadId), limit: '1' });
  return useQuery({
    queryKey: leadManagementQueryKeys.operationSearch(module, leadId),
    enabled: Boolean(module && leadId),
    staleTime: 0,
    queryFn: ({ signal }) =>
      apiClient<{ data?: Record<string, any>[] }>(`/api/admin/operations/search?${params}`, {
        cache: 'no-store',
        signal,
      }),
  });
}
