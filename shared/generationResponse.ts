export function parseServerSentEventBlock(block: string): string | null {
  const data = block.split(/\r?\n/).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).replace(/^ /, '')).join('\n').trim()
  return data && data !== '[DONE]' ? data : null
}

const record = (raw: unknown): Record<string, unknown> => raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {}

export function getGenerationJob(raw: unknown) {
  const payload = record(raw)
  const data = record(payload.data)
  const first = record(Array.isArray(payload.data) ? payload.data[0] : undefined)
  const id = payload.task_id ?? first.task_id ?? (data.object === 'generation.task' ? data.id : undefined)
  return typeof id === 'string' && id.length > 0 && id.length <= 200 ? id : null
}

const rejectionCode = /\b(?:moderation_blocked|content_policy_violation|content_filter(?:ed)?|safety_violation|image_safety|image_generation_user_error|safety_blocked|prohibited_content)\b/i
const rejectionMessage = /(?:reject|block|flag|violat|denied|filter|refus)\w*.{0,100}(?:safety|content policy|moderation)|(?:safety|content policy|moderation).{0,100}(?:reject|block|flag|violat|denied|filter|refus)|(?:安全策略|安全系统|内容审核|内容政策|安全政策|内容安全|安全审核).{0,40}(?:拦截|拒绝|阻止|屏蔽|未通过|不通过|违规|禁止)|(?:违反|触发|未通过|不符合|被拦截).{0,40}(?:安全策略|安全政策|内容政策|内容审核|内容安全|安全审核)/i

export function isGenerationRejection(raw: unknown, depth = 0): boolean {
  if (typeof raw === 'string') return rejectionCode.test(raw) || rejectionMessage.test(raw)
  if (depth >= 4 || !raw || typeof raw !== 'object') return false
  const payload = record(raw)
  // 中转可能把上游错误嵌入 message 或 data.error，不检查请求提示词和图片内容。
  return ['code', 'type', 'finish_reason', 'message', 'msg', 'error', 'detail', 'fail_reason', 'cause', 'data', 'response']
    .some((field) => {
      const value = payload[field]
      if (field === 'data' && typeof value === 'string') return false
      return isGenerationRejection(value, depth + 1)
    })
}

export function getGenerationResult(raw: unknown, protocol: 'images' | 'responses' | 'gemini' | 'sub2api' | 'task', onImage?: (value: string, item: Record<string, unknown>) => void): { images: string[]; failed: boolean; terminal: boolean; blocked: boolean } {
  if (Array.isArray(raw) && protocol === 'gemini') {
    const results = raw.map((item) => getGenerationResult(item, protocol, onImage))
    return { images: [...new Set(results.flatMap((result) => result.images))], blocked: results.some((result) => result.blocked), failed: results.some((result) => result.failed), terminal: results.some((result) => result.terminal) }
  }
  const payload = record(raw)
  const data = record(payload.data)
  const response = record(payload.response)
  const status = String(data.status ?? response.status ?? payload.status ?? '').toLowerCase()
  const type = String(payload.type ?? '')
  const blocked = isGenerationRejection(payload)
  let failed = blocked || Boolean(payload.error || data.error || response.error || payload.fail_reason || data.fail_reason || payload.refusal)
    || payload.success === false || ['failed', 'failure', 'error', 'cancelled', 'canceled', 'rejected', 'blocked', 'incomplete'].includes(status)
    || type === 'error' || type.endsWith('.failed') || type === 'response.incomplete' || type === 'response.refusal.done'
  // Responses 的工具完成事件可能早于携带最终图片的 output_item.done。
  let terminal = (!type && status === 'completed') || ['image_generation.completed', 'image_edit.completed', 'response.completed'].includes(type)
  const images = new Set<string>()
  const add = (value: unknown, item: Record<string, unknown>) => {
    if (typeof value !== 'string' || !value.trim()) return
    images.add(value)
    onImage?.(value, item)
  }
  const addUrl = (value: unknown, item: Record<string, unknown>) => {
    if (typeof value === 'string' && /^(https?:\/\/|data:image\/)/i.test(value)) add(value, item)
  }
  if (protocol === 'responses') {
    if (!type && !status && Array.isArray(payload.output)) terminal = true
    const output = response.output ?? payload.output ?? (payload.type === 'response.output_item.done' ? [payload.item] : [])
    for (const raw of Array.isArray(output) ? output : []) {
      const item = record(raw)
      if (item.status === 'failed' || item.type === 'refusal' || (Array.isArray(item.content) && item.content.some((part) => record(part).type === 'refusal'))) failed = true
      if (item.type !== 'image_generation_call' || item.status === 'failed') continue
      const result = record(item.result)
      if (typeof item.result === 'string') add(item.result, item)
      else {
        const value = [result.b64_json, result.base64, result.image, result.data].find((value) => typeof value === 'string' && value.trim())
        if (value) add(value, item)
        else addUrl(result.url, item)
      }
    }
  } else if (protocol === 'gemini') {
    const feedback = record(payload.promptFeedback ?? payload.prompt_feedback)
    const block = feedback.blockReason ?? feedback.block_reason
    if (block && block !== 'BLOCK_REASON_UNSPECIFIED') failed = true
    for (const raw of Array.isArray(payload.candidates) ? payload.candidates : []) {
      const candidate = record(raw)
      const reason = candidate.finishReason ?? candidate.finish_reason
      if (reason && reason !== 'FINISH_REASON_UNSPECIFIED') {
        terminal = true
        if (reason !== 'STOP') failed = true
      }
      const content = record(candidate.content)
      for (const raw of Array.isArray(content.parts) ? content.parts : []) {
        const part = record(raw)
        if (part.thought) continue
        const image = record(part.inlineData ?? part.inline_data)
        if (String(image.mimeType ?? image.mime_type).toLowerCase().startsWith('image/')) add(image.data, image)
      }
    }
  } else {
    const result = protocol === 'sub2api' ? record(payload.result).data : protocol === 'task' ? record(data.result).images : Array.isArray(raw) ? raw : payload.data
    if (protocol === 'images' && Array.isArray(result) && !status && !type && !result.length) terminal = true
    for (const raw of Array.isArray(result) ? result : []) {
      const item = record(raw)
      if (item.error || item.refusal || item.finish_reason === 'content_filter') failed = true
      if (item.b64_json) add(item.b64_json, item)
      else addUrl(item.url, item)
    }
    if (protocol === 'images' && String(payload.type).endsWith('.completed')) {
      if (payload.b64_json) add(payload.b64_json, payload)
      else addUrl(payload.url, payload)
    }
  }
  return { images: [...images], failed, terminal, blocked }
}
