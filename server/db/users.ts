import type { DatabaseSync } from 'node:sqlite'
import { defineQueries } from './queries.ts'

const USER_COLUMNS = 'id, email, name, role, status, created_at AS createdAt'
const USER_LIST = `SELECT ${USER_COLUMNS},
  COALESCE((SELECT balance FROM credit_balances WHERE user_id = users.id), 0) AS balance,
  CAST((SELECT value FROM app_meta WHERE key = 'user_generation_concurrency:' || users.id) AS INTEGER) AS generationConcurrency
  FROM users`
const USER_SEARCH = "WHERE email LIKE ? ESCAPE '\\' OR name LIKE ? ESCAPE '\\'"
const USER_ORDER = 'ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?'

export const userQueries = defineQueries((db) => ({
  access: db.prepare('SELECT role, status FROM users WHERE id = ?'),
  byId: db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`),
  activeAdmins: db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND status = 'active'"),
  update: db.prepare(`
    UPDATE users
    SET name = ?, role = ?, status = ?, password_hash = COALESCE(?, password_hash)
    WHERE id = ?
  `),
  loginByEmail: db.prepare(`SELECT ${USER_COLUMNS}, password_hash AS passwordHash FROM users WHERE email = ?`),
  any: db.prepare('SELECT 1 FROM users LIMIT 1'),
  loginById: db.prepare(`SELECT ${USER_COLUMNS}, password_hash AS passwordHash FROM users WHERE id = ?`),
  create: db.prepare(`
    INSERT INTO users (id, email, name, password_hash, role, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `),
  promote: db.prepare("UPDATE users SET role = 'admin' WHERE id = ?"),
  emailTaken: db.prepare('SELECT 1 FROM users WHERE email = ?'),
  rename: db.prepare('UPDATE users SET name = ? WHERE id = ?'),
  stats: db.prepare(`
    SELECT COUNT(*) AS users,
      COALESCE(SUM(status = 'active'), 0) AS activeUsers,
      COALESCE(SUM(role = 'admin'), 0) AS admins
    FROM users
  `),
  email: db.prepare('SELECT email FROM users WHERE id = ?'),
  mailByEmail: db.prepare('SELECT id, password_hash AS passwordHash, status FROM users WHERE email = ?'),
  passwordById: db.prepare('SELECT password_hash, status FROM users WHERE id = ?'),
  setPassword: db.prepare('UPDATE users SET password_hash = ? WHERE id = ?'),
  count: db.prepare('SELECT COUNT(*) AS total FROM users'),
  countMatches: db.prepare(`SELECT COUNT(*) AS total FROM users ${USER_SEARCH}`),
  page: db.prepare(`${USER_LIST} ${USER_ORDER}`),
  search: db.prepare(`${USER_LIST} ${USER_SEARCH} ${USER_ORDER}`),
}))

export function listUsers(db: DatabaseSync, search: string, limit: number, offset: number) {
  const queries = userQueries(db)
  if (!search) return { total: queries.count.get()!.total, items: queries.page.all(limit, offset) }
  const pattern = `%${search.replace(/[\\%_]/g, '\\$&')}%`
  return {
    total: queries.countMatches.get(pattern, pattern)!.total,
    items: queries.search.all(pattern, pattern, limit, offset),
  }
}
