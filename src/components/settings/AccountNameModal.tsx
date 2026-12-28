import { useState } from 'react'
import type { FormEvent } from 'react'
import type { AccountUser } from '../../types'
import { useAccount } from '../../lib/account'
import { AdminApiError, adminErrorMessage, adminRequest } from '../../lib/adminApi'
import { t, useLanguage } from '../../lib/i18n'
import { useStore } from '../../store'
import AppModal from '../AppModal'
import Button from '../Button'
import { SETTING_INPUT_CLASS } from './settingFields'

export default function AccountNameModal({ user, onClose }: { user: AccountUser; onClose: () => void }) {
  useLanguage()
  const [name, setName] = useState(user.name)
  const [busy, setBusy] = useState(false)
  const showToast = useStore((s) => s.showToast)

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    if (!name.trim()) { showToast(t('account.nicknameRequired'), 'error'); return }
    if (name.trim().length > 80) { showToast(t('account.nicknameLength'), 'error'); return }
    const session = useAccount.getState().session
    if (session?.user?.id !== user.id) { onClose(); return }
    setBusy(true)
    try {
      const updated = await adminRequest<AccountUser>('account/profile', { body: { name: name.trim() }, csrfToken: session.csrfToken ?? undefined })
      const current = useAccount.getState().session
      if (current?.user?.id !== user.id) return
      useAccount.getState().setSession({ ...current, user: { ...current.user, ...updated } })
      showToast(t('admin.saved'), 'success')
      onClose()
    } catch (err) {
      if (useAccount.getState().session?.user?.id !== user.id) return
      console.warn('昵称保存失败', err)
      if (err instanceof AdminApiError && err.status === 401) useAccount.getState().setSession(null)
      showToast(adminErrorMessage(err), 'error')
    } finally { setBusy(false) }
  }

  return <AppModal title={t('account.editNickname')} onClose={onClose} busy={busy}>
    <form noValidate onSubmit={save}>
      <fieldset disabled={busy} className="space-y-5">
        <label className="block text-sm font-medium">{t('account.nickname')}
          <input autoComplete="nickname" maxLength={80} value={name} onChange={(event) => setName(event.target.value)} className={`${SETTING_INPUT_CLASS} mt-2`} />
        </label>
        <div className="flex justify-end gap-3 border-t border-line pt-5">
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" variant="primary">{t(busy ? 'admin.saving' : 'admin.save')}</Button>
        </div>
      </fieldset>
    </form>
  </AppModal>
}
