export class ApiRequestError extends Error {
  constructor(message: string, public status: number, public payload: unknown = null) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

export async function apiClient<T>(input: RequestInfo | URL, init?: RequestInit): Promise<T> {
  const response = await fetch(input, {
    ...init,
    headers: { Accept: 'application/json', ...init?.headers },
  });
  const payload = await response.json().catch(() => null) as {
    error?: string;
    detail?: string;
    message?: string;
    errors?: unknown[];
  } | null;
  const validationErrors = Array.isArray(payload?.errors)
    ? payload.errors.filter((error): error is string => typeof error === 'string').join('\n')
    : '';
  if (!response.ok) {
    throw new ApiRequestError(
      payload?.error || payload?.detail || payload?.message || validationErrors || 'Request failed',
      response.status,
      payload,
    );
  }
  return payload as T;
}
