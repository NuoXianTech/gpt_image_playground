import type { AnnouncementLocale } from '../../lib/announcements'
import { t } from '../../lib/i18n'
import Button from '../Button'
import { SETTING_CARD_CLASS, SETTING_INPUT_CLASS } from '../settings/settingFields'

export type AnnouncementLocaleDraft = { code: string; values: AnnouncementLocale }

export default function AnnouncementLocalesFields({ rows, onChange }: { rows: AnnouncementLocaleDraft[]; onChange: (rows: AnnouncementLocaleDraft[]) => void }) {
  return <details open={rows.length > 0} className="space-y-4">
    <summary className="cursor-pointer text-sm text-fg-secondary">{t('admin.announcement.locales')}</summary>
    <p className="text-sm leading-relaxed text-fg-muted">{t('admin.announcement.localesHint')}</p>
    {rows.map((row, idx) => <fieldset key={idx} className={`${SETTING_CARD_CLASS} space-y-4`}>
      <div className="flex items-end gap-3">
        <label className="block min-w-0 flex-1 text-sm font-medium">{t('admin.announcement.localeCode')}
          <input maxLength={35} placeholder="en / zh-CN / en-US" value={row.code} onChange={(event) => onChange(rows.map((value, i) => i === idx ? { ...value, code: event.target.value } : value))} className={`${SETTING_INPUT_CLASS} mt-2`} />
        </label>
        <Button variant="danger-soft" onClick={() => onChange(rows.filter((_value, i) => i !== idx))}>{t('admin.announcement.removeLocale')}</Button>
      </div>
      <label className="block text-sm font-medium">{t('admin.announcement.title')}
        <input aria-label={t('admin.announcement.localeTitle', { language: row.code })} maxLength={120} value={row.values.title ?? ''} onChange={(event) => onChange(rows.map((value, i) => i === idx ? { ...value, values: { ...value.values, title: event.target.value } } : value))} className={`${SETTING_INPUT_CLASS} mt-2`} />
      </label>
      <label className="block text-sm font-medium">{t('admin.announcement.content')}
        <textarea aria-label={t('admin.announcement.localeContent', { language: row.code })} rows={4} maxLength={5000} value={row.values.content ?? ''} onChange={(event) => onChange(rows.map((value, i) => i === idx ? { ...value, values: { ...value.values, content: event.target.value } } : value))} className={`${SETTING_INPUT_CLASS} mt-2 resize-y`} />
      </label>
      <label className="block text-sm font-medium">{t('admin.announcement.note')}
        <textarea aria-label={t('admin.announcement.localeNote', { language: row.code })} rows={2} maxLength={1000} value={row.values.note ?? ''} onChange={(event) => onChange(rows.map((value, i) => i === idx ? { ...value, values: { ...value.values, note: event.target.value } } : value))} className={`${SETTING_INPUT_CLASS} mt-2 resize-y`} />
      </label>
      <label className="block text-sm font-medium">{t('admin.announcement.actionLabel')}
        <input aria-label={t('admin.announcement.localeActionLabel', { language: row.code })} maxLength={80} value={row.values.actionLabel ?? ''} onChange={(event) => onChange(rows.map((value, i) => i === idx ? { ...value, values: { ...value.values, actionLabel: event.target.value } } : value))} className={`${SETTING_INPUT_CLASS} mt-2`} />
      </label>
      <label className="block text-sm font-medium">{t('admin.announcement.mediaSrc')}
        <input aria-label={t('admin.announcement.localeMediaSrc', { language: row.code })} maxLength={500} placeholder="announcements/example.en.html" value={row.values.mediaSrc ?? ''} onChange={(event) => onChange(rows.map((value, i) => i === idx ? { ...value, values: { ...value.values, mediaSrc: event.target.value } } : value))} className={`${SETTING_INPUT_CLASS} mt-2`} />
      </label>
    </fieldset>)}
    <Button disabled={rows.length >= 20} onClick={() => onChange([...rows, { code: rows.some((row) => row.code === 'en') ? '' : 'en', values: {} }])}>{t('admin.announcement.addLocale')}</Button>
  </details>
}
