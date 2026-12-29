import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { AccountSession, SiteSettings } from '../../types'
import { adminErrorMessage, AdminApiError, adminRequest } from '../../lib/adminApi'
import { getLanguage, t } from '../../lib/i18n'
import { useSiteSettings } from '../../lib/siteSettings'
import { useStore } from '../../store'
import ViewportTooltip from '../ViewportTooltip'
import Button from '../Button'
import { BoundedNumberInput } from '../BoundedNumberInput'
import { Switch } from '../Switch'
import Select from '../Select'
import { SettingRow, SETTING_CARD_CLASS, SETTING_INPUT_CLASS as INPUT_CLASS, SETTING_NUMBER_SM_CLASS, SETTING_SELECT_SM_CLASS, SETTING_SELECT_WRAPPER_CLASS } from '../settings/settingFields'

export default function SiteSettingsTab({ session, refresh, onSessionChange }: { session: AccountSession; refresh: number; onSessionChange: (session: AccountSession | null) => void }) {
  const [settings, setSettings] = useState<SiteSettings | null>(null)
  const [port, setPort] = useState('587')
  const [savedPort, setSavedPort] = useState('587')
  const [password, setPassword] = useState('')
  const [clearPassword, setClearPassword] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const showToast = useStore((s) => s.showToast)
  const [testEmail, setTestEmail] = useState(session.user?.email ?? '')
  const [testBusy, setTestBusy] = useState(false)
  const [testSent, setTestSent] = useState(false)
  const [dirty, setDirty] = useState(false)
  const portValid = port.trim() !== '' && Number.isInteger(Number(port)) && Number(port) >= 1 && Number(port) <= 65535

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setSaved(false)
    void adminRequest<SiteSettings>('admin/settings', { signal: controller.signal })
      .then((value) => {
        setSettings(value)
        setPort(String(value.smtp.port))
        setSavedPort(String(value.smtp.port))
        setPassword('')
        setClearPassword(false)
        setDirty(false)
        setTestSent(false)
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        if (err instanceof AdminApiError && err.status === 401) onSessionChange(null)
        showToast(adminErrorMessage(err), 'error')
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [refresh, onSessionChange, showToast])

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!settings || busy || !portValid) return
    setBusy(true)
    setSaved(false)
    try {
      const value = await adminRequest<SiteSettings>('admin/settings', {
        body: { ...settings, smtp: { ...settings.smtp, port: Number(port), password, clearPassword } },
        csrfToken: session.csrfToken ?? undefined,
      })
      setSettings(value)
      setSavedPort(String(value.smtp.port))
      setPassword('')
      setClearPassword(false)
      setSaved(true)
      setDirty(false)
      setTestSent(false)
      useSiteSettings.setState({ settings: { name: value.name, allowRegistration: value.allowRegistration, emailEnabled: value.emailEnabled, requireEmailVerification: value.requireEmailVerification } })
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 401) onSessionChange(null)
      showToast(adminErrorMessage(err), 'error')
    } finally {
      setBusy(false)
    }
  }

  const sendTest = async () => {
    if (busy || testBusy || dirty) return
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(testEmail.trim())) { showToast(t('account.emailInvalid'), 'error'); return }
    setTestBusy(true)
    setTestSent(false)
    try {
      await adminRequest('admin/mail/test', { body: { email: testEmail, language: getLanguage() }, csrfToken: session.csrfToken ?? undefined })
      setTestSent(true)
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 401) onSessionChange(null)
      showToast(adminErrorMessage(err), 'error')
    } finally {
      setTestBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      {loading ? <p role="status" className="py-12 text-center text-sm text-fg-muted">{t('admin.loading')}</p> : settings && <form onSubmit={save} onChange={() => { setDirty(true); setSaved(false); setTestSent(false) }}>
        <fieldset disabled={busy || testBusy} className="space-y-5">
          <div className={`${SETTING_CARD_CLASS} space-y-4`}>
            <label className="block text-sm font-medium">{t('admin.site.name')}
              <input required maxLength={80} value={settings.name} onChange={(event) => setSettings({ ...settings, name: event.target.value })} className={`${INPUT_CLASS} mt-2`} />
            </label>
            <SettingRow label={t('admin.site.preferredConfiguration')} control={(
              <div className={SETTING_SELECT_WRAPPER_CLASS}>
                <Select fitOptions value={settings.availableConfigurations.some((item) => item.id === settings.preferredChannelId) ? settings.preferredChannelId : ''}
                  options={[{ value: '', label: t('admin.site.autoConfiguration') }, ...settings.availableConfigurations.map((item) => ({ value: item.id, label: item.name }))]}
                  onChange={(value) => { setSettings({ ...settings, preferredChannelId: String(value) }); setDirty(true); setSaved(false) }}
                  disabled={busy} className={SETTING_SELECT_SM_CLASS} />
              </div>
            )} />
            <SettingRow label={t('admin.site.allowRegistration')} control={<Switch checked={settings.allowRegistration} onChange={(checked) => { setSettings({ ...settings, allowRegistration: checked }); setDirty(true); setSaved(false) }} label={t('admin.site.allowRegistration')} disabled={busy} />} />
            <SettingRow label={t('admin.site.requireEmailVerification')} control={<Switch checked={settings.requireEmailVerification} onChange={(checked) => { setSettings({ ...settings, requireEmailVerification: checked }); setDirty(true); setSaved(false) }} label={t('admin.site.requireEmailVerification')} disabled={busy} />} />
            <SettingRow label={t('admin.site.imageRetention')} description={t('admin.site.imageRetentionHint')} control={<div className="w-28"><BoundedNumberInput label={t('admin.site.imageRetention')} value={settings.imageRetentionHours} min={1} max={720} onCommit={(imageRetentionHours) => { setSettings({ ...settings, imageRetentionHours }); setDirty(true); setSaved(false) }} className={SETTING_NUMBER_SM_CLASS} /></div>} />
            <SettingRow label={t('credits.dailyCredits')} description={t('credits.dailyHint')} control={<div className="w-28"><BoundedNumberInput label={t('credits.dailyCredits')} value={settings.dailyCredits} min={0} max={1000000} onCommit={(dailyCredits) => { setSettings({ ...settings, dailyCredits }); setDirty(true); setSaved(false) }} className={SETTING_NUMBER_SM_CLASS} /></div>} />
          </div>
          <div className={`${SETTING_CARD_CLASS} space-y-4`}>
            <h3 className="font-semibold">{t('admin.site.generationLimits')}</h3>
            <p className="text-sm leading-relaxed text-fg-muted">{t('admin.site.generationLimitsHint')}</p>
            <SettingRow label={t('admin.site.generationConcurrency')} control={<div className="w-28"><BoundedNumberInput label={t('admin.site.generationConcurrency')} value={settings.generationConcurrency} min={1} max={1000} onCommit={(generationConcurrency) => { setSettings({ ...settings, generationConcurrency }); setDirty(true); setSaved(false) }} className={SETTING_NUMBER_SM_CLASS} /></div>} />
            <SettingRow label={t('admin.site.userGenerationConcurrency')} control={<div className="w-28"><BoundedNumberInput label={t('admin.site.userGenerationConcurrency')} value={settings.userGenerationConcurrency} min={1} max={1000} onCommit={(userGenerationConcurrency) => { setSettings({ ...settings, userGenerationConcurrency }); setDirty(true); setSaved(false) }} className={SETTING_NUMBER_SM_CLASS} /></div>} />
          </div>
          <div className={SETTING_CARD_CLASS}>
            <h3 className="font-semibold">{t('admin.site.smtp')}</h3>
            <p className="mt-2 text-sm leading-relaxed text-fg-muted">{t('admin.site.smtpHint')}</p>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <label className="block text-sm font-medium">{t('admin.site.host')}
                <input maxLength={255} placeholder="smtp.example.com" value={settings.smtp.host} onChange={(event) => setSettings({ ...settings, smtp: { ...settings.smtp, host: event.target.value } })} className={`${INPUT_CLASS} mt-2`} />
              </label>
              <label className="relative block text-sm font-medium">{t('admin.site.port')}
                <input type="number" min={1} max={65535} step={1} value={port} onChange={(event) => setPort(event.target.value)} onBlur={() => { if (!portValid) setPort(savedPort) }} className={`${INPUT_CLASS} mt-2`} />
                <ViewportTooltip visible={!portValid}>{t('admin.site.portHint')}</ViewportTooltip>
              </label>
              <label className="block text-sm font-medium">{t('admin.site.username')}
                <input autoComplete="off" maxLength={254} value={settings.smtp.username} onChange={(event) => setSettings({ ...settings, smtp: { ...settings.smtp, username: event.target.value } })} className={`${INPUT_CLASS} mt-2`} />
              </label>
              <label className="block text-sm font-medium">{t('admin.site.password')}
                <input type="password" autoComplete="new-password" maxLength={1024} disabled={clearPassword} placeholder={t(settings.smtp.hasPassword ? 'admin.site.passwordSaved' : 'admin.site.passwordEmpty')} value={password} onChange={(event) => setPassword(event.target.value)} className={`${INPUT_CLASS} mt-2 disabled:opacity-50`} />
              </label>
              <label className="block text-sm font-medium sm:col-span-2">{t('admin.site.from')}
                <input type="email" maxLength={254} placeholder="no-reply@example.com" value={settings.smtp.from} onChange={(event) => setSettings({ ...settings, smtp: { ...settings.smtp, from: event.target.value } })} className={`${INPUT_CLASS} mt-2`} />
              </label>
              <SettingRow label={t('admin.site.secure')} control={<Switch checked={settings.smtp.secure} onChange={(checked) => { setSettings({ ...settings, smtp: { ...settings.smtp, secure: checked } }); setDirty(true); setSaved(false) }} label={t('admin.site.secure')} disabled={busy} />} />
              <SettingRow label={t('admin.site.clearPassword')} control={<Switch checked={clearPassword} onChange={(checked) => { setClearPassword(checked); setPassword(''); setDirty(true); setSaved(false) }} label={t('admin.site.clearPassword')} disabled={busy} />} />
            </div>
            <div className="mt-5 border-t border-border pt-4">
              <label className="block text-sm font-medium">{t('admin.site.testRecipient')}
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <input type="email" maxLength={254} value={testEmail} onChange={(event) => { event.stopPropagation(); setTestEmail(event.target.value); setTestSent(false) }} className={`${INPUT_CLASS} min-w-0 flex-1`} />
                  <Button disabled={dirty || !settings.emailEnabled} onClick={() => void sendTest()}>{t(testBusy ? 'account.submitting' : 'admin.site.sendTest')}</Button>
                </div>
              </label>
              <p className="mt-2 text-sm text-fg-muted">{t('admin.site.testHint')}</p>
              {testSent && <p role="status" className="mt-2 text-sm text-tone-green">{t('admin.site.testSent')}</p>}
            </div>
          </div>
          <div className="flex items-center gap-4">
            <Button type="submit" variant="primary" disabled={!portValid}>{t(busy ? 'admin.saving' : 'admin.save')}</Button>
            {saved && <p role="status" className="text-sm text-tone-green">{t('admin.saved')}</p>}
          </div>
        </fieldset>
      </form>}
    </div>
  )
}
