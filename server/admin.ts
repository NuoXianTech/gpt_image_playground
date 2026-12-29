import type { DatabaseSync } from 'node:sqlite'
import type { Express, RequestHandler } from 'express'
import type { AccountUser } from './types.ts'
import { hashPassword, normalizeEmail } from './auth.ts'
import { inTransaction } from './database.ts'
import { encryptSecret } from './secrets.ts'
import { readSiteSettings, readUserGenerationLimit } from './siteSettings.ts'
import { MAX_CREDIT_CHANGE, readCreditSettings } from './credits.ts'
import { readGenerationCatalog } from './generation.ts'

export function registerAdminRoutes(app: Express, opts: { db: DatabaseSync; requireCsrf: RequestHandler; secretKey: Buffer }) {
  const db = opts.db
  app.get('/api/admin/settings', (_req, res) => res.json(readSiteSettings(db)))
  app.post('/api/admin/settings', opts.requireCsrf, (req, res) => {
    const body = req.body
    const smtp = body?.smtp
    if (!body || typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 80 || typeof body.allowRegistration !== 'boolean'
      || !Number.isSafeInteger(body.dailyCredits) || body.dailyCredits < 0 || body.dailyCredits > MAX_CREDIT_CHANGE
      || !Number.isSafeInteger(body.generationConcurrency) || body.generationConcurrency < 1 || body.generationConcurrency > 1000
      || !Number.isSafeInteger(body.imageRetentionHours) || body.imageRetentionHours < 1 || body.imageRetentionHours > 720
      || !Number.isSafeInteger(body.userGenerationConcurrency) || body.userGenerationConcurrency < 1 || body.userGenerationConcurrency > 1000
      || typeof body.preferredChannelId !== 'string' || (body.preferredChannelId !== '' && !readGenerationCatalog(db).some((channel) => channel.id === body.preferredChannelId))
      || !smtp || typeof smtp.host !== 'string' || smtp.host.length > 255 || (smtp.host && !/^[a-zA-Z0-9.:-]+$/.test(smtp.host))
      || !Number.isInteger(smtp.port) || smtp.port < 1 || smtp.port > 65535 || typeof smtp.secure !== 'boolean'
      || typeof smtp.username !== 'string' || smtp.username.length > 254 || typeof smtp.from !== 'string' || (smtp.from && !normalizeEmail(smtp.from))
      || (smtp.password !== undefined && (typeof smtp.password !== 'string' || smtp.password.length > 1024))
      || (smtp.clearPassword !== undefined && typeof smtp.clearPassword !== 'boolean') || (smtp.clearPassword && smtp.password)) {
      res.status(400).json({ error: 'invalid_input' })
      return
    }
    const requireEmailVerification = body.requireEmailVerification ?? readSiteSettings(db).requireEmailVerification
    if ((body.requireEmailVerification !== undefined && typeof body.requireEmailVerification !== 'boolean') || (requireEmailVerification && (!smtp.host || !smtp.from))) {
      res.status(400).json({ error: 'invalid_input' })
      return
    }
    const encrypted = smtp.password ? encryptSecret(smtp.password, opts.secretKey) : null
    inTransaction(db, () => {
      const previousCredits = readCreditSettings(db).dailyCredits
      db.prepare("INSERT INTO app_meta VALUES ('daily_credits', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(body.dailyCredits))
      db.prepare("INSERT INTO app_meta VALUES ('generation_concurrency', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(body.generationConcurrency))
      db.prepare("INSERT INTO app_meta VALUES ('image_retention_hours', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(body.imageRetentionHours))
      db.prepare("INSERT INTO app_meta VALUES ('user_generation_concurrency', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(body.userGenerationConcurrency))
      db.prepare("INSERT INTO app_meta VALUES ('email_verification_required', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(requireEmailVerification))
      db.prepare("INSERT INTO app_meta VALUES ('preferred_generation_channel', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(body.preferredChannelId)
      db.prepare(`UPDATE site_settings SET name = ?, allow_registration = ?,
        smtp_host = ?, smtp_port = ?, smtp_secure = ?, smtp_username = ?, smtp_from = ?,
        smtp_password = CASE WHEN ? THEN '' WHEN ? IS NOT NULL THEN ? ELSE smtp_password END WHERE id = 1`).run(
        body.name.trim(), Number(body.allowRegistration), smtp.host.trim(), smtp.port, Number(smtp.secure), smtp.username.trim(), smtp.from.trim(), Number(Boolean(smtp.clearPassword)), encrypted, encrypted,
      )
      db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run((res.locals.user as AccountUser).id, 'site.update', req.ip ?? 'unknown', Date.now(), body.name.trim())
      if (previousCredits !== body.dailyCredits) db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run((res.locals.user as AccountUser).id, 'credit.settings', req.ip ?? 'unknown', Date.now(), String(body.dailyCredits))
    })
    res.json(readSiteSettings(db))
  })

  app.post('/api/admin/users/:id', opts.requireCsrf, async (req, res) => {
    const body = req.body
    if (!body || typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 80
      || !['admin', 'user'].includes(body.role) || !['active', 'disabled'].includes(body.status)
      || (body.password !== undefined && (typeof body.password !== 'string' || body.password.length < 12 || body.password.length > 128))
      || (body.generationConcurrency !== undefined && body.generationConcurrency !== null && (!Number.isSafeInteger(body.generationConcurrency) || body.generationConcurrency < 1 || body.generationConcurrency > 1000))
      || Object.keys(body).some((key) => !['name', 'role', 'status', 'password', 'generationConcurrency'].includes(key))) {
      res.status(400).json({ error: 'invalid_input' })
      return
    }
    const hash = body.password ? await hashPassword(body.password) : null
    const result = inTransaction(db, () => {
      const actor = db.prepare('SELECT role, status FROM users WHERE id = ?').get((res.locals.user as AccountUser).id)
      if (!actor || actor.role !== 'admin' || actor.status !== 'active') return 'forbidden'
      const row = db.prepare('SELECT id, email, name, role, status, created_at AS createdAt FROM users WHERE id = ?').get(req.params.id as string) as AccountUser | undefined
      if (!row) return 'not_found'
      const changedAccess = row.role !== body.role || row.status !== body.status
      if (row.role === 'admin' && row.status === 'active' && (body.role !== 'admin' || body.status !== 'active')) {
        const count = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND status = 'active'").get()!
        if (Number(count.n) <= 1) return 'last_admin'
      }
      if (row.id === (res.locals.user as AccountUser).id && (changedAccess || hash)) return 'cannot_modify_self'
      db.prepare('UPDATE users SET name = ?, role = ?, status = ?, password_hash = COALESCE(?, password_hash) WHERE id = ?').run(body.name.trim(), body.role, body.status, hash, row.id)
      if (body.generationConcurrency === null) db.prepare('DELETE FROM app_meta WHERE key = ?').run(`user_generation_concurrency:${row.id}`)
      else if (body.generationConcurrency !== undefined) db.prepare('INSERT INTO app_meta VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(`user_generation_concurrency:${row.id}`, String(body.generationConcurrency))
      if (changedAccess || hash) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.id)
      db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run((res.locals.user as AccountUser).id, 'user.update', req.ip ?? 'unknown', Date.now(), row.email)
      if (hash) db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run((res.locals.user as AccountUser).id, 'user.password_reset', req.ip ?? 'unknown', Date.now(), row.email)
      return { ...row, name: body.name.trim(), role: body.role as AccountUser['role'], status: body.status as AccountUser['status'], generationConcurrency: readUserGenerationLimit(db, row.id).generationConcurrency }
    })
    if (typeof result === 'string') {
      res.status(result === 'not_found' ? 404 : 403).json({ error: result })
      return
    }
    res.json(result)
  })
}
