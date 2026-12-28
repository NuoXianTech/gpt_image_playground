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

export function getGenerationResult(raw: unknown, protocol: 'images' | 'responses' | 'gemini' | 'sub2api' | 'task'): { images: string[]; failed: boolean; terminal: boolean } {
  if (Array.isArray(raw) && protocol === 'gemini') {
    const results = raw.map((item) => getGenerationResult(item, protocol))
    return { images: [...new Set(results.flatMap((result) => result.images))], failed: results.some((result) => result.failed), terminal: results.some((result) => result.terminal) }
  }
  const payload = record(raw)
  const data = record(payload.data)
  const status = protocol === 'sub2api' ? payload.status : data.status
  const response = record(payload.response)
  const failed = Boolean(payload.error) || Boolean(response.error) || response.status === 'failed' || ['failed', 'cancelled'].includes(String(status)) || ['error', 'response.failed', 'response.incomplete'].includes(String(payload.type))
  const images = new Set<string>()
  const add = (value: unknown) => { if (typeof value === 'string' && value.trim()) images.add(value) }
  const addUrl = (value: unknown) => { if (typeof value === 'string' && /^https?:\/\//i.test(value)) add(value) }
  if (protocol === 'responses') {
    const output = response.output ?? payload.output ?? (payload.type === 'response.output_item.done' ? [payload.item] : [])
    for (const raw of Array.isArray(output) ? output : []) {
      const item = record(raw)
      if (item.type !== 'image_generation_call' || item.status === 'failed') continue
      const result = record(item.result)
      if (typeof item.result === 'string') add(item.result)
      else {
        const value = [result.b64_json, result.base64, result.image, result.data].find((value) => typeof value === 'string' && value.trim())
        if (value) add(value)
        else addUrl(result.url)
      }
    }
  } else if (protocol === 'gemini') {
    for (const raw of Array.isArray(payload.candidates) ? payload.candidates : []) {
      const content = record(record(raw).content)
      for (const raw of Array.isArray(content.parts) ? content.parts : []) {
        const part = record(raw)
        if (part.thought) continue
        const image = record(part.inlineData ?? part.inline_data)
        if (String(image.mimeType ?? image.mime_type).startsWith('image/')) add(image.data)
      }
    }
  } else {
    const result = protocol === 'sub2api' ? record(payload.result).data : protocol === 'task' ? record(data.result).images : Array.isArray(raw) ? raw : payload.data
    for (const raw of Array.isArray(result) ? result : []) {
      const item = record(raw)
      if (protocol !== 'task' && item.b64_json) add(item.b64_json)
      else addUrl(item.url)
    }
    if (protocol === 'images' && String(payload.type).endsWith('.completed')) {
      if (payload.b64_json) add(payload.b64_json)
      else addUrl(payload.url)
    }
  }
  return { images: [...images], failed, terminal: String(payload.type).endsWith('.completed') || status === 'completed' || payload.type === 'response.completed' }
}
