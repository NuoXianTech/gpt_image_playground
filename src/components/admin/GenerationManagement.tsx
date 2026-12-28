import { useEffect, useState } from 'react'
import type { AccountSession, GenerationConfig, ManagedChannel } from '../../types'
import { AdminApiError, adminErrorMessage, adminRequest } from '../../lib/adminApi'
import { t, useLanguage } from '../../lib/i18n'
import { getApiProviderDisplayLabel } from '../../lib/providerDisplay'
import { useStore } from '../../store'
import Button from '../Button'
import ChannelEditModal from './ChannelEditModal'

export default function GenerationManagement({ session, refresh, onSessionChange }: { session: AccountSession; refresh: number; onSessionChange: (session: AccountSession | null) => void }) {
  const language = useLanguage()
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const showToast = useStore((s) => s.showToast)
  const [data, setData] = useState<GenerationConfig | null>(null)
  const [loading, setLoading] = useState(true)
  const [revision, setRevision] = useState(0)
  const [editing, setEditing] = useState<{ channel: ManagedChannel | null } | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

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

  const change = async (item: ManagedChannel, remove = false) => {
    if (busyId || loading) return
    setBusyId(item.id)
    try {
      await adminRequest(`admin/channels/${encodeURIComponent(item.id)}${remove ? '/delete' : ''}`, { body: remove ? {} : { enabled: !item.enabled }, csrfToken: session.csrfToken ?? undefined })
      setRevision((value) => value + 1)
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 401) onSessionChange(null)
      showToast(adminErrorMessage(err), 'error')
    } finally { setBusyId(null) }
  }

  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-fg-muted">{t('admin.channel.description')}</p>
      <Button variant="primary" disabled={loading || busyId !== null || !data} onClick={() => setEditing({ channel: null })}>{t('admin.channel.create')}</Button>
    </div>
    {loading && <p role="status" className="text-sm text-fg-muted">{t('admin.loading')}</p>}
    {data && <div className="overflow-x-auto rounded-2xl border border-line">
      <table className="w-full whitespace-nowrap text-left text-sm">
        <thead className="border-b border-line bg-fill text-fg-muted"><tr>
          {[t('admin.name'), t('common.providerType'), 'Base URL', t('admin.channel.models'), t('admin.status'), t('admin.action')].map((text) => <th key={text} className="px-4 py-3 font-medium">{text}</th>)}
        </tr></thead>
        <tbody>{data.channels.map((item) => <tr key={item.id} className="border-b border-line last:border-0">
          <td className="px-4 py-3">{item.name}</td>
          <td className="px-4 py-3 text-fg-muted">{getApiProviderDisplayLabel({ customProviders: [] }, item.provider)}</td>
          <td className="max-w-xs whitespace-normal break-words px-4 py-3 text-fg-muted">{item.baseUrl}</td>
          <td className="max-w-xs whitespace-normal break-words px-4 py-3">{data.models.filter((model) => model.channelId === item.id).map((model) => `${model.name} (${model.creditsPerImage})`).join(language === 'zh-CN' ? '、' : ', ') || '—'}</td>
          <td className="px-4 py-3"><span className={`rounded-lg px-2 py-1 text-xs ${item.enabled ? 'bg-tint-green text-tone-green' : 'bg-fill text-fg-muted'}`}>{t(item.enabled ? 'admin.announcement.enabled' : 'admin.announcement.disabled')}</span></td>
          <td className="px-4 py-2"><div className="flex items-center gap-2">
            <Button disabled={busyId !== null || loading} onClick={() => setEditing({ channel: item })}>{t('admin.user.edit')}</Button>
            <Button variant={item.enabled ? 'danger-soft' : 'secondary'} disabled={busyId !== null || loading} onClick={() => void change(item)}>{t(item.enabled ? 'admin.user.disable' : 'admin.user.enable')}</Button>
            <Button variant="danger-soft" disabled={busyId !== null || loading} onClick={() => setConfirmDialog({ title: t('admin.channel.delete'), message: t('admin.channel.deleteConfirm', { name: item.name }), tone: 'danger', action: () => change(item, true) })}>{t('common.delete')}</Button>
          </div></td>
        </tr>)}</tbody>
      </table>
      {!data.channels.length && <p className="p-8 text-center text-sm text-fg-muted">{t('admin.empty')}</p>}
    </div>}
    {editing && data && <ChannelEditModal item={editing.channel} models={data.models} session={session} onSessionChange={onSessionChange} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); setRevision((value) => value + 1) }} />}
  </div>
}
