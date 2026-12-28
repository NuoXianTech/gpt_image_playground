import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { AccountSession } from '../types'
import { useAccount, useAccountSession } from '../lib/account'
import { useAppPage } from '../lib/appNavigation'
import { adminErrorMessage, adminRequest } from '../lib/adminApi'
import { getLanguage, t, useLanguage } from '../lib/i18n'
import { usePublicSite } from '../lib/siteSettings'
import { useStore } from '../store'
import AppModal from './AppModal'
import Button from './Button'
import { PasswordInput } from './PasswordInput'
import { SETTING_INPUT_CLASS } from './settings/settingFields'

function AuthForm({ mode }: { mode: 'login' | 'register' | 'recover' | 'verify' }) {
  useLanguage()
  const session = useAccountSession()
  const site = usePublicSite()
  const setSession = useAccount((s) => s.setSession)
  const openAuth = useAccount((s) => s.openAuth)
  const closeAuth = useAccount((s) => s.closeAuth)
  const showToast = useStore((s) => s.showToast)
  const [email, setEmail] = useState(mode === 'verify' ? session?.user?.email ?? '' : '')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [notice, setNotice] = useState('')
  const [done, setDone] = useState(false)
  const [cooldown, setCooldown] = useState(0)
  const [busy, setBusy] = useState(false)
  const canRegister = Boolean(site?.allowRegistration && !session?.bootstrapRequired)
  const register = mode === 'register' && canRegister
  const recover = mode === 'recover'
  const verify = mode === 'verify'
  const needsCode = recover || verify || (register && site?.requireEmailVerification)
  const title = verify ? 'account.verifyEmail' : recover ? 'account.resetPassword' : register ? 'account.register' : 'admin.login'

  useEffect(() => {
    if (!cooldown) return
    const timer = window.setTimeout(() => setCooldown(cooldown - 1), 1000)
    return () => window.clearTimeout(timer)
  }, [cooldown])

  const sendCode = async () => {
    if (busy || cooldown) return
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { showToast(t('account.emailInvalid'), 'error'); return }
    setBusy(true)
    setNotice('')
    try {
      await adminRequest(verify ? 'auth/email/send' : 'auth/email-code', {
        body: verify ? { language: getLanguage() } : { email, purpose: recover ? 'reset' : 'register', language: getLanguage() },
        ...(verify ? { csrfToken: session?.csrfToken ?? undefined } : {}),
      })
      setCooldown(60)
      setNotice(t(recover ? 'account.recoverySent' : 'account.codeSent'))
    } catch (err) {
      showToast(adminErrorMessage(err), 'error')
    } finally {
      setBusy(false)
    }
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    if (!email.trim()) { showToast(t('account.emailRequired'), 'error'); return }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) { showToast(t('account.emailInvalid'), 'error'); return }
    if (!verify && !password) { showToast(t('account.passwordRequired'), 'error'); return }
    if (!verify && (register || recover || session?.bootstrapRequired) && password.length < 12) { showToast(t('account.passwordHint'), 'error'); return }
    if (needsCode && !/^\d{8}$/.test(code)) { showToast(t('account.codeHint'), 'error'); return }
    setBusy(true)
    try {
      if (recover || verify) {
        await adminRequest(verify ? 'auth/email/verify' : 'auth/reset-password', {
          body: verify ? { code } : { email, password, code },
          ...(verify ? { csrfToken: session?.csrfToken ?? undefined } : {}),
        })
        if (recover) setSession(null)
        setPassword('')
        setCode('')
        setDone(true)
        setNotice(t(verify ? 'account.emailVerified' : 'account.passwordReset'))
      } else {
        setSession(await adminRequest<AccountSession>(register ? 'auth/register' : 'auth/login', { body: { email, password, ...(needsCode ? { code } : {}) } }))
      }
    } catch (err) {
      showToast(adminErrorMessage(err), 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <AppModal title={t(title)} description={t(recover ? 'account.recoveryDescription' : needsCode ? 'account.verificationDescription' : session?.bootstrapRequired ? 'admin.bootstrapDescription' : 'account.description')} onClose={() => { useAppPage.setState({ pendingAdmin: false }); closeAuth() }} busy={busy}>
      {done ? <div className="space-y-5">
        <p role="status" className="text-sm text-tone-green">{notice}</p>
        <Button variant="primary" className="w-full" onClick={() => recover ? openAuth('login') : closeAuth()}>{t(recover ? 'admin.login' : 'common.close')}</Button>
      </div> :
      <form noValidate onSubmit={submit}>
        <fieldset disabled={busy} className="space-y-5">
          <label className="block text-sm text-fg-secondary">{t('admin.email')}
            <input type="email" autoComplete="username" autoFocus={!verify} readOnly={verify} aria-required="true" maxLength={254} value={email} onChange={(event) => { setEmail(event.target.value); setCode(''); setNotice('') }} className={`${SETTING_INPUT_CLASS} mt-2`} />
          </label>
          {!verify && <label className="block text-sm text-fg-secondary">{t(recover ? 'account.newPassword' : 'admin.password')}
            <div className="mt-2">
              <PasswordInput autoComplete={register || recover || session?.bootstrapRequired ? 'new-password' : 'current-password'} aria-required="true" maxLength={128} placeholder={register || recover || session?.bootstrapRequired ? t('account.passwordHint') : undefined} value={password} onChange={(event) => setPassword(event.target.value)} className={SETTING_INPUT_CLASS} />
            </div>
          </label>}
          {needsCode && <label className="block text-sm text-fg-secondary">{t('account.emailCode')}
            <div className="mt-2 flex items-center gap-2">
              <input inputMode="numeric" autoComplete="one-time-code" autoFocus={verify} aria-required="true" maxLength={8} placeholder={t('account.codeHint')} value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))} className={`${SETTING_INPUT_CLASS} min-w-0 flex-1`} />
              <Button disabled={cooldown > 0} onClick={() => void sendCode()}>{cooldown ? t('account.resendCode', { seconds: cooldown }) : t('account.sendCode')}</Button>
            </div>
          </label>}
          {notice && <p role="status" className="text-sm leading-relaxed text-tone-green">{notice}</p>}
          <Button type="submit" variant="primary" className="w-full">{t(busy ? 'account.submitting' : title)}</Button>
          {recover && <button type="button" onClick={() => openAuth('login')} className="w-full text-sm text-tone-blue hover:text-tone-blue-strong">{t('account.switchToLogin')}</button>}
          {!recover && !verify && (canRegister || (site?.emailEnabled && !session?.bootstrapRequired)) && <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-sm text-tone-blue">
            {canRegister && <button type="button" onClick={() => openAuth(register ? 'login' : 'register')} className="hover:text-tone-blue-strong">{t(register ? 'account.switchToLogin' : 'account.switchToRegister')}</button>}
            {!register && site?.emailEnabled && !session?.bootstrapRequired && <button type="button" onClick={() => openAuth('recover')} className="hover:text-tone-blue-strong">{t('account.forgotPassword')}</button>}
          </div>}
        </fieldset>
      </form>}
    </AppModal>
  )
}

export default function AuthModal() {
  const mode = useAccount((s) => s.authMode)
  return mode ? <AuthForm key={mode} mode={mode} /> : null
}
