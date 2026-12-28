import type { DatabaseSync } from 'node:sqlite'
import type { Express, RequestHandler } from 'express'
import type { AccountUser, CreditAccount, CreditSettings } from './types.ts'
import { inTransaction } from './database.ts'

export const MAX_CREDIT_CHANGE = 1000000
const MAX_CREDIT_BALANCE = 1000000000
const TIME_ZONE = 'Asia/Shanghai'
const DAY_FORMAT = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' })
const ENTRY_COLUMNS = 'id, user_id AS userId, amount, balance_after AS balanceAfter, kind, reason, created_at AS createdAt'

export function readCreditSettings(db: DatabaseSync): CreditSettings {
  const row = db.prepare("SELECT value FROM app_meta WHERE key = 'daily_credits'").get()
  return { dailyCredits: row ? Number(row.value) : 10, timeZone: TIME_ZONE }
}

export function readCreditAccount(db: DatabaseSync, userId: string, now = Date.now()): CreditAccount {
  const parts = DAY_FORMAT.formatToParts(now)
  const today = ['year', 'month', 'day'].map((type) => parts.find((part) => part.type === type)!.value).join('-')
  const balance = Number(db.prepare('SELECT balance FROM credit_balances WHERE user_id = ?').get(userId)?.balance ?? 0)
  const checkedIn = Boolean(db.prepare('SELECT 1 FROM credit_entries WHERE user_id = ? AND checkin_date = ?').get(userId, today))
  return { ...readCreditSettings(db), balance, today, checkedIn, nextCheckinAt: Date.parse(`${today}T00:00:00+08:00`) + 24 * 60 * 60 * 1000 }
}

// 调用方持有写事务，余额与流水必须同时提交。
export function changeCredits(db: DatabaseSync, opts: { userId: string; amount: number; kind: 'checkin' | 'adjustment' | 'generation' | 'refund'; reason: string; actorId: string; requestId: string; now: number; checkinDate?: string }) {
  const current = Number(db.prepare('SELECT balance FROM credit_balances WHERE user_id = ?').get(opts.userId)?.balance ?? 0)
  const balance = current + opts.amount
  if (balance < 0) return 'insufficient_credits'
  if (balance > MAX_CREDIT_BALANCE && opts.kind !== 'refund') return 'credit_limit_exceeded'
  db.prepare('INSERT INTO credit_balances VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET balance = excluded.balance').run(opts.userId, balance)
  db.prepare('INSERT INTO credit_entries (user_id, amount, balance_after, kind, reason, actor_id, request_id, checkin_date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(opts.userId, opts.amount, balance, opts.kind, opts.reason, opts.actorId, opts.requestId, opts.checkinDate ?? null, opts.now)
  return null
}

export function registerCreditRoutes(app: Express, opts: { db: DatabaseSync; requireAuth: RequestHandler; requireCsrf: RequestHandler }) {
  const db = opts.db
  app.get('/api/account/credits', opts.requireAuth, (_req, res) => res.json(readCreditAccount(db, (res.locals.user as AccountUser).id)))
  app.post('/api/account/checkin', opts.requireAuth, opts.requireCsrf, (req, res) => {
    if (!req.body || Array.isArray(req.body) || Object.keys(req.body).length) { res.status(400).json({ error: 'invalid_input' }); return }
    const user = res.locals.user as AccountUser
    const result = inTransaction(db, () => {
      const now = Date.now()
      const account = readCreditAccount(db, user.id, now)
      if (account.checkedIn) return 'already_checked_in'
      if (!account.dailyCredits) return 'checkin_disabled'
      const err = changeCredits(db, { userId: user.id, amount: account.dailyCredits, kind: 'checkin', reason: '', actorId: user.id, requestId: `checkin:${user.id}:${account.today}`, now, checkinDate: account.today })
      if (err) return err
      db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run(user.id, 'credit.checkin', req.ip ?? 'unknown', now, `${account.today} +${account.dailyCredits}`)
      return readCreditAccount(db, user.id, now)
    })
    if (typeof result === 'string') { res.status(result === 'checkin_disabled' ? 403 : 409).json({ error: result }); return }
    res.status(201).json(result)
  })

  app.post('/api/admin/credits/users/:id/adjust', opts.requireCsrf, (req, res) => {
    const body = req.body
    if (!body || Object.keys(body).some((key) => !['amount', 'reason', 'requestId'].includes(key))
      || !Number.isSafeInteger(body.amount) || !body.amount || Math.abs(body.amount) > MAX_CREDIT_CHANGE
      || typeof body.reason !== 'string' || !body.reason.trim() || body.reason.trim().length > 200
      || typeof body.requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.requestId)) {
      res.status(400).json({ error: 'invalid_input' })
      return
    }
    const userId = req.params.id as string
    const actorId = (res.locals.user as AccountUser).id
    const result = inTransaction(db, () => {
      const user = db.prepare('SELECT email FROM users WHERE id = ?').get(userId)
      if (!user) return 'not_found'
      const previous = db.prepare('SELECT user_id, amount, reason, actor_id FROM credit_entries WHERE request_id = ?').get(body.requestId)
      if (previous) {
        if (previous.user_id !== userId || previous.amount !== body.amount || previous.reason !== body.reason.trim() || previous.actor_id !== actorId) return 'credit_request_conflict'
        return readCreditAccount(db, userId)
      }
      const now = Date.now()
      const err = changeCredits(db, { userId, amount: body.amount, kind: 'adjustment', reason: body.reason.trim(), actorId, requestId: body.requestId, now })
      if (err) return err
      db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run(actorId, 'credit.adjustment', req.ip ?? 'unknown', now, `${user.email} ${body.amount > 0 ? '+' : ''}${body.amount} · ${body.reason.trim()}`)
      return readCreditAccount(db, userId, now)
    })
    if (typeof result === 'string') { res.status(result === 'not_found' ? 404 : 409).json({ error: result }); return }
    res.json(result)
  })

  for (const admin of [false, true]) {
    app.get(admin ? '/api/admin/credits/entries' : '/api/account/credits/entries', opts.requireAuth, (req, res) => {
      const page = Number(req.query.page ?? 1)
      const userId = admin ? req.query.userId : (res.locals.user as AccountUser).id
      if (!Number.isSafeInteger(page) || page < 1 || page > 1000000 || (userId !== undefined && (typeof userId !== 'string' || !userId || userId.length > 100))) {
        res.status(400).json({ error: 'invalid_input' })
        return
      }
      const where = userId ? 'WHERE e.user_id = ?' : ''
      const values = userId ? [userId as string] : []
      const total = db.prepare(`SELECT COUNT(*) AS total FROM credit_entries e ${where}`).get(...values)!.total
      const items = admin
        ? db.prepare(`SELECT e.id, e.user_id AS userId, e.amount, e.balance_after AS balanceAfter, e.kind, e.reason, e.created_at AS createdAt, u.email AS userEmail, a.email AS actorEmail
            FROM credit_entries e JOIN users u ON u.id = e.user_id LEFT JOIN users a ON a.id = e.actor_id ${where} ORDER BY e.id DESC LIMIT 20 OFFSET ?`).all(...values, (page - 1) * 20)
        : db.prepare(`SELECT ${ENTRY_COLUMNS} FROM credit_entries e ${where} ORDER BY id DESC LIMIT 20 OFFSET ?`).all(...values, (page - 1) * 20)
      res.json({ items, total, page, pageSize: 20 })
    })
  }
}
