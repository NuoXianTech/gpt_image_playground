import { useEffect, useRef, useState } from 'react'
import type { AccountSession, CreditAccount } from '../../types'
import { AdminApiError, adminErrorMessage, adminRequest } from '../../lib/adminApi'
import { t, useLanguage } from '../../lib/i18n'
import { useStore } from '../../store'
import Button from '../Button'
import CreditHistory from '../CreditHistory'
import { CreditsIcon, RefreshIcon } from '../icons'
import TabNavigation from '../TabNavigation'
import { SettingRow } from './settingFields'
import { useManagedGeneration } from '../../lib/managedGeneration'

export default function AccountCredits({ session, onSessionChange }: { session: AccountSession; onSessionChange: (session: AccountSession | null) => void }) {
  const language = useLanguage()
  const [account, setAccount] = useState<CreditAccount | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [revision, setRevision] = useState(0)
  const [tab, setTab] = useState<'checkin' | 'history'>('checkin')
  const showToast = useStore((s) => s.showToast)
  const generationRevision = useManagedGeneration((s) => s.revision)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    void adminRequest<CreditAccount>('account/credits', { signal: controller.signal })
      .then((value) => { if (!controller.signal.aborted) setAccount(value) })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        if (err instanceof AdminApiError && err.status === 401) onSessionChange(null)
        showToast(adminErrorMessage(err), 'error')
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [revision, generationRevision, onSessionChange, showToast])

  useEffect(() => {
    if (!account) return
    const timer = window.setTimeout(() => setRevision((value) => value + 1), Math.max(1000, account.nextCheckinAt - Date.now()))
    return () => window.clearTimeout(timer)
  }, [account])

  const checkin = async () => {
    if (!account || pending.current || loading || account.checkedIn || !account.dailyCredits) return
    pending.current = true
    setBusy(true)
    try {
      const value = await adminRequest<CreditAccount>('account/checkin', { body: {}, csrfToken: session.csrfToken ?? undefined })
      setAccount(value)
      showToast(t('credits.checkinSuccess', { amount: value.dailyCredits }), 'success')
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 401) onSessionChange(null)
      setRevision((value) => value + 1)
      showToast(adminErrorMessage(err), 'error')
    } finally { pending.current = false; setBusy(false) }
  }

  return <section aria-label={t('credits.title')} className="flex min-h-full flex-col gap-5">
    <div className="flex flex-wrap items-center gap-4 py-3 sm:py-5">
      <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-fill text-fg-secondary"><CreditsIcon aria-hidden="true" className="h-9 w-9" /></div>
      <div className="min-w-0 flex-1">
        <p className="text-sm text-fg-muted">{t('credits.balance')}</p>
        {account ? <p className="mt-1 break-words text-3xl font-semibold tabular-nums text-fg [overflow-wrap:anywhere]">{account.balance.toLocaleString(language)}</p> : <p className="mt-1 text-sm text-fg-muted" role={loading ? 'status' : undefined}>{loading ? t('admin.loading') : '—'}</p>}
      </div>
      <Button className="ml-auto shrink-0" disabled={loading || busy} onClick={() => setRevision((value) => value + 1)}><RefreshIcon aria-hidden="true" className="h-4 w-4" />{t('admin.refresh')}</Button>
    </div>
    <TabNavigation items={[
      { id: 'checkin', label: t('credits.checkin') },
      { id: 'history', label: t('credits.history') },
    ]} value={tab} label={t('credits.title')} onChange={setTab} />
    {tab === 'checkin' ? account && account.dailyCredits > 0 && <div className="space-y-5">
      <SettingRow label={t('credits.dailyCredits')} description={t('credits.checkinHint', { amount: account.dailyCredits })} control={<span className="shrink-0 text-lg font-semibold tabular-nums text-tone-green">+{account.dailyCredits.toLocaleString(language)}</span>} />
      <div className="flex justify-end border-t border-line pt-5">
        <Button variant="primary" disabled={loading || busy || account.checkedIn} onClick={() => void checkin()}>{t(busy ? 'account.submitting' : account.checkedIn ? 'credits.checkedIn' : 'credits.checkin')}</Button>
      </div>
    </div> : <CreditHistory refresh={revision + generationRevision} onSessionChange={onSessionChange} />}
  </section>
}
