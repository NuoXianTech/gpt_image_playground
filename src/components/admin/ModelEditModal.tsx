import { useCallback, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import type { AccountSession, ManagedChannel, ManagedModelGroup } from '../../types'
import { AdminApiError, adminErrorMessage, adminRequest } from '../../lib/adminApi'
import { t } from '../../lib/i18n'
import { channelRequestBody, createChannelProfile } from '../../lib/channelConfig'
import { useStore } from '../../store'
import AppModal from '../AppModal'
import { BoundedNumberInput } from '../BoundedNumberInput'
import Button from '../Button'
import { Switch } from '../Switch'
import Select from '../Select'
import ModelIdInput from '../settings/ModelIdInput'
import ModelListModal from '../settings/ModelListModal'
import { SettingRow, SETTING_CARD_CLASS, SETTING_INPUT_CLASS, SETTING_NUMBER_SM_CLASS, SETTING_SELECT_MD_CLASS } from '../settings/settingFields'

export default function ModelEditModal({ item, channels, session, onClose, onSaved, onSessionChange }: { item: ManagedModelGroup | null; channels: ManagedChannel[]; session: AccountSession; onClose: () => void; onSaved: () => void; onSessionChange: (session: AccountSession | null) => void }) {
  const [draft, setDraft] = useState({ name: item?.name ?? '', modelId: item?.modelId ?? '', channelId: item?.models[0].channelId || channels[0]?.id || '', enabled: true })
  const [cost, setCost] = useState(item?.creditsPerImage ?? 1)
  const [rows, setRows] = useState<Array<{ id: string; channelId: string; creditsPerImage: number | null; enabled: boolean }>>(() => item?.models.map((model) => ({ id: model.id, channelId: model.channelId, creditsPerImage: item.channelCredits[model.channelId] ?? null, enabled: model.enabled })) ?? [])
  const [busy, setBusy] = useState(false)
  const showToast = useStore((s) => s.showToast)
  const [showModels, setShowModels] = useState(false)
  const channel = channels.find((channel) => channel.id === draft.channelId)
  const profile = useMemo(() => createChannelProfile(channel), [channel])
  const selectedModels = useMemo(() => draft.modelId ? [draft.modelId] : [], [draft.modelId])
  const fetchModels = useCallback((signal: AbortSignal) => adminRequest<string[]>('admin/channels/fetch-models', {
    body: { ...channelRequestBody(profile, channel?.enabled ?? false), id: channel?.id }, csrfToken: session.csrfToken ?? undefined, signal,
  }).catch((err: unknown) => {
    if (err instanceof AdminApiError) {
      if (err.status === 401) onSessionChange(null)
      throw new Error(adminErrorMessage(err))
    }
    throw err
  }), [profile, channel, session.csrfToken, onSessionChange])

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    if (!draft.name.trim() || !channel || !/^[^\s\x00-\x1f\x7f]{1,200}$/.test(draft.modelId.trim())) { showToast(t('admin.errors.invalid_input'), 'error'); return }
    setBusy(true)
    try {
      await adminRequest(item ? `admin/model-groups/${encodeURIComponent(item.modelId)}` : 'admin/models', {
        body: item ? { name: draft.name, modelId: draft.modelId, creditsPerImage: cost, channels: rows.map(({ id, creditsPerImage, enabled }) => ({ id, creditsPerImage, enabled })) } : { ...draft, creditsPerImage: cost },
        csrfToken: session.csrfToken ?? undefined,
      })
      onSaved()
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 401) onSessionChange(null)
      showToast(adminErrorMessage(err), 'error')
    } finally { setBusy(false) }
  }

  return <AppModal title={t(item ? 'admin.model.edit' : 'admin.model.create')} onClose={onClose} busy={busy} className="max-w-lg">
    <form noValidate onSubmit={save}>
      <fieldset disabled={busy} className="space-y-5">
        <label className="block text-sm font-medium">{t('admin.name')}
          <input autoFocus maxLength={80} placeholder="GPT Image" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} className={`${SETTING_INPUT_CLASS} mt-2`} />
        </label>
        <div role="group" aria-label={t(item ? 'admin.model.fetchChannel' : 'admin.model.channel')} className="space-y-2"><p className="text-sm font-medium">{t(item ? 'admin.model.fetchChannel' : 'admin.model.channel')}</p><Select value={draft.channelId} options={channels.filter((channel) => !item || item.models.some((model) => model.channelId === channel.id)).map((channel) => ({ value: channel.id, label: channel.name }))} onChange={(channelId) => setDraft({ ...draft, channelId: String(channelId) })} className={SETTING_SELECT_MD_CLASS} /></div>
        <div className="space-y-2"><div className="flex items-center justify-between gap-3"><p className="text-sm font-medium">{t('admin.model.modelId')}</p><button type="button" disabled={!channel?.hasApiKey} onClick={() => setShowModels(true)} className="text-xs text-blue-500 hover:text-blue-600 disabled:opacity-50">{t('common.fetchModelList')}</button></div><ModelIdInput aria-label={t('admin.model.modelId')} placeholder="gpt-image-1" value={draft.modelId} onChange={(modelId) => setDraft({ ...draft, modelId })} onBlur={(modelId) => setDraft({ ...draft, modelId: modelId.trim() })} /></div>
        <p className="text-xs leading-relaxed text-fg-muted">{t('admin.model.modelIdHint')}</p>
        <SettingRow label={t(item ? 'admin.model.uniformCredits' : 'admin.model.creditsPerImage')} control={<div className="w-24"><BoundedNumberInput label={t(item ? 'admin.model.uniformCredits' : 'admin.model.creditsPerImage')} value={cost} min={0} max={100000} onCommit={setCost} className={SETTING_NUMBER_SM_CLASS} /></div>} />
        {item ? <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3"><p className="text-sm font-medium">{t('admin.model.channelPricing')}</p><Button onClick={() => setRows((rows) => rows.map((row) => ({ ...row, creditsPerImage: null })))}>{t('admin.model.applyUniform')}</Button></div>
          <p className="text-xs leading-relaxed text-fg-muted">{t('admin.model.uniformHint')}</p>
          {rows.map((row) => {
            const name = channels.find((channel) => channel.id === row.channelId)!.name
            return <div key={row.id} className={`${SETTING_CARD_CLASS} space-y-3`}>
              <p className="text-sm font-medium">{name}</p>
              <SettingRow label={t('admin.model.customCredits')} control={<Switch checked={row.creditsPerImage !== null} onChange={(checked) => setRows((rows) => rows.map((value) => value.id === row.id ? { ...value, creditsPerImage: checked ? cost : null } : value))} label={t('admin.model.customCreditsFor', { name })} />} />
              {row.creditsPerImage !== null && <SettingRow label={t('admin.model.creditsPerImage')} control={<div className="w-24"><BoundedNumberInput label={t('admin.model.creditsFor', { name })} value={row.creditsPerImage} min={0} max={100000} onCommit={(creditsPerImage) => setRows((rows) => rows.map((value) => value.id === row.id ? { ...value, creditsPerImage } : value))} className={SETTING_NUMBER_SM_CLASS} /></div>} />}
              <SettingRow label={t('admin.announcement.enabled')} control={<Switch checked={row.enabled} onChange={(enabled) => setRows((rows) => rows.map((value) => value.id === row.id ? { ...value, enabled } : value))} label={t('admin.model.enabledFor', { name })} />} />
            </div>
          })}
        </div> : <SettingRow label={t('admin.announcement.enabled')} control={<Switch checked={draft.enabled} onChange={(enabled) => setDraft({ ...draft, enabled })} label={t('admin.announcement.enabled')} disabled={busy} />} />}
        <div className="flex justify-end gap-3 border-t border-line pt-5">
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" variant="primary">{t(busy ? 'admin.saving' : 'admin.save')}</Button>
        </div>
      </fieldset>
    </form>
    {showModels && <ModelListModal profile={profile} fetchModels={fetchModels} selectedModels={selectedModels} single onClose={() => setShowModels(false)} onSave={(models) => { setDraft({ ...draft, modelId: models[0], name: draft.name || models[0] }); setShowModels(false) }} />}
  </AppModal>
}
