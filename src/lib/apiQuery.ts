'use client';

import { useCallback, useState } from 'react';
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
  type QueryKey,
  type UseQueryOptions,
} from '@tanstack/react-query';
import { apiClient, ApiRequestError } from '@/lib/apiClient';

/**
 * Shared React Query plumbing for the CRM's `/api/*` JSON endpoints.
 *
 * Every GET is cached under ['api', path, queryString], so after a write a
 * page invalidates by path prefix (`invalidate('/api/countries')`) and every
 * list, detail and dropdown built from that endpoint refetches, wherever on
 * screen it is.
 */

export function apiQueryKey(url: string): QueryKey {
  const [path, query = ''] = url.split('?');
  return ['api', path, query];
}

/** Builds `path?query` from a params object, skipping empty values. */
export function withParams(path: string, params: Record<string, string | number | boolean | null | undefined>): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    qs.set(k, String(v));
  }
  const s = qs.toString();
  return s ? `${path}?${s}` : path;
}

type ApiQueryOptions<T> = Omit<UseQueryOptions<T, ApiRequestError, T, QueryKey>, 'queryKey' | 'queryFn'> & {
  /** Keep showing the previous result while new params load (paging, filters). */
  keepPrevious?: boolean;
  /** Treat a 200 response with `success: false` as an error (legacy endpoints). */
  checkSuccess?: boolean;
  /** Extra request headers. */
  headers?: HeadersInit;
};

/** Throws when a legacy endpoint answers 200 with `{ success: false, error }`. */
export function ensureSuccess<T>(result: T, fallback = 'Request failed'): T {
  const r = result as { success?: unknown; error?: unknown } | null;
  if (r && typeof r === 'object' && r.success === false) {
    throw new ApiRequestError(typeof r.error === 'string' && r.error ? r.error : fallback, 200, result);
  }
  return result;
}

/** GET `url` (skipped while it is null/empty). */
export function useApiQuery<T>(url: string | null | undefined, options: ApiQueryOptions<T> = {}) {
  const { keepPrevious, checkSuccess, headers, enabled = true, ...rest } = options;
  return useQuery<T, ApiRequestError, T, QueryKey>({
    queryKey: apiQueryKey(url ?? ''),
    queryFn: async ({ signal }) => {
      const data = await apiClient<T>(url as string, { signal, headers });
      return checkSuccess ? ensureSuccess(data) : data;
    },
    ...(keepPrevious ? { placeholderData: keepPreviousData } : {}),
    ...rest,
    enabled: Boolean(url) && enabled,
  });
}

/** JSON (or FormData) request for mutations; throws ApiRequestError on a non-2xx. */
export function apiSend<T = unknown>(
  url: string,
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  body?: unknown,
  init?: RequestInit,
): Promise<T> {
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  return apiClient<T>(url, {
    ...init,
    method,
    headers: isForm || body === undefined ? init?.headers : { 'Content-Type': 'application/json', ...init?.headers },
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
  });
}

function matchesPrefix(key: QueryKey, prefixes: string[]): boolean {
  if (key[0] !== 'api' || typeof key[1] !== 'string') return false;
  const path = key[1];
  return prefixes.some((p) => path === p || path.startsWith(p.endsWith('/') ? p : `${p}/`));
}

/** Returns `invalidate(...pathPrefixes)`; refetches every cached GET under those paths. */
export function useInvalidateApi() {
  const queryClient = useQueryClient();
  return useCallback(
    (...prefixes: string[]) =>
      queryClient.invalidateQueries({ predicate: (q) => matchesPrefix(q.queryKey, prefixes) }),
    [queryClient],
  );
}

/** Message to show for a failed query/mutation. */
export function errorMessage(error: unknown, fallback = 'Something went wrong'): string {
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

/**
 * Page number that falls back to 1 whenever `resetKey` changes (a new search,
 * filter or page size), without a setState-in-effect round trip.
 */
export function usePageReset(resetKey: unknown, initialPage = 1) {
  const key = JSON.stringify(resetKey);
  const [state, setState] = useState({ key, page: initialPage });
  const page = state.key === key ? state.page : 1;
  const setPage = useCallback(
    (next: number | ((prev: number) => number)) =>
      setState((prev) => {
        const current = prev.key === key ? prev.page : 1;
        return { key, page: typeof next === 'function' ? next(current) : next };
      }),
    [key],
  );
  return [page, setPage] as const;
}
