import { useEffect, useState } from 'react'
import type { AccountSession } from '../../types'
import { adminErrorMessage, adminRequest } from '../../lib/adminApi'
import { t, useLanguage } from '../../lib/i18n'
import { useStore } from '../../store'
import Button from '../Button'

type UnconfirmedRequest = { id: string; userId: string; email: string; jobId: string | null; channel: string; model: string; charged: number; createdAt: number }

export default function GenerationReconciliation({ userId, session, onResolved }: { userId?: string; session: AccountSession; onResolved: () => void }) {
  const language = useLanguage()
  const [items, setItems] = useState<UnconfirmedRequest[] | null>(null)
  const [busy, setBusy] = useState(false)
  const showToast = useStore((s) => s.showToast)
  useEffect(() => {
    const controller = new AbortController()
    void adminRequest<UnconfirmedRequest[]>(`admin/generation/requests?userId=${encodeURIComponent(userId ?? '')}`, { signal: controller.signal }).then(setItems).catch((err: unknown) => {
      if (!controller.signal.aborted) showToast(adminErrorMessage(err), 'error')
    })
    return () => controller.abort()
  }, [userId, showToast])
  const resolve = async (id: string, action: 'refund' | 'charge') => {
    if (busy) return
    setBusy(true)
    try {
      await adminRequest(`admin/generation/requests/${encodeURIComponent(id)}/resolve`, { body: { action }, csrfToken: session.csrfToken ?? undefined })
      setItems((value) => value?.filter((item) => item.id !== id) ?? null)
      onResolved()
    } catch (err) { showToast(adminErrorMessage(err), 'error') }
    finally { setBusy(false) }
  }
  return <div className="space-y-4">
    <p className="text-sm text-fg-muted">{t('serverGeneration.reconciliationHint')}</p>
    {!items && <p role="status" className="text-sm text-fg-muted">{t('admin.loading')}</p>}
    {items?.length === 0 && <p className="py-8 text-center text-sm text-fg-muted">{t('admin.empty')}</p>}
    {items?.map((item) => <div key={item.id} className="space-y-2 rounded-2xl border border-line p-4">
      <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-medium">{item.channel} / {item.model}</span><span className="text-sm tabular-nums">{item.charged} {t('credits.title')}</span></div>
      <p className="break-all text-xs text-fg-muted">{item.email} · {item.jobId ?? item.id}</p>
      {item.jobId && <p className="break-all text-xs text-fg-muted">{item.id}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2"><span className="text-xs text-fg-muted">{new Date(item.createdAt).toLocaleString(language)}</span><div className="flex gap-2">
        <Button disabled={busy} onClick={() => void resolve(item.id, 'charge')}>{t('serverGeneration.confirmCharge')}</Button>
        <Button disabled={busy} onClick={() => void resolve(item.id, 'refund')}>{t('serverGeneration.refund')}</Button>
      </div></div>
    </div>)}
  </div>
}
