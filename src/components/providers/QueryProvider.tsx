'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiRequestError } from '@/lib/apiClient';

const REFERENCE_STALE_MS = 10 * 60_000;
const REFERENCE_DATA_PATHS = [
  '/api/lead-filter-options',
  '/api/lead-statuses',
  '/api/lead-sources',
  '/api/lead-types',
  '/api/countries',
  '/api/country-programs',
  '/api/program-types',
  '/api/services',
  '/api/branches',
  '/api/branch-currency',
  '/api/currencies',
  '/api/admin/roles',
  '/api/admin/regions',
  '/api/admin/departments',
  '/api/admin/branches',
  '/api/admin/countries',
  '/api/admin/lead-statuses',
];

export function QueryProvider({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(() => new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        retry: (failureCount, error) => {
          if (error instanceof ApiRequestError && error.status >= 400 && error.status < 500) return false;
          return failureCount < 2;
        },
        refetchOnWindowFocus: false,
      },
      mutations: { retry: 0 },
    },
  }));
  useState(() => {
    // Dropdown/reference lists change only when an admin edits them, and those
    // edit pages invalidate the endpoint (apiQuery's `invalidate(path)`), so
    // they can stay fresh for 10 minutes instead of refetching on every screen.
    // Query keys are ['api', path, query], so each prefix covers all params.
    for (const path of REFERENCE_DATA_PATHS) {
      queryClient.setQueryDefaults(['api', path], { staleTime: REFERENCE_STALE_MS, gcTime: REFERENCE_STALE_MS * 2 });
    }
    return null;
  });

  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
