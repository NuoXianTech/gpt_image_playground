import type { DatabaseSync } from 'node:sqlite'
import type { Response } from 'express'
import type { GenerationRequestInput, ManagedModel } from './types.ts'
import { buildDirectApiUrl, getNewApiProxyRoot } from '../shared/apiUrl.ts'
import { getGenerationJob, getGenerationResult, parseServerSentEventBlock } from '../shared/generationResponse.ts'
import { changeCredits } from './credits.ts'
import { inTransaction } from './database.ts'
import type { readGenerationConfig } from './generation.ts'
import { decryptSecret } from './secrets.ts'

export type StoredChannel = ReturnType<typeof readGenerationConfig>['channels'][number]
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
  state: 'processing' | 'queued' | 'completed' | 'failed' | 'unconfirmed' | 'resolved'
  job_id: string | null
  response_status: number | null
  response_type: string | null
  response_body: string | null
  created_at: number
  expires_at: number
}

export function settleGeneration(db: DatabaseSync, row: GenerationRequest, count: number, status: number, contentType: string, body: string, ip: string) {
  inTransaction(db, () => {
    const current = db.prepare('SELECT state, charged FROM generation_requests WHERE id = ?').get(row.id)!
    if (!['processing', 'queued', 'unconfirmed'].includes(String(current.state))) return
    const charged = Math.min(count, row.requested) * row.price
    const refund = Number(current.charged) - charged
    const model = JSON.parse(row.model) as ManagedModel
    const channel = JSON.parse(row.channel) as StoredChannel
    const target = `${channel.name} / ${model.modelId}`
    if (refund) {
      changeCredits(db, { userId: row.user_id, amount: refund, kind: 'refund', reason: model.name, actorId: row.user_id, requestId: `generation:${row.id}:refund`, now: Date.now() })
      db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run(row.user_id, 'credit.refund', ip, Date.now(), `${target} +${refund}`)
    }
    db.prepare('UPDATE generation_requests SET state = ?, charged = ?, response_status = ?, response_type = ?, response_body = ? WHERE id = ?')
      .run(count ? 'completed' : 'failed', charged, status, contentType, body, row.id)
    db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run(row.user_id, count ? 'generation.completed' : 'generation.failed', ip, Date.now(), `${target} · ${count} · ${charged}`)
  })
}

function markUnconfirmed(db: DatabaseSync, id: string) {
  inTransaction(db, () => {
    const result = db.prepare("UPDATE generation_requests SET state = 'unconfirmed', response_status = 409, response_type = 'application/json', response_body = ? WHERE id = ? AND state IN ('processing', 'queued')")
      .run(JSON.stringify({ error: 'generation_unconfirmed' }), id)
    if (!result.changes) return
    const row = db.prepare('SELECT user_id, charged FROM generation_requests WHERE id = ?').get(id)!
    db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run(String(row.user_id), 'generation.unconfirmed', 'unknown', Date.now(), `${id} · ${row.charged}`)
  })
}

export function recoverGenerationRequests(db: DatabaseSync, startup = false) {
  if (startup) db.prepare("UPDATE generation_requests SET state = 'queued' WHERE state = 'processing' AND job_id IS NOT NULL").run()
  const rows = db.prepare(`SELECT id FROM generation_requests WHERE (state IN ('processing', 'queued') AND expires_at <= ?)${startup ? " OR (state = 'processing' AND job_id IS NULL)" : ''}`).all(Date.now())
  for (const row of rows) markUnconfirmed(db, String(row.id))
  db.prepare("UPDATE generation_requests SET response_status = 410, response_type = 'application/json', response_body = ? WHERE state = 'completed' AND response_status != 410 AND created_at < ?")
    .run(JSON.stringify({ error: 'generation_result_expired' }), Date.now() - 24 * 60 * 60 * 1000)
}

export function sendGenerationResponse(res: Response, row: GenerationRequest, submit = false) {
  res.set({ 'X-Generation-Id': row.id, 'X-Generation-State': row.state })
  if (submit && row.job_id && ['queued', 'completed'].includes(row.state) && row.response_status !== 410) {
    const channel = JSON.parse(row.channel) as StoredChannel
    res.json(channel.provider === 'sb2api-async' ? { task_id: row.job_id } : { data: [{ task_id: row.job_id }] })
    return
  }
  if (row.state === 'processing' || row.state === 'queued') {
    res.status(202).json({ requestId: row.id })
    return
  }
  res.status(row.response_status ?? 409).type(row.response_type ?? 'application/json').send(row.response_body ?? JSON.stringify({ error: 'generation_unconfirmed' }))
}

