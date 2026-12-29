import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { Express, RequestHandler } from 'express'
import type { AccountUser, ChannelSettings, GenerationChannel, GenerationConfig, ManagedChannel, ManagedModel } from './types.ts'
import { fetchModelPages } from '../shared/apiModels.ts'
import { buildDirectApiUrl, getNewApiProxyRoot } from '../shared/apiUrl.ts'
import { inTransaction } from './database.ts'
import { decryptSecret, encryptSecret } from './secrets.ts'

type StoredChannel = Omit<ManagedChannel, 'hasApiKey'> & { apiKey: string }
type StoredConfig = { models: ManagedModel[]; channels: StoredChannel[] }

export function readGenerationConfig(db: DatabaseSync): StoredConfig {
  const row = db.prepare("SELECT value FROM app_meta WHERE key = 'generation_config'").get()
  if (!row) return { models: [], channels: [] }
  return JSON.parse(row.value as string) as StoredConfig
}

export function readGenerationCatalog(db: DatabaseSync): GenerationChannel[] {
  const config = readGenerationConfig(db)
  const preferred = db.prepare("SELECT value FROM app_meta WHERE key = 'preferred_generation_channel'").get()?.value
  return config.channels.filter((channel) => channel.enabled && channel.apiKey).map((channel) => ({
    id: channel.id, name: channel.name, provider: channel.provider, settings: channel.settings,
    models: config.models.filter((model) => model.channelId === channel.id && model.enabled),
  })).filter((channel) => channel.models.length).sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred))
}

function writeGenerationConfig(db: DatabaseSync, config: StoredConfig) {
  db.prepare('INSERT INTO app_meta VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run('generation_config', JSON.stringify(config))
}

function publicChannel(item: StoredChannel): ManagedChannel {
  const { apiKey, ...channel } = item
  return { ...channel, hasApiKey: Boolean(apiKey) }
}

function normalizeModel(raw: unknown, previous?: ManagedModel): ManagedModel | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const input = raw as Record<string, unknown>
  if (Object.keys(input).some((key) => !['name', 'modelId', 'channelId', 'creditsPerImage', 'enabled'].includes(key))) return null
  const item = { ...previous, ...input }
  if (typeof item.name !== 'string' || !item.name.trim() || item.name.trim().length > 80
    || typeof item.channelId !== 'string' || !item.channelId
    || typeof item.modelId !== 'string' || !/^[^\s\x00-\x1f\x7f]{1,200}$/.test(item.modelId.trim())
    || typeof item.creditsPerImage !== 'number' || !Number.isInteger(item.creditsPerImage) || item.creditsPerImage < 0 || item.creditsPerImage > 100000
    || typeof item.enabled !== 'boolean') return null
  return { id: previous?.id ?? randomUUID(), channelId: item.channelId, name: item.name.trim(), modelId: item.modelId.trim(), creditsPerImage: item.creditsPerImage, enabled: item.enabled }
}

