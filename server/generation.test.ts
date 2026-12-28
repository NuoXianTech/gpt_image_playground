import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from './app'
import { hashToken } from './auth'
import { openDatabase } from './database'
import { readGenerationConfig } from './generation'
import { decryptSecret } from './secrets'

let db: DatabaseSync
let server: Server
let base: string
let secretKey: Buffer
let headers: Record<string, string>
const ORIGIN = 'http://localhost:3000'
const model = { name: 'GPT Image', modelId: 'gpt-image-2.6-sunburst', creditsPerImage: 5, enabled: true }
const channel = { name: '内置渠道', provider: 'openai', baseUrl: 'https://api.example.com/v1/', apiKey: 'test-channel-secret', enabled: true }

beforeEach(async () => {
  db = openDatabase(':memory:')
  db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)').run('admin', 'admin@example.com', 'Admin', 'unused-test-hash', 'admin', 'active', Date.now())
  const token = randomBytes(32).toString('base64url')
  db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run(hashToken(token), 'admin', 'csrf-test-token', Date.now() + 60000)
  headers = { Cookie: `gip_session=${token}`, 'X-CSRF-Token': 'csrf-test-token' }
  secretKey = randomBytes(32)
  server = createServer(createApp({ db, origin: ORIGIN, secretKey }))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('测试服务器未启动')
  base = `http://127.0.0.1:${address.port}`
})

afterEach(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()))
  db.close()
})

async function post(path: string, body: unknown, auth = headers) {
  return fetch(`${base}/api/admin/${path}`, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'X-Requested-With': 'playground', ...auth }, body: JSON.stringify(body) })
}

