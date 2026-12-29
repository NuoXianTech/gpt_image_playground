import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import type { Server, ServerResponse, IncomingHttpHeaders } from 'node:http'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from './app.ts'
import { hashToken } from './auth.ts'
import { openDatabase } from './database.ts'
import { encryptSecret } from './secrets.ts'
import { recoverGenerationRequests } from './generationSettlement.ts'
import type { GenerationRequestInput } from './types.ts'

// 让公网下载走本地图片服务器，保留实际请求、响应流和跳转校验。
vi.mock('node:http', async (importOriginal) => {
  const http = await importOriginal<typeof import('node:http')>()
  return {
    ...http,
    get: (url: URL, options: import('node:http').RequestOptions, callback: (res: import('node:http').IncomingMessage) => void) => {
      if (url.hostname !== '93.184.216.34') throw new Error('意外的下载地址')
      return http.get(upstreamBase + url.pathname, options, callback)
    },
  }
})

const ORIGIN = 'http://localhost:3000'
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='
const imageUrl = expect.stringMatching(/^http:\/\/localhost:3000\/api\/images\/[a-f0-9-]{36}$/)
const secretKey = Buffer.alloc(32, 1)
let db: DatabaseSync
let server: Server
let upstream: Server
let base: string
let upstreamBase: string
let auth: Record<string, string>
let stopWorker: () => Promise<void>
let other: Record<string, string>
let calls: Array<{ path: string; body: string; headers: IncomingHttpHeaders }>
let reply: () => Promise<{ status?: number; type?: string; body: unknown }>
let streamReply: ((res: ServerResponse) => void) | undefined

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('测试服务未启动')
  return `http://127.0.0.1:${address.port}`
}

beforeEach(async () => {
  calls = []
  streamReply = undefined
  reply = async () => ({ body: { data: [{ b64_json: png }] } })
  upstream = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += String(chunk)
    calls.push({ path: req.url!, body, headers: req.headers })
    if (streamReply) { streamReply(res); return }
    const result = await reply()
    res.writeHead(result.status ?? 200, { 'Content-Type': result.type ?? 'application/json' })
    res.end(typeof result.body === 'string' ? result.body : JSON.stringify(result.body))
  })
  upstreamBase = await listen(upstream)
  db = openDatabase(':memory:')
  const login = (id: string) => {
    db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, `${id}@example.com`, id, 'hash', 'user', 'active', Date.now())
    const token = randomBytes(32).toString('base64url')
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run(hashToken(token), id, 'csrf-token', Date.now() + 600000)
    return { Cookie: `gip_session=${token}`, 'X-CSRF-Token': 'csrf-token' }
  }
  auth = login('user')
  other = login('other')
  db.prepare('INSERT INTO credit_balances VALUES (?, ?)').run('user', 100)
  saveConfig()
  const app = createApp({ db, origin: ORIGIN, secretKey, trustedProxies: ['127.0.0.1', '192.0.2.1'] })
  stopWorker = app.locals.stopGenerationWorker
  server = createServer(app)
  base = await listen(server)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(async () => {
  await stopWorker()
  for (const item of [server, upstream]) {
    item.closeAllConnections()
    await new Promise<void>((resolve) => item.close(() => resolve()))
  }
  db.close()
  vi.restoreAllMocks()
})

function saveConfig(provider = 'openai', price = 7, enabled = true) {
  db.prepare("INSERT INTO app_meta VALUES ('generation_config', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify({
    channels: [{ id: 'channel', name: '内置渠道', provider, enabled, baseUrl: `${upstreamBase}/prefix/${provider === 'bytedance' ? 'v3' : 'v1'}`, apiKey: encryptSecret('server-secret-key', secretKey), settings: { timeout: 600, apiMode: 'images', codexCli: false, transparentBackgroundMethod: 'api' } }],
    models: [{ id: 'model', channelId: 'channel', modelId: 'gpt-image-1', name: 'GPT Image', creditsPerImage: price, enabled: true }],
  }))
}

function post(path: string, body: unknown, headers = auth) {
  return fetch(`${base}/api/${path}`, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'X-Requested-With': 'playground', ...headers }, body: JSON.stringify(body) })
}

function input(body: Record<string, unknown> = {}, path = 'v1/images/generations'): GenerationRequestInput {
  return { requestId: randomUUID(), method: 'POST', path, body: { model: 'gpt-image-1', prompt: 'a cat', ...body } }
}

async function generate(body = input(), headers = auth, channelId = 'channel') {
  let res = await post(`generation/channels/${channelId}/request`, body, headers)
  while (res.status === 202) {
    await res.body?.cancel()
    await new Promise((resolve) => setTimeout(resolve, 10))
    res = await fetch(`${base}/api/generation/requests/${encodeURIComponent(body.requestId)}`, { headers })
  }
  return res
}

function balance() { return db.prepare("SELECT balance FROM credit_balances WHERE user_id = 'user'").get()!.balance }

