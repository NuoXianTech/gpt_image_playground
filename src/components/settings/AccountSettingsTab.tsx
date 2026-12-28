import { useAccount, useAccountSession } from '../../lib/account'
import { navigateApp, useAppPage } from '../../lib/appNavigation'
import { t, useLanguage } from '../../lib/i18n'
import { usePublicSite } from '../../lib/siteSettings'
import { AdminApiError, adminErrorMessage, adminRequest } from '../../lib/adminApi'
import { useStore } from '../../store'
import Button from '../Button'
import { UserIcon } from '../icons'
import { SETTING_CARD_CLASS } from './settingFields'

export default function AccountSettingsTab() {
  useLanguage()
  const session = useAccountSession()
  const site = usePublicSite()
  const page = useAppPage((s) => s.page)
  const ready = useAccount((s) => s.ready)
  const busy = useAccount((s) => s.busy)
  const openAuth = useAccount((s) => s.openAuth)
  const logout = useAccount((s) => s.logout)
  const setShowSettings = useStore((s) => s.setShowSettings)
  const showToast = useStore((s) => s.showToast)
  const setSession = useAccount((s) => s.setSession)
  const canRegister = Boolean(site?.allowRegistration && !session?.bootstrapRequired)
  const authMode = useAccount((s) => s.authMode)
  const [emailStatus, setEmailStatus] = useState<{ verified: boolean; available: boolean } | null>(null)

  useEffect(() => {
    setEmailStatus(null)
    if (!session?.user || !site?.emailEnabled || authMode) return
    const controller = new AbortController()
    void adminRequest<{ verified: boolean; available: boolean }>('auth/email', { signal: controller.signal })
      .then(setEmailStatus)
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        console.warn('邮箱状态加载失败', err)
        if (err instanceof AdminApiError && err.status === 401) setSession(null)
        showToast(adminErrorMessage(err), 'error')
      })
    return () => controller.abort()
  }, [session?.user?.id, site?.emailEnabled, authMode, setSession, showToast])

  return (
    <section className="flex min-h-full flex-col gap-5" aria-label={t('account.title')}>
      {!ready ? <p role="status" className="flex flex-1 items-center justify-center py-8 text-sm text-fg-muted">{t('admin.loading')}</p> : session?.user ? <>
        <dl className={`${SETTING_CARD_CLASS} space-y-4`}>
          <div><dt className="text-xs text-fg-muted">{t('admin.name')}</dt><dd className="mt-1 break-words text-sm font-medium text-fg">{session.user.name}</dd></div>
          <div><dt className="text-xs text-fg-muted">{t('admin.email')}</dt><dd className="mt-1 break-all text-sm text-fg-body">{session.user.email}</dd></div>
          {emailStatus && <div><dt className="text-xs text-fg-muted">{t('account.emailVerification')}</dt><dd className="mt-2 flex flex-wrap items-center gap-3 text-sm">
            <span className={emailStatus.verified ? 'text-tone-green' : 'text-fg-muted'}>{t(emailStatus.verified ? 'account.emailVerified' : 'account.emailUnverified')}</span>
            {!emailStatus.verified && emailStatus.available && <Button onClick={() => openAuth('verify')}>{t('account.verifyEmail')}</Button>}
          </dd></div>}
          <div><dt className="text-xs text-fg-muted">{t('admin.role')}</dt><dd className="mt-1 text-sm text-tone-blue">{t(`admin.roles.${session.user.role}`)}</dd></div>
        </dl>
        {session.user.role === 'admin' && page !== 'admin' && <Button className="w-full" onClick={() => { setShowSettings(false); navigateApp('admin') }}>{t('account.openAdmin')}</Button>}
        <Button variant="danger-soft" disabled={busy} className="w-full" onClick={() => void logout()}>{t('admin.logout')}</Button>
      </> : <div className="flex flex-1 flex-col items-center justify-center gap-5 py-8 text-center">
        <div className={SETTING_CARD_CLASS}><UserIcon aria-hidden="true" className="h-10 w-10 text-fg-muted" /></div>
        <div className="space-y-2">
          <p className="text-sm font-medium text-fg">{t(canRegister ? 'account.authPrompt' : 'account.loginPrompt')}</p>
          <p className="text-sm leading-relaxed text-fg-muted">{t(session?.bootstrapRequired ? 'admin.bootstrapDescription' : 'account.description')}</p>
        </div>
        <div className="flex flex-wrap justify-center gap-3">
          <Button variant="primary" onClick={() => openAuth('login')}>{t('admin.login')}</Button>
          {canRegister && <Button onClick={() => openAuth('register')}>{t('account.register')}</Button>}
        </div>
      </div>}
    </section>
  )
}
import { useEffect, useState } from 'react'
