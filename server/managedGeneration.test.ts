import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { Server, ServerResponse, IncomingHttpHeaders } from 'node:http'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from './app.ts'
import { hashToken } from './auth.ts'
import { openDatabase } from './database.ts'
import { encryptSecret } from './secrets.ts'
import { recoverGenerationRequests } from './managedGeneration.ts'
import type { GenerationRequestInput } from './types.ts'

const ORIGIN = 'http://localhost:3000'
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
  reply = async () => ({ body: { data: [{ b64_json: 'aW1hZ2U=' }] } })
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
  const app = createApp({ db, origin: ORIGIN, secretKey })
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
    channels: [{ id: 'channel', name: '内置渠道', provider, enabled, baseUrl: `${upstreamBase}/prefix/v1`, apiKey: encryptSecret('server-secret-key', secretKey), settings: { timeout: 600, apiMode: 'images', codexCli: false, transparentBackgroundMethod: 'api' } }],
    models: [{ id: 'model', channelId: 'channel', modelId: 'gpt-image-1', name: 'GPT Image', creditsPerImage: price, enabled: true }],
  }))
}

function post(path: string, body: unknown, headers = auth) {
  return fetch(`${base}/api/${path}`, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'X-Requested-With': 'playground', ...headers }, body: JSON.stringify(body) })
}

function input(body: Record<string, unknown> = {}, path = 'v1/images/generations'): GenerationRequestInput {
  return { requestId: randomUUID(), method: 'POST', path, body: { model: 'gpt-image-1', prompt: 'a cat', ...body } }
}

async function generate(body = input(), headers = auth) {
  let res = await post('generation/channels/channel/request', body, headers)
  while (res.status === 202) {
    await res.body?.cancel()
    await new Promise((resolve) => setTimeout(resolve, 10))
    res = await fetch(`${base}/api/generation/requests/${encodeURIComponent(body.requestId)}`, { headers })
  }
  return res
}

function balance() { return db.prepare("SELECT balance FROM credit_balances WHERE user_id = 'user'").get()!.balance }

