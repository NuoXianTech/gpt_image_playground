export class AdminApiError extends Error {
  constructor(public readonly code: string, public readonly status: number) {
    super(code)
  }
}

export async function adminRequest<T>(path: string, opts: { body?: unknown; csrfToken?: string; signal?: AbortSignal } = {}): Promise<T> {
  const res = await fetch(`/api/${path}`, {
    method: opts.body === undefined ? 'GET' : 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    signal: opts.signal,
    headers: opts.body === undefined ? {} : {
      'Content-Type': 'application/json',
      'X-Requested-With': 'playground',
      ...(opts.csrfToken ? { 'X-CSRF-Token': opts.csrfToken } : {}),
    },
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  })
  if (!res.ok) {
    const data = await res.json().catch(() => null) as { error?: unknown } | null
    throw new AdminApiError(typeof data?.error === 'string' ? data.error : 'server_error', res.status)
  }
  return res.json() as Promise<T>
}
