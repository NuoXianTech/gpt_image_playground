import { defineQueries } from './queries.ts'

export const generationQueries = defineQueries((db) => ({
  pendingCounts: db.prepare(`
    SELECT COUNT(*) AS total, COUNT(CASE WHEN user_id = ? THEN 1 END) AS personal
    FROM generation_requests
    WHERE state IN ('processing', 'queued')
  `),
  forUser: db.prepare('SELECT * FROM generation_requests WHERE id = ? AND user_id = ?'),
  unconfirmed: db.prepare(`
    SELECT r.id, r.user_id, u.email, r.channel, r.model, r.charged, r.created_at, r.job_id
    FROM generation_requests r
    JOIN users u ON u.id = r.user_id
    WHERE r.state = 'unconfirmed'
    AND (? = '' OR r.user_id = ?)
    ORDER BY r.created_at DESC LIMIT 100
  `),
  byId: db.prepare('SELECT * FROM generation_requests WHERE id = ?'),
  resolve: db.prepare(`
    UPDATE generation_requests
    SET state = 'resolved', charged = ?, response_status = 409, response_type = 'application/json', response_body = ?
    WHERE id = ?
  `),
  jobForUser: db.prepare(`
    SELECT *
    FROM generation_requests
    WHERE user_id = ? AND channel_id = ? AND id = ? AND job_id IS NOT NULL
  `),
  create: db.prepare(`
    INSERT INTO generation_requests (id, user_id, channel_id, channel, model, fingerprint, requested, price, charged, state, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `),
  chargeState: db.prepare('SELECT state, charged FROM generation_requests WHERE id = ?'),
  finish: db.prepare(`
    UPDATE generation_requests
    SET state = ?, charged = ?, response_status = ?, response_type = ?, response_body = ?
    WHERE id = ?
  `),
  markUnconfirmed: db.prepare(`
    UPDATE generation_requests
    SET state = 'unconfirmed', response_status = 409, response_type = 'application/json', response_body = ?
    WHERE id = ? AND state IN ('processing', 'queued')
  `),
  chargeOwner: db.prepare('SELECT user_id, charged FROM generation_requests WHERE id = ?'),
  requeueJobs: db.prepare("UPDATE generation_requests SET state = 'queued' WHERE state = 'processing' AND job_id IS NOT NULL"),
  queueJob: db.prepare(`
    UPDATE generation_requests
    SET state = 'queued', job_id = ?, response_status = 200, response_type = ?, response_body = ?
    WHERE id = ? AND state = 'processing'
  `),
  extendDeadline: db.prepare("UPDATE generation_requests SET expires_at = ? WHERE id = ? AND state IN ('processing', 'queued')"),
  queued: db.prepare("SELECT * FROM generation_requests WHERE state = 'queued'"),
  recovery: db.prepare(`
    SELECT id
    FROM generation_requests
    WHERE state IN ('processing', 'queued')
    AND (expires_at <= ? OR (? AND state = 'processing' AND job_id IS NULL))
  `),
}))