describe('内置渠道生图与积分结算', () => {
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
    expect(await (await fetch(`${base}/api/account/generation`, { headers: auth })).json()).toEqual({ generationConcurrency: limits.personal })
    const finishes: Array<() => void> = []
    reply = async () => { await new Promise<void>((resolve) => finishes.push(resolve)); return { body: { data: [{ b64_json: 'image' }] } } }
    const requests = [input(), input(), input()]
    const results = await Promise.all(requests.map((request) => post('generation/channels/channel/request', request)))
    expect(results.map((res) => res.status).sort()).toEqual([202, 202, 429])
    expect(await results.find((res) => res.status === 429)!.json()).toEqual({ error: limits.error })
    expect(balance()).toBe(86)
    expect(db.prepare('SELECT COUNT(*) AS total FROM credit_entries').get()!.total).toBe(2)
    expect((await post('admin/users/user', { ...body, generationConcurrency: null })).status).toBe(200)
    expect(await (await fetch(`${base}/api/account/generation`, { headers: auth })).json()).toEqual({ generationConcurrency: 1 })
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
    reply = async () => { await new Promise<void>((resolve) => finishes.push(resolve)); return { body: { data: [{ b64_json: 'image' }] } } }
    const bodies = [input(), input()]
    const personal = await Promise.all(bodies.map((body, idx) => post(`generation/channels/${idx ? 'second' : 'channel'}/request`, body)))
    expect(personal.map((res) => res.status).sort()).toEqual([202, 429])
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
    reply = async () => ({ body: { data: [{ b64_json: 'image' }] } })
    expect((await generate()).status).toBe(200)
    expect(balance()).toBe(86)
  })

  it('全站并发跨用户计数，同时提交只接受名额内的请求，完成后立即释放', async () => {
    db.exec("INSERT INTO app_meta VALUES ('generation_concurrency', '1'), ('user_generation_concurrency', '2'); INSERT INTO credit_balances VALUES ('other', 100)")
    let finish!: () => void
    reply = async () => { await new Promise<void>((resolve) => { finish = resolve }); return { body: { data: [{ b64_json: 'image' }] } } }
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
    reply = async () => ({ body: { data: [{ b64_json: 'image' }] } })
    expect((await generate(bodies[rejected], headers[rejected])).status).toBe(200)
    expect(db.prepare('SELECT COUNT(*) AS total FROM credit_entries').get()!.total).toBe(2)
    expect(calls).toHaveLength(2)
  })

  it('免费模型同样占用全站并发，拒绝请求没有任务和积分流水', async () => {
    saveConfig('openai', 0)
    db.exec("INSERT INTO app_meta VALUES ('generation_concurrency', '1'), ('user_generation_concurrency', '2')")
    let finish!: () => void
    reply = async () => { await new Promise<void>((resolve) => { finish = resolve }); return { body: { data: [{ b64_json: 'image' }] } } }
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

  it.each(['charge', 'refund'])('结果待核对占用并发，恢复不退款或重发，管理员 %s 只结算一次并释放名额', async (action) => {
    db.exec("INSERT INTO app_meta VALUES ('generation_concurrency', '1'), ('user_generation_concurrency', '1')")
    reply = async () => ({ status: 504, body: {} })
    const body = input()
    expect(await (await generate(body)).json()).toEqual({ error: 'generation_unconfirmed' })
    recoverGenerationRequests(db, true)
    recoverGenerationRequests(db, true)
    expect(await (await post('generation/channels/channel/request', input())).json()).toEqual({ error: 'generation_user_concurrency_limit' })
    expect(await (await post('generation/channels/channel/request', input(), other)).json()).toEqual({ error: 'generation_concurrency_limit' })
    expect(balance()).toBe(93)
    expect(calls).toHaveLength(1)
    db.prepare("UPDATE users SET role = 'admin' WHERE id = 'user'").run()
    for (let idx = 0; idx < 2; idx++) expect((await post(`admin/generation/requests/${body.requestId}/resolve`, { action })).status).toBe(200)
    expect(balance()).toBe(action === 'refund' ? 100 : 93)
    expect(db.prepare('SELECT COUNT(*) AS total FROM credit_entries').get()!.total).toBe(action === 'refund' ? 2 : 1)
    reply = async () => ({ body: { data: [{ b64_json: 'image' }] } })
    expect((await generate()).status).toBe(200)
    expect(balance()).toBe(action === 'refund' ? 93 : 86)
    expect(calls).toHaveLength(2)
  })

  it('异步任务重启后保留并发名额，继续轮询且不重新提交或扣费', async () => {
    saveConfig('sb2api-async')
    db.exec("INSERT INTO app_meta VALUES ('generation_concurrency', '1'), ('user_generation_concurrency', '1')")
    reply = async () => ({ body: { task_id: 'restart-job' } })
    const body = input({}, 'v1/images/generations/async')
    await generate(body)
    await stopWorker()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    let finish!: () => void
    reply = async () => { await new Promise<void>((resolve) => { finish = resolve }); return { body: { status: 'completed', result: { data: [{ b64_json: 'image' }] } } } }
    const app = createApp({ db, origin: ORIGIN, secretKey })
    stopWorker = app.locals.stopGenerationWorker
    server = createServer(app)
    base = await listen(server)
    expect(await (await post('generation/channels/channel/request', input({}, 'v1/images/generations/async'), other)).json()).toEqual({ error: 'generation_concurrency_limit' })
    expect(await (await post('generation/channels/channel/request', body)).json()).toEqual({ task_id: 'restart-job' })
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'), { timeout: 2500 })
    expect(balance()).toBe(93)
    finish()
    await vi.waitFor(() => expect(db.prepare('SELECT state FROM generation_requests').get()!.state).toBe('completed'))
    expect(await (await generate(body)).json()).toEqual({ task_id: 'restart-job' })
    expect(calls.filter((call) => !call.path.includes('/tasks/'))).toHaveLength(1)
    expect(db.prepare('SELECT COUNT(*) AS total FROM credit_entries').get()!.total).toBe(1)
    expect(balance()).toBe(93)
    expect(db.prepare('PRAGMA user_version').get()!.user_version).toBe(1)
  })

  it('流式预览断开后可重连读取已收到的事件，最终结果先保存并结算再结束订阅', async () => {
    let finish!: () => void
    streamReply = (res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write('data: {"type":"image_generation.partial_image","b64_json":"preview"}\n\n')
      finish = () => res.end('data: {"type":"image_generation.completed","b64_json":"final"}\n\ndata: [DONE]\n\n')
    }
    const body = input()
    expect((await post('generation/channels/channel/request', body)).status).toBe(202)
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
    const controller = new AbortController()
    const first = await fetch(`${base}/api/generation/requests/${body.requestId}`, { headers: auth, signal: controller.signal })
    expect(first.headers.get('content-type')).toContain('text/event-stream')
    const reader = first.body!.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('preview')
    controller.abort()
    const second = await fetch(`${base}/api/generation/requests/${body.requestId}`, { headers: auth })
    finish()
    expect(await second.text()).toContain('final')
    expect(db.prepare('SELECT state, charged FROM generation_requests').get()).toMatchObject({ state: 'completed', charged: 7 })
    expect(balance()).toBe(93)
    expect(calls).toHaveLength(1)
  })

  it('服务商返回无法确认的空结果时不退款，管理员确认扣费后保留原账单', async () => {
    reply = async () => ({ body: { data: [] } })
    const body = input()
    expect(await (await generate(body)).json()).toEqual({ error: 'generation_unconfirmed' })
    db.prepare("UPDATE users SET role = 'admin' WHERE id = 'user'").run()
    expect((await post(`admin/generation/requests/${body.requestId}/resolve`, { action: 'charge' })).status).toBe(200)
    expect((await post(`admin/generation/requests/${body.requestId}/resolve`, { action: 'refund' })).status).toBe(200)
    expect(balance()).toBe(93)
    expect(db.prepare('SELECT state, charged FROM generation_requests').get()).toMatchObject({ state: 'resolved', charged: 7 })
    expect(db.prepare('SELECT COUNT(*) AS total FROM credit_entries').get()!.total).toBe(1)
  })
  it('浏览器断线后服务端继续生图，刷新和重复提交只返回原结果且只扣一次积分', async () => {
    let finish!: () => void
    reply = async () => { await new Promise<void>((resolve) => { finish = resolve }); return { body: { data: [{ b64_json: 'late-image' }] } } }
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
    for (const res of results) expect(await res.json()).toEqual({ data: [{ b64_json: 'late-image' }] })
    expect(calls).toHaveLength(1)
    expect(balance()).toBe(93)
    expect(db.prepare('SELECT COUNT(*) AS total FROM credit_entries').get()!.total).toBe(1)
    expect((await fetch(`${base}/api/generation/requests/${body.requestId}`, { headers: other })).status).toBe(404)
  })

  it('异步渠道在没有浏览器轮询时持续查询，按提交时的价格结算，重读不会再调用上游', async () => {
    saveConfig('sb2api-async')
    let ready = false
    reply = async () => ({ body: calls.at(-1)!.path.includes('/tasks/') ? ready ? { status: 'completed', result: { data: [{ b64_json: 'image' }] } } : { status: 'running' } : { task_id: 'job-1', message: 'server-secret-key' } })
    const body = input({ n: 2 }, 'v1/images/generations/async')
    expect(await (await generate(body)).json()).toEqual({ task_id: 'job-1' })
    expect(balance()).toBe(86)
    saveConfig('sb2api-async', 99, false)
    ready = true
    await vi.waitFor(() => expect(db.prepare('SELECT state FROM generation_requests').get()!.state).toBe('completed'), { timeout: 2500 })
    expect(balance()).toBe(93)
    const count = calls.length
    expect(await (await generate(body)).json()).toEqual({ task_id: 'job-1' })
    const result = await fetch(`${base}/api/generation/requests/${body.requestId}?phase=result`, { headers: auth })
    expect(await result.json()).toMatchObject({ status: 'completed' })
    expect(calls).toHaveLength(count)
  })

  it('结果不明与启动恢复保留预扣积分，管理员核对退款只执行一次', async () => {
    reply = async () => ({ status: 504, body: {} })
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
    expect(db.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE action = 'generation.resolve.refund'").get()!.total).toBe(1)
  })

  it('启动时未知同步任务不再重发或退款，已保存的异步回执可继续轮询', async () => {
    saveConfig('sb2api-async')
    reply = async () => ({ body: { task_id: 'restart-job' } })
    const body = input({}, 'v1/images/generations/async')
    await generate(body)
    await stopWorker()
    reply = async () => ({ body: { status: 'completed', result: { data: [{ b64_json: 'image' }] } } })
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
    reply = async () => ({ body: { status: 'completed', result: { data: [{ b64_json: 'image' }] } } })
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
    expect(await (await generate(body)).json()).toMatchObject({ data: [{ b64_json: 'aW1hZ2U=' }] })
    expect(balance()).toBe(93)
    expect(db.prepare("SELECT reason FROM credit_entries WHERE kind = 'generation'").get()!.reason).toBe('GPT Image')
    expect(calls[0].headers.authorization).toBe('Bearer server-secret-key')
    expect(calls[0].headers.cookie).toBeUndefined()
    expect(calls[0].path).toBe('/prefix/v1/images/generations')
    expect(await (await generate(body)).json()).toMatchObject({ data: [{ b64_json: 'aW1hZ2U=' }] })
    expect(calls).toHaveLength(1)
    expect(balance()).toBe(93)
    expect((await generate({ ...body, body: { ...body.body, n: 2 } })).status).toBe(409)
    expect((await generate(body, other)).status).toBe(409)
    expect(db.prepare('PRAGMA user_version').get()!.user_version).toBe(1)
    db.prepare('UPDATE generation_requests SET created_at = 0').run()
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

  it('明确拒绝与错误 SSE 退回积分，响应不会泄漏渠道密钥', async () => {
    for (const result of [{ status: 400, body: { error: { message: 'server-secret-key' } } }, { type: 'text/event-stream', body: 'data: {"type":"error","error":{"message":"server-secret-key"}}\n\n' }]) {
      reply = async () => result
      const res = await generate()
      const text = await res.text()
      expect(text).not.toContain('server-secret-key')
      expect(balance()).toBe(100)
    }
  })

  it('流式预览不计费，最终结果按图片去重结算', async () => {
    reply = async () => ({ type: 'text/event-stream', body: 'data: {"type":"image_generation.partial_image","b64_json":"preview"}\n\ndata: {"type":"image_generation.completed","b64_json":"final"}\n\ndata: {"type":"image_generation.completed","b64_json":"final"}\n\ndata: [DONE]\n\n' })
    const res = await generate()
    expect(res.headers.get('content-type')).toContain('text/event-stream')
    expect(await res.text()).toContain('preview')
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
    reply = async () => ({ body: { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'aW1hZ2U=' } }] } }] } })
    const gemini: GenerationRequestInput = { requestId: randomUUID(), method: 'POST', path: 'v1beta/models/gpt-image-1:generateContent', body: { contents: [{ role: 'user', parts: [{ text: 'a cat' }] }], generationConfig: { responseModalities: ['IMAGE'], candidateCount: 10 } } }
    expect((await generate(gemini)).status).toBe(200)
    expect(JSON.parse(calls[0].body).generationConfig.candidateCount).toBe(1)
    expect(calls[0].headers['x-goog-api-key']).toBe('server-secret-key')
    saveConfig()
    reply = async () => ({ body: { output: [{ type: 'image_generation_call', result: 'aW1hZ2U=' }] } })
    const response = input({ input: 'a cat', tools: [{ type: 'image_generation', model: 'expensive-other-model' }] }, 'v1/responses')
    delete response.body!.prompt
    expect((await generate(response)).status).toBe(200)
    expect(JSON.parse(calls[1].body).tools[0].model).toBeUndefined()
    reply = async () => ({ body: { data: [{ b64_json: 'aW1hZ2U=' }] } })
    const edit = input({}, 'v1/images/edits')
    edit.files = [{ field: 'image[]', name: 'input.png', type: 'image/png', data: 'aW1hZ2U=' }]
    expect((await generate(edit)).status).toBe(200)
    expect(calls[2].headers['content-type']).toContain('multipart/form-data')
    expect(calls[2].body).toContain('filename="input.png"')
    expect(balance()).toBe(79)
  })
})
