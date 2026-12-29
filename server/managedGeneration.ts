import type { GenerationRequestInput, ManagedModel } from './types.ts'
import type { StoredChannel } from './managedGenerationWorker.ts'

export { recoverGenerationRequests } from './managedGenerationWorker.ts'

const IMAGE_FIELDS = ['model', 'prompt', 'n', 'size', 'quality', 'moderation', 'output_format', 'output_compression', 'complexity', 'svg', 'svg[model]', 'svg[reasoning][effort]', 'frame_count', 'frame_duration_ms', 'background', 'response_format', 'stream', 'partial_images', 'image', 'mask', 'watermark', 'aspect_ratio', 'image_size', 'resolution']

function getRequestProtocol(path: string, channel: StoredChannel) {
  const version = channel.provider === 'bytedance' ? 'v3' : 'v1'
  if (path === `${version}/responses` && ['openai', 'new-api'].includes(channel.provider)) return 'responses' as const
  if (/^v1beta\/models\/[^/]+:(?:generateContent|streamGenerateContent)(?:\?alt=sse)?$/.test(path) && ['google', 'new-api'].includes(channel.provider)) return 'gemini' as const
  if (channel.provider === 'sb2api-async' && /^v1\/images\/(?:generations|edits)\/async$/.test(path)) return 'sub2api' as const
  if (channel.provider !== 'google' && channel.provider !== 'sb2api-async' && [ `${version}/images/generations`, `${version}/images/edits` ].includes(path)) return 'images' as const
  return null
}

export function validateGeneration(input: GenerationRequestInput, channel: StoredChannel, models: ManagedModel[]) {
  const protocol = getRequestProtocol(input.path, channel)
  const body = input.body
  if (!protocol || input.method !== 'POST' || !body || typeof body !== 'object' || Array.isArray(body)) return null
  const modelId = protocol === 'gemini' ? decodeURIComponent(input.path.split('/models/')[1].split(':')[0]) : body.model
  const model = models.find((model) => model.channelId === channel.id && model.enabled && (protocol === 'gemini' ? model.modelId.replace(/^models\//, '') : model.modelId) === modelId)
  if (!model) return null
  const requested = protocol === 'gemini' || protocol === 'responses' ? 1 : Number(body.n ?? 1)
  if (!Number.isInteger(requested) || requested < 1 || requested > 16) return null
  if (input.files && (!Array.isArray(input.files) || input.files.length > 18 || protocol !== 'images' && protocol !== 'sub2api'
    || !input.path.includes('/edits') || input.files.some((file) => !file || !['image', 'image[]', 'mask', 'markup'].includes(file.field)
      || typeof file.name !== 'string' || file.name.length > 100 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)
      || typeof file.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(file.data)))) return null
  if (protocol === 'responses') {
    if (Object.keys(body).some((key) => !['model', 'input', 'tools', 'tool_choice', 'reasoning', 'stream', 'include'].includes(key))
      || !Array.isArray(body.tools) || body.tools.length !== 1 || !body.tools[0] || typeof body.tools[0] !== 'object' || body.tools[0].type !== 'image_generation'
      || (typeof body.input === 'string' ? !body.input.trim() || body.input.length > 64000 : !Array.isArray(body.input) || !body.input.length || body.input.length > 16)) return null
    if (Array.isArray(body.input) && body.input.some((message) => !message || typeof message !== 'object' || message.role !== 'user'
      || Object.keys(message).some((key) => !['role', 'content'].includes(key)) || !Array.isArray(message.content)
      || message.content.some((part: Record<string, unknown>) => !part || typeof part !== 'object'
        || (part.type === 'input_text' ? typeof part.text !== 'string' || part.text.length > 64000 || Object.keys(part).some((key) => !['type', 'text'].includes(key))
          : part.type !== 'input_image' || typeof part.image_url !== 'string' || !part.image_url.startsWith('data:image/') || Object.keys(part).some((key) => !['type', 'image_url'].includes(key)))))) return null
    const tool = body.tools[0] as Record<string, unknown>
    if (Object.keys(tool).some((key) => !['type', 'action', 'model', 'size', 'quality', 'moderation', 'output_format', 'output_compression', 'complexity', 'svg', 'frame_count', 'frame_duration_ms', 'background', 'partial_images', 'input_image_mask'].includes(key))) return null
    if (channel.settings.imageGenerationModel) tool.model = channel.settings.imageGenerationModel
    else delete tool.model
    body.tool_choice = 'required'
    if (channel.settings.reasoningEffort) body.reasoning = { effort: channel.settings.reasoningEffort }
    else delete body.reasoning
  } else if (protocol === 'gemini') {
    if (Object.keys(body).some((key) => !['contents', 'tools', 'generationConfig'].includes(key)) || !Array.isArray(body.contents) || !body.contents.length || body.contents.length > 16) return null
    if (body.contents.some((content) => !content || typeof content !== 'object' || content.role !== 'user'
      || Object.keys(content).some((key) => !['role', 'parts'].includes(key)) || !Array.isArray(content.parts)
      || content.parts.some((part: Record<string, unknown>) => !part || typeof part !== 'object' || Object.keys(part).some((key) => !['text', 'inlineData', 'imageMetadata'].includes(key))
        || (part.text !== undefined && (typeof part.text !== 'string' || part.text.length > 64000))))) return null
    const config = body.generationConfig as Record<string, unknown> | undefined
    if (!config || typeof config !== 'object' || Array.isArray(config) || Object.keys(config).some((key) => !['responseModalities', 'imageConfig', 'thinkingConfig', 'candidateCount'].includes(key))) return null
    config.responseModalities = ['IMAGE']
    config.candidateCount = 1
    if (body.tools !== undefined && (!Array.isArray(body.tools) || body.tools.length > 1 || body.tools.some((tool) => !tool || typeof tool !== 'object' || Object.keys(tool).some((key) => key !== 'googleSearch')))) return null
  } else if (Object.keys(body).some((key) => !IMAGE_FIELDS.includes(key)) || typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > 64000) return null
  if (protocol === 'images' && channel.provider === 'new-api') {
    if (channel.settings.responseFormatB64Json) body.response_format = 'b64_json'
    else delete body.response_format
  }
  for (const [field, value] of [['svg[model]', channel.settings.svgModel], ['svg[reasoning][effort]', channel.settings.svgReasoningEffort]] as const) {
    if (!(field in body)) continue
    if (value) body[field] = value
    else delete body[field]
  }
  const svg = (protocol === 'responses' ? (body.tools as Record<string, unknown>[])[0].svg : body.svg) as Record<string, unknown> | undefined
  if (svg !== undefined) {
    if (!svg || typeof svg !== 'object' || Array.isArray(svg)) return null
    if (channel.settings.svgModel) svg.model = channel.settings.svgModel
    else delete svg.model
    if (channel.settings.svgReasoningEffort) svg.reasoning = { effort: channel.settings.svgReasoningEffort }
    else delete svg.reasoning
  }
  return { protocol, model, requested }
}
