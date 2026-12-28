import { useEffect, useRef, useState } from 'react'
import type { AccountSession, CreditAccount } from '../../types'
import { AdminApiError, adminErrorMessage, adminRequest } from '../../lib/adminApi'
import { t, useLanguage } from '../../lib/i18n'
import { useStore } from '../../store'
import AppModal from '../AppModal'
import Button from '../Button'
import CreditHistory from '../CreditHistory'
import { SETTING_CARD_CLASS } from './settingFields'

export default function AccountCredits({ session, onSessionChange }: { session: AccountSession; onSessionChange: (session: AccountSession | null) => void }) {
  const language = useLanguage()
  const [account, setAccount] = useState<CreditAccount | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [revision, setRevision] = useState(0)
  const [history, setHistory] = useState(false)
  const showToast = useStore((s) => s.showToast)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    void adminRequest<CreditAccount>('account/credits', { signal: controller.signal })
      .then(setAccount)
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        if (err instanceof AdminApiError && err.status === 401) onSessionChange(null)
        showToast(adminErrorMessage(err), 'error')
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [revision, onSessionChange, showToast])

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

  return <section aria-label={t('credits.title')} className={`${SETTING_CARD_CLASS} space-y-4`}>
    <div className="flex items-center justify-between gap-3">
      <p className="text-sm text-fg-secondary">{t('credits.balance')}</p>
      <Button disabled={loading || busy} onClick={() => setRevision((value) => value + 1)}>{t('admin.refresh')}</Button>
    </div>
    {loading && !account ? <p role="status" className="text-sm text-fg-muted">{t('admin.loading')}</p> : account && <>
      <p className="text-3xl font-semibold tabular-nums text-fg">{account.balance.toLocaleString(language)}</p>
      <p className="text-xs leading-relaxed text-fg-muted">{t(account.dailyCredits ? 'credits.checkinHint' : 'credits.checkinDisabled', { amount: account.dailyCredits })}</p>
      <div className="flex flex-wrap gap-3">
        <Button variant="primary" disabled={loading || busy || account.checkedIn || !account.dailyCredits} onClick={() => void checkin()}>{t(busy ? 'account.submitting' : account.checkedIn ? 'credits.checkedIn' : 'credits.checkin')}</Button>
        <Button onClick={() => setHistory(true)}>{t('credits.history')}</Button>
      </div>
    </>}
    {history && <AppModal title={t('credits.history')} onClose={() => setHistory(false)} className="max-w-4xl">
      <CreditHistory onSessionChange={onSessionChange} />
    </AppModal>}
  </section>
}
