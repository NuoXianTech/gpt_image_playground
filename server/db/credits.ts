import { defineQueries } from './queries.ts'

const ENTRY_COLUMNS = `e.id, e.user_id AS userId, e.amount, e.balance_after AS balanceAfter,
  e.kind, e.reason, e.created_at AS createdAt`
const ADMIN_ENTRIES = `SELECT ${ENTRY_COLUMNS}, u.email AS userEmail, a.email AS actorEmail
  FROM credit_entries e JOIN users u ON u.id = e.user_id LEFT JOIN users a ON a.id = e.actor_id`
const ENTRY_ORDER = 'ORDER BY e.id DESC LIMIT ? OFFSET ?'

export const creditQueries = defineQueries((db) => ({
  topCheckins: db.prepare(`
    SELECT u.name, u.email, ranked.value
    FROM (
      SELECT user_id, COUNT(*) AS value FROM credit_entries
      WHERE checkin_date IS NOT NULL AND created_at >= ? AND created_at < ?
      GROUP BY user_id ORDER BY value DESC, user_id LIMIT 10
    ) ranked JOIN users u ON u.id = ranked.user_id
    ORDER BY ranked.value DESC, ranked.user_id
  `),
  topBalances: db.prepare(`
    SELECT u.name, u.email, b.balance AS value
    FROM credit_balances b JOIN users u ON u.id = b.user_id
    WHERE b.balance > 0 ORDER BY b.balance DESC, b.user_id LIMIT 10
  `),
  balance: db.prepare('SELECT balance FROM credit_balances WHERE user_id = ?'),
  checkedIn: db.prepare('SELECT 1 FROM credit_entries WHERE user_id = ? AND checkin_date = ?'),
  setBalance: db.prepare(`
    INSERT INTO credit_balances (user_id, balance)
    VALUES (?, ?)
    ON CONFLICT(user_id) DO UPDATE SET balance = excluded.balance
  `),
  addEntry: db.prepare(`
    INSERT INTO credit_entries (user_id, amount, balance_after, kind, reason, actor_id, request_id, checkin_date, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `),
  byRequest: db.prepare('SELECT user_id, amount, reason, actor_id FROM credit_entries WHERE request_id = ?'),
  count: db.prepare('SELECT COUNT(*) AS total FROM credit_entries'),
  countForUser: db.prepare('SELECT COUNT(*) AS total FROM credit_entries WHERE user_id = ?'),
  adminPage: db.prepare(`${ADMIN_ENTRIES} ${ENTRY_ORDER}`),
  adminUserPage: db.prepare(`${ADMIN_ENTRIES} WHERE e.user_id = ? ${ENTRY_ORDER}`),
  userPage: db.prepare(`SELECT ${ENTRY_COLUMNS} FROM credit_entries e WHERE e.user_id = ? ${ENTRY_ORDER}`),
}))
