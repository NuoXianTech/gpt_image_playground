import { useState } from 'react'
import type { FormEvent } from 'react'
import type { AccountSession, ManagedAnnouncement } from '../../types'
import { AdminApiError, adminErrorMessage, adminRequest } from '../../lib/adminApi'
import { t } from '../../lib/i18n'
import AppModal from '../AppModal'
import Button from '../Button'
import { Switch } from '../Switch'
import { SettingRow, SETTING_INPUT_CLASS } from '../settings/settingFields'
import { isAnnouncementConditionValid } from '../../../server/announcementConditions'
import AnnouncementLocalesFields from './AnnouncementLocalesFields'
import type { AnnouncementLocaleDraft } from './AnnouncementLocalesFields'

export default function AnnouncementEditModal({ item, session, onClose, onSaved, onSessionChange }: { item: ManagedAnnouncement | null; session: AccountSession; onClose: () => void; onSaved: () => void; onSessionChange: (session: AccountSession | null) => void }) {
  const [draft, setDraft] = useState({
    title: item?.title ?? '', content: item?.content ?? '', note: item?.note ?? '', enabled: item?.enabled ?? true,
    when: item?.when === undefined ? '' : JSON.stringify(item.when, null, 2),
    actionLabel: item?.action?.label ?? '', actionUrl: item?.action?.url ?? '',
    mediaSrc: item?.media?.src ?? '', mediaType: item?.media?.type ?? 'image', aspectRatio: item?.media?.aspectRatio ?? '16/9',
  })
  const [locales, setLocales] = useState<AnnouncementLocaleDraft[]>(() => Object.entries(item?.locales ?? {}).map(([code, values]) => ({ code, values })))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    if (!draft.title.trim() || !draft.content.trim() || Boolean(draft.actionUrl.trim()) !== Boolean(draft.actionLabel.trim())) { setError(t('admin.errors.invalid_input')); return }
    let when: unknown
    try { when = draft.when.trim() ? JSON.parse(draft.when) : undefined } catch { setError(t('admin.announcement.invalidConditionJson')); return }
    if (!isAnnouncementConditionValid(when)) { setError(t('admin.announcement.invalidCondition')); return }
    const codes = locales.map((row) => row.code.trim())
    if (codes.some((code) => !/^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/.test(code)) || new Set(codes.map((code) => code.toLowerCase())).size !== codes.length) { setError(t('admin.announcement.invalidLocales')); return }
    setBusy(true)
    setError('')
    try {
      await adminRequest(`admin/announcements${item ? `/${encodeURIComponent(item.id)}` : ''}`, {
        body: {
          title: draft.title, content: draft.content, note: draft.note, enabled: draft.enabled,
          when: when ?? null,
          locales: Object.fromEntries(locales.map((row) => [row.code.trim(), row.values])),
          action: draft.actionUrl.trim() ? { label: draft.actionLabel.trim(), url: draft.actionUrl.trim() } : null,
          media: draft.mediaSrc.trim() ? { type: draft.mediaType, src: draft.mediaSrc.trim(), aspectRatio: draft.aspectRatio } : null,
        },
        csrfToken: session.csrfToken ?? undefined,
      })
      onSaved()
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 401) onSessionChange(null)
      setError(adminErrorMessage(err))
    } finally { setBusy(false) }
  }

  return <AppModal title={t(item ? 'admin.announcement.edit' : 'admin.announcement.create')} onClose={onClose} busy={busy} className="max-w-xl">
    <form noValidate onSubmit={save}>
      <fieldset disabled={busy} className="space-y-4">
        <label className="block text-sm font-medium">{t('admin.announcement.title')}
          <input autoFocus maxLength={120} value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} className={`${SETTING_INPUT_CLASS} mt-2`} />
        </label>
        <label className="block text-sm font-medium">{t('admin.announcement.content')}
          <textarea rows={5} maxLength={5000} placeholder={t('admin.announcement.contentHint')} value={draft.content} onChange={(event) => setDraft({ ...draft, content: event.target.value })} className={`${SETTING_INPUT_CLASS} mt-2 resize-y`} />
        </label>
        <label className="block text-sm font-medium">{t('admin.announcement.note')}
          <textarea rows={2} maxLength={1000} value={draft.note} onChange={(event) => setDraft({ ...draft, note: event.target.value })} className={`${SETTING_INPUT_CLASS} mt-2 resize-y`} />
        </label>
        <SettingRow label={t('admin.announcement.enabled')} control={<Switch checked={draft.enabled} onChange={(enabled) => setDraft({ ...draft, enabled })} label={t('admin.announcement.enabled')} disabled={busy} />} />
        <details open={item?.when !== undefined} className="space-y-4">
          <summary className="cursor-pointer text-sm text-fg-secondary">{t('admin.announcement.conditions')}</summary>
          <label className="block text-sm font-medium">{t('admin.announcement.conditionJson')}
            <textarea rows={5} maxLength={8000} spellCheck={false} placeholder={'{ "all": [{ "language": ["zh-CN", "en"] }, { "imageCount": { "gte": 10 } }] }'} value={draft.when} onChange={(event) => setDraft({ ...draft, when: event.target.value })} className={`${SETTING_INPUT_CLASS} mt-2 resize-y font-mono`} />
          </label>
          <p className="text-sm leading-relaxed text-fg-muted">{t('admin.announcement.conditionsHint')}</p>
        </details>
        <AnnouncementLocalesFields rows={locales} onChange={setLocales} />
        <details className="space-y-4">
          <summary className="cursor-pointer text-sm text-fg-secondary">{t('admin.announcement.mediaAndAction')}</summary>
          <label className="block text-sm font-medium">{t('admin.announcement.mediaSrc')}
            <input maxLength={500} placeholder="announcements/example.html" value={draft.mediaSrc} onChange={(event) => setDraft({ ...draft, mediaSrc: event.target.value })} className={`${SETTING_INPUT_CLASS} mt-2`} />
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block text-sm font-medium">{t('admin.announcement.mediaType')}
              <select value={draft.mediaType} onChange={(event) => setDraft({ ...draft, mediaType: event.target.value as 'image' | 'html' })} className={`${SETTING_INPUT_CLASS} mt-2`}><option value="image">{t('admin.announcement.image')}</option><option value="html">HTML</option></select>
            </label>
            <label className="block text-sm font-medium">{t('admin.announcement.aspectRatio')}
              <input maxLength={30} placeholder="16/9" value={draft.aspectRatio} onChange={(event) => setDraft({ ...draft, aspectRatio: event.target.value })} className={`${SETTING_INPUT_CLASS} mt-2`} />
            </label>
          </div>
          <label className="block text-sm font-medium">{t('admin.announcement.actionLabel')}
            <input maxLength={80} value={draft.actionLabel} onChange={(event) => setDraft({ ...draft, actionLabel: event.target.value })} className={`${SETTING_INPUT_CLASS} mt-2`} />
          </label>
          <label className="block text-sm font-medium">{t('admin.announcement.actionUrl')}
            <input maxLength={2000} placeholder="https://example.com" value={draft.actionUrl} onChange={(event) => setDraft({ ...draft, actionUrl: event.target.value })} className={`${SETTING_INPUT_CLASS} mt-2`} />
          </label>
        </details>
        {error && <p role="alert" className="rounded-xl bg-tint-red px-3 py-2 text-sm text-tone-red">{error}</p>}
        <div className="flex justify-end gap-3"><Button onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" variant="primary">{t(busy ? 'admin.saving' : 'admin.save')}</Button></div>
      </fieldset>
    </form>
  </AppModal>
}
