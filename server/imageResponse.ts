import type { DatabaseSync } from 'node:sqlite'
import type { Response } from 'express'
import type { GenerationRequestInput } from './types.ts'
import type { GenerationRequest } from './db/generation.ts'
import type { StoredChannel } from './generation.ts'
import { imageQueries } from './db/images.ts'
import { getTaskProtocol } from './generationProtocol.ts'

export function generationPrompt(body: GenerationRequestInput['body']) {
  if (!body) return ''
  if (typeof body.prompt === 'string') return body.prompt
  if (typeof body.input === 'string') return body.input
  const messages = body.contents ?? body.input
  if (!Array.isArray(messages)) return ''
  return messages.flatMap((message) => message.parts ?? message.content)
    .map((part) => part?.text).filter((text) => typeof text === 'string').join('\n').slice(0, 64000)
}

// 只保留界面使用的结果字段。未知扩展字段、错误和原始事件可能带有上游签名链接。
export function imageFields(item: Record<string, unknown>, key: string) {
  const fields: Record<string, string | number> = {}
  for (const name of ['size', 'quality', 'output_format', 'output_compression', 'background', 'moderation', 'revised_prompt']) {
    const value = item[name]
    if (typeof value === 'number') fields[name] = value
    if (typeof value === 'string' && value.length <= (name === 'revised_prompt' ? 64000 : 64) && !value.includes(key) && !/(?:https?:|\/\/|www\.)/i.test(value)) fields[name] = value
  }
  return fields
}

export function previewEvent(payload: Record<string, unknown>) {
  if (Array.isArray(payload.candidates)) {
    const parts = payload.candidates.flatMap((candidate) => candidate?.content?.parts ?? []).flatMap((part) => {
      const data = part?.inlineData ?? part?.inline_data
      const mimeType = data?.mimeType ?? data?.mime_type
      if (!part?.thought || !['image/png', 'image/jpeg', 'image/webp'].includes(mimeType)
        || typeof data?.data !== 'string' || !/^[a-z0-9+/]+={0,2}$/i.test(data.data)) return []
      return [{ thought: true, inlineData: { mimeType, data: data.data } }]
    })
    return parts.length ? 'data: ' + JSON.stringify({ candidates: [{ content: { parts } }] }) + '\n\n' : ''
  }
  const type = payload.type
  const field = type === 'response.image_generation_call.partial_image' ? 'partial_image_b64' : 'b64_json'
  if (field === 'b64_json' && type !== 'image_generation.partial_image' && type !== 'image_edit.partial_image') return ''
  const value = payload[field]
  if (typeof value !== 'string' || !/^[a-z0-9+/]+={0,2}$/i.test(value)) return ''
  return 'data: ' + JSON.stringify({ type, [field]: value, partial_image_index: Number(payload.partial_image_index) || 0 }) + '\n\n'
}

export function streamErrorMessage(row: GenerationRequest, zh: boolean) {
  if (row.state === 'failed' || row.state === 'resolved' || row.state === 'unconfirmed') {
    const result = JSON.parse(row.response_body)
    if (result.message) return result.message
    switch (result.error) {
      case 'generation_result_unavailable':
        return zh ? '管理员已确认扣费，生成结果不可用' : 'An administrator confirmed the charge. The result is unavailable.'
      case 'generation_failed':
        return zh ? '图像生成失败，积分已退回，请稍后重试' : 'Generation failed. Credits have been refunded; try again later.'
      case 'generation_save_failed':
        return zh ? '图片已生成，但站点未能保存，积分已退回' : 'The image was generated but could not be saved — credits have been refunded'
      case 'generation_blocked':
        return zh ? '请求被安全策略拦截，积分已退回' : 'The request was blocked by a safety policy. Credits have been refunded.'
    }
  }
  return zh ? '结果尚未确认，积分暂时保留，请联系管理员核对' : 'The result is unconfirmed. Credits are held; contact an administrator.'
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
    res.json(getTaskProtocol(channel).receipt(row.id))
    return
  }
  if (row.state === 'processing' || row.state === 'queued') {
    res.status(202).json({ requestId: row.id })
    return
  }
  res.status(row.response_status ?? 409).type(row.response_type ?? 'application/json').send(result ?? row.response_body ?? JSON.stringify({ error: 'generation_unconfirmed' }))
}

export function imageResponse(db: DatabaseSync, row: GenerationRequest & { state: 'completed' }, origin: string) {
  const images = imageQueries(db).forRequest.all(row.id, Date.now())
  if (!images.length) return null
  const protocol = row.response_body
  const data = images.map((image) => ({
    ...JSON.parse(String(image.metadata)).fields,
    url: origin + '/api/images/' + image.id,
  }))
  const stream = row.response_type === 'text/event-stream'
  let payload: unknown
  if (protocol === 'gemini') {
    const parts = data.map((item, i) => ({ inlineData: { mimeType: images[i].mime, data: item.url } }))
    payload = { candidates: [{ content: { parts }, finishReason: 'STOP' }] }
  } else if (protocol === 'responses') {
    const output = data.map(({ url, ...fields }, i) => ({ ...fields, type: 'image_generation_call', status: 'completed', id: images[i].id, result: url }))
    payload = stream ? { type: 'response.completed', response: { output } } : { output }
  } else if (protocol === 'sub2api') payload = { status: 'completed', result: { data } }
  else if (protocol === 'task') payload = { data: { status: 'completed', result: { images: data } } }
  else payload = stream ? { object: 'image.generation.result', data } : { data }
  const text = JSON.stringify(payload)
  return stream ? 'data: ' + text + '\n\ndata: [DONE]\n\n' : text
}
