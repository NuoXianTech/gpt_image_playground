import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import express from 'express'
import type { ErrorRequestHandler, Request, RequestHandler } from 'express'
import type { AccountUser, AuditEntry } from './types.ts'
import { hashPassword, hashToken, normalizeEmail, verifyPassword } from './auth.ts'
import { inTransaction } from './database.ts'
import { auditQueries, writeAudit } from './db/audit.ts'
import { creditQueries } from './db/credits.ts'
import { generationQueries } from './db/generation.ts'
import { authQueries, allowAttempts } from './db/auth.ts'
import { settingsQueries } from './db/settings.ts'
import { userQueries, listUsers } from './db/users.ts'
import { registerAdminRoutes } from './admin.ts'
import { readSiteSettings } from './siteSettings.ts'
import { readAnnouncements, registerAnnouncementRoutes } from './announcements.ts'
import { registerGenerationRoutes } from './generation.ts'
import { consumeEmailCode, markEmailVerified, registerEmailRoutes } from './mail.ts'
import { registerCreditRoutes } from './credits.ts'
import { registerManagedGenerationRoutes } from './managedGenerationRoutes.ts'

const COOKIE_NAME = 'gip_session'
const SESSION_AGE = 7 * 24 * 60 * 60 * 1000

function readSessionToken(req: Request) {
  const value = req.headers.cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${COOKIE_NAME}=`))?.slice(COOKIE_NAME.length + 1)
  return value && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null
}

function startSession(db: DatabaseSync, req: Request, userId: string) {
  const token = randomBytes(32).toString('base64url')
  const csrfToken = randomBytes(32).toString('base64url')
  authQueries(db).clearExpiredSessions.run(Date.now())
  const previous = readSessionToken(req)
  if (previous) authQueries(db).removeSession.run(hashToken(previous))
  authQueries(db).addSession.run(hashToken(token), userId, csrfToken, Date.now() + SESSION_AGE)
  writeAudit(db, userId, 'auth.login', req.ip ?? 'unknown', Date.now())
  return { token, csrfToken }
}

export function createApp(opts: { db: DatabaseSync; origin: string; trustedProxies?: string[]; secretKey?: Buffer }) {
  const app = express()
  const db = opts.db
  const secretKey = opts.secretKey ?? randomBytes(32)
  const cookieOptions = { httpOnly: true, secure: opts.origin.startsWith('https:'), sameSite: 'strict' as const, path: '/' }
  app.disable('x-powered-by')
  app.enable('strict routing')
  app.set('trust proxy', opts.trustedProxies ?? false)
  app.use((_req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'SAMEORIGIN' })
    next()
  })
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store')
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      if (req.get('origin') !== opts.origin || req.get('x-requested-with') !== 'playground' || !req.is('application/json')) {
        res.status(403).json({ error: 'invalid_origin' })
        return
      }
    }
    next()
  })
  app.use('/api/admin/announcements', express.json({ limit: '512kb', strict: true }))
  app.use('/api/admin/channels', express.json({ limit: '256kb', strict: true }))
  app.use('/api/generation', express.json({ limit: '128mb', strict: true }))
  app.use('/api', express.json({ limit: '32kb', strict: true }))

  const requireAuth: RequestHandler = (req, res, next) => {
    const token = readSessionToken(req)
    const row = token ? authQueries(db).session.get(hashToken(token), Date.now()) as (AccountUser & { csrfToken: string }) | undefined : undefined
    if (!row) {
      res.status(401).json({ error: 'unauthorized' })
      return
    }
    const { csrfToken, ...user } = row
    res.locals.user = user
    res.locals.csrfToken = csrfToken
    res.locals.tokenHash = hashToken(token!)
    next()
  }

  const requireAdmin: RequestHandler = (_req, res, next) => {
    if ((res.locals.user as AccountUser).role !== 'admin') {
      res.status(403).json({ error: 'forbidden' })
      return
    }
    next()
  }

  const requireCsrf: RequestHandler = (req, res, next) => {
    const token = Buffer.from(req.get('x-csrf-token') ?? '')
    const expected = Buffer.from(res.locals.csrfToken as string)
    if (token.length !== expected.length || !timingSafeEqual(token, expected)) {
      res.status(403).json({ error: 'invalid_csrf' })
      return
    }
    next()
  }

  app.get('/api/health', (_req, res) => res.json({ ok: true }))
  app.get('/api/site', (_req, res) => {
    const settings = readSiteSettings(db)
    res.json({ name: settings.name, allowRegistration: settings.allowRegistration, emailEnabled: settings.emailEnabled, requireEmailVerification: settings.requireEmailVerification })
  })
  app.get('/api/announcements', (_req, res) => res.json(readAnnouncements(db).filter((item) => item.enabled)))
  app.get('/api/auth/session', (req, res) => {
    if (!readSessionToken(req)) {
      res.json({ user: null, csrfToken: null, bootstrapRequired: !settingsQueries(db).adminInitialized.get() })
      return
    }
    requireAuth(req, res, () => {
      res.json({ user: res.locals.user, csrfToken: res.locals.csrfToken, bootstrapRequired: false })
    })
  })

  app.use(['/api/auth/login', '/api/auth/register', '/api/auth/reset-password'], (req, res, next) => {
    const email = normalizeEmail(req.body?.email)
    if (!email) {
      res.status(400).json({ error: 'invalid_input' })
      return
    }
    const ip = req.ip ?? 'unknown'
    const age = 15 * 60 * 1000
    const allowed = allowAttempts(db, [
      { key: hashToken(`ip:${ip}`), limit: 20, age },
      { key: hashToken(`email:${email}`), limit: 10, age },
    ])
    if (!allowed) {
      res.set('Retry-After', '900').status(429).json({ error: 'too_many_attempts' })
      return
    }
    next()
  })

  app.post('/api/auth/login', async (req, res) => {
    const email = normalizeEmail(req.body?.email)!
    const password: unknown = req.body?.password
    const ip = req.ip ?? 'unknown'
    if (typeof password !== 'string' || !password || password.length > 128) {
      res.status(400).json({ error: 'invalid_input' })
      return
    }
    const row = userQueries(db).loginByEmail.get(email) as (AccountUser & { passwordHash: string }) | undefined
    const canCreate = !row && !settingsQueries(db).adminInitialized.get() && !userQueries(db).any.get()
    if (canCreate && password.length < 12) {
      res.status(400).json({ error: 'invalid_input' })
      return
    }
    const newHash = canCreate ? await hashPassword(password) : null
    const valid = newHash ? true : await verifyPassword(password, row?.passwordHash)
    const current = inTransaction(db, () => {
      const initialized = Boolean(settingsQueries(db).adminInitialized.get())
      const account = row ? userQueries(db).loginById.get(row.id) as (AccountUser & { passwordHash: string }) | undefined : undefined
      if (!valid) return null
      if (newHash && (initialized || userQueries(db).any.get())) return null
      if (!newHash && (!account || account.status !== 'active' || account.passwordHash !== row?.passwordHash)) return null
      const user: AccountUser = account ? {
        id: account.id, email: account.email, name: account.name, role: account.role, status: account.status, createdAt: account.createdAt,
      } : { id: randomUUID(), email, name: email.split('@')[0], role: 'user', status: 'active', createdAt: Date.now() }
      if (newHash) userQueries(db).create.run(user.id, user.email, user.name, newHash, user.role, user.status, user.createdAt)
      if (!initialized) {
        userQueries(db).promote.run(user.id)
        settingsQueries(db).initializeAdmin.run()
        writeAudit(db, user.id, 'admin.create', ip, Date.now())
        user.role = 'admin'
      }
      return { user, ...startSession(db, req, user.id) }
    })
    if (!current) {
      writeAudit(db, null, 'auth.login_failed', ip, Date.now())
      res.status(401).json({ error: 'invalid_credentials' })
      return
    }
    res.cookie(COOKIE_NAME, current.token, { ...cookieOptions, maxAge: SESSION_AGE }).json({ user: current.user, csrfToken: current.csrfToken, bootstrapRequired: false })
  })

  app.post('/api/auth/register', async (req, res) => {
    const email = normalizeEmail(req.body?.email)!
    const password: unknown = req.body?.password
    if (typeof password !== 'string' || password.length < 12 || password.length > 128 || Object.keys(req.body).some((key) => !['email', 'password', 'code'].includes(key))) {
      res.status(400).json({ error: 'invalid_input' })
      return
    }
    if (!settingsQueries(db).adminInitialized.get()) {
      res.status(409).json({ error: 'bootstrap_required' })
      return
    }
    if (!readSiteSettings(db).allowRegistration) {
      res.status(403).json({ error: 'registration_disabled' })
      return
    }
    const hash = await hashPassword(password)
    const result = inTransaction(db, () => {
      if (!readSiteSettings(db).allowRegistration) return 'registration_disabled'
      if (userQueries(db).emailTaken.get(email)) return 'email_taken'
      const verify = readSiteSettings(db).requireEmailVerification
      if (verify && !consumeEmailCode(db, email, 'register', req.body.code)) return 'invalid_email_code'
      const user: AccountUser = { id: randomUUID(), email, name: email.split('@')[0], role: 'user', status: 'active', createdAt: Date.now() }
      userQueries(db).create.run(user.id, user.email, user.name, hash, user.role, user.status, user.createdAt)
      if (verify) markEmailVerified(db, user)
      writeAudit(db, user.id, 'auth.register', req.ip ?? 'unknown', Date.now())
      return { user, ...startSession(db, req, user.id) }
    })
    if (typeof result === 'string') {
      res.status(result === 'email_taken' ? 409 : result === 'invalid_email_code' ? 400 : 403).json({ error: result })
      return
    }
    res.status(201).cookie(COOKIE_NAME, result.token, { ...cookieOptions, maxAge: SESSION_AGE }).json({ user: result.user, csrfToken: result.csrfToken, bootstrapRequired: false })
  })

  app.post('/api/auth/logout', requireAuth, requireCsrf, (req, res) => {
    inTransaction(db, () => {
      authQueries(db).removeSession.run(res.locals.tokenHash as string)
      writeAudit(db, (res.locals.user as AccountUser).id, 'auth.logout', req.ip ?? 'unknown', Date.now())
    })
    res.clearCookie(COOKIE_NAME, cookieOptions).json({ ok: true })
  })

  app.post('/api/account/profile', requireAuth, requireCsrf, (req, res) => {
    const body = req.body
    if (!body || typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 80 || Object.keys(body).some((key) => key !== 'name')) {
      res.status(400).json({ error: 'invalid_input' })
      return
    }
    const user = res.locals.user as AccountUser
    const name = body.name.trim()
    inTransaction(db, () => {
      userQueries(db).rename.run(name, user.id)
      writeAudit(db, user.id, 'user.update', req.ip ?? 'unknown', Date.now(), user.email)
    })
    res.json({ ...user, name })
  })

  registerManagedGenerationRoutes(app, { origin: opts.origin, db, requireAuth, requireAdmin, requireCsrf, secretKey })
  app.use('/api/admin', requireAuth, requireAdmin)
  registerEmailRoutes(app, { db, secretKey, requireAuth, requireCsrf })
  registerAdminRoutes(app, { db, requireCsrf, secretKey })
  registerAnnouncementRoutes(app, { db, requireCsrf })
  registerGenerationRoutes(app, { db, requireCsrf, secretKey })
  registerCreditRoutes(app, { db, requireAuth, requireCsrf })
  app.get('/api/admin/overview', (req, res) => {
    const range = req.query.range ?? '24h'
    if (range !== '24h' && range !== '7d' && range !== '30d') {
      res.status(400).json({ error: 'invalid_input' })
      return
    }
    const now = Date.now()
    const hour = 60 * 60 * 1000
    const day = 24 * hour
    // 含当前小时，按天统计时与签到的北京时间零点对齐。
    const nextHour = (Math.floor(now / hour) + 1) * hour
    const end = range === '24h' ? nextHour : (Math.floor((now + 8 * hour) / day) + 1) * day - 8 * hour
    const step = range === '24h' ? hour : day
    const periods = range === '24h' ? 24 : range === '7d' ? 7 : 30
    const start = end - periods * step
    const generation = generationQueries(db)
    const credits = creditQueries(db)
    res.json({
      registeredUsers: userQueries(db).count.get()!.total,
      totalImages: generation.imageTotal.get()!.total,
      ...generation.lastDay.get(nextHour - day, nextHour),
      range,
      trend: generation.trend.all(start, step, periods),
      checkins: credits.topCheckins.all(start, end),
      generations: generation.topGenerators.all(start, end),
      balances: credits.topBalances.all(),
    })
  })

  for (const name of ['users', 'logs'] as const) {
    app.get(`/api/admin/${name}`, (req, res) => {
      const page = Number(req.query.page ?? 1)
      if (!Number.isSafeInteger(page) || page < 1 || page > 1000000) {
        res.status(400).json({ error: 'invalid_input' })
        return
      }
      const pageSize = 20
      const search = req.query.search === undefined ? '' : typeof req.query.search === 'string' ? req.query.search.trim() : null
      if (search === null || search.length > 100) {
        res.status(400).json({ error: 'invalid_input' })
        return
      }
      const offset = (page - 1) * pageSize
      const result = name === 'users'
        ? listUsers(db, search, pageSize, offset)
        : { total: auditQueries(db).count.get()!.total, items: auditQueries(db).page.all(pageSize, offset) as AuditEntry[] }
      res.json({ ...result, page, pageSize })
    })
  }

  app.use('/api', (_req, res) => res.status(404).json({ error: 'not_found' }))
  const handleError: ErrorRequestHandler = (err, _req, res, _next) => {
    const status = (err as { status?: number }).status
    if (status === 400 || status === 413) {
      res.status(status).json({ error: 'invalid_input' })
      return
    }
    console.error('接口请求失败', err)
    res.status(500).json({ error: 'server_error' })
  }
  app.use(handleError)
  return app
}
