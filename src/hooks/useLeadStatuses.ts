import { useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiClient } from '@/lib/apiClient';

export interface LeadStatusOption {
  id: number;
  name: string;
  badge_class: string;
  kanban_accent_class: string;
  kanban_tint_class: string;
  uses_p_priority_scale: number;
  sort_order: number;
}

export const leadStatusesQueryKey = ['lead-statuses'] as const;

export function useLeadStatuses() {
  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: leadStatusesQueryKey,
    queryFn: () => apiClient<{ data: LeadStatusOption[] }>('/api/lead-statuses'),
  });
  const statuses = data?.data ?? [];
  const reload = useCallback(() => refetch(), [refetch]);

  const usesPriorityScale = useCallback(
    (statusName: string | null | undefined) =>
      !!statuses.find((s) => s.name === statusName)?.uses_p_priority_scale,
    [statuses],
  );

  const badgeClassFor = useCallback(
    (statusName: string | null | undefined) =>
      statuses.find((s) => s.name === statusName)?.badge_class || 'bg-gray-100 text-gray-800',
    [statuses],
  );

  return {
    statuses,
    loading: isLoading || isFetching,
    reload,
    usesPriorityScale,
    badgeClassFor,
  };
}