describe('模型与渠道管理', () => {
  it('要求管理员权限与 CSRF，数据库版本保持 1', async () => {
    expect((await fetch(`${base}/api/admin/generation-config`)).status).toBe(401)
    for (const path of ['models', 'models/missing', 'models/missing/delete', 'model-groups/missing', 'model-groups/missing/delete', 'channels', 'channels/missing', 'channels/missing/delete', 'channels/fetch-models']) {
      expect((await post(path, {}, {})).status).toBe(401)
      expect((await post(path, {}, { Cookie: headers.Cookie })).status).toBe(403)
    }
    db.prepare("UPDATE users SET role = 'user'").run()
    expect((await fetch(`${base}/api/admin/generation-config`, { headers })).status).toBe(403)
    expect((await post('channels', channel)).status).toBe(403)
    expect(readGenerationConfig(db)).toEqual({ models: [], channels: [] })
    expect(db.prepare('PRAGMA user_version').get()!.user_version).toBe(1)
  })

  it('模型依附渠道，同模型可在不同渠道使用不同价格，渠道内禁止重复 ID', async () => {
    expect((await post('models', model)).status).toBe(400)
    const first = await (await post('channels', channel)).json()
    const second = await (await post('channels', { ...channel, name: '第二渠道', provider: 'new-api' })).json()
    const response = await post('models', { ...model, name: ' GPT Image ', channelId: first.id })
    expect(response.status).toBe(201)
    const item = await response.json()
    expect(item).toMatchObject({ ...model, channelId: first.id })
    expect((await post('models', { ...model, channelId: first.id })).status).toBe(409)
    expect((await post('models', { ...model, channelId: 'missing' })).status).toBe(400)
    expect((await post('models', { ...model, channelId: second.id, creditsPerImage: 12 })).status).toBe(201)
    expect(readGenerationConfig(db).models.map((item) => item.creditsPerImage)).toEqual([12, 5])
    expect(await (await post(`models/${item.id}`, { creditsPerImage: 0, enabled: false })).json()).toMatchObject({ channelId: first.id, creditsPerImage: 0, enabled: false })
    expect((await post(`models/${item.id}`, { channelId: second.id })).status).toBe(409)
    expect((await post(`models/${item.id}/delete`, {})).status).toBe(200)
    expect(readGenerationConfig(db).models).toHaveLength(1)
    expect((await post(`channels/${second.id}/delete`, {})).status).toBe(200)
    expect(readGenerationConfig(db).models).toEqual([])
  })

  it('密钥加密保存，响应和日志不含密钥，留空保留，支持替换和停用后清除', async () => {
    const response = await post('channels', channel)
    expect(response.status).toBe(201)
    const saved = await response.json()
    expect(saved).toMatchObject({ baseUrl: channel.baseUrl, hasApiKey: true })
    expect(saved.apiKey).toBeUndefined()
    const encrypted = readGenerationConfig(db).channels[0].apiKey
    expect(encrypted).not.toContain(channel.apiKey)
    expect(decryptSecret(encrypted, secretKey)).toBe(channel.apiKey)
    expect((await post(`channels/${saved.id}`, { name: '修改名称', apiKey: '' })).status).toBe(200)
    expect(readGenerationConfig(db).channels[0].apiKey).toBe(encrypted)
    expect((await post(`channels/${saved.id}`, { apiKey: 'replacement-test-secret' })).status).toBe(200)
    const publicData = await (await fetch(`${base}/api/admin/generation-config`, { headers })).json()
    const logs = db.prepare('SELECT * FROM audit_logs').all()
    expect(JSON.stringify(publicData)).not.toContain('replacement-test-secret')
    expect(JSON.stringify(publicData)).not.toContain(encrypted)
    expect(JSON.stringify(logs)).not.toContain('replacement-test-secret')
    expect((await post(`channels/${saved.id}`, { clearApiKey: true })).status).toBe(400)
    expect(await (await post(`channels/${saved.id}`, { clearApiKey: true, enabled: false })).json()).toMatchObject({ hasApiKey: false })
  })

  it('模型统一积分与渠道单独积分一次保存，相同金额的单独积分也能保持独立', async () => {
    const first = await (await post('channels', { ...channel, models: [model] })).json()
    const second = await (await post('channels', { ...channel, name: '第二渠道', models: [model] })).json()
    const models = readGenerationConfig(db).models
    const path = `model-groups/${encodeURIComponent(model.modelId)}`
    expect((await post(path, { name: '统一名称', creditsPerImage: 8, channels: models.map((item) => ({ id: item.id, creditsPerImage: item.channelId === second.id ? 12 : null, enabled: true })) })).status).toBe(200)
    expect(readGenerationConfig(db).models.map((item) => [item.name, item.creditsPerImage])).toEqual([['统一名称', 8], ['统一名称', 12]])
    expect((await post(path, { creditsPerImage: 10 })).status).toBe(200)
    let config = await (await fetch(`${base}/api/admin/generation-config`, { headers })).json()
    expect(config.modelDefaults[model.modelId]).toEqual({ name: '统一名称', creditsPerImage: 10, channelCredits: { [second.id]: 12 } })
    expect(config.models.map((item: { creditsPerImage: number }) => item.creditsPerImage)).toEqual([10, 12])
    expect((await post(path, { channels: models.map((item) => ({ id: item.id, creditsPerImage: item.channelId === first.id ? 10 : null, enabled: true })) })).status).toBe(200)
    expect((await post(path, { creditsPerImage: 11 })).status).toBe(200)
    config = await (await fetch(`${base}/api/admin/generation-config`, { headers })).json()
    expect(config.models.map((item: { creditsPerImage: number }) => item.creditsPerImage)).toEqual([10, 11])
    expect(config.modelDefaults[model.modelId].channelCredits).toEqual({ [first.id]: 10 })
    expect((await post(`channels/${first.id}`, { name: '渠道改名' })).status).toBe(200)
    expect((await post(path, { creditsPerImage: 0, channels: models.map((item) => ({ id: item.id, creditsPerImage: null, enabled: item.channelId === first.id })) })).status).toBe(200)
    expect(readGenerationConfig(db).models.map((item) => [item.creditsPerImage, item.enabled])).toEqual([[0, true], [0, false]])
    expect((await post(path, { enabled: false })).status).toBe(200)
    expect(readGenerationConfig(db).models.every((item) => !item.enabled)).toBe(true)
    expect((await post(path, { modelId: 'relay/gpt-image-2' })).status).toBe(200)
    config = await (await fetch(`${base}/api/admin/generation-config`, { headers })).json()
    expect(config.modelDefaults[model.modelId]).toBeUndefined()
    expect(config.modelDefaults['relay/gpt-image-2']).toEqual({ name: '统一名称', creditsPerImage: 0, channelCredits: {} })
    expect(db.prepare('PRAGMA user_version').get()!.user_version).toBe(1)
  })

  it('模型组拒绝无效价格、过期渠道列表和重复模型 ID，不留下部分修改', async () => {
    const first = await (await post('channels', { ...channel, models: [model, { ...model, modelId: 'other-model' }] })).json()
    await post('channels', { ...channel, name: '第二渠道', models: [model] })
    const config = readGenerationConfig(db)
    const saved = db.prepare("SELECT value FROM app_meta WHERE key = 'model_defaults'").get()!.value
    const logs = db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get()!.n
    const rows = config.models.filter((item) => item.modelId === model.modelId).map((item) => ({ id: item.id, creditsPerImage: null as number | null, enabled: true }))
    const path = `model-groups/${encodeURIComponent(model.modelId)}`
    for (const price of [-1, 1.5, 100001, null, '10']) expect((await post(path, { name: '错误名称', creditsPerImage: price, channels: rows })).status).toBe(400)
    expect((await post(path, { channels: rows.map((row, idx) => ({ ...row, creditsPerImage: idx ? -1 : 10 })) })).status).toBe(400)
    expect((await post(path, { channels: [rows[0]] })).status).toBe(409)
    expect((await post(path, { channels: [rows[0], { ...rows[1], id: 'deleted-model' }] })).status).toBe(409)
    expect((await post(path, { channels: [rows[0], rows[0]] })).status).toBe(400)
    expect((await post(path, { modelId: 'other-model' })).status).toBe(409)
    expect((await post(path, { channelId: first.id })).status).toBe(400)
    expect(readGenerationConfig(db)).toEqual(config)
    expect(db.prepare("SELECT value FROM app_meta WHERE key = 'model_defaults'").get()!.value).toBe(saved)
    expect(db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get()!.n).toBe(logs)
  })

  it('删除模型组清理所有渠道的同 ID 配置，保留同名不同 ID 模型，删除渠道清理其单独价格', async () => {
    const first = await (await post('channels', { ...channel, models: [model, { ...model, modelId: 'other-model' }] })).json()
    const second = await (await post('channels', { ...channel, name: '第二渠道', models: [{ ...model, creditsPerImage: 12 }] })).json()
    expect((await post(`channels/${second.id}/delete`, {})).status).toBe(200)
    let config = await (await fetch(`${base}/api/admin/generation-config`, { headers })).json()
    expect(config.modelDefaults[model.modelId].channelCredits).toEqual({})
    await post('channels', { ...channel, name: '第三渠道', models: [model] })
    expect((await post(`model-groups/${encodeURIComponent(model.modelId)}/delete`, {})).status).toBe(200)
    config = await (await fetch(`${base}/api/admin/generation-config`, { headers })).json()
    expect(config.models).toMatchObject([{ channelId: first.id, name: model.name, modelId: 'other-model' }])
    expect(Object.keys(config.modelDefaults)).toEqual(['other-model'])
    expect(config.channels).toHaveLength(2)
    expect((await post(`model-groups/${encodeURIComponent(model.modelId)}/delete`, {})).status).toBe(404)
  })

  it('渠道和模型原子保存，保留同 ID 模型的记录，删除渠道同时删除所属模型并记录日志', async () => {
    const saved = await (await post('channels', { ...channel, models: [model] })).json()
    const id = readGenerationConfig(db).models[0].id
    expect((await post(`channels/${saved.id}`, { models: [{ ...model, creditsPerImage: 8 }] })).status).toBe(200)
    expect(readGenerationConfig(db).models[0]).toMatchObject({ id, channelId: saved.id, creditsPerImage: 8 })
    const previous = readGenerationConfig(db)
    const logs = db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get()!.n
    expect((await post(`channels/${saved.id}`, { name: '错误改动', models: [model, model] })).status).toBe(400)
    expect((await post(`channels/${saved.id}`, { models: [{ ...model, creditsPerImage: -1 }] })).status).toBe(400)
    expect(readGenerationConfig(db)).toEqual(previous)
    expect(db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get()!.n).toBe(logs)
    expect((await post(`channels/${saved.id}/delete`, {})).status).toBe(200)
    expect(readGenerationConfig(db)).toEqual({ models: [], channels: [] })
    expect(db.prepare("SELECT action FROM audit_logs ORDER BY id").all().map((item) => item.action)).toEqual(['model.create', 'channel.create', 'model.update', 'channel.update', 'model.delete', 'channel.delete'])
  })

  it.each([
    { name: '' }, { name: 'x'.repeat(81) }, { provider: 'invalid' }, { baseUrl: 'ftp://example.com' },
    { baseUrl: 'https://user:pass@example.com' }, { baseUrl: 'https://example.com?key=secret' }, { baseUrl: 'https://exam\\ple.com' },
    { apiKey: '\ninvalid' }, { apiKey: 'x'.repeat(4097) }, { enabled: 'true' }, { hasApiKey: true },
    { settings: { timeout: 9 } }, { settings: { apiMode: 'invalid' } }, { settings: { unknown: true } }, { models: 'invalid' },
  ])('非法渠道配置保持原数据和日志：%j', async (patch) => {
    const saved = await (await post('channels', channel)).json()
    const previous = readGenerationConfig(db)
    expect((await post(`channels/${saved.id}`, patch)).status).toBe(400)
    expect(readGenerationConfig(db)).toEqual(previous)
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'channel.update'").get()!.n).toBe(0)
  })

  it.each(['openai', 'google', 'xai', 'bytedance', 'new-api', 'sb2api-async'])('保存 %s 渠道及专属选项', async (provider) => {
    const compatible = provider === 'openai' || provider === 'new-api'
    const settings = { timeout: 120, apiMode: compatible ? 'responses' : 'images', codexCli: compatible || provider === 'sb2api-async', streamImages: compatible || provider === 'google', streamPartialImages: 2, transparentBackgroundMethod: 'local' }
    const result = await post('channels', { ...channel, provider, settings })
    expect(result.status).toBe(201)
    expect((await result.json()).settings).toMatchObject(settings)
  })

  it.each([
    ['openai', '/v1/models', 'data', ''], ['new-api', '/v1/models', 'data', ''], ['sb2api-async', '/v1/models', 'data', ''],
    ['google', '/v1beta/models', 'models', ''], ['xai', '/v1/image-generation-models', 'models', ''], ['bytedance', '/v3/models', 'data', ''],
    ['openai', '/relay/models', 'data', '/relay/'], ['openai', '/relay/v1/models', 'data', '/relay'],
    ['google', '/relay/models', 'models', '/relay/'], ['google', '/relay/v1beta/models', 'models', '/relay'],
    ['new-api', '/relay/v1/models', 'data', '/relay/v1beta/'], ['new-api', '/relay/v1/models', 'data', '/relay/api/v3/'],
  ])('%s 获取模型使用渠道密钥和相应端点，Google 支持分页，地址后缀 %s', async (provider, path, list, suffix) => {
    const requests: Array<{ path: string; key: string | undefined }> = []
    const upstream = createServer((req, res) => {
      requests.push({ path: req.url!, key: (req.headers.authorization ?? req.headers['x-goog-api-key']) as string })
      res.setHeader('Content-Type', 'application/json')
      const next = req.url!.includes('pageToken=next')
      res.end(JSON.stringify({ [list]: provider === 'google' ? [{ name: `models/${next ? 'second-image' : model.modelId}` }] : [{ id: model.modelId }, { id: model.modelId }], ...(provider === 'google' && !next ? { nextPageToken: 'next' } : {}) }))
    })
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
    const address = upstream.address() as { port: number }
    try {
      const saved = await (await post('channels', { ...channel, provider, baseUrl: `http://127.0.0.1:${address.port}${suffix}` })).json()
      const response = await post('channels/fetch-models', { ...channel, provider, baseUrl: saved.baseUrl, apiKey: '', id: saved.id })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual(provider === 'google' ? [model.modelId, 'second-image'] : [model.modelId])
      expect(requests[0].path.split('?')[0]).toBe(path)
      expect(requests.every((req) => req.key === (provider === 'google' ? channel.apiKey : `Bearer ${channel.apiKey}`))).toBe(true)
      expect(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'channel.update'").get()!.n).toBe(0)
    } finally {
      upstream.closeAllConnections()
      await new Promise<void>((resolve) => upstream.close(() => resolve()))
    }
  })

  it('获取模型拒绝重定向和无效列表，草稿查询不写入配置', async () => {
    let mode = 'redirect'
    let requests = 0
    const upstream = createServer((_req, res) => {
      requests++
      if (mode === 'redirect') { res.writeHead(302, { Location: '/target' }); res.end(); return }
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ data: [{ invalid: true }] }))
    })
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
    try {
      const address = upstream.address() as { port: number }
      const draft = { ...channel, baseUrl: `http://127.0.0.1:${address.port}` }
      expect((await post('channels/fetch-models', draft)).status).toBe(502)
      expect(requests).toBe(1)
      mode = 'invalid'
      expect((await post('channels/fetch-models', draft)).status).toBe(502)
      expect(readGenerationConfig(db)).toEqual({ models: [], channels: [] })
    } finally {
      upstream.closeAllConnections()
      await new Promise<void>((resolve) => upstream.close(() => resolve()))
    }
  })

  it('查询模型只要求连接参数，空名称草稿与保存的密钥均可查询，保存渠道仍要求名称', async () => {
    const requests: Array<string | undefined> = []
    const upstream = createServer((req, res) => {
      requests.push(req.headers.authorization)
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ data: [{ id: model.modelId }] }))
    })
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
    try {
      const address = upstream.address() as { port: number }
      const connection = { provider: 'openai', baseUrl: `http://127.0.0.1:${address.port}`, apiKey: channel.apiKey }
      for (const body of [connection, { ...connection, name: '', enabled: true }, { ...connection, name: '   ', enabled: false }]) {
        const response = await post('channels/fetch-models', body)
        expect(response.status).toBe(200)
        expect(await response.json()).toEqual([model.modelId])
      }
      expect(readGenerationConfig(db)).toEqual({ models: [], channels: [] })
      expect(db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get()!.n).toBe(0)
      expect((await post('channels', { ...connection, name: '', enabled: true })).status).toBe(400)
      const saved = await (await post('channels', { ...channel, baseUrl: connection.baseUrl })).json()
      const previous = readGenerationConfig(db)
      const response = await post('channels/fetch-models', { id: saved.id, name: '', apiKey: '' })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual([model.modelId])
      expect(requests).toEqual(Array(4).fill(`Bearer ${channel.apiKey}`))
      expect(readGenerationConfig(db)).toEqual(previous)
      expect(db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get()!.n).toBe(1)
      expect((await post('channels/fetch-models', { ...connection, apiKey: '' })).status).toBe(400)
      expect((await post('channels/fetch-models', { ...connection, baseUrl: 'ftp://example.com' })).status).toBe(400)
      expect((await post('channels/fetch-models', { ...connection, id: 1 })).status).toBe(400)
      expect(requests).toHaveLength(4)
    } finally {
      upstream.closeAllConnections()
      await new Promise<void>((resolve) => upstream.close(() => resolve()))
    }
  })
})
