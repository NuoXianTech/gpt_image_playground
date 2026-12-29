import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { Express, RequestHandler } from 'express'
import type { AccountUser, GenerationRequestInput, ManagedModel } from './types.ts'
import { createImageStore } from './imageStore.ts'
import { registerImageRoutes } from './imageRoutes.ts'
import { changeCredits } from './credits.ts'
import { inTransaction } from './database.ts'
import { readGenerationCatalog, readGenerationConfig } from './generation.ts'
import { createGenerationWorker, recoverGenerationRequests, sendGenerationResponse, type GenerationRequest, type StoredChannel } from './managedGenerationWorker.ts'
import { validateGeneration } from './managedGeneration.ts'
import { readGenerationLimits, readUserGenerationLimit } from './siteSettings.ts'

export function registerManagedGenerationRoutes(app: Express, opts: { origin: string; db: DatabaseSync; requireAuth: RequestHandler; requireAdmin: RequestHandler; requireCsrf: RequestHandler; secretKey: Buffer }) {
  const db = opts.db
  const store = createImageStore(db)
  registerImageRoutes(app, opts, store)
  // 待核对只保留账单，账号页与提交时使用同一套并发统计。
  const pendingCounts = db.prepare("SELECT COUNT(*) AS total, COUNT(CASE WHEN user_id = ? THEN 1 END) AS personal FROM generation_requests WHERE state IN ('processing', 'queued')")
  const worker = createGenerationWorker(db, opts.secretKey, opts.origin, store)
  app.locals.stopGenerationWorker = worker.stop
  app.use(['/api/generation', '/api/account/generation', '/api/account/credits', '/api/account/checkin', '/api/admin/users'], (_req, _res, next) => { recoverGenerationRequests(db); next() })
  app.get('/api/generation/channels', opts.requireAuth, (_req, res) => res.json(readGenerationCatalog(db)))
  app.get('/api/account/generation', opts.requireAuth, (_req, res) => {
    const userId = (res.locals.user as AccountUser).id
    res.json({ activeRequests: Number(pendingCounts.get(userId)!.personal), generationConcurrency: readUserGenerationLimit(db, userId).effectiveConcurrency })
  })
  app.get('/api/generation/requests/:id', opts.requireAuth, (req, res) => {
    const row = db.prepare('SELECT * FROM generation_requests WHERE id = ? AND user_id = ?').get(req.params.id as string, (res.locals.user as AccountUser).id) as GenerationRequest | undefined
    if (!row) { res.status(404).json({ error: 'not_found' }); return }
    res.locals.chinese = req.get('accept-language')?.startsWith('zh')
    if (req.query.phase !== 'result' && !row.job_id && worker.subscribe(row, res)) return
    sendGenerationResponse(db, opts.origin, res, row, req.query.phase !== 'result')
  })
  app.get('/api/admin/generation/requests', opts.requireAuth, opts.requireAdmin, (req, res) => {
    const userId = typeof req.query.userId === 'string' ? req.query.userId : ''
    const rows = db.prepare("SELECT r.id, r.user_id, u.email, r.channel, r.model, r.charged, r.created_at, r.job_id FROM generation_requests r JOIN users u ON u.id = r.user_id WHERE r.state = 'unconfirmed' AND (? = '' OR r.user_id = ?) ORDER BY r.created_at DESC LIMIT 100").all(userId, userId)
    res.json(rows.map((row) => ({ id: row.id, userId: row.user_id, email: row.email, jobId: row.job_id, channel: (JSON.parse(String(row.channel)) as StoredChannel).name, model: (JSON.parse(String(row.model)) as ManagedModel).modelId, charged: row.charged, createdAt: row.created_at })))
  })
  app.post('/api/admin/generation/requests/:id/resolve', opts.requireAuth, opts.requireAdmin, opts.requireCsrf, (req, res) => {
    if (!req.body || !['refund', 'charge'].includes(req.body.action) || Object.keys(req.body).some((key) => key !== 'action')) { res.status(400).json({ error: 'invalid_input' }); return }
    const result = inTransaction(db, () => {
      const row = db.prepare('SELECT * FROM generation_requests WHERE id = ?').get(req.params.id as string) as GenerationRequest | undefined
      if (!row) return 'not_found'
      if (row.state === 'resolved') return null
      if (row.state !== 'unconfirmed') return 'credit_request_conflict'
      const actorId = (res.locals.user as AccountUser).id
      if (req.body.action === 'refund' && row.charged) changeCredits(db, { userId: row.user_id, amount: row.charged, kind: 'refund', reason: (JSON.parse(row.model) as ManagedModel).name, actorId, requestId: `generation:${row.id}:refund`, now: Date.now() })
      db.prepare("UPDATE generation_requests SET state = 'resolved', charged = ?, response_status = 409, response_type = 'application/json', response_body = ? WHERE id = ?")
        .run(req.body.action === 'refund' ? 0 : row.charged, JSON.stringify({ error: req.body.action === 'refund' ? 'generation_failed' : 'generation_result_unavailable' }), row.id)
      db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run(actorId, `generation.resolve.${req.body.action}`, req.ip ?? 'unknown', Date.now(), `${row.id} · ${row.user_id} · ${row.charged}`)
      return null
    })
    if (result) { res.status(result === 'not_found' ? 404 : 409).json({ error: result }); return }
    res.json({ ok: true })
  })
  app.post('/api/generation/channels/:id/request', opts.requireAuth, opts.requireCsrf, (req, res) => {
    const input = req.body as GenerationRequestInput
    if (!input || Object.keys(input).some((key) => !['requestId', 'path', 'method', 'body', 'files'].includes(key))
      || typeof input.requestId !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?::(?:[0-9]|1[0-5]))?$/i.test(input.requestId)
      || typeof input.path !== 'string' || input.path.length > 600 || /[\\\x00-\x20]/.test(input.path)) { res.status(400).json({ error: 'invalid_input' }); return }
    try { decodeURIComponent(input.path) } catch { res.status(400).json({ error: 'invalid_input' }); return }
    const userId = (res.locals.user as AccountUser).id
    const channelId = req.params.id as string
    const poll = input.method === 'GET' ? input.path.match(/^(v1|v3)\/(images\/)?tasks\/([^/?]+)$/) : null
    if (poll) {
      const jobId = decodeURIComponent(poll[3])
      const row = db.prepare('SELECT * FROM generation_requests WHERE user_id = ? AND channel_id = ? AND id = ? AND job_id IS NOT NULL').get(userId, channelId, jobId) as GenerationRequest | undefined
      if (!row) { res.status(404).json({ error: 'not_found' }); return }
      const channel = JSON.parse(row.channel) as StoredChannel
      if (input.body !== undefined || input.files !== undefined || input.path !== `${channel.provider === 'bytedance' ? 'v3' : 'v1'}/${channel.provider === 'sb2api-async' ? 'images/' : ''}tasks/${encodeURIComponent(jobId)}`) { res.status(400).json({ error: 'invalid_input' }); return }
      sendGenerationResponse(db, opts.origin, res, row)
      return
    }
    const fingerprint = createHash('sha256').update(JSON.stringify({ channelId, path: input.path, method: input.method, body: input.body, files: input.files })).digest('hex')
    const previous = db.prepare('SELECT * FROM generation_requests WHERE id = ?').get(input.requestId) as GenerationRequest | undefined
    if (previous) {
      if (previous.user_id !== userId || previous.fingerprint !== fingerprint) { res.status(409).json({ error: 'credit_request_conflict' }); return }
      sendGenerationResponse(db, opts.origin, res, previous, true)
      return
    }
    const config = readGenerationConfig(db)
    const channel = config.channels.find((channel) => channel.id === channelId && channel.enabled && channel.apiKey)
    if (!channel) { res.status(404).json({ error: 'generation_unavailable' }); return }
    const valid = validateGeneration(input, channel, config.models)
    if (!valid) { res.status(400).json({ error: 'invalid_input' }); return }
    const now = Date.now()
    const result = inTransaction(db, () => {
      const limits = readGenerationLimits(db)
      const userLimit = readUserGenerationLimit(db, userId).effectiveConcurrency
      const pending = pendingCounts.get(userId)!
      if (valid.requested > userLimit || Number(pending.personal) >= userLimit) return 'generation_user_concurrency_limit'
      if (Number(pending.total) >= limits.generationConcurrency) return 'generation_concurrency_limit'
      const charged = valid.requested * valid.model.creditsPerImage
      if (charged) {
        const err = changeCredits(db, { userId, amount: -charged, kind: 'generation', reason: valid.model.name, actorId: userId, requestId: `generation:${input.requestId}:reserve`, now })
        if (err) return err
      }
      db.prepare('INSERT INTO generation_requests (id, user_id, channel_id, channel, model, fingerprint, requested, price, charged, state, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(input.requestId, userId, channelId, JSON.stringify(channel), JSON.stringify(valid.model), fingerprint, valid.requested, valid.model.creditsPerImage, charged, 'processing', now, now + channel.settings.timeout * 1000)
      db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run(userId, 'generation.submit', req.ip ?? 'unknown', now, `${channel.name} / ${valid.model.modelId} · ${charged}`)
      return db.prepare('SELECT * FROM generation_requests WHERE id = ?').get(input.requestId) as GenerationRequest
    })
    if (typeof result === 'string') { res.status(['generation_concurrency_limit', 'generation_user_concurrency_limit'].includes(result) ? 429 : 409).json({ error: result }); return }
    worker.start(result, input, valid.protocol, req.ip ?? 'unknown')
    res.set({ 'X-Generation-Id': result.id, 'X-Generation-State': 'processing' }).status(202).json({ requestId: result.id })
  })
}
