import type { DatabaseSync } from 'node:sqlite'
import type { ChannelErrorRule, ManagedModel } from './types.ts'
import type { StoredChannel } from './generation.ts'
import type { StoredImage } from './imageStore.ts'
import type { Protocol } from './generationProtocol.ts'
import { changeCredits } from './credits.ts'
import { inTransaction } from './database.ts'
import { auditQueries, writeAudit } from './db/audit.ts'
import { generationQueries, type GenerationRequest } from './db/generation.ts'
import { imageQueries } from './db/images.ts'
import { userQueries } from './db/users.ts'
import { readImageRetentionHours } from './siteSettings.ts'

type Settlement =
  | { kind: 'review'; action: 'charge' | 'refund'; actorId: string; ip: string }
  | { kind: 'automatic'; images: StoredImage[]; protocol: Protocol; stream: boolean; httpStatus: number; failure: { error: string; message?: string } }

const REVIEW_ERRORS = { charge: 'generation_result_unavailable', refund: 'generation_failed' }

export function settleGeneration(db: DatabaseSync, id: string, result: Settlement) {
  return inTransaction(db, () => {
    const queries = generationQueries(db)
    const row = queries.byId.get(id) as GenerationRequest | undefined
    if (!row) return 'not_found'

    // 已确认的决定只能同向重试。免费任务扣费与退款的金额都是零，按保存的决定区分。
    if (result.kind === 'review') {
      if (row.state === 'resolved') {
        return JSON.parse(row.response_body).error === REVIEW_ERRORS[result.action] ? null : 'credit_request_conflict'
      }
      if (row.state !== 'unconfirmed') return 'credit_request_conflict'
    } else if (row.state !== 'processing' && row.state !== 'queued' && row.state !== 'unconfirmed') {
      return 'credit_request_conflict'
    }

    const now = Date.now()
    const count = result.kind === 'automatic' ? result.images.length : 0
    const charged = result.kind === 'automatic'
      ? Math.min(count, row.requested) * row.price
      : result.action === 'charge' ? row.charged : 0
    const refund = row.charged - charged
    const actorId = result.kind === 'review' ? result.actorId : row.user_id
    if (refund) {
      const model = JSON.parse(row.model) as ManagedModel
      const error = changeCredits(db, { userId: row.user_id, amount: refund, kind: 'refund', reason: model.name, actorId, requestId: `generation:${id}:refund`, now })
      if (error) throw new Error(error)
    }

    if (result.kind === 'review') {
      const user = userQueries(db).email.get(row.user_id)!
      queries.finish.run('resolved', charged, 409, 'application/json', JSON.stringify({ error: REVIEW_ERRORS[result.action] }), id)
      writeAudit(db, actorId, `generation.resolve.${result.action}`, result.ip, now, String(user.email))
      return null
    }

    if (count) {
      const expires = now + readImageRetentionHours(db) * 3600000
      for (const image of result.images) {
        imageQueries(db).insert.run(image.id, id, image.mime, image.width, image.height, image.bytes, image.metadata, now, expires)
      }
      // 图片清理后仍需保留交付张数和从提交到保存完成的耗时。
      queries.recordResult.run(id, count, Math.max(0, now - row.created_at))
    }
    const channel = JSON.parse(row.channel) as StoredChannel
    const ip = String(auditQueries(db).submission.get(id)?.ip ?? 'unknown')
    if (refund) writeAudit(db, row.user_id, 'credit.refund', ip, now, channel.name)
    queries.finish.run(count ? 'completed' : 'failed', charged, count ? 200 : 409,
      count && result.stream ? 'text/event-stream' : 'application/json', count ? result.protocol : JSON.stringify(result.failure), id)
    const target = !count && result.httpStatus >= 400 ? `${channel.name}（HTTP ${result.httpStatus}）` : channel.name
    writeAudit(db, row.user_id, count ? 'generation.completed' : 'generation.failed', ip, now, target)
    return null
  })
}

export function markUnconfirmed(db: DatabaseSync, id: string, rule?: ChannelErrorRule) {
  inTransaction(db, () => {
    const row = generationQueries(db).markUnconfirmed
      .get(JSON.stringify({ error: 'generation_unconfirmed', message: rule?.message }), id)
    if (!row) return
    const target = rule ? `${row.name}（HTTP ${rule.status}）` : String(row.name)
    const ip = String(auditQueries(db).submission.get(id)?.ip ?? 'unknown')
    writeAudit(db, String(row.user_id), 'generation.unconfirmed', ip, Date.now(), target)
  })
}

export function recoverGenerationRequests(db: DatabaseSync, startup = false) {
  if (startup) generationQueries(db).requeueJobs.run()
  const rows = generationQueries(db).recovery.all(Date.now(), Number(startup))
  for (const row of rows) markUnconfirmed(db, String(row.id))
}