type Protocol = Parameters<typeof getGenerationResult>[1]

export function createGenerationWorker(db: DatabaseSync, secretKey: Buffer) {
  const executions = new Map<string, { controller: AbortController; promise: Promise<void>; text: string; stream: boolean; subscribers: Set<Response> }>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  let stopped = false
  const read = (id: string) => db.prepare('SELECT * FROM generation_requests WHERE id = ?').get(id) as GenerationRequest

  const schedule = (row: GenerationRequest) => {
    if (stopped || timers.has(row.id)) return
    const timer = setTimeout(() => {
      timers.delete(row.id)
      const current = read(row.id)
      if (current.state !== 'queued') return
      const channel = JSON.parse(current.channel) as StoredChannel
      const protocol = channel.provider === 'sb2api-async' ? 'sub2api' : 'task'
      start(current, { requestId: current.id, method: 'GET', path: `${channel.provider === 'bytedance' ? 'v3' : 'v1'}/${protocol === 'sub2api' ? 'images/' : ''}tasks/${encodeURIComponent(current.job_id!)}` }, protocol, 'unknown')
    }, 1000)
    timer.unref()
    timers.set(row.id, timer)
  }

  const start = (row: GenerationRequest, input: GenerationRequestInput, protocol: Protocol, ip: string) => {
    if (stopped || executions.has(row.id)) return
    const controller = new AbortController()
    const execution = { controller, promise: Promise.resolve(), text: '', stream: false, subscribers: new Set<Response>() }
    executions.set(row.id, execution)
    execution.promise = (async () => {
      const timer = setTimeout(() => controller.abort(), Math.max(1, row.expires_at - Date.now()))
      const images = new Set<string>()
      let failed = false
      let dispatched = false
      let contentType = 'application/json'
      const collect = (payload: unknown) => {
        const result = getGenerationResult(payload, protocol)
        result.images.forEach((image) => images.add(image))
        failed ||= result.failed
      }
      try {
        const channel = JSON.parse(row.channel) as StoredChannel
        const [version, ...parts] = input.path.split('/')
        const target = channel.provider === 'new-api' ? `${getNewApiProxyRoot(channel.baseUrl)}/${input.path}` : buildDirectApiUrl(channel.baseUrl, parts.join('/'), version)
        const key = decryptSecret(channel.apiKey, secretKey)
        const headers: Record<string, string> = protocol === 'gemini' ? { 'x-goog-api-key': key } : { Authorization: `Bearer ${key}` }
        headers['X-Request-ID'] = row.id
        let body: string | FormData | undefined
        if (input.files?.length) {
          const form = new FormData()
          for (const [field, value] of Object.entries(input.body!)) form.append(field, typeof value === 'object' ? JSON.stringify(value) : String(value))
          for (const file of input.files) form.append(file.field, new Blob([Buffer.from(file.data, 'base64')], { type: file.type }), file.name)
          body = form
        } else if (input.body) {
          headers['Content-Type'] = 'application/json'
          body = JSON.stringify(input.body)
        }
        dispatched = true
        const upstream = await fetch(target, { method: input.method, headers, body, signal: controller.signal, redirect: 'error' })
        // 服务商明确拒绝请求才可直接退款；网关超时或断流不能证明任务没有执行。
        if (!upstream.ok) {
          failed = [400, 401, 403, 404, 422, 429].includes(upstream.status) && input.method === 'POST'
          await upstream.body?.cancel()
          throw new Error('generation_failed')
        }
        if (!upstream.body) throw new Error('generation_unconfirmed')
        execution.stream = upstream.headers.get('Content-Type')?.includes('text/event-stream') === true
        contentType = execution.stream ? 'text/event-stream' : 'application/json'
        const reader = upstream.body.getReader()
        const decoder = new TextDecoder()
        let bytes = 0
        let buffer = ''
        let text = ''
        const emit = (block: string) => {
          const data = parseServerSentEventBlock(block)
          if (data) collect(JSON.parse(data))
          const safe = block.split(key).join('[redacted]')
          execution.text += safe
          for (const res of execution.subscribers) {
            // 慢客户端断开后通过缓存结果恢复，避免阻塞服务端执行。
            if (!res.write(safe) && res.writableLength > 4 * 1024 * 1024) { execution.subscribers.delete(res); res.destroy() }
          }
        }
        try {
          while (true) {
            const chunk = await reader.read()
            if (chunk.done) break
            bytes += chunk.value.byteLength
            if (bytes > 128 * 1024 * 1024) throw new Error('generation_unconfirmed')
            const value = decoder.decode(chunk.value, { stream: true })
            text += value
            if (!execution.stream) continue
            buffer += value
            let idx = buffer.search(/\r?\n\r?\n/)
            while (idx >= 0) {
              const separator = buffer.match(/\r?\n\r?\n/)![0]
              emit(buffer.slice(0, idx + separator.length))
              buffer = buffer.slice(idx + separator.length)
              idx = buffer.search(/\r?\n\r?\n/)
            }
          }
          const tail = decoder.decode()
          text += tail
          if (execution.stream && buffer + tail) emit(buffer + tail)
        } finally { await reader.cancel().catch(() => {}); reader.releaseLock() }
        text = text.split(key).join('[redacted]')
        if (!execution.stream) {
          const payload = JSON.parse(text) as unknown
          collect(payload)
          const job = input.method === 'POST' && !images.size && !failed ? getGenerationJob(payload) : null
          if (job) {
            db.prepare("UPDATE generation_requests SET state = 'queued', job_id = ?, response_status = 200, response_type = ?, response_body = ? WHERE id = ? AND state = 'processing'").run(job, contentType, text, row.id)
            return
          }
          if (input.method === 'GET' && !failed && !images.size && !getGenerationResult(payload, protocol).terminal) return
        }
        if (!images.size || failed) throw new Error('generation_failed')
        settleGeneration(db, row, images.size, 200, contentType, text, ip)
      } catch {
        console.warn('站点图像请求未完成', failed ? '服务商返回失败' : '结果尚未确认')
        if (images.size) settleGeneration(db, row, images.size, 200, contentType, execution.text, ip)
        else if (failed || !dispatched) settleGeneration(db, row, 0, 409, 'application/json', JSON.stringify({ error: 'generation_failed' }), ip)
        else if ((input.method !== 'GET' || controller.signal.aborted) && !(stopped && row.job_id)) markUnconfirmed(db, row.id)
      } finally {
        clearTimeout(timer)
        const current = read(row.id)
        for (const res of execution.subscribers) {
          if (current.state !== 'completed') {
            const message = current.state === 'failed'
              ? res.locals.chinese ? '图像生成失败，积分已退回，请稍后重试' : 'Generation failed. Credits have been refunded; try again later.'
              : res.locals.chinese ? '结果尚未确认，积分暂时保留，请联系管理员核对' : 'The result is unconfirmed. Credits are held; contact an administrator.'
            res.write(`\nevent: error\ndata: ${JSON.stringify({ error: { message } })}\n\n`)
          }
          res.end()
        }
        executions.delete(row.id)
        if (current.state === 'queued') schedule(current)
      }
    })()
  }

  recoverGenerationRequests(db, true)
  for (const row of db.prepare("SELECT * FROM generation_requests WHERE state = 'queued'").all() as GenerationRequest[]) schedule(row)

  return {
    start,
    subscribe(row: GenerationRequest, res: Response) {
      const execution = executions.get(row.id)
      if (!execution?.stream || row.state !== 'processing') return false
      res.status(200).set({ 'Content-Type': 'text/event-stream', 'X-Generation-Id': row.id, 'X-Generation-State': 'processing' }).flushHeaders()
      if (execution.text) res.write(execution.text)
      execution.subscribers.add(res)
      res.once('close', () => execution.subscribers.delete(res))
      return true
    },
    async stop() {
      stopped = true
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
      for (const execution of executions.values()) execution.controller.abort()
      await Promise.allSettled([...executions.values()].map((execution) => execution.promise))
    },
  }
}
