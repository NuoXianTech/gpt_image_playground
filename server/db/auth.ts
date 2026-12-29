import type { DatabaseSync } from 'node:sqlite'
import { inTransaction } from '../database.ts'
import { defineQueries } from './queries.ts'

export const authQueries = defineQueries((db) => ({
  revokeSessions: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
  clearExpiredSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
  removeSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
  addSession: db.prepare('INSERT INTO sessions (token_hash, user_id, csrf_token, expires_at) VALUES (?, ?, ?, ?)'),
  session: db.prepare(`
    SELECT u.id, u.email, u.name, u.role, u.status, u.created_at AS createdAt, s.csrf_token AS csrfToken
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND u.status = 'active'
  `),
  clearExpiredLimits: db.prepare('DELETE FROM auth_limits WHERE expires_at <= ?'),
  attempts: db.prepare('SELECT attempts FROM auth_limits WHERE key = ?'),
  increment: db.prepare(`
    INSERT INTO auth_limits (key, attempts, expires_at)
    VALUES (?, 1, ?)
    ON CONFLICT(key) DO UPDATE SET attempts = attempts + 1
  `),
}))

export function allowAttempts(db: DatabaseSync, keys: { key: string; limit: number; age: number }[]) {
  const now = Date.now()
  const queries = authQueries(db)
  return inTransaction(db, () => {
    queries.clearExpiredLimits.run(now)
    for (const item of keys) {
      const row = queries.attempts.get(item.key)
      if (row && Number(row.attempts) >= item.limit) return false
    }
    for (const item of keys) queries.increment.run(item.key, now + item.age)
    return true
  })
}
