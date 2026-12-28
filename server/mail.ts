import { randomInt } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { createTransport } from 'nodemailer'
import type { Express, RequestHandler } from 'express'
import type { AccountUser } from './types.ts'
import { hashPassword, hashToken, normalizeEmail } from './auth.ts'
import { inTransaction } from './database.ts'
import { decryptSecret } from './secrets.ts'
import { readSiteSettings } from './siteSettings.ts'

type EmailPurpose = 'register' | 'verify' | 'reset'
type EmailCode = { hash: string; expiresAt: number; attempts: number; userId?: string; passwordHash?: string }

export async function sendMail(db: DatabaseSync, secretKey: Buffer, to: string, subject: string, text: string) {
  const settings = readSiteSettings(db)
  if (!settings.emailEnabled) throw new Error('mail_not_configured')
  const password = db.prepare('SELECT smtp_password FROM site_settings WHERE id = 1').get()!.smtp_password as string
  const local = ['localhost', '127.0.0.1', '::1'].includes(settings.smtp.host)
  const transport = createTransport({
    host: settings.smtp.host,
    port: settings.smtp.port,
    secure: settings.smtp.secure,
    requireTLS: !local && !settings.smtp.secure,
    ...(settings.smtp.username ? { auth: { user: settings.smtp.username, pass: password ? decryptSecret(password, secretKey) : '' } } : {}),
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
    disableFileAccess: true,
    disableUrlAccess: true,
  })
  try {
    const result = await transport.sendMail({ from: { name: settings.name, address: settings.smtp.from }, to, subject, text })
    if (!result.accepted.length || result.rejected.length) throw new Error('mail_delivery_failed')
  } finally {
    transport.close()
  }
}

function codeKey(email: string, purpose: EmailPurpose) {
  return `email_code:${purpose}:${hashToken(email)}`
}

// 调用方在同一事务内完成验证码消费和账号修改，避免并发重复使用。
export function consumeEmailCode(db: DatabaseSync, email: string, purpose: EmailPurpose, code: unknown, user?: { id: string; passwordHash?: string }) {
  const key = codeKey(email, purpose)
  const row = db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key)
  if (!row) return false
  const saved = JSON.parse(row.value as string) as EmailCode
  if (saved.expiresAt <= Date.now() || saved.attempts >= 5 || (user && (saved.userId !== user.id || saved.passwordHash !== user.passwordHash))) {
    db.prepare('DELETE FROM app_meta WHERE key = ?').run(key)
    return false
  }
  if (typeof code !== 'string' || !/^\d{8}$/.test(code) || hashToken(`${key}:${code}`) !== saved.hash) {
    saved.attempts++
    if (saved.attempts >= 5) db.prepare('DELETE FROM app_meta WHERE key = ?').run(key)
    else db.prepare('UPDATE app_meta SET value = ? WHERE key = ?').run(JSON.stringify(saved), key)
    return false
  }
  db.prepare('DELETE FROM app_meta WHERE key = ?').run(key)
  return true
}

