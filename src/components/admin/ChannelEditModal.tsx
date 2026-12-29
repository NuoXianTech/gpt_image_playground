import { useCallback, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import type { AccountSession, ApiProfile, ManagedChannel, ManagedModel } from '../../types'
import { AdminApiError, adminErrorMessage, adminRequest } from '../../lib/adminApi'
import { channelRequestBody, createChannelProfile } from '../../lib/channelConfig'
import { t } from '../../lib/i18n'
import { getProviderAdapter } from '../../providers/registry'
import { splitModelList } from '../../providers/profileConfig'
import { normalizeSettings } from '../../store/settingsSchema'
import { useStore } from '../../store'
import AppModal from '../AppModal'
import Button from '../Button'
import { BoundedNumberInput } from '../BoundedNumberInput'
import { Switch } from '../Switch'
import ApiSettingsTab from '../settings/ApiSettingsTab'
import ModelListModal from '../settings/ModelListModal'
import { SettingRow, SETTING_ACTION_BUTTON_CLASS, SETTING_CARD_CLASS, SETTING_DANGER_BUTTON_CLASS, SETTING_INPUT_CLASS, SETTING_NUMBER_SM_CLASS } from '../settings/settingFields'

export default function ChannelEditModal({ item, models, session, onClose, onSaved, onSessionChange }: { item: ManagedChannel | null; models: ManagedModel[]; session: AccountSession; onClose: () => void; onSaved: () => void; onSessionChange: (session: AccountSession | null) => void }) {
  const settings = useStore((s) => s.settings)
  const [draft, setDraft] = useState(() => {
    const profile = createChannelProfile(item, models)
    return { ...normalizeSettings({ ...settings, customProviders: [], profiles: [profile] }), profiles: [profile], activeProfileId: profile.id }
  })
  const profile = draft.profiles[0]
  const adapter = getProviderAdapter(draft, profile.provider)
  const [prices, setPrices] = useState(models.filter((model) => model.channelId === item?.id).map(({ modelId, name, creditsPerImage, enabled }) => ({ modelId, name, creditsPerImage, enabled })))
  const [errorRules, setErrorRules] = useState(item?.errorRules ?? [])
  const addRule = () => {
    let status = 400
    while (errorRules.some((rule) => rule.status === status)) status++
    setErrorRules([...errorRules, { status, message: '', refund: true }])
  }
  const [enabled, setEnabled] = useState(item?.enabled ?? true)
  const [clearApiKey, setClearApiKey] = useState(false)
  const [showModels, setShowModels] = useState(false)
  const [busy, setBusy] = useState(false)
  const showToast = useStore((s) => s.showToast)
  const selectedModels = useMemo(() => splitModelList(profile.model), [profile.model])
  const updateProfile = (patch: Partial<ApiProfile>) => setDraft((value) => ({ ...value, profiles: [{ ...value.profiles[0], ...patch }] }))
  const fetchModels = useCallback((signal: AbortSignal) => adminRequest<string[]>('admin/channels/fetch-models', {
    body: { ...channelRequestBody(profile, enabled), clearApiKey, ...(item ? { id: item.id } : {}) }, csrfToken: session.csrfToken ?? undefined, signal,
  }).catch((err: unknown) => {
    if (err instanceof AdminApiError) {
      if (err.status === 401) onSessionChange(null)
      throw new Error(adminErrorMessage(err))
    }
    throw err
  }), [profile, enabled, clearApiKey, item, session.csrfToken, onSessionChange])

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    if (!profile.name.trim()) { showToast(t('admin.errors.invalid_input'), 'error'); return }
    if (new Set(errorRules.map((rule) => rule.status)).size !== errorRules.length) { showToast(t('admin.channel.duplicateStatus'), 'error'); return }
    if (errorRules.some((rule) => !rule.message.trim())) { showToast(t('admin.channel.messageRequired'), 'error'); return }
    if (enabled && (clearApiKey || (!profile.apiKey.trim() && !item?.hasApiKey))) { showToast(t('admin.channel.keyRequired'), 'error'); return }
    try {
      const url = new URL(profile.baseUrl.trim())
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || /[\s\\]/.test(profile.baseUrl.trim())) { showToast(t('admin.channel.invalidBaseUrl'), 'error'); return }
    } catch { showToast(t('admin.channel.invalidBaseUrl'), 'error'); return }
    setBusy(true)
    try {
      await adminRequest(`admin/channels${item ? `/${encodeURIComponent(item.id)}` : ''}`, { body: {
        ...channelRequestBody(profile, enabled), clearApiKey, errorRules,
        models: selectedModels.map((modelId) => prices.find((model) => model.modelId === modelId) ?? { modelId, name: modelId, creditsPerImage: 1, enabled: true }),
      }, csrfToken: session.csrfToken ?? undefined })
      onSaved()
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 401) onSessionChange(null)
      showToast(adminErrorMessage(err), 'error')
    } finally { setBusy(false) }
  }

  return <AppModal title={t(item ? 'admin.channel.edit' : 'admin.channel.create')} onClose={onClose} busy={busy} className="max-w-lg">
    <form noValidate onSubmit={save}>
      <fieldset disabled={busy} className="space-y-5">
        <ApiSettingsTab channel draft={draft} activeProfile={profile} activeProfileLocked={busy} adapter={adapter}
          proxy={{ available: false, locked: false, checked: false }} updateActiveProfile={updateProfile} commitSettings={setDraft}
          apiKeyPlaceholder={t(item?.hasApiKey ? 'admin.channel.keySaved' : 'admin.channel.keyEmpty')} onOpenModelList={() => setShowModels(true)} />
        {item?.hasApiKey && <SettingRow label={t('admin.channel.clearKey')} control={<Switch checked={clearApiKey} onChange={(value) => { setClearApiKey(value); updateProfile({ apiKey: '' }) }} label={t('admin.channel.clearKey')} disabled={busy} />} />}
        <div className="space-y-3">
          <p className="text-sm font-medium">{t('admin.channel.modelPricing')}</p>
          <p className="text-xs text-fg-muted">{t('admin.channel.modelPricingHint')}</p>
          {selectedModels.map((modelId) => {
            const price = prices.find((model) => model.modelId === modelId) ?? { modelId, name: modelId, creditsPerImage: 1, enabled: true }
            const updatePrice = (patch: Partial<typeof price>) => setPrices((items) => [...items.filter((model) => model.modelId !== modelId), { ...price, ...patch }])
            return <div key={modelId} className={`${SETTING_CARD_CLASS} space-y-3`}>
              <p className="break-all font-mono text-xs text-fg-muted">{modelId}</p>
              <label className="block text-sm text-fg-secondary">{t('admin.name')}<input maxLength={80} value={price.name} onChange={(event) => updatePrice({ name: event.target.value })} className={`${SETTING_INPUT_CLASS} mt-2`} /></label>
              <SettingRow label={t('admin.model.creditsPerImage')} control={<div className="w-24"><BoundedNumberInput label={t('admin.model.creditsPerImage')} value={price.creditsPerImage} min={0} max={100000} onCommit={(creditsPerImage) => updatePrice({ creditsPerImage })} className={SETTING_NUMBER_SM_CLASS} /></div>} />
              <SettingRow label={t('admin.announcement.enabled')} control={<Switch checked={price.enabled} onChange={(value) => updatePrice({ enabled: value })} label={t('admin.announcement.enabled')} />} />
            </div>
          })}
        </div>
        <div className="space-y-3">
          <SettingRow label={t('admin.channel.errorRules')} description={t('admin.channel.errorRulesHint')} control={
            <button type="button" className={SETTING_ACTION_BUTTON_CLASS} disabled={errorRules.length >= 200} onClick={addRule}>{t('admin.channel.addRule')}</button>
          } />
          {errorRules.map((rule, idx) => {
            const updateRule = (patch: Partial<typeof rule>) => setErrorRules((rules) => rules.map((entry, i) => i === idx ? { ...entry, ...patch } : entry))
            return <div key={idx} className={`${SETTING_CARD_CLASS} space-y-3`}>
              <div className="flex items-end gap-3">
                <div className="w-24 shrink-0">
                  <p className="mb-2 text-sm text-fg-secondary">{t('admin.channel.httpStatus')}</p>
                  <BoundedNumberInput label={t('admin.channel.httpStatus')} value={rule.status} min={400} max={599} className={SETTING_INPUT_CLASS}
                    getWarning={(value) => errorRules.some((entry, i) => i !== idx && entry.status === value) ? t('admin.channel.duplicateStatus') : undefined}
                    onCommit={(status) => updateRule({ status })} />
                </div>
                <label className="min-w-0 flex-1 text-sm text-fg-secondary">{t('admin.channel.userMessage')}
                  <input className={`${SETTING_INPUT_CLASS} mt-2`} maxLength={120} value={rule.message} onChange={(event) => updateRule({ message: event.target.value })} />
                </label>
              </div>
              {rule.message.trim() && <p className="break-words text-xs text-fg-muted">{t(rule.refund ? 'serverGeneration.refunded' : 'serverGeneration.held', { message: rule.message.trim() })}</p>}
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-sm text-fg-secondary">
                  {t('admin.channel.autoRefund')}
                  <Switch checked={rule.refund} onChange={(refund) => updateRule({ refund })} label={t('admin.channel.autoRefund')} />
                </div>
                <button type="button" className={SETTING_DANGER_BUTTON_CLASS} onClick={() => setErrorRules(errorRules.filter((_, i) => i !== idx))}>{t('common.delete')}</button>
              </div>
            </div>
          })}
        </div>
        <SettingRow label={t('admin.channel.hideProvider')} description={t('admin.channel.hideProviderHint')} control={<Switch checked={profile.hideProvider !== false} onChange={(hideProvider) => updateProfile({ hideProvider })} label={t('admin.channel.hideProvider')} disabled={busy} />} />
        <SettingRow label={t('admin.announcement.enabled')} control={<Switch checked={enabled} onChange={setEnabled} label={t('admin.announcement.enabled')} disabled={busy} />} />
        <div className="flex justify-end gap-3 border-t border-line pt-5"><Button onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" variant="primary">{t(busy ? 'admin.saving' : 'admin.save')}</Button></div>
      </fieldset>
    </form>
    {showModels && <ModelListModal profile={profile} fetchModels={fetchModels} selectedModels={selectedModels} onClose={() => setShowModels(false)} onSave={(models) => { updateProfile({ model: models.join(', ') }); setShowModels(false) }} />}
  </AppModal>
}
