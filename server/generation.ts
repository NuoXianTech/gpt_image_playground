import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { Express, RequestHandler } from 'express'
import type { AccountUser, ChannelSettings, GenerationConfig, ManagedChannel, ManagedModel, ManagedModelDefault } from './types.ts'
import { fetchModelPages } from '../shared/apiModels.ts'
import { buildDirectApiUrl, getNewApiProxyRoot } from '../shared/apiUrl.ts'
import { groupManagedModels } from '../shared/managedModels.ts'
import { inTransaction } from './database.ts'
import { decryptSecret, encryptSecret } from './secrets.ts'

type StoredChannel = Omit<ManagedChannel, 'hasApiKey'> & { apiKey: string }
type StoredConfig = { models: ManagedModel[]; channels: StoredChannel[] }

export function readGenerationConfig(db: DatabaseSync): StoredConfig {
  const row = db.prepare("SELECT value FROM app_meta WHERE key = 'generation_config'").get()
  if (!row) return { models: [], channels: [] }
  return JSON.parse(row.value as string) as StoredConfig
}

function readModelDefaults(db: DatabaseSync, models: ManagedModel[]) {
  const row = db.prepare("SELECT value FROM app_meta WHERE key = 'model_defaults'").get()
  const saved = row ? JSON.parse(row.value as string) as Record<string, ManagedModelDefault> : {}
  return Object.fromEntries(groupManagedModels(models, saved).map((group) => [group.modelId, { name: group.name, creditsPerImage: group.creditsPerImage, channelCredits: group.channelCredits }]))
}

