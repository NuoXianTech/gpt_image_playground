import { useEffect, useState } from 'react'
import type { AccountSession, AdminPage, CreditEntry } from '../types'
import { AdminApiError, adminErrorMessage, adminRequest } from '../lib/adminApi'
import { t, useLanguage } from '../lib/i18n'
import { useStore } from '../store'
import Button from './Button'
import TruncatedText from './TruncatedText'

export default function CreditHistory({ admin = false, userId, refresh = 0, onSessionChange }: { admin?: boolean; userId?: string; refresh?: number; onSessionChange: (session: AccountSession | null) => void }) {
  const language = useLanguage()
  const [page, setPage] = useState(1)
  const [data, setData] = useState<AdminPage<CreditEntry> | null>(null)
  const [loading, setLoading] = useState(true)
  const [revision, setRevision] = useState(0)
  const showToast = useStore((s) => s.showToast)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    const path = `${admin ? 'admin' : 'account'}/credits/entries?page=${page}${admin && userId ? `&userId=${encodeURIComponent(userId)}` : ''}`
    void adminRequest<AdminPage<CreditEntry>>(path, { signal: controller.signal })
      .then(setData)
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        if (err instanceof AdminApiError && err.status === 401) onSessionChange(null)
        showToast(adminErrorMessage(err), 'error')
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [admin, userId, page, refresh, revision, onSessionChange, showToast])

  return <div className="space-y-4">
    {loading && <p role="status" className="py-8 text-center text-sm text-fg-muted">{t('admin.loading')}</p>}
    {!loading && !data && <Button onClick={() => setRevision((value) => value + 1)}>{t('admin.refresh')}</Button>}
    {data && <>
      <div className="overflow-x-auto rounded-2xl border border-line">
        <table className="w-full whitespace-nowrap text-left text-sm">
          <thead className="border-b border-line bg-fill text-fg-muted"><tr>
            {[...(admin ? [t('admin.email')] : []), t('credits.amount'), t('credits.balanceAfter'), t('credits.type'), t('credits.reason'), ...(admin ? [t('admin.operator')] : []), t('admin.createdAt')].map((label) => <th key={label} className="px-4 py-3 font-medium">{label}</th>)}
          </tr></thead>
          <tbody>{data.items.map((entry) => <tr key={entry.id} className="border-b border-line last:border-0">
            {admin && <td className="px-4 py-3">{entry.userEmail}</td>}
            <td className={`px-4 py-3 font-medium tabular-nums ${entry.amount > 0 ? 'text-tone-green' : 'text-fg-body'}`}>{entry.amount > 0 ? '+' : ''}{entry.amount.toLocaleString(language)}</td>
            <td className="px-4 py-3 tabular-nums">{entry.balanceAfter.toLocaleString(language)}</td>
            <td className="px-4 py-3">{t(entry.amount > 0 ? 'credits.types.income' : 'credits.types.expense')}</td>
            <td className="px-4 py-3 text-fg-muted"><TruncatedText className="relative block max-w-40 truncate" selectable showOnClick text={entry.kind === 'adjustment' ? entry.reason || '—' : t(`credits.reasons.${entry.kind}`, { detail: entry.reason })} /></td>
            {admin && <td className="px-4 py-3">{entry.actorEmail ?? '—'}</td>}
            <td className="px-4 py-3 text-fg-muted">{new Date(entry.createdAt).toLocaleString(language)}</td>
          </tr>)}</tbody>
        </table>
        {!data.items.length && <p className="p-8 text-center text-sm text-fg-muted">{t('admin.empty')}</p>}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-fg-muted">
        <span>{t('admin.pagination', { page, pages: Math.max(1, Math.ceil(data.total / data.pageSize)), total: data.total })}</span>
        <div className="flex gap-2">
          <Button disabled={loading || page <= 1} onClick={() => setPage((value) => value - 1)}>{t('admin.previous')}</Button>
          <Button disabled={loading || page * data.pageSize >= data.total} onClick={() => setPage((value) => value + 1)}>{t('admin.next')}</Button>
        </div>
      </div>
    </>}
  </div>
}
