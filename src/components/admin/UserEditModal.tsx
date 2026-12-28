import { useState } from 'react'
import type { FormEvent } from 'react'
import type { AccountSession, AccountUser, AdminUser } from '../../types'
import { AdminApiError, adminErrorMessage, adminRequest } from '../../lib/adminApi'
import { t, useLanguage } from '../../lib/i18n'
import { useStore } from '../../store'
import AppModal from '../AppModal'
import Button from '../Button'
import { BoundedNumberInput } from '../BoundedNumberInput'
import { SettingRow, SETTING_INPUT_CLASS, SETTING_NUMBER_SM_CLASS } from '../settings/settingFields'

export default function UserEditModal({ user, session, onClose, onSaved, onSessionChange }: { user: AdminUser; session: AccountSession; onClose: () => void; onSaved: (user: AdminUser) => void; onSessionChange: (session: AccountSession | null) => void }) {
  useLanguage()
  const [draft, setDraft] = useState(user)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const showToast = useStore((s) => s.showToast)
  const own = user.id === session.user?.id

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    try {
      const updated = await adminRequest<AdminUser>(`admin/users/${encodeURIComponent(user.id)}`, {
        body: { name: draft.name, role: draft.role, status: draft.status, generationConcurrency: draft.generationConcurrency, ...(password ? { password } : {}) },
        csrfToken: session.csrfToken ?? undefined,
      })
      onSaved(updated)
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 401) onSessionChange(null)
      showToast(adminErrorMessage(err), 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <AppModal title={t('admin.user.editTitle')} description={user.email} onClose={onClose} busy={busy} className="max-w-lg">
      <form onSubmit={save}>
        <fieldset disabled={busy} className="space-y-5">
          <label className="block text-sm text-fg-secondary">{t('admin.name')}
            <input autoFocus required maxLength={80} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} className={`${SETTING_INPUT_CLASS} mt-2`} />
          </label>
          <div className="grid grid-cols-2 gap-4">
            <label className="block text-sm text-fg-secondary">{t('admin.role')}
              <select disabled={own} value={draft.role} onChange={(event) => setDraft({ ...draft, role: event.target.value as AccountUser['role'] })} className={`${SETTING_INPUT_CLASS} mt-2 disabled:opacity-50`}>
                {(['user', 'admin'] as const).map((value) => <option key={value} value={value}>{t(`admin.roles.${value}`)}</option>)}
              </select>
            </label>
            <label className="block text-sm text-fg-secondary">{t('admin.status')}
              <select disabled={own} value={draft.status} onChange={(event) => setDraft({ ...draft, status: event.target.value as AccountUser['status'] })} className={`${SETTING_INPUT_CLASS} mt-2 disabled:opacity-50`}>
                {(['active', 'disabled'] as const).map((value) => <option key={value} value={value}>{t(`admin.statuses.${value}`)}</option>)}
              </select>
            </label>
          </div>
          <SettingRow label={t('account.generationConcurrency')} description={t('admin.user.generationConcurrencyHint')} control={<div className="w-28"><BoundedNumberInput label={t('account.generationConcurrency')} value={draft.generationConcurrency ?? 0} min={0} max={1000} onCommit={(value) => setDraft({ ...draft, generationConcurrency: value || null })} className={SETTING_NUMBER_SM_CLASS} /></div>} />
          {!own && <label className="block text-sm text-fg-secondary">{t('admin.user.newPassword')}
            <input type="password" autoComplete="new-password" minLength={12} maxLength={128} placeholder={t('admin.user.passwordHint')} value={password} onChange={(event) => setPassword(event.target.value)} className={`${SETTING_INPUT_CLASS} mt-2`} />
          </label>}
          <p className="text-xs leading-relaxed text-fg-muted">{t(own ? 'admin.user.selfHint' : 'admin.user.accessHint')}</p>
          <div className="flex justify-end gap-3 border-t border-line pt-5">
            <Button disabled={busy} onClick={onClose}>{t('common.cancel')}</Button>
            <Button type="submit" variant="primary">{t(busy ? 'admin.saving' : 'admin.save')}</Button>
          </div>
        </fieldset>
      </form>
    </AppModal>
  )
}