function writeGenerationConfig(db: DatabaseSync, config: StoredConfig, defaults: Record<string, ManagedModelDefault>) {
  const prices = Object.fromEntries(groupManagedModels(config.models, defaults).map((group) => [group.modelId, { name: group.name, creditsPerImage: group.creditsPerImage, channelCredits: group.channelCredits }]))
  const save = db.prepare('INSERT INTO app_meta VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
  save.run('generation_config', JSON.stringify(config))
  save.run('model_defaults', JSON.stringify(prices))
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
  if (Object.keys(input).some((key) => !['name', 'provider', 'baseUrl', 'settings', 'models', 'enabled', 'apiKey', 'clearApiKey', 'id'].includes(key))) return null
  const item = { ...previous, ...input }
  if (!['openai', 'google', 'xai', 'bytedance', 'new-api', 'sb2api-async'].includes(String(item.provider))
    || typeof item.baseUrl !== 'string' || item.baseUrl.length > 2000 || /[\s\x00-\x1f\\]/.test(item.baseUrl.trim())
    || (input.apiKey !== undefined && (typeof input.apiKey !== 'string' || input.apiKey.length > 4096 || /[\x00-\x1f\x7f]/.test(input.apiKey)))
    || (input.clearApiKey !== undefined && typeof input.clearApiKey !== 'boolean') || (input.clearApiKey && typeof input.apiKey === 'string' && input.apiKey.trim())) return null
  let url: URL
  try { url = new URL(item.baseUrl.trim()) } catch { return null }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null
  if (item.settings !== undefined && (!item.settings || typeof item.settings !== 'object' || Array.isArray(item.settings))) return null
  const settings = { timeout: 600, apiMode: 'images', codexCli: false, transparentBackgroundMethod: 'api', ...previous?.settings, ...(item.settings as object) } as ChannelSettings
  if (Object.keys(settings).some((key) => !['timeout', 'apiMode', 'codexCli', 'transparentBackgroundMethod', 'streamImages', 'streamPartialImages', 'responseFormatB64Json', 'imageGenerationModel', 'reasoningEffort', 'svgModel', 'svgReasoningEffort'].includes(key))) return null
  const compatible = item.provider === 'openai' || item.provider === 'new-api'
  if (!Number.isInteger(settings.timeout) || settings.timeout < 10 || settings.timeout > 600
    || !['images', 'responses'].includes(settings.apiMode) || (!compatible && settings.apiMode !== 'images')
    || typeof settings.codexCli !== 'boolean' || (settings.codexCli && !compatible && item.provider !== 'sb2api-async')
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
  return { ...connection, id: previous?.id ?? randomUUID(), name: item.name.trim(), enabled: item.enabled }
}

export function registerGenerationRoutes(app: Express, opts: { db: DatabaseSync; requireCsrf: RequestHandler; secretKey: Buffer }) {
  const db = opts.db
  app.get('/api/admin/generation-config', (_req, res) => {
    const config = readGenerationConfig(db)
    res.json({ models: config.models, channels: config.channels.map(publicChannel), modelDefaults: readModelDefaults(db, config.models) } satisfies GenerationConfig)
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
  app.post('/api/admin/model-groups/:modelId', opts.requireCsrf, (req, res) => {
    const result = inTransaction(db, () => {
      const config = readGenerationConfig(db)
      const defaults = readModelDefaults(db, config.models)
      const group = groupManagedModels(config.models, defaults).find((item) => item.modelId === req.params.modelId)
      if (!group) return 'not_found'
      const body = req.body as Record<string, unknown>
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((key) => !['name', 'modelId', 'creditsPerImage', 'enabled', 'channels'].includes(key))) return 'invalid_input'
      const price = body.creditsPerImage === undefined ? group.creditsPerImage : body.creditsPerImage
      const rows = body.channels as Array<{ id: string; creditsPerImage: number | null; enabled: boolean }> | undefined
      if (rows !== undefined && (!Array.isArray(rows)
        || rows.some((row) => !row || typeof row !== 'object' || Array.isArray(row) || Object.keys(row).some((key) => !['id', 'creditsPerImage', 'enabled'].includes(key)) || typeof row.id !== 'string' || typeof row.enabled !== 'boolean' || (row.creditsPerImage !== null && typeof row.creditsPerImage !== 'number'))
        || new Set(rows.map((row) => row.id)).size !== rows.length)) return 'invalid_input'
      if (rows && (rows.length !== group.models.length || rows.some((row) => !group.models.some((model) => model.id === row.id)))) return 'model_group_changed'
      const updated = group.models.map((model) => {
        const row = rows?.find((row) => row.id === model.id)
        return normalizeModel({ name: body.name === undefined ? group.name : body.name, modelId: body.modelId === undefined ? group.modelId : body.modelId,
          channelId: model.channelId, creditsPerImage: row ? row.creditsPerImage === null ? price : row.creditsPerImage : group.channelCredits[model.channelId] ?? price,
          enabled: body.enabled !== undefined ? body.enabled : row?.enabled ?? model.enabled }, model)
      })
      if (updated.some((model) => !model) || typeof price !== 'number' || !Number.isInteger(price) || price < 0 || price > 100000) return 'invalid_input'
      const models = updated as ManagedModel[]
      if (config.models.some((model) => model.modelId !== group.modelId && model.modelId === models[0].modelId)) return 'duplicate_model'
      config.models = config.models.map((model) => models.find((item) => item.id === model.id) ?? model)
      delete defaults[group.modelId]
      writeGenerationConfig(db, config, { ...defaults, [models[0].modelId]: { name: models[0].name, creditsPerImage: price,
        channelCredits: rows ? Object.fromEntries(rows.filter((row) => row.creditsPerImage !== null).map((row) => [models.find((model) => model.id === row.id)!.channelId, row.creditsPerImage as number])) : group.channelCredits } })
      for (const model of models) db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run((res.locals.user as AccountUser).id, 'model.update', req.ip ?? 'unknown', Date.now(), `${config.channels.find((channel) => channel.id === model.channelId)!.name} / ${model.modelId}`)
      return null
    })
    if (result) { res.status(result === 'not_found' ? 404 : result === 'duplicate_model' || result === 'model_group_changed' ? 409 : 400).json({ error: result }); return }
    res.json({ ok: true })
  })
  app.post('/api/admin/model-groups/:modelId/delete', opts.requireCsrf, (req, res) => {
    const result = inTransaction(db, () => {
      const config = readGenerationConfig(db)
      const models = config.models.filter((model) => model.modelId === req.params.modelId)
      if (!models.length) return 'not_found'
      const defaults = readModelDefaults(db, config.models)
      config.models = config.models.filter((model) => model.modelId !== req.params.modelId)
      writeGenerationConfig(db, config, defaults)
      for (const model of models) db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run((res.locals.user as AccountUser).id, 'model.delete', req.ip ?? 'unknown', Date.now(), `${config.channels.find((channel) => channel.id === model.channelId)!.name} / ${model.modelId}`)
      return null
    })
    if (result) { res.status(404).json({ error: result }); return }
    res.json({ ok: true })
  })
  app.post(['/api/admin/models', '/api/admin/models/:id'], opts.requireCsrf, (req, res) => {
    const result = inTransaction(db, () => {
      const config = readGenerationConfig(db)
      const defaults = readModelDefaults(db, config.models)
      const previous = req.params.id ? config.models.find((item) => item.id === req.params.id) : undefined
      if (req.params.id && !previous) return 'not_found'
      const item = normalizeModel(req.body, previous)
      if (!item || !config.channels.some((channel) => channel.id === item.channelId)) return 'invalid_input'
      if (config.models.some((model) => model.id !== item.id && model.channelId === item.channelId && model.modelId === item.modelId)) return 'duplicate_model'
      if (config.models.filter((model) => model.channelId === item.channelId && model.id !== item.id).length >= 200) return 'invalid_input'
      config.models = previous ? config.models.map((model) => model.id === item.id ? item : model) : [item, ...config.models]
      writeGenerationConfig(db, config, defaults)
      db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run((res.locals.user as AccountUser).id, previous ? 'model.update' : 'model.create', req.ip ?? 'unknown', Date.now(), `${config.channels.find((channel) => channel.id === item.channelId)!.name} / ${item.modelId}`)
      return item
    })
    if (typeof result === 'string') { res.status(result === 'not_found' ? 404 : result === 'duplicate_model' ? 409 : 400).json({ error: result }); return }
    res.status(req.params.id ? 200 : 201).json(result)
  })
  app.post(['/api/admin/channels', '/api/admin/channels/:id'], opts.requireCsrf, (req, res) => {
    const result = inTransaction(db, () => {
      const config = readGenerationConfig(db)
      const defaults = readModelDefaults(db, config.models)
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
      writeGenerationConfig(db, config, defaults)
      db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run((res.locals.user as AccountUser).id, previous ? 'channel.update' : 'channel.create', req.ip ?? 'unknown', Date.now(), item.name)
      return publicChannel(item)
    })
    if (typeof result === 'string') { res.status(result === 'not_found' ? 404 : 400).json({ error: result }); return }
    res.status(req.params.id ? 200 : 201).json(result)
  })
  for (const kind of ['models', 'channels'] as const) app.post(`/api/admin/${kind}/:id/delete`, opts.requireCsrf, (req, res) => {
    const result = inTransaction(db, () => {
      const config = readGenerationConfig(db)
      const defaults = readModelDefaults(db, config.models)
      const item = config[kind].find((value) => value.id === req.params.id)
      if (!item) return 'not_found'
      if (kind === 'models') config.models = config.models.filter((value) => value.id !== item.id)
      else {
        config.channels = config.channels.filter((value) => value.id !== item.id)
        for (const model of config.models.filter((model) => model.channelId === item.id)) db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run((res.locals.user as AccountUser).id, 'model.delete', req.ip ?? 'unknown', Date.now(), `${item.name} / ${model.modelId}`)
        config.models = config.models.filter((model) => model.channelId !== item.id)
      }
      writeGenerationConfig(db, config, defaults)
      db.prepare('INSERT INTO audit_logs (actor_id, action, ip, created_at, target) VALUES (?, ?, ?, ?, ?)').run((res.locals.user as AccountUser).id, kind === 'models' ? 'model.delete' : 'channel.delete', req.ip ?? 'unknown', Date.now(), item.name)
      return null
    })
    if (result) { res.status(404).json({ error: result }); return }
    res.json({ ok: true })
  })
}
