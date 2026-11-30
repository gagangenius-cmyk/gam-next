import { useQuery } from '@tanstack/react-query';
import { apiClient } from '@/lib/apiClient';

export interface LeadTypeOption { id: number; name: string; description: string | null; sort_order: number }

export const leadTypesQueryKey = ['lead-types'] as const;

export function useLeadTypes() {
  const { data } = useQuery({
    queryKey: leadTypesQueryKey,
    queryFn: () => apiClient<{ data: LeadTypeOption[] }>('/api/lead-types'),
  });

  return data?.data ?? [];
}
