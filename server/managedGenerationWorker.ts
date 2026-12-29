import type { DatabaseSync } from 'node:sqlite'
import type { Response } from 'express'
import type { ChannelErrorRule, GenerationRequestInput, ManagedModel } from './types.ts'
import { buildDirectApiUrl, getNewApiProxyRoot } from '../shared/apiUrl.ts'
import { getGenerationJob, getGenerationResult, isGenerationRejection, parseServerSentEventBlock } from '../shared/generationResponse.ts'
import { changeCredits } from './credits.ts'
import { inTransaction } from './database.ts'
import type { readGenerationConfig } from './generation.ts'
import { readImageRetentionHours } from './siteSettings.ts'
import { generationPrompt, imageFields, imageResponse, previewEvent, type Protocol } from './imageResponse.ts'
import { ImageDownloadError } from './imageDownload.ts'
import type { createImageStore, StoredImage } from './imageStore.ts'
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

function settleGeneration(db: DatabaseSync, row: GenerationRequest, images: StoredImage[], protocol: Protocol, stream: boolean, ip: string, failure: { error: string; message?: string }, rule?: ChannelErrorRule) {
  return inTransaction(db, () => {
    const count = images.length
    const current = db.prepare('SELECT state, charged FROM generation_requests WHERE id = ?').get(row.id)!
    if (!['processing', 'queued', 'unconfirmed'].includes(String(current.state))) return false
    const now = Date.now()
    const expires = now + readImageRetentionHours(db) * 3600000
    for (const image of images) {
      db.prepare('INSERT INTO generation_images (id, request_id, mime, width, height, bytes, metadata, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(image.id, row.id, image.mime, image.width, image.height, image.bytes, image.metadata, now, expires)
    }
    const charged = Math.min(count, row.requested) * row.price
    const refund = Number(current.charged) - charged
    const model = JSON.parse(row.model) as ManagedModel
    const channel = JSON.parse(row.channel) as StoredChannel
    const stage = failure.error === 'generation_save_failed' ? ' · 图片保存失败' : rule ? ` · HTTP ${rule.status}` : ''
    const target = `${channel.name} / ${model.modelId}${stage}`
    if (refund) {
      changeCredits(db, { userId: row.user_id, amount: refund, kind: 'refund', reason: model.name, actorId: row.user_id, requestId: `generation:${row.id}:refund`, now: Date.now() })
      db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run(row.user_id, 'credit.refund', ip, Date.now(), `${target} +${refund}`)
    }
    db.prepare('UPDATE generation_requests SET state = ?, charged = ?, response_status = ?, response_type = ?, response_body = ? WHERE id = ?')
      .run(count ? 'completed' : 'failed', charged, count ? 200 : 409, count && stream ? 'text/event-stream' : 'application/json', count ? protocol : JSON.stringify(failure), row.id)
    db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run(row.user_id, count ? 'generation.completed' : 'generation.failed', ip, Date.now(), `${target} · ${count} · ${charged}`)
    return true
  })
}

function markUnconfirmed(db: DatabaseSync, id: string, rule?: ChannelErrorRule) {
  inTransaction(db, () => {
    const result = db.prepare("UPDATE generation_requests SET state = 'unconfirmed', response_status = 409, response_type = 'application/json', response_body = ? WHERE id = ? AND state IN ('processing', 'queued')")
      .run(JSON.stringify({ error: 'generation_unconfirmed', message: rule?.message }), id)
    if (!result.changes) return
    const row = db.prepare('SELECT user_id, charged FROM generation_requests WHERE id = ?').get(id)!
    db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run(String(row.user_id), 'generation.unconfirmed', 'unknown', Date.now(), `${id} · ${row.charged}${rule ? ` · HTTP ${rule.status}` : ''}`)
  })
}

export function recoverGenerationRequests(db: DatabaseSync, startup = false) {
  if (startup) db.prepare("UPDATE generation_requests SET state = 'queued' WHERE state = 'processing' AND job_id IS NOT NULL").run()
  const rows = db.prepare(`SELECT id FROM generation_requests WHERE (state IN ('processing', 'queued') AND expires_at <= ?)${startup ? " OR (state = 'processing' AND job_id IS NULL)" : ''}`).all(Date.now())
  for (const row of rows) markUnconfirmed(db, String(row.id))
}

export function sendGenerationResponse(db: DatabaseSync, origin: string, res: Response, row: GenerationRequest, submit = false) {
  res.set({ 'X-Generation-Id': row.id, 'X-Generation-State': row.state })
  const result = row.state === 'completed' ? imageResponse(db, row, origin) : null
  if (row.state === 'completed' && !result) {
    res.status(410).json({ error: 'generation_result_expired' })
    return
  }
  if (submit && row.job_id && ['queued', 'completed'].includes(row.state)) {
    const channel = JSON.parse(row.channel) as StoredChannel
    res.json(channel.provider === 'sb2api-async' ? { task_id: row.id } : { data: [{ task_id: row.id }] })
    return
  }
  if (row.state === 'processing' || row.state === 'queued') {
    res.status(202).json({ requestId: row.id })
    return
  }
  res.status(row.response_status ?? 409).type(row.response_type ?? 'application/json').send(result ?? row.response_body ?? JSON.stringify({ error: 'generation_unconfirmed' }))
}

export function createGenerationWorker(db: DatabaseSync, secretKey: Buffer, origin: string, store: ReturnType<typeof createImageStore>) {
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
      const channel = JSON.parse(row.channel) as StoredChannel
      const images = new Map<string, { metadata: string; fallback?: string }>()
      const submitting = input.method === 'POST'
      const prompt = submitting ? generationPrompt(input.body) : row.response_body ?? ''
      let failed = false
      let blocked = false
      let saveFailed = false
      let rule: ChannelErrorRule | undefined
      let httpStatus = 0
      let terminal = false
      let dispatched = false
      const collect = (payload: unknown, key: string) => {
        const result = getGenerationResult(payload, protocol, (value, item) => {
          if (images.size >= row.requested || images.has(value)) return
          const fields = { ...imageFields(payload as Record<string, unknown>, key), ...imageFields(item, key) }
          const fallback = typeof item.url === 'string' && item.url !== value && /^https?:\/\//i.test(item.url) ? item.url : undefined
          images.set(value, { metadata: JSON.stringify({ prompt, fields }), fallback })
        })
        blocked ||= result.blocked
        failed ||= result.failed
        terminal ||= result.terminal
      }
      try {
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
        httpStatus = upstream.status
        // 提交失败按未交付退款；查询失败不能推断已受理的任务失败。
        failed = submitting && !upstream.ok
        if (failed) {
          rule = channel.errorRules?.find((item) => item.status === httpStatus)
          if (rule) {
            void upstream.body?.cancel().catch(() => {})
            return
          }
        }
        if (!upstream.body) throw new Error('generation_unconfirmed')
        execution.stream = upstream.ok && upstream.headers.get('Content-Type')?.toLowerCase().includes('text/event-stream') === true
        const reader = upstream.body.getReader()
        const decoder = new TextDecoder()
        let bytes = 0
        let buffer = ''
        let text = ''
        const emit = (block: string) => {
          if (/^event:\s*(?:error|[\w.]+\.failed)\s*$/m.test(block)) failed = true
          if (/^data:\s*\[DONE\]\s*$/m.test(block)) terminal = true
          const data = parseServerSentEventBlock(block)
          const event = data ? JSON.parse(data) : null
          if (event) collect(event, key)
          if ((failed || terminal) && !images.size) {
            failed = true
            throw new Error('generation_failed')
          }
          const safe = event && previewEvent(event)
          if (!safe) return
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
            if (bytes > (upstream.ok ? 128 * 1024 * 1024 : 64 * 1024)) throw new Error('generation_unconfirmed')
            const value = decoder.decode(chunk.value, { stream: true })
            if (!execution.stream) { text += value; continue }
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
        if (!execution.stream) {
          if (!upstream.ok) {
            let error: unknown
            try { error = JSON.parse(text) } catch { error = text }
            blocked = isGenerationRejection(error)
            failed ||= blocked
            throw new Error('generation_failed')
          }
          const payload = JSON.parse(text) as unknown
          collect(payload, key)
          const job = submitting && !images.size && !failed ? getGenerationJob(payload) : null
          if (job) {
            db.prepare("UPDATE generation_requests SET state = 'queued', job_id = ?, response_status = 200, response_type = ?, response_body = ? WHERE id = ? AND state = 'processing'").run(job, 'application/json', prompt, row.id)
            return
          }
          if (!submitting && !failed && !images.size && !terminal) return
          if (!images.size && terminal) failed = true
        }
        if (!images.size) throw new Error('generation_failed')
      } catch (err) {
        // 只有提交前或建连时失败才能确认请求未送达。轮询失败不能据此退款。
        const code = (err as { cause?: { code?: string } })?.cause?.code
        if (submitting && (!dispatched || ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT'].includes(code ?? ''))) failed = true
        if (!images.size) {
          if (failed || submitting || controller.signal.aborted) {
            console.warn('站点图像请求未完成', row.id, httpStatus, blocked ? '内容拦截' : failed ? '请求失败' : '结果尚未确认')
            if (!failed && !(stopped && row.job_id)) markUnconfirmed(db, row.id)
          }
        }
      } finally {
        clearTimeout(timer)
        if (rule && !rule.refund) {
          markUnconfirmed(db, row.id, rule)
        } else if (images.size || failed) {
          const saved: StoredImage[] = []
          // 生图结束后单独限制取图时间，用户断开连接不取消服务端保存。
          const deadline = Date.now() + 60_000
          if (images.size) db.prepare("UPDATE generation_requests SET expires_at = ? WHERE id = ? AND state IN ('processing', 'queued')").run(deadline, row.id)
          const signal = AbortSignal.timeout(60_000)
          for (const [value, { metadata, fallback }] of images) {
            for (const source of fallback ? [value, fallback] : [value]) {
              if (signal.aborted) break
              try {
                saved.push(await store.save(source, metadata, signal))
                break
              } catch (err) {
                // 下载错误可能含有签名链接，日志只记录受控原因或系统错误码。
                const code = (err as NodeJS.ErrnoException).code
                const reason = err instanceof ImageDownloadError ? err.message : code && /^[A-Z_0-9]+$/.test(code) ? code : '图片解码或写入失败'
                console.warn('站点图片保存失败', row.id, /^https?:\/\//i.test(source) ? 'URL' : 'Base64', reason)
              }
            }
          }
          saveFailed = images.size > 0 && !saved.length
          const failure = saveFailed
            ? { error: 'generation_save_failed' }
            : { error: blocked ? 'generation_blocked' : 'generation_failed', message: rule?.message }
          let committed = false
          try {
            committed = settleGeneration(db, row, saved, protocol, execution.stream, ip, failure, rule)
          } catch (err) {
            console.error('站点图片结算失败', err)
            markUnconfirmed(db, row.id)
          } finally {
            if (!committed) for (const image of saved) {
              try { store.remove(image.id) } catch (err) { console.warn('清理未结算图片失败', err) }
            }
          }
        }
        const current = read(row.id)
        for (const res of execution.subscribers) {
          if (current.state === 'completed') res.write(imageResponse(db, current, origin)!)
          else {
            const zh = res.locals.chinese
            let message = zh ? '结果尚未确认，积分暂时保留，请联系管理员核对' : 'The result is unconfirmed. Credits are held; contact an administrator.'
            if (current.state === 'failed') {
              if (saveFailed) message = zh ? '图片已生成，但站点未能保存，积分已退回' : 'The image was generated but could not be saved — credits have been refunded'
              else if (blocked) message = zh ? '请求被安全策略拦截，积分已退回' : 'The request was blocked by a safety policy. Credits have been refunded.'
              else message = zh ? '图像生成失败，积分已退回，请稍后重试' : 'Generation failed. Credits have been refunded; try again later.'
            }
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
      store.stop()
    },
  }
}
