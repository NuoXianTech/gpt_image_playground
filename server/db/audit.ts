import type { DatabaseSync } from 'node:sqlite'
import { defineQueries } from './queries.ts'

export const auditQueries = defineQueries((db) => ({
  count: db.prepare('SELECT COUNT(*) AS total FROM audit_logs'),
  page: db.prepare(`
    SELECT a.id, u.email AS actorEmail, a.action, a.ip, a.created_at AS createdAt, a.target
    FROM audit_logs a
    LEFT JOIN users u ON u.id = a.actor_id
    ORDER BY a.id DESC LIMIT ? OFFSET ?
  `),
  insert: db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)'),
  linkSubmission: db.prepare('INSERT INTO generation_submissions (request_id, audit_id) VALUES (?, ?)'),
  submission: db.prepare(`
    SELECT a.ip FROM generation_submissions s JOIN audit_logs a ON a.id = s.audit_id
    WHERE s.request_id = ?
  `),
}))

export function writeAudit(db: DatabaseSync, actorId: string | null, action: string, ip: string, now: number, target: string | null = null) {
  return auditQueries(db).insert.run(actorId, action, ip, now, target).lastInsertRowid
}
