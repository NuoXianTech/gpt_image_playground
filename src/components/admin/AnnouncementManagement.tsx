import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AccountSession, ManagedAnnouncement } from '../../types'
import { AdminApiError, adminErrorMessage, adminRequest } from '../../lib/adminApi'
import { getAppBase } from '../../lib/appBase'
import { localizeAnnouncement, parseAnnouncements } from '../../lib/announcements'
import { t, useLanguage } from '../../lib/i18n'
import { useStore } from '../../store'
import { useDialogLayer } from '../../hooks/useDialogLayer'
import AnnouncementCard from '../AnnouncementCard'
import Button from '../Button'
import { SETTING_CARD_CLASS } from '../settings/settingFields'
import AnnouncementEditModal from './AnnouncementEditModal'

function AnnouncementPreview({ item, onClose }: { item: ManagedAnnouncement; onClose: () => void }) {
  const language = useLanguage()
  const layer = useDialogLayer(onClose)
  const announcement = localizeAnnouncement(parseAnnouncements([item], getAppBase())[0], language)
  return createPortal(<AnnouncementCard announcement={announcement} close={onClose} next={onClose} />, layer)
}

export default function AnnouncementManagement({ session, refresh, onSessionChange }: { session: AccountSession; refresh: number; onSessionChange: (session: AccountSession | null) => void }) {
  const [items, setItems] = useState<ManagedAnnouncement[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [editing, setEditing] = useState<{ item: ManagedAnnouncement | null } | null>(null)
  const [preview, setPreview] = useState<ManagedAnnouncement | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    void adminRequest<ManagedAnnouncement[]>('admin/announcements', { signal: controller.signal })
      .then(setItems)
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        if (err instanceof AdminApiError && err.status === 401) onSessionChange(null)
        setError(adminErrorMessage(err))
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [refresh, revision, onSessionChange])

  const change = async (item: ManagedAnnouncement, remove = false) => {
    if (busyId || loading) return
    setBusyId(item.id)
    setError('')
    try {
      await adminRequest(`admin/announcements/${encodeURIComponent(item.id)}${remove ? '/delete' : ''}`, { body: remove ? {} : { enabled: !item.enabled }, csrfToken: session.csrfToken ?? undefined })
      setRevision((value) => value + 1)
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 401) onSessionChange(null)
      setError(adminErrorMessage(err))
    } finally { setBusyId(null) }
  }

  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-fg-muted">{t('admin.announcement.description')}</p>
      <Button variant="primary" disabled={loading || busyId !== null} onClick={() => setEditing({ item: null })}>{t('admin.announcement.create')}</Button>
    </div>
    {error && <p role="alert" className="rounded-xl bg-tint-red px-4 py-3 text-sm text-tone-red">{error}</p>}
    {loading && <p role="status" className="text-sm text-fg-muted">{t('admin.loading')}</p>}
    {items.length ? items.map((item) => <article key={item.id} className={`${SETTING_CARD_CLASS} space-y-4`}>
      <div className="flex flex-wrap items-center justify-between gap-3"><h3 className="min-w-0 break-words text-sm font-semibold text-fg">{item.title}</h3><span className={`rounded-lg px-2 py-1 text-xs ${item.enabled ? 'bg-tint-green text-tone-green' : 'bg-fill text-fg-muted'}`}>{t(item.enabled ? 'admin.announcement.enabled' : 'admin.announcement.disabled')}</span></div>
      <p className="line-clamp-2 whitespace-pre-wrap break-words text-sm text-fg-muted">{item.content}</p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => setPreview(item)}>{t('admin.announcement.preview')}</Button>
        <Button disabled={busyId !== null || loading} onClick={() => setEditing({ item })}>{t('admin.user.edit')}</Button>
        <Button disabled={busyId !== null || loading} onClick={() => void change(item)}>{t(item.enabled ? 'admin.user.disable' : 'admin.user.enable')}</Button>
        <Button variant="danger-soft" disabled={busyId !== null || loading} onClick={() => setConfirmDialog({ title: t('admin.announcement.delete'), message: t('admin.announcement.deleteConfirm', { title: item.title }), tone: 'danger', action: () => change(item, true) })}>{t('common.delete')}</Button>
      </div>
    </article>) : !loading && <p className="py-12 text-center text-sm text-fg-muted">{t('admin.empty')}</p>}
    {editing && <AnnouncementEditModal key={editing.item?.id ?? 'new'} item={editing.item} session={session} onSessionChange={onSessionChange} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); setRevision((value) => value + 1) }} />}
    {preview && <AnnouncementPreview item={preview} onClose={() => setPreview(null)} />}
  </div>
}
