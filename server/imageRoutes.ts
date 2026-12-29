import type { DatabaseSync } from 'node:sqlite'
import type { Express, RequestHandler } from 'express'
import type { AccountUser, AdminImage, ManagedChannel, ManagedModel } from './types.ts'
import type { createImageStore } from './imageStore.ts'
import { inTransaction } from './database.ts'

export function registerImageRoutes(app: Express, opts: { db: DatabaseSync; requireAuth: RequestHandler; requireAdmin: RequestHandler; requireCsrf: RequestHandler }, store: ReturnType<typeof createImageStore>) {
  const db = opts.db
  app.get('/api/images/:id', opts.requireAuth, (req, res, next) => {
    const user = res.locals.user as AccountUser
    const row = db.prepare(`SELECT i.id, i.mime FROM generation_images i JOIN generation_requests r ON i.request_id = r.id
      WHERE i.id = ? AND i.expires_at > ? AND (r.user_id = ? OR ? = 'admin')`).get(req.params.id as string, Date.now(), user.id, user.role)
    if (!row) { res.status(404).json({ error: 'not_found' }); return }
    const thumb = req.query.thumbnail === '1'
    res.set({
      'Content-Type': thumb ? 'image/webp' : String(row.mime),
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
    })
    res.sendFile(store.path(String(row.id), thumb), { cacheControl: false, lastModified: false }, (err) => {
      if (!err || res.headersSent || res.destroyed) return
      if ('status' in err && err.status === 404) res.status(404).end()
      else next(err)
    })
  })

  app.get('/api/admin/images', opts.requireAuth, opts.requireAdmin, (req, res) => {
    const page = Number(req.query.page ?? 1)
    if (!Number.isSafeInteger(page) || page < 1 || page > 1000000) { res.status(400).json({ error: 'invalid_input' }); return }
    const pageSize = 20
    const now = Date.now()
    const total = db.prepare('SELECT COUNT(*) AS total FROM generation_images WHERE expires_at > ?').get(now)!.total
    const rows = db.prepare(`SELECT i.*, u.email, r.channel, r.model
      FROM generation_images i JOIN generation_requests r ON r.id = i.request_id JOIN users u ON u.id = r.user_id
      WHERE i.expires_at > ? ORDER BY i.created_at DESC, i.rowid DESC LIMIT ? OFFSET ?`).all(now, pageSize, (page - 1) * pageSize)
    const items = rows.map((row): AdminImage => {
      const channel = JSON.parse(String(row.channel)) as ManagedChannel
      const model = JSON.parse(String(row.model)) as ManagedModel
      return {
        id: String(row.id), email: String(row.email), channel: channel.name, model: model.modelId,
        prompt: JSON.parse(String(row.metadata)).prompt, width: Number(row.width), height: Number(row.height),
        format: String(row.mime).slice(6).replace('svg+xml', 'svg') as AdminImage['format'], bytes: Number(row.bytes),
        createdAt: Number(row.created_at), expiresAt: Number(row.expires_at),
      }
    })
    res.json({ items, page, pageSize, total })
  })

  app.post('/api/admin/images/:id/delete', opts.requireAuth, opts.requireAdmin, opts.requireCsrf, (req, res) => {
    const id = req.params.id as string
    const row = db.prepare('SELECT id FROM generation_images WHERE id = ? AND expires_at > ?').get(id, Date.now())
    if (!row) { res.status(404).json({ error: 'not_found' }); return }
    inTransaction(db, () => {
      db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)')
        .run(res.locals.user.id, 'image.delete', req.ip ?? 'unknown', Date.now(), id)
      store.remove(id)
    })
    res.json({ ok: true })
  })
}
