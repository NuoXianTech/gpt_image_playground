import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { Express, RequestHandler } from 'express'
import type { AccountUser, ManagedAnnouncement } from './types.ts'
import { inTransaction } from './database.ts'
import { DEFAULT_ANNOUNCEMENTS } from './defaultAnnouncements.ts'
import { isAnnouncementConditionValid } from './announcementConditions.ts'

export function readAnnouncements(db: DatabaseSync): ManagedAnnouncement[] {
  const row = db.prepare("SELECT value FROM app_meta WHERE key = 'announcements'").get()
  if (row) return JSON.parse(row.value as string) as ManagedAnnouncement[]
  const legacy = db.prepare('SELECT announcement FROM site_settings WHERE id = 1').get()!.announcement as string
  const items = legacy.trim()
    ? [{ id: 'site-announcement', title: '网站公告', content: legacy, enabled: true, locales: { en: { title: 'Site announcement' } } }, ...DEFAULT_ANNOUNCEMENTS]
    : DEFAULT_ANNOUNCEMENTS
  db.prepare("INSERT INTO app_meta (key, value) VALUES ('announcements', ?)").run(JSON.stringify(items))
  return items
}

function isMediaSourceValid(src: unknown) {
  if (typeof src !== 'string' || !src.trim() || src.length > 500 || src.startsWith('/') || /[\\\x00-\x1f]/.test(src)) return false
  try {
    return new URL(src, 'https://announcement.invalid/').origin === 'https://announcement.invalid'
  } catch { return false }
}

function normalizeInput(raw: unknown, previous?: ManagedAnnouncement): ManagedAnnouncement | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const input = raw as Record<string, unknown>
  if (Object.keys(input).some((key) => !['title', 'content', 'note', 'enabled', 'action', 'media', 'locales', 'when'].includes(key))) return null
  const item = { ...previous, ...input }
  if (item.action === null) delete item.action
  if (item.media === null) delete item.media
  if (item.when === null) delete item.when
  if (!isAnnouncementConditionValid(item.when)) return null
  if (typeof item.title !== 'string' || !item.title.trim() || item.title.trim().length > 120
    || typeof item.content !== 'string' || !item.content.trim() || item.content.length > 5000 || typeof item.enabled !== 'boolean'
    || (item.note !== undefined && (typeof item.note !== 'string' || item.note.length > 1000))) return null
  if (item.action !== undefined) {
    if (!item.action || typeof item.action !== 'object' || Array.isArray(item.action)) return null
    const action = item.action as Record<string, unknown>
    if (typeof action.label !== 'string' || !action.label.trim() || action.label.length > 80 || typeof action.url !== 'string' || action.url.length > 2000) return null
    try {
      const url = new URL(action.url)
      if (!['http:', 'https:'].includes(url.protocol)) return null
    } catch { return null }
  }
  if (item.media !== undefined) {
    if (!item.media || typeof item.media !== 'object' || Array.isArray(item.media)) return null
    const media = item.media as Record<string, unknown>
    if (!['html', 'image'].includes(String(media.type)) || !isMediaSourceValid(media.src)
      || typeof media.aspectRatio !== 'string' || !/^\d+(?:\.\d+)?\s*[/:]\s*\d+(?:\.\d+)?$/.test(media.aspectRatio)) return null
    const ratio = media.aspectRatio.split(/[/:]/).map(Number)
    if (ratio.length !== 2 || ratio.some((value) => !Number.isFinite(value) || value <= 0)) return null
  }
  if (item.locales !== undefined) {
    if (!item.locales || typeof item.locales !== 'object' || Array.isArray(item.locales)) return null
    const languages = Object.keys(item.locales)
    if (languages.length > 20 || new Set(languages.map((language) => language.toLowerCase())).size !== languages.length) return null
    for (const [language, rawLocale] of Object.entries(item.locales)) {
      if (language.length > 35 || !/^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/.test(language) || !rawLocale || typeof rawLocale !== 'object' || Array.isArray(rawLocale)) return null
      for (const [key, value] of Object.entries(rawLocale)) {
        if (!['title', 'content', 'note', 'actionLabel', 'mediaSrc'].includes(key) || typeof value !== 'string' || value.length > (key === 'content' ? 5000 : key === 'note' ? 1000 : key === 'title' ? 120 : key === 'actionLabel' ? 80 : 500)) return null
        if (key === 'mediaSrc' && value.trim() && !isMediaSourceValid(value)) return null
      }
    }
  }
  return { ...item, id: previous?.id ?? randomUUID(), title: item.title.trim() } as ManagedAnnouncement
}

export function registerAnnouncementRoutes(app: Express, opts: { db: DatabaseSync; requireCsrf: RequestHandler }) {
  const db = opts.db
  app.get('/api/admin/announcements', (_req, res) => res.json(readAnnouncements(db)))
  app.post(['/api/admin/announcements', '/api/admin/announcements/:id'], opts.requireCsrf, (req, res) => {
    const result = inTransaction(db, () => {
      const items = readAnnouncements(db)
      const previous = req.params.id ? items.find((item) => item.id === req.params.id) : undefined
      if (req.params.id && !previous) return 'not_found'
      if (!previous && items.length >= 100) return 'invalid_input'
      const item = normalizeInput(req.body, previous)
      if (!item) return 'invalid_input'
      const next = previous ? items.map((value) => value.id === item.id ? item : value) : [item, ...items]
      db.prepare("UPDATE app_meta SET value = ? WHERE key = 'announcements'").run(JSON.stringify(next))
      db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run((res.locals.user as AccountUser).id, previous ? 'announcement.update' : 'announcement.create', req.ip ?? 'unknown', Date.now(), item.title)
      return item
    })
    if (typeof result === 'string') { res.status(result === 'not_found' ? 404 : 400).json({ error: result }); return }
    res.status(req.params.id ? 200 : 201).json(result)
  })
  app.post('/api/admin/announcements/:id/delete', opts.requireCsrf, (req, res) => {
    const found = inTransaction(db, () => {
      const items = readAnnouncements(db)
      const item = items.find((value) => value.id === req.params.id)
      if (!item) return false
      db.prepare("UPDATE app_meta SET value = ? WHERE key = 'announcements'").run(JSON.stringify(items.filter((value) => value.id !== item.id)))
      db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run((res.locals.user as AccountUser).id, 'announcement.delete', req.ip ?? 'unknown', Date.now(), item.title)
      return true
    })
    if (!found) { res.status(404).json({ error: 'not_found' }); return }
    res.json({ ok: true })
  })
}
