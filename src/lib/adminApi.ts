import { t } from './i18n'

const ERROR_CODES = ['invalid_input', 'invalid_credentials', 'unauthorized', 'forbidden', 'too_many_attempts', 'invalid_origin', 'invalid_csrf', 'server_error', 'registration_disabled', 'email_taken', 'bootstrap_required', 'last_admin', 'cannot_modify_self', 'not_found', 'duplicate_model', 'model_list_failed', 'mail_not_configured', 'mail_delivery_failed', 'invalid_email_code', 'already_checked_in', 'checkin_disabled', 'insufficient_credits', 'credit_limit_exceeded', 'credit_request_conflict', 'generation_unavailable', 'generation_pending', 'generation_failed', 'generation_save_failed', 'generation_blocked', 'generation_result_expired', 'generation_unconfirmed', 'generation_concurrency_limit', 'generation_user_concurrency_limit', 'generation_result_unavailable'] as const

export class AdminApiError extends Error {
  constructor(public readonly code: string, public readonly status: number) {
    super(code)
  }
}

export function adminErrorMessage(err: unknown) {
  const code = err instanceof AdminApiError ? ERROR_CODES.find((value) => value === err.code) : undefined
  return code ? t(`admin.errors.${code}`) : t('admin.errors.connection')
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