describe('内置渠道生图与积分结算', () => {
  it('服务重启后可读取已保存图片，过期后自动清理文件并保留账单', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gip-recovery-'))
    const file = join(dir, 'playground.sqlite')
    const restart = async () => {
      await stopWorker()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      db.close()
      db = openDatabase(file)
      const app = createApp({ db, origin: ORIGIN, secretKey })
      stopWorker = app.locals.stopGenerationWorker
      server = createServer(app)
      base = await listen(server)
    }
    try {
      db.prepare('VACUUM INTO ?').run(file)
      await restart()
      const body = input()
      const result = await (await generate(body)).json()
      expect(readdirSync(join(dir, 'images'))).toHaveLength(2)
      const orphan = randomUUID()
      for (const suffix of ['image', 'thumb']) writeFileSync(join(dir, 'images', orphan + '.gip-' + suffix), 'orphan')
      await restart()
      expect(readdirSync(join(dir, 'images'))).toHaveLength(2)
      expect(await (await generate(body)).json()).toEqual(result)
      const url = base + new URL(result.data[0].url).pathname
      expect((await fetch(url, { headers: auth })).status).toBe(200)
      db.exec('UPDATE generation_images SET expires_at = 0')
      await restart()
      expect(readdirSync(join(dir, 'images'))).toHaveLength(0)
      expect((await generate(body)).status).toBe(410)
      db.exec("UPDATE users SET role = 'admin' WHERE id = 'user'")
      const stats = await (await fetch(`${base}/api/admin/overview`, { headers: auth })).json()
      expect(stats).toMatchObject({ totalImages: 1, successRate: 1 })
      expect(stats.averageDurationMs).toBeGreaterThanOrEqual(0)
      expect(calls).toHaveLength(1)
      expect(balance()).toBe(93)
    } finally {
      await stopWorker()
      db.close()
      db = openDatabase(':memory:')
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('站点 New API 按管理员的开关请求内嵌数据，无法下载时只退款一次', async () => {
    saveConfig('new-api')
    db.exec("UPDATE users SET role = 'admin' WHERE id = 'other'")
    expect((await post('admin/channels/channel', { settings: { responseFormatB64Json: true } }, other)).status).toBe(200)
    const url = 'https://198.18.0.9/output?token=private'
    reply = async () => {
      const requested = JSON.parse(calls.at(-1)!.body).response_format
      return { body: { data: [{ url, ...(requested === 'b64_json' ? { b64_json: png } : {}) }] } }
    }
    const first = input()
    const result = await (await generate(first)).json()
    expect(result).toEqual({ data: [{ url: imageUrl }] })
    expect(await (await generate(first)).json()).toEqual(result)
    expect(db.prepare('SELECT count(*) AS n FROM generation_images').get()!.n).toBe(1)
    expect(balance()).toBe(93)
    const config = { settings: { responseFormatB64Json: false }, errorRules: [{ status: 502, message: '网关错误', refund: false }] }
    expect((await post('admin/channels/channel', config, other)).status).toBe(200)
    const second = input({ response_format: 'b64_json' })
    for (let i = 0; i < 2; i++) expect(await (await generate(second)).json()).toEqual({ error: 'generation_save_failed' })
    expect(calls).toHaveLength(2)
    expect(balance()).toBe(93)
    expect(db.prepare("SELECT COUNT(*) AS n FROM credit_entries WHERE kind = 'refund'").get()!.n).toBe(1)
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain(url)
  })

  it('New API 默认保留上游响应格式，由服务端下载图片并向用户交付本站地址', async () => {
    saveConfig('new-api')
    streamReply = (res) => {
      if (calls.length === 1) res.end(JSON.stringify({ data: [{ url: 'http://93.184.216.34/image' }] }))
      else res.writeHead(200, { 'Content-Type': 'image/png' }).end(Buffer.from(png, 'base64'))
    }
    const result = await (await generate()).json()
    expect(JSON.parse(calls[0].body)).not.toHaveProperty('response_format')
    expect(result).toEqual({ data: [{ url: imageUrl }] })
    const bytes = await (await fetch(base + new URL(result.data[0].url).pathname, { headers: auth })).arrayBuffer()
    expect(Buffer.from(bytes).toString('base64')).toBe(png)
    expect(balance()).toBe(93)
  })

  it('同一张图的内嵌数据无效时仅尝试备用链接，不重复生图或计费', async () => {
    streamReply = (res) => {
      if (calls.length === 1) res.end(JSON.stringify({ data: [{ b64_json: 'invalid!', url: 'http://93.184.216.34/backup' }] }))
      else res.writeHead(200, { 'Content-Type': 'image/png' }).end(Buffer.from(png, 'base64'))
    }
    const body = input()
    expect(await (await generate(body)).json()).toEqual({ data: [{ url: imageUrl }] })
    expect(calls.map((call) => call.path)).toEqual(['/prefix/v1/images/generations', '/backup'])
    expect(balance()).toBe(93)
  })

  it('只有链接时由服务端获取原图，不传递用户或渠道凭据，过期后不可恢复', async () => {
    streamReply = (res) => {
      if (calls.length === 1) res.end(JSON.stringify({ data: [{ url: 'http://93.184.216.34/output?token=private' }] }))
      else if (calls.length === 2) res.writeHead(302, { Location: '/final' }).end()
      else res.writeHead(200, { 'Content-Type': 'image/png' }).end(Buffer.from(png, 'base64'))
    }
    const body = input()
    const result = await (await generate(body)).json()
    expect(result).toEqual({ data: [{ url: imageUrl }] })
    expect(calls.map((call) => call.path)).toEqual(['/prefix/v1/images/generations', '/output', '/final'])
    expect(calls[1].headers.authorization).toBeUndefined()
    expect(calls[1].headers.cookie).toBeUndefined()
    expect(await (await generate(body)).json()).toEqual(result)
    const url = base + new URL(result.data[0].url).pathname
    expect((await fetch(url, { headers: auth })).status).toBe(200)
    db.prepare('UPDATE generation_images SET expires_at = 0').run()
    expect((await fetch(url, { headers: auth })).status).toBe(404)
    expect((await generate(body)).status).toBe(410)
    expect(balance()).toBe(93)
    expect(calls).toHaveLength(3)
  })

  it('跳转到内网地址时停止下载并退款', async () => {
    streamReply = (res) => {
      if (calls.length === 1) res.end(JSON.stringify({ data: [{ url: 'http://93.184.216.34/image' }] }))
      else res.writeHead(302, { Location: 'http://127.0.0.1/image' }).end()
    }
    expect(await (await generate()).json()).toEqual({ error: 'generation_save_failed' })
    expect(calls).toHaveLength(2)
    expect(balance()).toBe(100)
  })

  it('本站原图、缩略图按用户鉴权，不下发上游链接，管理员删除后不能恢复或重复扣费', async () => {
    db.exec("INSERT INTO app_meta VALUES ('image_retention_hours', '3')")
    const upstreamUrl = 'https://upstream.example.com/secret.png'
    reply = async () => ({ body: { extra: upstreamUrl, data: [{ b64_json: png, url: upstreamUrl, revised_prompt: upstreamUrl, size: '1x1' }] } })
    const body = input()
    const result = await (await generate(body)).json()
    expect(result).toEqual({ data: [{ url: imageUrl, size: '1x1' }] })
    const url = base + new URL(result.data[0].url).pathname
    const id = url.split('/').at(-1)
    expect((await fetch(url)).status).toBe(401)
    expect((await fetch(url, { headers: other })).status).toBe(404)
    expect((await fetch(url + '?thumbnail=1', { headers: other })).status).toBe(404)
    const original = await fetch(url, { headers: auth })
    expect(original.headers.get('content-type')).toBe('image/png')
    expect(original.headers.get('cache-control')).toContain('no-store')
    expect(Buffer.from(await original.arrayBuffer()).toString('base64')).toBe(png)
    const list = () => fetch(base + '/api/admin/images', { headers: other })
    const remove = () => post('admin/images/' + id + '/delete', {}, other)
    expect((await list()).status).toBe(403)
    expect((await remove()).status).toBe(403)
    db.exec("UPDATE users SET role = 'admin' WHERE id = 'other'")
    const page = await (await list()).json()
    expect(page.total).toBe(1)
    expect(page.items[0]).toMatchObject({ id, email: 'user@example.com', prompt: 'a cat', width: 1, height: 1, model: 'gpt-image-1' })
    expect(page.items[0].expiresAt - page.items[0].createdAt).toBe(3 * 3600000)
    expect(JSON.stringify(page)).not.toContain(upstreamUrl)
    expect(JSON.stringify(page)).not.toContain(upstreamBase)
    expect((await fetch(url + '?thumbnail=1', { headers: other })).headers.get('content-type')).toBe('image/webp')
    expect((await fetch(url, { headers: other })).status).toBe(200)
    expect((await post('admin/images/' + id + '/delete', {}, { ...other, 'X-CSRF-Token': 'x' })).status).toBe(403)
    expect((await remove()).status).toBe(200)
    expect((await fetch(url, { headers: auth })).status).toBe(404)
    expect((await generate(body)).status).toBe(410)
    expect((await (await list()).json()).total).toBe(0)
    expect(calls).toHaveLength(1)
    expect(balance()).toBe(93)
    expect(db.prepare("SELECT actor_id, target FROM audit_logs WHERE action = 'image.delete'").get()).toEqual({ actor_id: 'other', target: id })
  })

  it('删除记录失败时回滚操作日志并保留原图、缩略图和恢复结果', async () => {
    const body = input()
    const result = await (await generate(body)).json()
    const url = new URL(result.data[0].url)
    const id = url.pathname.split('/').at(-1)
    db.exec("UPDATE users SET role = 'admin' WHERE id = 'other'")
    db.exec("CREATE TEMP TRIGGER reject_delete BEFORE DELETE ON generation_images BEGIN SELECT RAISE(ABORT, 'test rollback'); END")
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await post(`admin/images/${id}/delete`, {}, other)).status).toBe(500)
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'image.delete'").get()!.n).toBe(0)
    expect(await (await generate(body)).json()).toEqual(result)
    for (const suffix of ['', '?thumbnail=1']) {
      const image = await fetch(base + url.pathname + suffix, { headers: auth })
      expect(image.status).toBe(200)
      expect((await image.arrayBuffer()).byteLength).toBeGreaterThan(0)
    }
    db.exec('DROP TRIGGER reject_delete')
    expect((await post(`admin/images/${id}/delete`, {}, other)).status).toBe(200)
    expect((await generate(body)).status).toBe(410)
  })

  it('部分保存失败只收成功图片的积分，单张删除不影响其他结果', async () => {
    const body = input({ n: 3 })
    reply = async () => ({ body: { data: [{ b64_json: png }, { url: 'http://127.0.0.1/private' }, { url: 'data:image/png;base64,' + png }] } })
    const result = await (await generate(body)).json()
    expect(result.data).toHaveLength(2)
    expect(balance()).toBe(86)
    db.exec("UPDATE users SET role = 'admin' WHERE id = 'user'")
    expect((await post('admin/images/' + result.data[0].url.split('/').at(-1) + '/delete', {})).status).toBe(200)
    expect(await (await generate(body)).json()).toEqual({ data: [result.data[1]] })
    const stats = await (await fetch(`${base}/api/admin/overview`, { headers: auth })).json()
    expect(stats).toMatchObject({ totalImages: 2, successRate: 1 })
    expect(balance()).toBe(86)
    expect(calls).toHaveLength(1)
  })

  it('取图失败和无效内容退款且不泄露地址或占用并发', async () => {
    for (const item of [{ url: 'http://[::1]/image' }, { url: 'http://169.254.169.254/image' }, { b64_json: 'bm90IGFuIGltYWdl' }]) {
      reply = async () => ({ body: { data: [item] } })
      expect(await (await generate()).json()).toEqual({ error: 'generation_save_failed' })
      expect(balance()).toBe(100)
    }
    expect(db.prepare("SELECT count(*) AS total FROM generation_requests WHERE state != 'failed'").get()!.total).toBe(0)
  })

  it('单次请求的张数超过个人并发时不扣积分也不调用上游', async () => {
    db.exec("INSERT INTO app_meta VALUES ('user_generation_concurrency:user', '2')")
    const rejected = await post('generation/channels/channel/request', input({ n: 3 }))
    expect(rejected.status).toBe(429)
    expect(await rejected.json()).toEqual({ error: 'generation_user_concurrency_limit' })
    expect(balance()).toBe(100)
    expect(db.prepare('SELECT COUNT(*) AS total FROM generation_requests').get()!.total).toBe(0)
    expect((await generate(input({ n: 2 }))).status).toBe(200)
    expect(calls).toHaveLength(1)
    expect(JSON.parse(calls[0].body).n).toBe(2)
  })

  it.each([
    { total: 3, personal: 2, error: 'generation_user_concurrency_limit' },
    { total: 2, personal: 3, error: 'generation_concurrency_limit' },
  ])('用户指定并发 $personal 覆盖默认值，仍受全站 $total 限制并保持积分正确', async (limits) => {
    db.prepare("INSERT INTO app_meta VALUES ('generation_concurrency', ?), ('user_generation_concurrency', '1')").run(String(limits.total))
    db.prepare("UPDATE users SET role = 'admin' WHERE id = 'user'").run()
    const body = { name: 'User', role: 'admin', status: 'active', generationConcurrency: limits.personal }
    expect((await post('admin/users/user', body)).status).toBe(200)
    expect(await (await fetch(`${base}/api/account/generation`, { headers: auth })).json()).toEqual({ activeRequests: 0, generationConcurrency: limits.personal })
    const finishes: Array<() => void> = []
    reply = async () => { await new Promise<void>((resolve) => finishes.push(resolve)); return { body: { data: [{ b64_json: png }] } } }
    const requests = [input(), input(), input()]
    const results = await Promise.all(requests.map((request) => post('generation/channels/channel/request', request)))
    expect(results.map((res) => res.status).sort()).toEqual([202, 202, 429])
    expect(await results.find((res) => res.status === 429)!.json()).toEqual({ error: limits.error })
    expect(balance()).toBe(86)
    expect(db.prepare('SELECT COUNT(*) AS total FROM credit_entries').get()!.total).toBe(2)
    expect((await post('admin/users/user', { ...body, generationConcurrency: null })).status).toBe(200)
    expect(await (await fetch(`${base}/api/account/generation`, { headers: auth })).json()).toEqual({ activeRequests: 2, generationConcurrency: 1 })
    expect(await (await post('generation/channels/channel/request', input())).json()).toEqual({ error: 'generation_user_concurrency_limit' })
    const idx = results.findIndex((res) => res.status === 202)
    expect((await post('generation/channels/channel/request', requests[idx])).status).toBe(202)
    await vi.waitFor(() => expect(finishes).toHaveLength(2))
    finishes.forEach((finish) => finish())
    await vi.waitFor(() => expect(db.prepare("SELECT COUNT(*) AS total FROM generation_requests WHERE state = 'completed'").get()!.total).toBe(2))
    expect(calls).toHaveLength(2)
    expect(balance()).toBe(86)
  })

  it('个人并发跨配置计数，其他用户仍可提交，刷新与同请求重试不重复占位或扣费', async () => {
    db.exec("INSERT INTO app_meta VALUES ('generation_concurrency', '3'), ('user_generation_concurrency', '1'); INSERT INTO credit_balances VALUES ('other', 100)")
    const config = JSON.parse(String(db.prepare("SELECT value FROM app_meta WHERE key = 'generation_config'").get()!.value))
    config.channels.push({ ...config.channels[0], id: 'second' })
    config.models.push({ ...config.models[0], id: 'second-model', channelId: 'second' })
    db.prepare("UPDATE app_meta SET value = ? WHERE key = 'generation_config'").run(JSON.stringify(config))
    const finishes: Array<() => void> = []
    reply = async () => { await new Promise<void>((resolve) => finishes.push(resolve)); return { body: { data: [{ b64_json: png }] } } }
    const bodies = [input(), input()]
    const personal = await Promise.all(bodies.map((body, idx) => post(`generation/channels/${idx ? 'second' : 'channel'}/request`, body)))
    expect(personal.map((res) => res.status).sort()).toEqual([202, 429])
    expect(await (await fetch(`${base}/api/account/generation`, { headers: auth })).json()).toEqual({ activeRequests: 1, generationConcurrency: 1 })
    expect(await (await fetch(`${base}/api/account/generation`, { headers: other })).json()).toEqual({ activeRequests: 0, generationConcurrency: 1 })
    expect(await personal.find((res) => res.status === 429)!.json()).toEqual({ error: 'generation_user_concurrency_limit' })
    expect((await post('generation/channels/channel/request', input(), other)).status).toBe(202)
    await vi.waitFor(() => expect(calls).toHaveLength(2))
    const idx = personal.findIndex((res) => res.status === 202)
    expect((await post(`generation/channels/${idx ? 'second' : 'channel'}/request`, bodies[idx])).status).toBe(202)
    expect((await fetch(`${base}/api/generation/requests/${bodies[idx].requestId}`, { headers: auth })).status).toBe(202)
    expect(db.prepare('SELECT COUNT(*) AS total FROM generation_requests').get()!.total).toBe(2)
    expect(db.prepare('SELECT COUNT(*) AS total FROM credit_entries').get()!.total).toBe(2)
    expect(balance()).toBe(93)
    expect(db.prepare("SELECT balance FROM credit_balances WHERE user_id = 'other'").get()!.balance).toBe(93)
    expect(calls).toHaveLength(2)
    finishes.forEach((finish) => finish())
    await vi.waitFor(() => expect(db.prepare("SELECT COUNT(*) AS total FROM generation_requests WHERE state = 'completed'").get()!.total).toBe(2))
    reply = async () => ({ body: { data: [{ b64_json: png }] } })
    expect((await generate()).status).toBe(200)
    expect(balance()).toBe(86)
  })

  it('全站并发跨用户计数，同时提交只接受名额内的请求，完成后立即释放', async () => {
    db.exec("INSERT INTO app_meta VALUES ('generation_concurrency', '1'), ('user_generation_concurrency', '2'); INSERT INTO credit_balances VALUES ('other', 100)")
    let finish!: () => void
    reply = async () => { await new Promise<void>((resolve) => { finish = resolve }); return { body: { data: [{ b64_json: png }] } } }
    const bodies = [input(), input()]
    const headers = [auth, other]
    const results = await Promise.all(bodies.map((body, idx) => post('generation/channels/channel/request', body, headers[idx])))
    expect(results.map((res) => res.status).sort()).toEqual([202, 429])
    const rejected = results.findIndex((res) => res.status === 429)
    expect(await results[rejected].json()).toEqual({ error: 'generation_concurrency_limit' })
    expect(db.prepare('SELECT COUNT(*) AS total FROM credit_entries').get()!.total).toBe(1)
    expect(db.prepare('SELECT COUNT(*) AS total FROM generation_requests').get()!.total).toBe(1)
    expect(db.prepare('SELECT balance FROM credit_balances WHERE user_id = ?').get(rejected ? 'other' : 'user')!.balance).toBe(100)
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    finish()
    await vi.waitFor(() => expect(db.prepare('SELECT state FROM generation_requests').get()!.state).toBe('completed'))
    reply = async () => ({ body: { data: [{ b64_json: png }] } })
    expect((await generate(bodies[rejected], headers[rejected])).status).toBe(200)
    expect(db.prepare('SELECT COUNT(*) AS total FROM credit_entries').get()!.total).toBe(2)
    expect(calls).toHaveLength(2)
  })

  it('免费模型同样占用全站并发，拒绝请求没有任务和积分流水', async () => {
    saveConfig('openai', 0)
    db.exec("INSERT INTO app_meta VALUES ('generation_concurrency', '1'), ('user_generation_concurrency', '2')")
    let finish!: () => void
    reply = async () => { await new Promise<void>((resolve) => { finish = resolve }); return { body: { data: [{ b64_json: png }] } } }
    const body = input()
    expect((await post('generation/channels/channel/request', body)).status).toBe(202)
    expect((await post('generation/channels/channel/request', input(), other)).status).toBe(429)
    expect(balance()).toBe(100)
    expect(db.prepare('SELECT COUNT(*) AS total FROM credit_entries').get()!.total).toBe(0)
    expect(db.prepare('SELECT COUNT(*) AS total FROM generation_requests').get()!.total).toBe(1)
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    finish()
    await vi.waitFor(() => expect(db.prepare('SELECT state FROM generation_requests').get()!.state).toBe('completed'))
    expect((await generate(body)).status).toBe(200)
    expect(calls).toHaveLength(1)
    expect(balance()).toBe(100)
  })

  it.each(['charge', 'refund'])('待核对不占个人和全站并发，恢复不重复提交，管理员 %s 只结算一次', async (action) => {
    db.exec("INSERT INTO app_meta VALUES ('generation_concurrency', '1'), ('user_generation_concurrency', '1')")
    streamReply = (res) => res.destroy()
    const body = input()
    expect(await (await generate(body, { ...auth, 'X-Forwarded-For': '198.51.100.8' })).json()).toEqual({ error: 'generation_unconfirmed' })
    recoverGenerationRequests(db, true)
    recoverGenerationRequests(db, true)
    expect(db.prepare("SELECT ip FROM audit_logs WHERE action = 'generation.unconfirmed'").all()).toEqual([{ ip: '198.51.100.8' }])
    expect(await (await generate(body)).json()).toEqual({ error: 'generation_unconfirmed' })
    expect(balance()).toBe(93)
    expect(calls).toHaveLength(1)
    expect(await (await fetch(`${base}/api/account/generation`, { headers: auth })).json()).toEqual({ activeRequests: 0, generationConcurrency: 1 })
    streamReply = undefined
    expect((await generate()).status).toBe(200)
    expect(balance()).toBe(86)
    db.prepare("UPDATE users SET role = 'admin' WHERE id = 'user'").run()
    for (let idx = 0; idx < 2; idx++) expect((await post(`admin/generation/requests/${body.requestId}/resolve`, { action })).status).toBe(200)
    const conflict = await post(`admin/generation/requests/${body.requestId}/resolve`, { action: action === 'charge' ? 'refund' : 'charge' })
    expect(conflict.status).toBe(409)
    expect(await conflict.json()).toEqual({ error: 'credit_request_conflict' })
    expect(db.prepare("SELECT ip, action FROM audit_logs WHERE action LIKE 'generation.resolve.%'").all()).toEqual([{ ip: '127.0.0.1', action: 'generation.resolve.' + action }])
    expect(db.prepare('SELECT COUNT(*) AS total FROM credit_entries').get()!.total).toBe(action === 'refund' ? 3 : 2)
    expect(balance()).toBe(action === 'refund' ? 93 : 86)
    expect(calls).toHaveLength(2)
  })

  it('零积分核对也区分同向重试和相反决定', async () => {
    saveConfig('openai', 0)
    streamReply = (res) => res.destroy()
    const body = input()
    expect(await (await generate(body)).json()).toEqual({ error: 'generation_unconfirmed' })
    db.exec("UPDATE users SET role = 'admin' WHERE id = 'other'")
    const path = `admin/generation/requests/${body.requestId}/resolve`
    expect((await post(path, { action: 'charge' }, other)).status).toBe(200)
    expect((await post(path, { action: 'charge' }, other)).status).toBe(200)
    expect((await post(path, { action: 'refund' }, other)).status).toBe(409)
    expect(db.prepare('SELECT COUNT(*) AS n FROM credit_entries').get()!.n).toBe(0)
  })

  it('v3 异步任务按提交时的协议恢复，本站和上游使用各自的任务 ID', async () => {
    saveConfig('bytedance')
    const body = input({}, 'v3/images/generations')
    body.requestId += ':1'
    const receipt = { data: [{ task_id: body.requestId }] }
    reply = async () => ({ body: { data: { object: 'generation.task', id: 'upstream:42' } } })
    expect(await (await generate(body)).json()).toEqual(receipt)
    await stopWorker()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    saveConfig('sb2api-async')
    reply = async () => ({ body: { data: { status: 'completed', result: { images: [{ b64_json: png }] } } } })
    const app = createApp({ db, origin: ORIGIN, secretKey })
    stopWorker = app.locals.stopGenerationWorker
    server = createServer(app)
    base = await listen(server)
    const poll = (path: string) => post('generation/channels/channel/request', { requestId: body.requestId, method: 'GET', path })
    const id = encodeURIComponent(body.requestId)
    expect((await poll('v1/images/tasks/' + id)).status).toBe(400)
    expect((await poll('v3/tasks/upstream%3A42')).status).toBe(404)
    await vi.waitFor(() => expect(calls).toHaveLength(2), { timeout: 3000 })
    await vi.waitFor(async () => {
      expect(await (await poll('v3/tasks/' + id)).json()).toEqual({ data: { status: 'completed', result: { images: [{ url: imageUrl }] } } })
    })
    expect(await (await generate(body)).json()).toEqual(receipt)
    expect(calls.map((call) => call.path)).toEqual(['/prefix/v3/images/generations', '/prefix/v3/tasks/upstream%3A42'])
    expect(balance()).toBe(93)
  })

  it('异步任务重启后保留并发名额，继续轮询且不重新提交或扣费', async () => {
    saveConfig('sb2api-async')
    db.exec("INSERT INTO app_meta VALUES ('generation_concurrency', '1'), ('user_generation_concurrency', '1')")
    reply = async () => ({ body: { task_id: 'restart-job' } })
    const body = input({}, 'v1/images/generations/async')
    await generate(body, { ...auth, 'X-Forwarded-For': '198.51.100.9, 192.0.2.1' })
    await stopWorker()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    let finish!: () => void
    reply = async () => { await new Promise<void>((resolve) => { finish = resolve }); return { body: { status: 'completed', result: { data: [{ b64_json: png }] } } } }
    const app = createApp({ db, origin: ORIGIN, secretKey })
    stopWorker = app.locals.stopGenerationWorker
    server = createServer(app)
    base = await listen(server)
    expect(await (await post('generation/channels/channel/request', input({}, 'v1/images/generations/async'), other)).json()).toEqual({ error: 'generation_concurrency_limit' })
    expect(await (await post('generation/channels/channel/request', body)).json()).toEqual({ task_id: body.requestId })
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'), { timeout: 2500 })
    expect(balance()).toBe(93)
    finish()
    await vi.waitFor(() => expect(db.prepare('SELECT state FROM generation_requests').get()!.state).toBe('completed'))
    expect(await (await generate(body)).json()).toEqual({ task_id: body.requestId })
    expect(calls.filter((call) => !call.path.includes('/tasks/'))).toHaveLength(1)
    expect(db.prepare('SELECT COUNT(*) AS total FROM credit_entries').get()!.total).toBe(1)
    expect(db.prepare("SELECT action, ip FROM audit_logs WHERE action LIKE 'generation.%' ORDER BY id").all()).toEqual([
      { action: 'generation.submit', ip: '198.51.100.9' },
      { action: 'generation.completed', ip: '198.51.100.9' },
    ])
    expect(balance()).toBe(93)
    expect(db.prepare('PRAGMA user_version').get()!.user_version).toBe(1)
  })

  it('结算日志写入失败时回滚差额退款、图片和统计，待核对后可全额退款', async () => {
    db.exec(`
      UPDATE users SET role = 'admin' WHERE id = 'other';
      CREATE TEMP TRIGGER reject_completion BEFORE INSERT ON audit_logs WHEN NEW.action = 'generation.completed'
      BEGIN SELECT RAISE(ABORT, 'test rollback'); END
    `)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const body = input({ n: 2 })
    expect(await (await generate(body)).json()).toEqual({ error: 'generation_unconfirmed' })
    expect(balance()).toBe(86)
    expect(db.prepare('SELECT charged, state FROM generation_requests').get()).toEqual({ charged: 14, state: 'unconfirmed' })
    expect(db.prepare('SELECT id FROM generation_images').all()).toEqual([])
    expect(db.prepare('SELECT request_id FROM generation_results').all()).toEqual([])
    expect(db.prepare('SELECT action FROM audit_logs ORDER BY id').all()).toEqual([{ action: 'generation.submit' }, { action: 'generation.unconfirmed' }])
    expect((await post('admin/generation/requests/' + body.requestId + '/resolve', { action: 'refund' }, other)).status).toBe(200)
    expect(balance()).toBe(100)
    expect(db.prepare('SELECT amount FROM credit_entries ORDER BY id').all()).toEqual([{ amount: -14 }, { amount: 14 }])
  })

  it.each(['refund', 'charge', 'automatic'])('人工核对与迟到的图片交错时，以先提交的 %s 结算为准', async (first) => {
    db.exec("UPDATE users SET role = 'admin' WHERE id = 'other'")
    let finish!: () => void
    streamReply = (res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('data: {"type":"image_generation.partial_image","b64_json":"preview"}\n\n')
      finish = () => res.end('data: {"type":"image_generation.completed","b64_json":"' + png + '"}\n\ndata: [DONE]\n\n')
    }
    const body = input()
    expect((await post('generation/channels/channel/request', body)).status).toBe(202)
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    const stream = await fetch(base + '/api/generation/requests/' + body.requestId, { headers: { ...auth, 'Accept-Language': 'zh-CN' } })
    expect(stream.headers.get('content-type')).toContain('text/event-stream')
    db.exec('UPDATE generation_requests SET expires_at = 0')
    recoverGenerationRequests(db)
    const review = (action: string) => post('admin/generation/requests/' + body.requestId + '/resolve', { action }, other)
    const reviewed = first !== 'automatic'
    if (reviewed) expect((await review(first)).status).toBe(200)
    finish()
    const text = await stream.text()
    if (!reviewed) expect((await review('refund')).status).toBe(409)
    expect(text.includes('/api/images/')).toBe(!reviewed)
    if (reviewed) expect(text).toContain(first === 'refund' ? '积分已退回' : '已确认扣费')
    expect(balance()).toBe(first === 'refund' ? 100 : 93)
    expect(db.prepare("SELECT COUNT(*) AS n FROM credit_entries WHERE kind = 'refund'").get()!.n).toBe(first === 'refund' ? 1 : 0)
    expect(db.prepare('SELECT COUNT(*) AS n FROM generation_images').get()!.n).toBe(reviewed ? 0 : 1)
    expect(db.prepare("SELECT action FROM audit_logs WHERE action LIKE 'generation.resolve.%' OR action = 'generation.completed'").all())
      .toEqual([{ action: reviewed ? 'generation.resolve.' + first : 'generation.completed' }])
  })

  it('流式预览断开后可重连读取已收到的事件，最终结果先保存并结算再结束订阅', async () => {
    let finish!: () => void
    streamReply = (res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('data: {"type":"image_generation.partial_image","b64_json":"preview","url":"https://hidden.example/preview"}\n\n')
      finish = () => res.end('data: {"type":"image_generation.completed","b64_json":"' + png + '"}\n\ndata: [DONE]\n\n')
    }
    const body = input()
    expect((await post('generation/channels/channel/request', body)).status).toBe(202)
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    const controller = new AbortController()
    const first = await fetch(`${base}/api/generation/requests/${body.requestId}`, { headers: auth, signal: controller.signal })
    expect(first.headers.get('content-type')).toContain('text/event-stream')
    const reader = first.body!.getReader()
    const preview = new TextDecoder().decode((await reader.read()).value)
    expect(preview).toContain('preview')
    expect(preview).not.toContain('hidden.example')
    controller.abort()
    const second = await fetch(`${base}/api/generation/requests/${body.requestId}`, { headers: auth })
    finish()
    expect(await second.text()).toContain('/api/images/')
    expect(db.prepare('SELECT state, charged FROM generation_requests').get()).toMatchObject({ state: 'completed', charged: 7 })
    expect(balance()).toBe(93)
    expect(calls).toHaveLength(1)
  })

  it('上游完整返回空图片列表时只退款一次，重复查询不会重新提交', async () => {
    reply = async () => ({ body: { data: [] } })
    const body = input()
    for (let i = 0; i < 2; i++) expect(await (await generate(body)).json()).toEqual({ error: 'generation_failed' })
    expect(balance()).toBe(100)
    expect(db.prepare('SELECT state, charged FROM generation_requests').get()).toMatchObject({ state: 'failed', charged: 0 })
    expect(db.prepare('SELECT COUNT(*) AS total FROM credit_entries').get()!.total).toBe(2)
    expect(calls).toHaveLength(1)
  })
  it('浏览器断线后服务端继续生图，刷新和重复提交只返回原结果且只扣一次积分', async () => {
    let finish!: () => void
    reply = async () => { await new Promise<void>((resolve) => { finish = resolve }); return { body: { data: [{ b64_json: png }] } } }
    const body = input()
    const submitted = await post('generation/channels/channel/request', body)
    expect(submitted.status).toBe(202)
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    const controller = new AbortController()
    const poll = fetch(`${base}/api/generation/requests/${body.requestId}`, { headers: auth, signal: controller.signal })
    controller.abort()
    await expect(poll).rejects.toThrow()
    expect(balance()).toBe(93)
    expect((await post(`generation/requests/${body.requestId}/cancel`, {})).status).toBe(404)
    expect((await post('generation/channels/channel/request', body)).status).toBe(202)
    finish()
    await vi.waitFor(() => expect(db.prepare('SELECT state FROM generation_requests').get()!.state).toBe('completed'))
    const results = await Promise.all([generate(body), generate(body)])
    for (const res of results) expect(await res.json()).toEqual({ data: [{ url: imageUrl }] })
    expect(calls).toHaveLength(1)
    expect(balance()).toBe(93)
    expect(db.prepare('SELECT COUNT(*) AS total FROM credit_entries').get()!.total).toBe(1)
    expect((await fetch(`${base}/api/generation/requests/${body.requestId}`, { headers: other })).status).toBe(404)
  })

  it('异步渠道在没有浏览器轮询时持续查询，按提交时的价格结算，重读不会再调用上游', async () => {
    saveConfig('sb2api-async')
    let ready = false
    reply = async () => ({ body: calls.at(-1)!.path.includes('/tasks/') ? ready ? { status: 'completed', result: { data: [{ b64_json: png }] } } : { status: 'running' } : { task_id: 'job-1', message: 'server-secret-key' } })
    const body = input({ n: 2 }, 'v1/images/generations/async')
    expect(await (await generate(body, { ...auth, 'X-Forwarded-For': '2001:db8::5' })).json()).toEqual({ task_id: body.requestId })
    expect(balance()).toBe(86)
    saveConfig('sb2api-async', 99, false)
    ready = true
    await vi.waitFor(() => expect(db.prepare('SELECT state FROM generation_requests').get()!.state).toBe('completed'), { timeout: 2500 })
    expect(db.prepare("SELECT ip FROM audit_logs WHERE action = 'credit.refund'").get()!.ip).toBe('2001:db8::5')
    expect(balance()).toBe(93)
    const count = calls.length
    expect(await (await generate(body)).json()).toEqual({ task_id: body.requestId })
    const result = await fetch(`${base}/api/generation/requests/${body.requestId}?phase=result`, { headers: auth })
    expect(await result.json()).toMatchObject({ status: 'completed' })
    expect(calls).toHaveLength(count)
  })

  it('结果不明与启动恢复保留预扣积分，管理员核对退款只执行一次', async () => {
    streamReply = (res) => res.destroy()
    const body = input()
    expect(await (await generate(body)).json()).toEqual({ error: 'generation_unconfirmed' })
    recoverGenerationRequests(db, true)
    expect(balance()).toBe(93)
    expect((await post(`admin/generation/requests/${body.requestId}/resolve`, { action: 'refund' })).status).toBe(403)
    db.prepare("UPDATE users SET role = 'admin' WHERE id = 'user'").run()
    const list = await (await fetch(`${base}/api/admin/generation/requests`, { headers: auth })).json()
    expect(list).toMatchObject([{ id: body.requestId, charged: 7 }])
    expect(JSON.stringify(list)).not.toContain('server-secret-key')
    expect(JSON.stringify(list)).not.toContain(upstreamBase)
    expect((await post(`admin/generation/requests/${body.requestId}/resolve`, { action: 'refund' })).status).toBe(200)
    expect((await post(`admin/generation/requests/${body.requestId}/resolve`, { action: 'refund' })).status).toBe(200)
    expect(balance()).toBe(100)
    expect(db.prepare("SELECT COUNT(*) AS total FROM credit_entries WHERE kind = 'refund'").get()!.total).toBe(1)
    expect(db.prepare("SELECT target FROM audit_logs WHERE action = 'generation.resolve.refund'").all()).toEqual([{ target: 'user@example.com' }])
  })

  it('启动时未知同步任务不再重发或退款，已保存的异步回执可继续轮询', async () => {
    saveConfig('sb2api-async')
    reply = async () => ({ body: { task_id: 'restart-job' } })
    const body = input({}, 'v1/images/generations/async')
    await generate(body)
    await stopWorker()
    reply = async () => ({ body: { status: 'completed', result: { data: [{ b64_json: png }] } } })
    db.prepare("UPDATE generation_requests SET state = 'processing' WHERE id = ?").run(body.requestId)
    const app = createApp({ db, origin: ORIGIN, secretKey })
    stopWorker = app.locals.stopGenerationWorker
    await vi.waitFor(() => expect(db.prepare('SELECT state FROM generation_requests').get()!.state).toBe('completed'), { timeout: 2500 })
    expect(calls.filter((call) => !call.path.includes('/tasks/'))).toHaveLength(1)
    expect(balance()).toBe(93)
    db.prepare("UPDATE generation_requests SET state = 'processing', job_id = NULL").run()
    recoverGenerationRequests(db, true)
    recoverGenerationRequests(db, true)
    expect(db.prepare('SELECT state, charged FROM generation_requests').get()).toMatchObject({ state: 'unconfirmed', charged: 7 })
    expect(balance()).toBe(93)
  })

  it('进程关闭时正在轮询的异步任务保留回执，重启继续查询而不是退款或重发', async () => {
    saveConfig('sb2api-async')
    let finish!: () => void
    reply = async () => {
      if (!calls.at(-1)!.path.includes('/tasks/')) return { body: { task_id: 'active-job' } }
      await new Promise<void>((resolve) => { finish = resolve })
      return { body: { status: 'running' } }
    }
    const body = input({}, 'v1/images/generations/async')
    await generate(body)
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'), { timeout: 2500 })
    await stopWorker()
    expect(db.prepare('SELECT state, charged, job_id FROM generation_requests').get()).toMatchObject({ state: 'queued', charged: 7, job_id: 'active-job' })
    finish()
    reply = async () => ({ body: { status: 'completed', result: { data: [{ b64_json: png }] } } })
    const app = createApp({ db, origin: ORIGIN, secretKey })
    stopWorker = app.locals.stopGenerationWorker
    await vi.waitFor(() => expect(db.prepare('SELECT state FROM generation_requests').get()!.state).toBe('completed'), { timeout: 2500 })
    expect(calls.filter((call) => !call.path.includes('/tasks/'))).toHaveLength(1)
    expect(balance()).toBe(93)
  })
  it('要求登录和 CSRF，目录仅返回启用的渠道、模型和积分价格', async () => {
    expect((await fetch(`${base}/api/generation/channels`)).status).toBe(401)
    expect((await generate(input(), {})).status).toBe(401)
    expect((await generate(input(), { Cookie: auth.Cookie })).status).toBe(403)
    const catalog = await (await fetch(`${base}/api/generation/channels`, { headers: auth })).json()
    expect(catalog).toMatchObject([{ id: 'channel', models: [{ creditsPerImage: 7 }] }])
    expect(JSON.stringify(catalog)).not.toContain('server-secret-key')
    expect(JSON.stringify(catalog)).not.toContain(upstreamBase)
    saveConfig('openai', 7, false)
    expect(await (await fetch(`${base}/api/generation/channels`, { headers: auth })).json()).toEqual([])
  })

  it('服务器持有密钥、按价格结算，同一请求重试返回结果且不会重复调用或扣费', async () => {
    const body = input()
    expect(await (await generate(body)).json()).toMatchObject({ data: [{ url: imageUrl }] })
    expect(balance()).toBe(93)
    expect(db.prepare("SELECT reason FROM credit_entries WHERE kind = 'generation'").get()!.reason).toBe('GPT Image')
    expect(calls[0].headers.authorization).toBe('Bearer server-secret-key')
    expect(calls[0].headers.cookie).toBeUndefined()
    expect(calls[0].path).toBe('/prefix/v1/images/generations')
    expect(await (await generate(body)).json()).toMatchObject({ data: [{ url: imageUrl }] })
    expect(calls).toHaveLength(1)
    expect(balance()).toBe(93)
    expect((await generate({ ...body, body: { ...body.body, n: 2 } })).status).toBe(409)
    expect((await generate(body, other)).status).toBe(409)
    expect(db.prepare('PRAGMA user_version').get()!.user_version).toBe(1)
    db.prepare('UPDATE generation_images SET expires_at = 0').run()
    expect((await generate(body)).status).toBe(410)
    expect(balance()).toBe(93)
    expect(calls).toHaveLength(1)
  })

  it('积分不足或篡改模型、数量、工具及地址时不会调用渠道', async () => {
    saveConfig('openai', 101)
    expect(await (await generate()).json()).toEqual({ error: 'insufficient_credits' })
    saveConfig()
    for (const body of [input({ model: 'other-model' }), input({ n: 0 }), input({ n: 17 }), input({ n: 1.5 }), input({ creditsPerImage: 0 }), input({}, 'v1/chat/completions'), input({}, 'https://other.example/images')]) {
      expect((await generate(body)).status).toBe(400)
    }
    expect(calls).toHaveLength(0)
    expect(balance()).toBe(100)
  })

  it('只结算实际返回的图片，少返回的图片退回积分并记录流水', async () => {
    expect((await generate(input({ n: 3 }))).status).toBe(200)
    expect(balance()).toBe(93)
    expect(db.prepare('SELECT amount, kind, balance_after FROM credit_entries ORDER BY id').all()).toEqual([
      { amount: -21, kind: 'generation', balance_after: 79 }, { amount: 14, kind: 'refund', balance_after: 93 },
    ])
    expect(db.prepare("SELECT charged, state FROM generation_requests").get()).toMatchObject({ charged: 7, state: 'completed' })
  })

  it('两次内容拒绝都自动退款，下一次可正常生图且没有待核对记录', async () => {
    db.exec("INSERT INTO app_meta VALUES ('user_generation_concurrency', '1')")
    reply = async () => ({ type: 'text/event-stream', body: 'data: {"type":"image_generation.failed","message":"moderation_blocked"}\n\n' })
    expect(await (await generate()).json()).toEqual({ error: 'generation_blocked' })
    reply = async () => ({ status: 502, body: { error: { message: '上游请求被安全策略拦截 (server-secret-key)' } } })
    expect(await (await generate()).json()).toEqual({ error: 'generation_blocked' })
    expect(balance()).toBe(100)
    expect(db.prepare("SELECT COUNT(*) AS total FROM generation_requests WHERE state = 'failed' AND charged = 0").get()!.total).toBe(2)
    reply = async () => ({ body: { data: [{ b64_json: png }] } })
    expect((await generate()).status).toBe(200)
    expect(balance()).toBe(93)
  })

  it.each([
    [400, ''], [408, 'timeout'], [429, { error: 'busy' }], [499, 'closed'],
    [500, { error: 'server error' }], [502, '<html>Bad Gateway</html>'], [503, 'unavailable'], [504, {}], [599, ''],
  ] as const)('提交返回 HTTP %i 后并发重读、刷新与重启只退款一次', async (status, error) => {
    db.exec("INSERT INTO app_meta VALUES ('generation_concurrency', '1'), ('user_generation_concurrency', '1')")
    reply = async () => ({ status, body: error })
    const body = input()
    const responses = await Promise.all([generate(body), generate(body)])
    recoverGenerationRequests(db, true)
    responses.push(await generate(body))
    for (const res of responses) {
      expect(res.headers.get('X-Generation-State')).toBe('failed')
      expect(await res.json()).toEqual({ error: 'generation_failed' })
    }
    expect(calls).toHaveLength(1)
    expect(balance()).toBe(100)
    expect(db.prepare('SELECT kind, amount FROM credit_entries ORDER BY id').all()).toEqual([{ kind: 'generation', amount: -7 }, { kind: 'refund', amount: 7 }])
    expect(db.prepare('SELECT state, charged FROM generation_requests').get()).toEqual({ state: 'failed', charged: 0 })
    expect(db.prepare('SELECT action, target FROM audit_logs ORDER BY id').all()).toEqual([
      { action: 'generation.submit', target: '内置渠道' },
      { action: 'credit.refund', target: '内置渠道' },
      { action: 'generation.failed', target: `内置渠道（HTTP ${status}）` },
    ])
    expect(db.prepare('SELECT count(*) AS n FROM generation_images').get()!.n).toBe(0)
    reply = async () => ({ body: { data: [{ b64_json: png }] } })
    expect((await generate()).status).toBe(200)
    expect(balance()).toBe(93)
    expect(db.prepare("SELECT target FROM audit_logs WHERE action = 'generation.completed'").get()!.target).toBe('内置渠道')
  })

  it('相同状态码按配置分别退款或进入核对，释放并发并保存原提示', async () => {
    db.exec("UPDATE users SET role = 'admin' WHERE id = 'other'")
    db.exec("INSERT INTO app_meta VALUES ('generation_concurrency', '1'), ('user_generation_concurrency', '1')")
    const held = { status: 502, message: '网关暂时不可用', refund: false }
    const refund = { status: 502, message: '请求被拒绝', refund: true }
    expect((await post('admin/channels/channel', { errorRules: [held] }, other)).status).toBe(200)
    const second = await (await post('admin/channels', {
      name: '配置二', provider: 'openai', enabled: true, baseUrl: upstreamBase, apiKey: 'test-key', errorRules: [refund],
      models: [{ modelId: 'gpt-image-1', name: 'GPT Image', creditsPerImage: 7, enabled: true }],
    }, other)).json()
    reply = async () => ({ status: 502, body: { error: { message: '安全策略拦截 server-secret-key' } } })
    const first = input()
    const review = await generate(first)
    expect(review.status).toBe(409)
    expect(review.headers.get('X-Generation-State')).toBe('unconfirmed')
    expect(await review.json()).toEqual({ error: 'generation_unconfirmed', message: held.message })
    expect(balance()).toBe(93)
    const secondInput = input()
    for (const res of await Promise.all([generate(secondInput, auth, second.id), generate(secondInput, auth, second.id)])) {
      expect(res.headers.get('X-Generation-State')).toBe('failed')
      expect(await res.json()).toEqual({ error: 'generation_failed', message: refund.message })
    }
    expect((await post('admin/channels/channel', { errorRules: [refund] }, other)).status).toBe(200)
    recoverGenerationRequests(db, true)
    expect(await (await generate(first)).json()).toEqual({ error: 'generation_unconfirmed', message: held.message })
    expect(calls).toHaveLength(2)
    expect(balance()).toBe(93)
    expect(db.prepare("SELECT COUNT(*) AS n FROM credit_entries WHERE kind = 'refund'").get()!.n).toBe(1)
    expect((await post(`admin/generation/requests/${first.requestId}/resolve`, { action: 'refund' }, other)).status).toBe(200)
    expect(balance()).toBe(100)
  })

  it('上游 401 采用配置提示，即使错误正文未结束也能退款', async () => {
    db.exec("UPDATE users SET role = 'admin' WHERE id = 'other'")
    const rule = { status: 401, message: '无效密钥', refund: true }
    expect((await post('admin/channels/channel', { errorRules: [rule] }, other)).status).toBe(200)
    streamReply = (res) => { res.writeHead(401); res.write('server-secret-key') }
    const res = await generate()
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'generation_failed', message: rule.message })
    expect(balance()).toBe(100)
  })

  it('转发的错误信息只用来识别原因，不向用户返回原始内容', async () => {
    for (const body of ['Your request was rejected by the safety system', { error: { code: 'content_policy_violation' } }, { data: { error: { message: '内容审核未通过' } } }]) {
      reply = async () => ({ status: 502, body })
      expect(await (await generate()).json()).toEqual({ error: 'generation_blocked' })
      expect(balance()).toBe(100)
    }
  })

  it('Responses 拒绝和 Gemini 安全拦截不保留积分，思考预览不计为成图', async () => {
    const response = input({ input: 'test', tools: [{ type: 'image_generation' }] }, 'v1/responses')
    delete response.body!.prompt
    reply = async () => ({ body: { output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'blocked' }] }] } })
    expect(await (await generate(response)).json()).toEqual({ error: 'generation_failed' })
    saveConfig('google')
    for (const body of [
      { promptFeedback: { blockReason: 'SAFETY' } },
      { candidates: [{ finish_reason: 'IMAGE_SAFETY', content: { parts: [{ thought: true, inlineData: { mimeType: 'image/png', data: 'preview' } }] } }] },
    ]) {
      reply = async () => ({ body })
      const res = await generate({ requestId: randomUUID(), method: 'POST', path: 'v1beta/models/gpt-image-1:generateContent', body: { contents: [{ role: 'user', parts: [{ text: 'test' }] }], generationConfig: {} } })
      expect(await res.json()).toEqual({ error: 'generation_failed' })
    }
    expect(balance()).toBe(100)
  })

  it('上游拒绝连接时退款，提交后断流时保留账单但释放并发', async () => {
    db.exec("INSERT INTO app_meta VALUES ('user_generation_concurrency', '1')")
    streamReply = (res) => res.destroy()
    expect(await (await generate()).json()).toEqual({ error: 'generation_unconfirmed' })
    expect(balance()).toBe(93)
    await new Promise<void>((resolve) => upstream.close(() => resolve()))
    expect(await (await generate()).json()).toEqual({ error: 'generation_failed' })
    expect(balance()).toBe(93)
    expect(db.prepare("SELECT COUNT(*) AS total FROM credit_entries WHERE kind = 'refund'").get()!.total).toBe(1)
  })

  it('异步查询遇到临时错误只重试查询，任务明确失败后退款', async () => {
    saveConfig('sb2api-async')
    db.exec("UPDATE users SET role = 'admin' WHERE id = 'other'")
    expect((await post('admin/channels/channel', { errorRules: [{ status: 503, message: '暂停服务', refund: false }] }, other)).status).toBe(200)
    reply = async () => {
      if (calls.length === 1) return { body: { task_id: 'failed-job' } }
      if (calls.length === 2) return { status: 503, body: { error: 'temporarily unavailable' } }
      return { body: { status: 'FAILURE', fail_reason: 'moderation_blocked' } }
    }
    const body = input({}, 'v1/images/generations/async')
    expect(await (await generate(body)).json()).toEqual({ task_id: body.requestId })
    await vi.waitFor(() => expect(db.prepare('SELECT state FROM generation_requests').get()!.state).toBe('failed'), { timeout: 4000 })
    expect(calls.filter((call) => call.path.includes('/tasks/'))).toHaveLength(2)
    expect(calls.at(-1)?.path).toContain('/tasks/failed-job')
    expect(calls).toHaveLength(3)
    expect(balance()).toBe(100)
  })

  it('明确拒绝与错误 SSE 退回积分，响应不会泄漏渠道密钥', async () => {
    for (const result of [{ status: 400, body: { error: { message: 'server-secret-key' } } }, { body: { code: 'moderation_blocked' } }, { type: 'text/event-stream', body: 'data: {"type":"error","error":{"message":"server-secret-key"}}\n\n' }]) {
      reply = async () => result
      const res = await generate()
      const text = await res.text()
      expect(text).not.toContain('server-secret-key')
      expect(balance()).toBe(100)
    }
  })

  it('流式预览不计费，最终结果按图片去重结算', async () => {
    reply = async () => ({ type: 'text/event-stream', body: 'data: {"type":"image_generation.partial_image","b64_json":"preview"}\n\ndata: {"type":"image_generation.completed","b64_json":"' + png + '"}\n\ndata: {"type":"image_generation.completed","b64_json":"' + png + '"}\n\ndata: [DONE]\n\n' })
    const res = await generate()
    expect(res.headers.get('content-type')).toContain('text/event-stream')
    const text = await res.text()
    expect(text).toContain('/api/images/')
    expect(text).not.toContain(png)
    expect(balance()).toBe(93)
    expect(db.prepare('SELECT charged FROM generation_requests').get()!.charged).toBe(7)
  })

  it('并发请求不会透支账户，免费模型也必须经过鉴权和请求记录', async () => {
    saveConfig('openai', 60)
    const results = await Promise.all([generate(), generate()])
    expect(results.map((res) => res.status).sort()).toEqual([200, 409])
    expect(balance()).toBe(40)
    expect(calls).toHaveLength(1)
    saveConfig('openai', 0)
    expect((await generate()).status).toBe(200)
    expect(balance()).toBe(40)
    expect(db.prepare('SELECT COUNT(*) AS total FROM generation_requests').get()!.total).toBe(2)
  })

  it('支持原生 Gemini、Responses 与编辑请求，禁止替换管理员配置的工具模型', async () => {
    saveConfig('google')
    reply = async () => ({ body: { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: png } }] } }] } })
    const gemini: GenerationRequestInput = { requestId: randomUUID(), method: 'POST', path: 'v1beta/models/gpt-image-1:generateContent', body: { contents: [{ role: 'user', parts: [{ text: 'a cat' }] }], generationConfig: { responseModalities: ['IMAGE'], candidateCount: 10 } } }
    expect(await (await generate(gemini)).json()).toMatchObject({ candidates: [{ content: { parts: [{ inlineData: { data: imageUrl } }] } }] })
    expect(JSON.parse(calls[0].body).generationConfig.candidateCount).toBe(1)
    expect(calls[0].headers['x-goog-api-key']).toBe('server-secret-key')
    saveConfig()
    reply = async () => ({ body: { output: [{ type: 'image_generation_call', result: png }] } })
    const response = input({ input: 'a cat', tools: [{ type: 'image_generation', model: 'expensive-other-model' }] }, 'v1/responses')
    delete response.body!.prompt
    expect(await (await generate(response)).json()).toMatchObject({ output: [{ type: 'image_generation_call', result: imageUrl }] })
    expect(JSON.parse(calls[1].body).tools[0].model).toBeUndefined()
    reply = async () => ({ body: { data: [{ b64_json: png }] } })
    const edit = input({}, 'v1/images/edits')
    edit.files = [{ field: 'image[]', name: 'input.png', type: 'image/png', data: png }]
    expect((await generate(edit)).status).toBe(200)
    expect(calls[2].headers['content-type']).toContain('multipart/form-data')
    expect(calls[2].body).toContain('filename="input.png"')
    expect(balance()).toBe(79)
  })
})
