import { useEffect, useState } from 'react'
import { useAccount, useAccountSession } from '../../lib/account'
import { t, useLanguage } from '../../lib/i18n'
import { usePublicSite } from '../../lib/siteSettings'
import { AdminApiError, adminErrorMessage, adminRequest } from '../../lib/adminApi'
import { useTooltip } from '../../hooks/useTooltip'
import { useStore } from '../../store'
import Button from '../Button'
import { EditIcon, UserIcon } from '../icons'
import ViewportTooltip from '../ViewportTooltip'
import { SettingRow, SETTING_CARD_CLASS } from './settingFields'
import AccountNameModal from './AccountNameModal'

type GenerationUsage = { activeRequests: number; generationConcurrency: number }

export default function AccountSettingsTab() {
  useLanguage()
  const session = useAccountSession()
  const site = usePublicSite()
  const ready = useAccount((s) => s.ready)
  const openAuth = useAccount((s) => s.openAuth)
  const showToast = useStore((s) => s.showToast)
  const setSession = useAccount((s) => s.setSession)
  const canRegister = Boolean(site?.allowRegistration && !session?.bootstrapRequired)
  const authMode = useAccount((s) => s.authMode)
  const [emailStatus, setEmailStatus] = useState<{ verified: boolean; available: boolean } | null>(null)
  const [usage, setUsage] = useState<GenerationUsage | null>(null)
  const [editingName, setEditingName] = useState(false)
  const nameTooltip = useTooltip()

  useEffect(() => { setEditingName(false) }, [session?.user?.id])

  useEffect(() => {
    setUsage(null)
    if (!session?.user) return
    const controller = new AbortController()
    let timer: number
    let loading = false
    const load = () => {
      if (loading || document.hidden) return
      window.clearTimeout(timer)
      loading = true
      void adminRequest<GenerationUsage>('account/generation', { signal: controller.signal })
        .then((value) => {
          if (controller.signal.aborted) return
          setUsage(value)
          timer = window.setTimeout(load, 5000)
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return
          console.warn('生图并发加载失败', err)
          if (err instanceof AdminApiError && err.status === 401) setSession(null)
          showToast(adminErrorMessage(err), 'error')
        })
        .finally(() => { loading = false })
    }
    load()
    window.addEventListener('focus', load)
    document.addEventListener('visibilitychange', load)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
      window.removeEventListener('focus', load)
      document.removeEventListener('visibilitychange', load)
    }
  }, [session?.user?.id, setSession, showToast])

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
        <div className="flex items-center gap-4 py-3 sm:py-5">
          <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-fill text-fg-secondary"><UserIcon aria-hidden="true" className="h-9 w-9" /></div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h3 className="min-w-0 break-words text-xl font-semibold text-fg [overflow-wrap:anywhere]">{session.user.name}</h3>
              <span className="relative shrink-0">
                <button {...nameTooltip.handlers} type="button" aria-label={t('account.editNickname')} onClick={() => { nameTooltip.dismiss(); setEditingName(true) }} className="modal-close inline-flex h-9 w-9 items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500/30"><EditIcon aria-hidden="true" className="h-4 w-4" /></button>
                <ViewportTooltip {...nameTooltip.tooltipProps}>{t('account.editNickname')}</ViewportTooltip>
              </span>
            </div>
            <p className="mt-1 text-sm text-fg-muted">{t(`admin.roles.${session.user.role}`)}</p>
          </div>
        </div>
        <div className="divide-y divide-line border-t border-line">
          <SettingRow className="py-4" label={t('admin.email')} control={<span className="min-w-0 flex-1 break-all text-right text-sm text-fg-body">{session.user.email}</span>} />
          {emailStatus && <SettingRow className="py-4" label={t('account.emailVerification')} control={<div className="flex flex-wrap items-center justify-end gap-3 text-sm">
            <span className={emailStatus.verified ? 'text-tone-green' : 'text-fg-muted'}>{t(emailStatus.verified ? 'account.emailVerified' : 'account.emailUnverified')}</span>
            {!emailStatus.verified && emailStatus.available && <Button onClick={() => openAuth('verify')}>{t('account.verifyEmail')}</Button>}
          </div>} />}
          {usage && <SettingRow className="py-4" label={t('account.generationConcurrency')} control={
            <span className="text-sm tabular-nums text-fg-muted">
              {usage.activeRequests > 0 ? <strong className="font-bold text-fg">{usage.activeRequests}</strong> : 0}/{usage.generationConcurrency}
            </span>
          } />}
        </div>
        {editingName && <AccountNameModal key={session.user.id} user={session.user} onClose={() => setEditingName(false)} />}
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
