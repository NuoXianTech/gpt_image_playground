import { useState } from 'react'
import type { FormEvent } from 'react'
import type { AccountSession, CreditUser } from '../../types'
import { AdminApiError, adminErrorMessage, adminRequest } from '../../lib/adminApi'
import { t, useLanguage } from '../../lib/i18n'
import { useStore } from '../../store'
import AppModal from '../AppModal'
import { BoundedNumberInput } from '../BoundedNumberInput'
import Button from '../Button'
import { SETTING_INPUT_CLASS } from '../settings/settingFields'

export default function CreditAdjustmentModal({ user, session, onClose, onSaved, onSessionChange }: { user: CreditUser; session: AccountSession; onClose: () => void; onSaved: () => void; onSessionChange: (session: AccountSession | null) => void }) {
  const language = useLanguage()
  const [amount, setAmount] = useState(0)
  const [reason, setReason] = useState('')
  const [requestId] = useState(() => crypto.randomUUID())
  const [busy, setBusy] = useState(false)
  const showToast = useStore((s) => s.showToast)

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    if (!amount || !reason.trim()) { showToast(t('credits.adjustmentRequired'), 'error'); return }
    setBusy(true)
    try {
      await adminRequest(`admin/credits/users/${encodeURIComponent(user.id)}/adjust`, { body: { amount, reason, requestId }, csrfToken: session.csrfToken ?? undefined })
      showToast(t('admin.saved'), 'success')
      onSaved()
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 401) onSessionChange(null)
      showToast(adminErrorMessage(err), 'error')
    } finally { setBusy(false) }
  }

  return <AppModal title={t('credits.adjust')} description={user.email} onClose={onClose} busy={busy} className="max-w-lg">
    <form noValidate onSubmit={save}>
      <fieldset disabled={busy} className="space-y-5">
        <p className="text-sm text-fg-secondary">{t('credits.currentBalance', { balance: user.balance.toLocaleString(language) })}</p>
        <div className="space-y-2">
          <p className="text-sm font-medium">{t('credits.amount')}</p>
          <BoundedNumberInput label={t('credits.amount')} value={amount} min={-1000000} max={1000000} onCommit={setAmount} className={SETTING_INPUT_CLASS} />
          <p className="text-xs leading-relaxed text-fg-muted">{t('credits.adjustmentHint')}</p>
        </div>
        <label className="block text-sm font-medium">{t('credits.reason')}
          <textarea maxLength={200} rows={3} value={reason} onChange={(event) => setReason(event.target.value)} placeholder={t('credits.reasonPlaceholder')} className={`${SETTING_INPUT_CLASS} mt-2 resize-y`} />
        </label>
        <div className="flex justify-end gap-3 border-t border-line pt-5">
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" variant="primary">{t(busy ? 'admin.saving' : 'admin.save')}</Button>
        </div>
      </fieldset>
    </form>
  </AppModal>
}