function normalizeChannelConnection(raw: unknown, secretKey: Buffer, previous?: StoredChannel): Pick<StoredChannel, 'provider' | 'baseUrl' | 'settings' | 'apiKey'> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const input = raw as Record<string, unknown>
  if (Object.keys(input).some((key) => !['name', 'provider', 'baseUrl', 'settings', 'models', 'errorRules', 'enabled', 'apiKey', 'clearApiKey', 'id'].includes(key))) return null
  const item = { ...previous, ...input }
  if (!['openai', 'google', 'xai', 'bytedance', 'new-api', 'sb2api-async'].includes(String(item.provider))
    || typeof item.baseUrl !== 'string' || item.baseUrl.length > 2000 || /[\s\x00-\x1f\\]/.test(item.baseUrl.trim())
    || (input.apiKey !== undefined && (typeof input.apiKey !== 'string' || input.apiKey.length > 4096 || /[\x00-\x1f\x7f]/.test(input.apiKey)))
    || (input.clearApiKey !== undefined && typeof input.clearApiKey !== 'boolean') || (input.clearApiKey && typeof input.apiKey === 'string' && input.apiKey.trim())) return null
  let url: URL
  try { url = new URL(item.baseUrl.trim()) } catch { return null }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null
  if (item.settings !== undefined && (!item.settings || typeof item.settings !== 'object' || Array.isArray(item.settings))) return null
  const settings = { timeout: 600, apiMode: 'images', codexCli: false, transparentBackgroundMethod: 'api', hideProvider: true, ...previous?.settings, ...(item.settings as object) } as ChannelSettings
  if (Object.keys(settings).some((key) => !['hideProvider', 'timeout', 'apiMode', 'codexCli', 'transparentBackgroundMethod', 'streamImages', 'streamPartialImages', 'responseFormatB64Json', 'imageGenerationModel', 'reasoningEffort', 'svgModel', 'svgReasoningEffort'].includes(key))) return null
  const compatible = item.provider === 'openai' || item.provider === 'new-api'
  if (!Number.isInteger(settings.timeout) || settings.timeout < 10 || settings.timeout > 600
    || !['images', 'responses'].includes(settings.apiMode) || (!compatible && settings.apiMode !== 'images')
    || typeof settings.hideProvider !== 'boolean' || typeof settings.codexCli !== 'boolean' || (settings.codexCli && !compatible && item.provider !== 'sb2api-async')
    || !['api', 'local'].includes(settings.transparentBackgroundMethod)
    || [settings.streamImages, settings.responseFormatB64Json].some((value) => value !== undefined && typeof value !== 'boolean')
    || (settings.streamImages && !compatible && item.provider !== 'google')
    || (settings.streamPartialImages !== undefined && (!Number.isInteger(settings.streamPartialImages) || settings.streamPartialImages < 0 || settings.streamPartialImages > 3))
    || [settings.imageGenerationModel, settings.svgModel].some((value) => value !== undefined && (typeof value !== 'string' || value.length > 200 || /[\x00-\x1f\x7f]/.test(value)))
    || [settings.reasoningEffort, settings.svgReasoningEffort].some((value) => value !== undefined && !['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(value))) return null
  const key = typeof input.apiKey === 'string' ? input.apiKey.trim() : ''
  const apiKey = input.clearApiKey ? '' : key ? encryptSecret(key, secretKey) : previous?.apiKey ?? ''
  return { provider: item.provider as ManagedChannel['provider'], baseUrl: item.baseUrl.trim(), settings, apiKey }
}

function normalizeChannel(raw: unknown, secretKey: Buffer, previous?: StoredChannel): StoredChannel | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const item = { ...previous, ...raw as Record<string, unknown> }
  if (typeof item.name !== 'string' || !item.name.trim() || item.name.trim().length > 80 || typeof item.enabled !== 'boolean') return null
  const connection = normalizeChannelConnection(raw, secretKey, previous)
  if (!connection || (item.enabled && !connection.apiKey)) return null
  const rules = item.errorRules === undefined ? [] : item.errorRules
  if (!Array.isArray(rules) || rules.length > 200) return null
  const errorRules = []
  const statuses = new Set<number>()
  for (const rule of rules) {
    if (!rule || typeof rule !== 'object' || Object.keys(rule).some((key) => !['status', 'message', 'refund'].includes(key))
      || !Number.isInteger(rule.status) || rule.status < 400 || rule.status > 599 || statuses.has(rule.status)
      || typeof rule.message !== 'string' || !rule.message.trim() || rule.message.length > 120 || /[\x00-\x1f\x7f]/.test(rule.message)
      || typeof rule.refund !== 'boolean') return null
    statuses.add(rule.status)
    errorRules.push({ status: rule.status, message: rule.message.trim(), refund: rule.refund })
  }
  return { ...connection, id: previous?.id ?? randomUUID(), name: item.name.trim(), enabled: item.enabled, errorRules }
}

export function registerGenerationRoutes(app: Express, opts: { db: DatabaseSync; requireCsrf: RequestHandler; secretKey: Buffer }) {
  const db = opts.db
  app.get('/api/admin/generation-config', (_req, res) => {
    const config = readGenerationConfig(db)
    res.json({ models: config.models, channels: config.channels.map(publicChannel) } satisfies GenerationConfig)
  })
  app.post('/api/admin/channels/fetch-models', opts.requireCsrf, async (req, res) => {
    if (req.body?.id !== undefined && typeof req.body.id !== 'string') { res.status(400).json({ error: 'invalid_input' }); return }
    const previous = typeof req.body?.id === 'string' ? readGenerationConfig(db).channels.find((channel) => channel.id === req.body.id) : undefined
    if (req.body?.id && !previous) { res.status(404).json({ error: 'not_found' }); return }
    const channel = normalizeChannelConnection(req.body, opts.secretKey, previous)
    if (!channel || !channel.apiKey) { res.status(400).json({ error: 'invalid_input' }); return }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), Math.min(channel.settings.timeout, 60) * 1000)
    const close = () => { if (!res.writableEnded) controller.abort() }
    res.on('close', close)
    try {
      const google = channel.provider === 'google'
      const version = google ? 'v1beta' : channel.provider === 'bytedance' ? 'v3' : 'v1'
      const path = channel.provider === 'xai' ? 'image-generation-models' : 'models'
      const endpoint = channel.provider === 'new-api' ? `${getNewApiProxyRoot(channel.baseUrl)}/v1/models` : buildDirectApiUrl(channel.baseUrl, path, version)
      const key = decryptSecret(channel.apiKey, opts.secretKey)
      const models = await fetchModelPages({ endpoint, headers: google ? { 'x-goog-api-key': key } : { Authorization: `Bearer ${key}` }, listPath: google || channel.provider === 'xai' ? 'models' : 'data', idPath: google ? 'name' : 'id', requireMappedId: true, ...(google ? { query: { pageSize: '1000' }, nextCursorPath: 'nextPageToken', cursorParam: 'pageToken', stripModelPrefix: true } : {}), signal: controller.signal }, (target, init) => fetch(target, { ...init, redirect: 'error' }))
      if (models.length > 10000 || models.some((model) => model.length > 200 || /[\s\x00-\x1f\x7f]/.test(model))) throw new Error('模型列表格式无效')
      res.json(models)
    } catch {
      console.warn('渠道模型列表获取失败')
      if (!res.destroyed) res.status(502).json({ error: 'model_list_failed' })
    } finally { clearTimeout(timer); res.off('close', close) }
  })
  app.post(['/api/admin/channels', '/api/admin/channels/:id'], opts.requireCsrf, (req, res) => {
    const result = inTransaction(db, () => {
      const config = readGenerationConfig(db)
      const previous = req.params.id ? config.channels.find((item) => item.id === req.params.id) : undefined
      if (req.params.id && !previous) return 'not_found'
      if (!previous && config.channels.length >= 100) return 'invalid_input'
      const item = normalizeChannel(req.body, opts.secretKey, previous)
      if (!item || req.body.id !== undefined) return 'invalid_input'
      if (req.body.models !== undefined) {
        if (!Array.isArray(req.body.models) || req.body.models.length > 200) return 'invalid_input'
        const models = req.body.models.map((raw: unknown) => {
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
          const modelId = (raw as Record<string, unknown>).modelId
          const saved = config.models.find((model) => model.channelId === item.id && model.modelId === modelId)
          return normalizeModel({ ...raw, channelId: item.id }, saved)
        }) as Array<ManagedModel | null>
        if (models.some((model) => !model) || new Set(models.map((model) => model!.modelId)).size !== models.length) return 'invalid_input'
        for (const model of config.models.filter((model) => model.channelId === item.id && !models.some((value) => value!.id === model.id))) db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run((res.locals.user as AccountUser).id, 'model.delete', req.ip ?? 'unknown', Date.now(), `${item.name} / ${model.modelId}`)
        for (const model of models as ManagedModel[]) {
          const saved = config.models.find((value) => value.id === model.id)
          if (!saved || JSON.stringify(saved) !== JSON.stringify(model)) db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run((res.locals.user as AccountUser).id, saved ? 'model.update' : 'model.create', req.ip ?? 'unknown', Date.now(), `${item.name} / ${model.modelId}`)
        }
        config.models = [...config.models.filter((model) => model.channelId !== item.id), ...models as ManagedModel[]]
      }
      config.channels = previous ? config.channels.map((channel) => channel.id === item.id ? item : channel) : [item, ...config.channels]
      writeGenerationConfig(db, config)
      db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run((res.locals.user as AccountUser).id, previous ? 'channel.update' : 'channel.create', req.ip ?? 'unknown', Date.now(), item.name)
      return publicChannel(item)
    })
    if (typeof result === 'string') { res.status(result === 'not_found' ? 404 : 400).json({ error: result }); return }
    res.status(req.params.id ? 200 : 201).json(result)
  })
  app.post('/api/admin/channels/:id/delete', opts.requireCsrf, (req, res) => {
    const result = inTransaction(db, () => {
      const config = readGenerationConfig(db)
      const item = config.channels.find((value) => value.id === req.params.id)
      if (!item) return 'not_found'
      for (const model of config.models.filter((model) => model.channelId === item.id)) db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run((res.locals.user as AccountUser).id, 'model.delete', req.ip ?? 'unknown', Date.now(), `${item.name} / ${model.modelId}`)
      config.channels = config.channels.filter((value) => value.id !== item.id)
      config.models = config.models.filter((model) => model.channelId !== item.id)
      writeGenerationConfig(db, config)
      db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run((res.locals.user as AccountUser).id, 'channel.delete', req.ip ?? 'unknown', Date.now(), item.name)
      return null
    })
    if (result) { res.status(404).json({ error: result }); return }
    res.json({ ok: true })
  })
}