export function markEmailVerified(db: DatabaseSync, user: { id: string; email: string }) {
  db.prepare('INSERT INTO app_meta VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(`email_verified:${user.id}`, user.email)
}

function allowMail(db: DatabaseSync, ip: string, email: string) {
  const now = Date.now()
  return inTransaction(db, () => {
    db.prepare('DELETE FROM auth_limits WHERE expires_at <= ?').run(now)
    const keys = [
      { key: hashToken(`mail:ip:${ip}`), limit: 20, age: 60 * 60 * 1000 },
      { key: hashToken(`mail:email:${email}`), limit: 5, age: 60 * 60 * 1000 },
      { key: hashToken(`mail:cooldown:${email}`), limit: 1, age: 60 * 1000 },
    ]
    for (const item of keys) {
      const row = db.prepare('SELECT attempts FROM auth_limits WHERE key = ?').get(item.key)
      if (row && Number(row.attempts) >= item.limit) return false
    }
    for (const item of keys) db.prepare('INSERT INTO auth_limits VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET attempts = attempts + 1').run(item.key, now + item.age)
    return true
  })
}

async function issueEmailCode(db: DatabaseSync, secretKey: Buffer, email: string, purpose: EmailPurpose, language: unknown, user?: { id: string; passwordHash?: string }) {
  const key = codeKey(email, purpose)
  const code = String(randomInt(10000000, 100000000))
  const value = JSON.stringify({ hash: hashToken(`${key}:${code}`), expiresAt: Date.now() + 10 * 60 * 1000, attempts: 0, userId: user?.id, passwordHash: user?.passwordHash } satisfies EmailCode)
  db.prepare("DELETE FROM app_meta WHERE key LIKE 'email_code:%' AND CAST(json_extract(value, '$.expiresAt') AS INTEGER) <= ?").run(Date.now())
  db.prepare('INSERT INTO app_meta VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
  const english = language === 'en'
  const name = readSiteSettings(db).name
  const action = purpose === 'reset' ? (english ? 'Reset password' : '重置密码') : (english ? 'Verify email' : '验证邮箱')
  try {
    await sendMail(db, secretKey, email, `${name} · ${action}`, english
      ? `${action} code: ${code}\n\nThis code expires in 10 minutes and can only be used once. If you did not request it, ignore this email.`
      : `${action}验证码：${code}\n\n验证码在 10 分钟内有效，仅可使用一次。如果不是您本人操作，请忽略此邮件。`)
  } catch (err) {
    db.prepare('DELETE FROM app_meta WHERE key = ? AND value = ?').run(key, value)
    throw err
  }
}

export function registerEmailRoutes(app: Express, opts: { db: DatabaseSync; secretKey: Buffer; requireAuth: RequestHandler; requireCsrf: RequestHandler }) {
  const db = opts.db
  app.post('/api/auth/email-code', async (req, res) => {
    const email = normalizeEmail(req.body?.email)
    const purpose = req.body?.purpose
    if (!email || !['register', 'reset'].includes(purpose) || Object.keys(req.body).some((key) => !['email', 'purpose', 'language'].includes(key))) {
      res.status(400).json({ error: 'invalid_input' })
      return
    }
    const settings = readSiteSettings(db)
    if (!settings.emailEnabled) { res.status(503).json({ error: 'mail_not_configured' }); return }
    if (purpose === 'register' && (!settings.allowRegistration || !db.prepare("SELECT 1 FROM app_meta WHERE key = 'admin_initialized'").get())) {
      res.status(403).json({ error: 'registration_disabled' })
      return
    }
    if (!allowMail(db, req.ip ?? 'unknown', email)) { res.set('Retry-After', '60').status(429).json({ error: 'too_many_attempts' }); return }
    const user = db.prepare('SELECT id, password_hash AS passwordHash, status FROM users WHERE email = ?').get(email) as { id: string; passwordHash: string; status: string } | undefined
    if ((purpose === 'register' && user) || (purpose === 'reset' && (!user || user.status !== 'active'))) { res.json({ ok: true }); return }
    try {
      await issueEmailCode(db, opts.secretKey, email, purpose, req.body.language, user)
      db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run(user?.id ?? null, 'mail.code_sent', req.ip ?? 'unknown', Date.now(), purpose)
    } catch {
      console.warn('验证码邮件发送失败')
      db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run(null, 'mail.failed', req.ip ?? 'unknown', Date.now(), purpose)
      if (purpose === 'register') { res.status(502).json({ error: 'mail_delivery_failed' }); return }
    }
    res.json({ ok: true })
  })

  app.get('/api/auth/email', opts.requireAuth, (_req, res) => {
    const user = res.locals.user as AccountUser
    const verified = db.prepare('SELECT value FROM app_meta WHERE key = ?').get(`email_verified:${user.id}`)?.value === user.email
    res.json({ verified, available: readSiteSettings(db).emailEnabled })
  })
  app.post('/api/auth/email/send', opts.requireAuth, opts.requireCsrf, async (req, res) => {
    const user = res.locals.user as AccountUser
    if (!readSiteSettings(db).emailEnabled) { res.status(503).json({ error: 'mail_not_configured' }); return }
    if (!allowMail(db, req.ip ?? 'unknown', user.email)) { res.set('Retry-After', '60').status(429).json({ error: 'too_many_attempts' }); return }
    try {
      await issueEmailCode(db, opts.secretKey, user.email, 'verify', req.body?.language, { id: user.id })
      db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run(user.id, 'mail.code_sent', req.ip ?? 'unknown', Date.now(), 'verify')
      res.json({ ok: true })
    } catch {
      console.warn('邮箱验证邮件发送失败')
      db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run(user.id, 'mail.failed', req.ip ?? 'unknown', Date.now(), 'verify')
      res.status(502).json({ error: 'mail_delivery_failed' })
    }
  })
  app.post('/api/auth/email/verify', opts.requireAuth, opts.requireCsrf, (req, res) => {
    const user = res.locals.user as AccountUser
    const ok = inTransaction(db, () => {
      if (!consumeEmailCode(db, user.email, 'verify', req.body?.code, { id: user.id })) return false
      markEmailVerified(db, user)
      db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at) VALUES (?, ?, ?, ?)').run(user.id, 'auth.email_verified', req.ip ?? 'unknown', Date.now())
      return true
    })
    res.status(ok ? 200 : 400).json(ok ? { ok: true } : { error: 'invalid_email_code' })
  })
  app.post('/api/auth/reset-password', async (req, res) => {
    const email = normalizeEmail(req.body?.email)
    const password = req.body?.password
    const code = req.body?.code
    if (!email || typeof password !== 'string' || password.length < 12 || password.length > 128 || typeof code !== 'string' || !/^\d{8}$/.test(code)
      || Object.keys(req.body).some((key) => !['email', 'password', 'code'].includes(key))) {
      res.status(400).json({ error: 'invalid_input' })
      return
    }
    const user = db.prepare('SELECT id, password_hash AS passwordHash, status FROM users WHERE email = ?').get(email) as { id: string; passwordHash: string; status: string } | undefined
    const hash = await hashPassword(password)
    const ok = inTransaction(db, () => {
      const current = user ? db.prepare('SELECT password_hash, status FROM users WHERE id = ?').get(user.id) : undefined
      if (!user || !current || current.status !== 'active' || current.password_hash !== user.passwordHash || !consumeEmailCode(db, email, 'reset', code, user)) return false
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, user.id)
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id)
      markEmailVerified(db, { id: user.id, email })
      db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at) VALUES (?, ?, ?, ?)').run(user.id, 'auth.password_reset', req.ip ?? 'unknown', Date.now())
      return true
    })
    res.status(ok ? 200 : 400).json(ok ? { ok: true } : { error: 'invalid_email_code' })
  })

  app.post('/api/admin/mail/test', opts.requireCsrf, async (req, res) => {
    const user = res.locals.user as AccountUser
    const email = normalizeEmail(req.body?.email)
    if (!email) { res.status(400).json({ error: 'invalid_input' }); return }
    if (!readSiteSettings(db).emailEnabled) { res.status(503).json({ error: 'mail_not_configured' }); return }
    if (!allowMail(db, req.ip ?? 'unknown', email)) { res.set('Retry-After', '60').status(429).json({ error: 'too_many_attempts' }); return }
    try {
      const name = readSiteSettings(db).name
      await sendMail(db, opts.secretKey, email, `${name} · ${req.body.language === 'en' ? 'Test email' : '测试邮件'}`, req.body.language === 'en' ? 'The SMTP configuration is working.' : 'SMTP 配置正常，可以发送邮件。')
      db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run(user.id, 'mail.test', req.ip ?? 'unknown', Date.now(), email)
      res.json({ ok: true })
    } catch {
      console.warn('测试邮件发送失败')
      db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run(user.id, 'mail.failed', req.ip ?? 'unknown', Date.now(), 'test')
      res.status(502).json({ error: 'mail_delivery_failed' })
    }
  })
}
