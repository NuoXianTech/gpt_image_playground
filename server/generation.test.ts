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
    for (const path of ['channels', 'channels/missing', 'channels/missing/delete', 'channels/fetch-models']) {
      expect((await post(path, {}, {})).status).toBe(401)
      expect((await post(path, {}, { Cookie: headers.Cookie })).status).toBe(403)
    }
    db.prepare("UPDATE users SET role = 'user'").run()
    expect((await fetch(`${base}/api/admin/generation-config`, { headers })).status).toBe(403)
    expect((await post('channels', channel)).status).toBe(403)
    expect(readGenerationConfig(db)).toEqual({ models: [], channels: [] })
    expect(db.prepare('PRAGMA user_version').get()!.user_version).toBe(1)
  })

  it('错误规则只供管理员编辑，快捷启停保留规则，拒绝重复和无效输入', async () => {
    const rule = { status: 401, message: '无效密钥', refund: true }
    const saved = await (await post('channels', { ...channel, models: [model], errorRules: [rule] })).json()
    expect(saved.errorRules).toEqual([rule])
    const path = `channels/${saved.id}`
    for (const errorRules of [null, {}, [null], [rule, rule], ...[
      { status: 399 }, { status: 600 }, { status: 400.5 }, { status: '401' }, { refund: 1 },
      { message: ' ' }, { message: 'a\nb' }, { message: 'a'.repeat(121) }, { extra: true },
    ].map((patch) => [{ ...rule, ...patch }])]) {
      expect((await post(path, { errorRules })).status).toBe(400)
    }
    for (const enabled of [false, true]) expect((await (await post(path, { enabled })).json()).errorRules).toEqual([rule])
    const catalog = await (await fetch(`${base}/api/generation/channels`, { headers })).json()
    expect(catalog[0]).not.toHaveProperty('errorRules')
    expect(JSON.stringify(catalog)).not.toContain(rule.message)
    expect((await (await post(path, { errorRules: [] })).json()).errorRules).toEqual([])
  })

  it('模型随配置保存，同模型在不同配置使用独立名称与价格', async () => {
    const first = await (await post('channels', { ...channel, models: [model] })).json()
    const second = await (await post('channels', { ...channel, name: '第二配置', provider: 'new-api', models: [{ ...model, name: '另一个名称', creditsPerImage: 12 }] })).json()
    expect(readGenerationConfig(db).models.map((item) => item.creditsPerImage)).toEqual([5, 12])
    expect((await post(`channels/${first.id}`, { models: [model, model] })).status).toBe(400)
    expect((await post(`channels/${first.id}`, { models: [{ ...model, creditsPerImage: 0, enabled: false }] })).status).toBe(200)
    expect(readGenerationConfig(db).models.find((item) => item.channelId === second.id)).toMatchObject({ name: '另一个名称', creditsPerImage: 12, enabled: true })
    expect((await post(`channels/${first.id}/delete`, {})).status).toBe(200)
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
    { settings: { timeout: 9 } }, { settings: { apiMode: 'invalid' } }, { settings: { unknown: true } }, { settings: { hideProvider: 'true' } }, { models: 'invalid' },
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

it('隐藏服务商开关独立保存并下发，用户目录始终不包含地址和密钥', async () => {
  const saved = await (await post('channels', { ...channel, models: [model] })).json()
  expect(saved.settings.hideProvider).toBe(true)
  for (const hideProvider of [false, true]) {
    expect((await post(`channels/${saved.id}`, { settings: { hideProvider } })).status).toBe(200)
    const config = await (await fetch(`${base}/api/admin/generation-config`, { headers })).json()
    expect(config).not.toHaveProperty('modelDefaults')
    expect(config.channels[0].settings.hideProvider).toBe(hideProvider)
    const catalog = await (await fetch(`${base}/api/generation/channels`, { headers })).json()
    expect(catalog[0]).toMatchObject({ id: saved.id, name: channel.name, provider: 'openai', settings: { hideProvider }, models: [{ ...model, channelId: saved.id }] })
    expect(catalog[0]).not.toHaveProperty('baseUrl')
    expect(catalog[0]).not.toHaveProperty('apiKey')
  }
  expect((await post('models', model)).status).toBe(404)
  expect((await post(`model-groups/${model.modelId}`, model)).status).toBe(404)
})

it('网站首选配置从可用目录选择，下发时排在首位，失效后回退且数据库版本保持 1', async () => {
  const first = await (await post('channels', { ...channel, name: '第一配置', models: [model] })).json()
  const second = await (await post('channels', { ...channel, name: '第二配置', models: [model] })).json()
  const disabled = await (await post('channels', { ...channel, name: '停用配置', enabled: false, models: [model] })).json()
  const settings = await (await fetch(`${base}/api/admin/settings`, { headers })).json()
  expect(settings.availableConfigurations.map((item: { id: string }) => item.id)).toEqual([second.id, first.id])
  expect((await post('settings', { ...settings, preferredChannelId: first.id })).status).toBe(200)
  const catalog = await (await fetch(`${base}/api/generation/channels`, { headers })).json()
  expect(catalog.map((item: { id: string }) => item.id)).toEqual([first.id, second.id])
  for (const preferredChannelId of ['missing', disabled.id, null, 1]) expect((await post('settings', { ...settings, preferredChannelId })).status).toBe(400)
  expect((await post(`channels/${first.id}`, { enabled: false })).status).toBe(200)
  expect((await (await fetch(`${base}/api/generation/channels`, { headers })).json()).map((item: { id: string }) => item.id)).toEqual([second.id])
  const updated = await (await fetch(`${base}/api/admin/settings`, { headers })).json()
  expect(updated.preferredChannelId).toBe('')
  expect((await post('settings', updated)).status).toBe(200)
  expect(db.prepare('PRAGMA user_version').get()!.user_version).toBe(1)
  const publicSettings = await (await fetch(`${base}/api/site`)).json()
  expect(publicSettings).not.toHaveProperty('availableConfigurations')
  expect(publicSettings).not.toHaveProperty('preferredChannelId')
})
