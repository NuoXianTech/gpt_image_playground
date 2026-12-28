import { useEffect, useState } from 'react'
import type { AccountSession, GenerationConfig, ManagedChannel, ManagedModelGroup } from '../../types'
import { groupManagedModels } from '../../../shared/managedModels'
import { AdminApiError, adminErrorMessage, adminRequest } from '../../lib/adminApi'
import { t, useLanguage } from '../../lib/i18n'
import { getApiProviderDisplayLabel } from '../../lib/providerDisplay'
import { useStore } from '../../store'
import Button from '../Button'
import ChannelEditModal from './ChannelEditModal'
import ModelEditModal from './ModelEditModal'

export default function GenerationManagement({ kind, session, refresh, onSessionChange }: { kind: 'models' | 'channels'; session: AccountSession; refresh: number; onSessionChange: (session: AccountSession | null) => void }) {
  const language = useLanguage()
  const settings = useStore((s) => s.settings)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const [data, setData] = useState<GenerationConfig | null>(null)
  const [loading, setLoading] = useState(true)
  const showToast = useStore((s) => s.showToast)
  const [revision, setRevision] = useState(0)
  const [editing, setEditing] = useState<{ model: ManagedModelGroup | null } | { channel: ManagedChannel | null } | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const label = kind === 'models' ? 'model' : 'channel'

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    void adminRequest<GenerationConfig>('admin/generation-config', { signal: controller.signal })
      .then(setData)
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        if (err instanceof AdminApiError && err.status === 401) onSessionChange(null)
        showToast(adminErrorMessage(err), 'error')
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [refresh, revision, onSessionChange, showToast])

  const items = data ? kind === 'models' ? groupManagedModels(data.models, data.modelDefaults) : data.channels : []
  const change = async (item: ManagedModelGroup | ManagedChannel, remove = false) => {
    if (busyId || loading) return
    const id = 'modelId' in item ? item.modelId : item.id
    const enabled = 'modelId' in item ? item.models.some((model) => model.enabled) : item.enabled
    setBusyId(id)
    try {
      await adminRequest(`admin/${'modelId' in item ? 'model-groups' : 'channels'}/${encodeURIComponent(id)}${remove ? '/delete' : ''}`, { body: remove ? {} : { enabled: !enabled }, csrfToken: session.csrfToken ?? undefined })
      setRevision((value) => value + 1)
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 401) onSessionChange(null)
      showToast(adminErrorMessage(err), 'error')
    } finally { setBusyId(null) }
  }

  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-fg-muted">{t(`admin.${label}.description`)}</p>
      <Button variant="primary" disabled={loading || busyId !== null || !data || (kind === 'models' && !data.channels.length)} onClick={() => setEditing(kind === 'models' ? { model: null } : { channel: null })}>{t(`admin.${label}.create`)}</Button>
    </div>
    {loading && <p role="status" className="text-sm text-fg-muted">{t('admin.loading')}</p>}
    {data && <div className="overflow-x-auto rounded-2xl border border-line">
      <table className="w-full whitespace-nowrap text-left text-sm">
        <thead className="border-b border-line bg-fill text-fg-muted"><tr>
          {[t('admin.name'), ...(kind === 'models' ? [t('admin.model.channel'), t('admin.model.modelId'), t('admin.model.uniformCredits')] : [t('admin.channel.provider'), 'Base URL', t('admin.channel.models')]), t('admin.status'), t('admin.action')].map((text) => <th key={text} className="px-4 py-3 font-medium">{text}</th>)}
        </tr></thead>
        <tbody>{items.map((item) => {
          const enabled = 'modelId' in item ? item.models.some((model) => model.enabled) : item.enabled
          const partial = 'modelId' in item && enabled && item.models.some((model) => !model.enabled)
          return <tr key={'modelId' in item ? item.modelId : item.id} className="border-b border-line last:border-0">
            <td className="px-4 py-3">{item.name}</td>
            {'modelId' in item ? <><td className="px-4 py-3"><div className="space-y-1">{item.models.map((model) => <div key={model.id} className={model.enabled ? '' : 'text-fg-muted'}>{data.channels.find((channel) => channel.id === model.channelId)?.name ?? '—'} <span className="tabular-nums text-fg-muted">({model.creditsPerImage})</span></div>)}</div></td><td className="px-4 py-3">{item.modelId}</td><td className="px-4 py-3 tabular-nums">{item.creditsPerImage}</td></> : <>
              <td className="px-4 py-3">{item.provider === 'openai' ? t('apiSettingsTab.openaiCompatibleApi') : getApiProviderDisplayLabel(settings, item.provider)}</td>
              <td className="max-w-xs whitespace-normal break-words px-4 py-3 text-fg-muted">{item.baseUrl}</td>
              <td className="max-w-xs whitespace-normal break-words px-4 py-3">{data.models.filter((model) => model.channelId === item.id).map((model) => `${model.name} (${model.creditsPerImage})`).join(language === 'zh-CN' ? '、' : ', ') || '—'}</td>
            </>}
            <td className="px-4 py-3"><span className={`rounded-lg px-2 py-1 text-xs ${enabled ? 'bg-tint-green text-tone-green' : 'bg-fill text-fg-muted'}`}>{t(partial ? 'admin.model.partiallyEnabled' : enabled ? 'admin.announcement.enabled' : 'admin.announcement.disabled')}</span></td>
            <td className="px-4 py-2"><div className="flex items-center gap-2">
              <Button disabled={busyId !== null || loading} onClick={() => setEditing('modelId' in item ? { model: item } : { channel: item })}>{t('admin.user.edit')}</Button>
              <Button variant={enabled ? 'danger-soft' : 'secondary'} disabled={busyId !== null || loading} onClick={() => void change(item)}>{t(enabled ? 'admin.user.disable' : 'admin.user.enable')}</Button>
              <Button variant="danger-soft" disabled={busyId !== null || loading} onClick={() => setConfirmDialog({ title: t(`admin.${label}.delete`), message: t(`admin.${label}.deleteConfirm`, { name: item.name }), tone: 'danger', action: () => change(item, true) })}>{t('common.delete')}</Button>
            </div></td>
          </tr>})}</tbody>
      </table>
      {!items.length && <p className="p-8 text-center text-sm text-fg-muted">{t('admin.empty')}</p>}
    </div>}
    {editing && 'model' in editing && data && <ModelEditModal item={editing.model} channels={data.channels} session={session} onSessionChange={onSessionChange} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); setRevision((value) => value + 1) }} />}
    {editing && 'channel' in editing && data && <ChannelEditModal item={editing.channel} models={data.models} modelDefaults={data.modelDefaults} session={session} onSessionChange={onSessionChange} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); setRevision((value) => value + 1) }} />}
  </div>
}
