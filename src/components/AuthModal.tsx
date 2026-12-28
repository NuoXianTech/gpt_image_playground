import { useState } from 'react'
import type { FormEvent } from 'react'
import type { AccountSession } from '../types'
import { useAccount, useAccountSession } from '../lib/account'
import { useAppPage } from '../lib/appNavigation'
import { adminErrorMessage, adminRequest } from '../lib/adminApi'
import { t, useLanguage } from '../lib/i18n'
import { usePublicSite } from '../lib/siteSettings'
import AppModal from './AppModal'
import Button from './Button'
import { SETTING_INPUT_CLASS } from './settings/settingFields'

function AuthForm({ mode }: { mode: 'login' | 'register' }) {
  useLanguage()
  const session = useAccountSession()
  const site = usePublicSite()
  const setSession = useAccount((s) => s.setSession)
  const openAuth = useAccount((s) => s.openAuth)
  const closeAuth = useAccount((s) => s.closeAuth)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const canRegister = Boolean(site?.allowRegistration && !session?.bootstrapRequired)
  const register = mode === 'register' && canRegister

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    if (!email.trim()) { setError(t('account.emailRequired')); return }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { setError(t('account.emailInvalid')); return }
    if (!password) { setError(t('account.passwordRequired')); return }
    if ((register || session?.bootstrapRequired) && password.length < 12) { setError(t('account.passwordHint')); return }
    setBusy(true)
    setError('')
    try {
      setSession(await adminRequest<AccountSession>(register ? 'auth/register' : 'auth/login', { body: { email, password } }))
    } catch (err) {
      setError(adminErrorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AppModal title={t(register ? 'account.register' : 'admin.login')} description={t(session?.bootstrapRequired ? 'admin.bootstrapDescription' : 'account.description')} onClose={() => { useAppPage.setState({ pendingAdmin: false }); closeAuth() }} busy={busy}>
      <form noValidate onSubmit={submit}>
        <fieldset disabled={busy} className="space-y-5">
          <label className="block text-sm text-fg-secondary">{t('admin.email')}
            <input type="email" autoComplete="username" autoFocus aria-required="true" maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} className={`${SETTING_INPUT_CLASS} mt-2`} />
          </label>
          <label className="block text-sm text-fg-secondary">{t('admin.password')}
            <input type="password" autoComplete={register || session?.bootstrapRequired ? 'new-password' : 'current-password'} aria-required="true" maxLength={128} placeholder={register || session?.bootstrapRequired ? t('account.passwordHint') : undefined} value={password} onChange={(event) => setPassword(event.target.value)} className={`${SETTING_INPUT_CLASS} mt-2`} />
          </label>
          {error && <p role="alert" className="rounded-xl bg-tint-red px-3 py-2 text-sm text-tone-red">{error}</p>}
          <Button type="submit" variant="primary" className="w-full">{t(busy ? 'account.submitting' : register ? 'account.register' : 'admin.login')}</Button>
          {canRegister && <button type="button" onClick={() => openAuth(register ? 'login' : 'register')} className="w-full text-sm text-tone-blue hover:text-tone-blue-strong">{t(register ? 'account.switchToLogin' : 'account.switchToRegister')}</button>}
        </fieldset>
      </form>
    </AppModal>
  )
}

export default function AuthModal() {
  const mode = useAccount((s) => s.authMode)
  return mode ? <AuthForm key={mode} mode={mode} /> : null
}
