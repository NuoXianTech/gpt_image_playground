import type { Protocol } from '../generationProtocol.ts'
import { defineQueries } from './queries.ts'

export type GenerationRequest = {
  id: string
  user_id: string
  channel_id: string
  channel: string
  model: string
  fingerprint: string
  requested: number
  price: number
  charged: number
  job_id: string | null
  response_status: number | null
  response_type: string | null
  created_at: number
  expires_at: number
} & (
  | { state: 'processing'; response_body: null }
  | { state: 'queued'; job_id: string; response_body: string }
  | { state: 'completed'; response_body: Protocol }
  | { state: 'failed' | 'unconfirmed' | 'resolved'; response_body: string }
)

export const generationQueries = defineQueries((db) => ({
  recordResult: db.prepare('INSERT INTO generation_results (request_id, image_count, duration_ms) VALUES (?, ?, ?)'),
  // 按实际交付张数统计，缺少结果记录时只采用可核实的结算或存图数量。
  imageTotal: db.prepare(`
    SELECT COALESCE(SUM(COALESCE(result.image_count, r.charged / NULLIF(r.price, 0),
      (SELECT COUNT(*) FROM generation_images WHERE request_id = r.id))), 0) AS total
    FROM generation_requests r LEFT JOIN generation_results result ON result.request_id = r.id
    WHERE r.state = 'completed'
  `),
  lastDay: db.prepare(`
    SELECT AVG(r.state = 'completed') AS successRate,
      AVG(CASE WHEN r.state = 'completed' THEN COALESCE(result.duration_ms,
        (SELECT MIN(created_at) - r.created_at FROM generation_images WHERE request_id = r.id)) END) AS averageDurationMs
    FROM generation_requests r LEFT JOIN generation_results result ON result.request_id = r.id
    WHERE r.state IN ('completed', 'failed') AND r.created_at >= ? AND r.created_at < ?
  `),
  // 时间段左闭右开，空时段也返回零，趋势与排行共用同一组边界。
  trend: db.prepare(`
    WITH RECURSIVE periods(start, step) AS (
      SELECT ?, ?
      UNION ALL SELECT start + step, step FROM periods LIMIT ?
    )
    SELECT start,
      (SELECT COUNT(*) FROM generation_requests
       WHERE state = 'completed' AND created_at >= start AND created_at < start + step) AS completed,
      (SELECT COUNT(*) FROM generation_requests
       WHERE state = 'failed' AND created_at >= start AND created_at < start + step) AS failed
    FROM periods ORDER BY start
  `),
  topGenerators: db.prepare(`
    SELECT u.name, u.email, ranked.value
    FROM (
      SELECT user_id, COUNT(*) AS value FROM generation_requests
      WHERE state = 'completed' AND created_at >= ? AND created_at < ?
      GROUP BY user_id ORDER BY value DESC, user_id LIMIT 10
    ) ranked JOIN users u ON u.id = ranked.user_id
    ORDER BY ranked.value DESC, ranked.user_id
  `),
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
  jobForUser: db.prepare(`
    SELECT *
    FROM generation_requests
    WHERE user_id = ? AND channel_id = ? AND id = ? AND job_id IS NOT NULL
  `),
  create: db.prepare(`
    INSERT INTO generation_requests (id, user_id, channel_id, channel, model, fingerprint, requested, price, charged, state, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `),
  finish: db.prepare(`
    UPDATE generation_requests
    SET state = ?, charged = ?, response_status = ?, response_type = ?, response_body = ?
    WHERE id = ?
  `),
  markUnconfirmed: db.prepare(`
    UPDATE generation_requests
    SET state = 'unconfirmed', response_status = 409, response_type = 'application/json', response_body = ?
    WHERE id = ? AND state IN ('processing', 'queued')
    RETURNING user_id, json_extract(channel, '$.name') AS name
  `),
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
