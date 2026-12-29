import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import type { Server } from 'node:http'
import { mkdtempSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as auth from './auth'
import { createApp } from './app'
import { hashPassword, hashToken } from './auth'
import { openDatabase } from './database'
import { decryptSecret } from './secrets'
import { readAnnouncements } from './announcements'

let passwordHash: string
let db: DatabaseSync
let server: Server
let base: string
let secretKey: Buffer
const ORIGIN = 'http://localhost:3000'

beforeAll(async () => {
  passwordHash = await hashPassword('a-secure-test-password')
})

beforeEach(async () => {
  db = openDatabase(':memory:')
  db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)').run('admin-1', 'admin@example.com', 'Admin', passwordHash, 'admin', 'active', Date.now())
  db.prepare("INSERT INTO app_meta VALUES ('admin_initialized', 'true')").run()
  secretKey = randomBytes(32)
  server = createServer(createApp({ db, origin: ORIGIN, secretKey }))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('测试服务器未启动')
  base = `http://127.0.0.1:${addr.port}`
})

afterEach(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()))
  db.close()
})

async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return fetch(`${base}/api/${path}`, {
    method: 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'X-Requested-With': 'playground', ...headers },
    body: JSON.stringify(body),
  })
}

async function login() {
  const res = await post('auth/login', { email: 'admin@example.com', password: 'a-secure-test-password' })
  expect(res.status).toBe(200)
  const cookie = res.headers.get('set-cookie')!
  const data = await res.json() as { csrfToken: string; user: { id: string } }
  return { cookie: cookie.split(';')[0], csrfToken: data.csrfToken, res, data }
}

describe('公告管理', () => {
  const item = { title: '网站维护', content: '今晚进行维护。', note: '请提前保存任务', enabled: true, locales: { en: { title: 'Maintenance', content: 'Scheduled maintenance tonight.' } } }

  it('内置公告保留原卡片媒体和双语内容，默认数据仅初始化一次', async () => {
    const res = await fetch(`${base}/api/announcements`)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const items = await res.json()
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ id: '2026-11-seedream', enabled: true, media: { type: 'html', src: 'announcements/models-intro-3.html' }, locales: { en: { title: 'Gemini, Grok, and Seedream image models' } } })
    expect(db.prepare('PRAGMA user_version').get()!.user_version).toBe(1)
    db.prepare("UPDATE app_meta SET value = '[]' WHERE key = 'announcements'").run()
    expect(await (await fetch(`${base}/api/announcements`)).json()).toEqual([])
  })

  it('保留已有网站公告，使用同一套公告卡片数据', async () => {
    db.prepare('UPDATE site_settings SET announcement = ?').run('已有的公告内容')
    const items = await (await fetch(`${base}/api/announcements`)).json()
    expect(items[0]).toMatchObject({ id: 'site-announcement', title: '网站公告', content: '已有的公告内容', enabled: true })
    expect(readAnnouncements(db)).toHaveLength(2)
  })

  it('新增、编辑、删除需要管理员权限和正确 CSRF', async () => {
    expect((await fetch(`${base}/api/admin/announcements`)).status).toBe(401)
    for (const path of ['admin/announcements', 'admin/announcements/2026-11-seedream', 'admin/announcements/2026-11-seedream/delete']) expect((await post(path, item)).status).toBe(401)
    const result = await login()
    expect((await post('admin/announcements', item, { Cookie: result.cookie })).status).toBe(403)
    db.prepare("UPDATE users SET role = 'user'").run()
    const headers = { Cookie: result.cookie, 'X-CSRF-Token': result.csrfToken }
    expect((await fetch(`${base}/api/admin/announcements`, { headers })).status).toBe(403)
    expect((await post('admin/announcements', item, headers)).status).toBe(403)
    expect(readAnnouncements(db)).toHaveLength(1)
  })

  it('多条公告按新到旧排列，停用不公开，编辑保留 id，删除不会恢复内置公告', async () => {
    const result = await login()
    const headers = { Cookie: result.cookie, 'X-CSRF-Token': result.csrfToken }
    const created = await post('admin/announcements', item, headers)
    expect(created.status).toBe(201)
    const first = await created.json()
    const second = await (await post('admin/announcements', { ...item, title: '第二条公告' }, headers)).json()
    expect((await (await fetch(`${base}/api/announcements`)).json()).map((value: { id: string }) => value.id)).toEqual([second.id, first.id, '2026-11-seedream'])
    const disabled = await post(`admin/announcements/${first.id}`, { enabled: false }, headers)
    expect(disabled.status).toBe(200)
    expect(await disabled.json()).toMatchObject({ ...first, enabled: false })
    expect(await (await fetch(`${base}/api/announcements`)).json()).toHaveLength(2)
    const edited = await post(`admin/announcements/${second.id}`, { title: '已修改', action: { label: '帮助', url: 'https://example.com/help' } }, headers)
    expect(await edited.json()).toMatchObject({ id: second.id, title: '已修改', content: item.content })
    expect(await (await fetch(`${base}/api/admin/announcements`, { headers })).json()).toHaveLength(3)
    expect((await post('admin/announcements/2026-11-seedream/delete', {}, headers)).status).toBe(200)
    expect((await post('admin/announcements/2026-11-seedream/delete', {}, headers)).status).toBe(404)
    expect(await (await fetch(`${base}/api/announcements`)).json()).toHaveLength(1)
    expect(readAnnouncements(db)).toHaveLength(2)
    const actions = db.prepare("SELECT action, target FROM audit_logs WHERE action LIKE 'announcement.%' ORDER BY id").all()
    expect(actions.map((value) => value.action)).toEqual(['announcement.create', 'announcement.create', 'announcement.update', 'announcement.update', 'announcement.delete'])
    expect(actions[0].target).toBe(item.title)
  })

  it('编辑内置公告保留媒体，支持清除按钮及媒体', async () => {
    const result = await login()
    const headers = { Cookie: result.cookie, 'X-CSRF-Token': result.csrfToken }
    const updated = await post('admin/announcements/2026-11-seedream', { title: '自定义公告' }, headers)
    expect(await updated.json()).toMatchObject({ id: '2026-11-seedream', media: { src: 'announcements/models-intro-3.html' } })
    const cleared = await post('admin/announcements/2026-11-seedream', { media: null, action: null, locales: {} }, headers)
    const data = await cleared.json()
    expect(data.media).toBeUndefined()
    expect(data.action).toBeUndefined()
    expect(data.locales).toEqual({})
  })

  it('保存完整的条件表达式和任意语言覆盖，编辑其他字段不会丢失它们', async () => {
    const result = await login()
    const headers = { Cookie: result.cookie, 'X-CSRF-Token': result.csrfToken }
    const when = { all: [{ platform: 'web' }, { any: [{ language: ['zh-CN', 'en'] }, { standalone: true }] }, { not: { imageCount: { lt: 10 } } }, { version: { gte: '0.8.0' } }, { now: { lt: '2099-01-01T00:00:00Z' } }] }
    const locales = {
      en: { title: 'English title', content: 'English content', note: '', actionLabel: 'Read more', mediaSrc: 'announcements/intro.en.html' },
      'zh-CN': { title: '简体中文标题', mediaSrc: 'announcements/intro.zh.html' },
      'en-US': { content: 'US English' },
      fr: { title: 'Titre', content: 'Contenu' },
    }
    const created = await post('admin/announcements', { ...item, when, locales }, headers)
    expect(created.status).toBe(201)
    const first = await created.json()
    expect(first).toMatchObject({ when, locales })
    const updated = await post(`admin/announcements/${first.id}`, { title: '修改标题' }, headers)
    expect(await updated.json()).toMatchObject({ id: first.id, when, locales })
    expect((await (await fetch(`${base}/api/announcements`)).json())[0]).toMatchObject({ when, locales })
    const cleared = await post(`admin/announcements/${first.id}`, { when: null, locales: { en: locales.en } }, headers)
    const data = await cleared.json()
    expect(data.when).toBeUndefined()
    expect(data.locales).toEqual({ en: locales.en })
    expect(db.prepare('PRAGMA user_version').get()!.user_version).toBe(1)
  })

  it('多语言正文可以超过普通接口的请求大小限制', async () => {
    const result = await login()
    const locales = { en: { content: '文'.repeat(5000) }, 'zh-CN': { content: '字'.repeat(5000) }, fr: { content: '法'.repeat(5000) } }
    const res = await post('admin/announcements', { ...item, content: '正'.repeat(5000), locales }, { Cookie: result.cookie, 'X-CSRF-Token': result.csrfToken })
    expect(res.status).toBe(201)
    expect((await res.json()).locales).toEqual(locales)
  })

  it.each([
    { when: 'web' }, { when: { unsupported: true } }, { when: { any: [{ platform: 'web' }, { version: { gte: 'latest' } }] } },
    { when: { imageCount: { gt: '10' } } }, { when: { now: { lt: '2026-12-28' } } },
    { locales: { 'en_US': { title: 'Invalid' } } }, { locales: { en: { title: 'First' }, EN: { title: 'Duplicate' } } },
    { locales: { en: { mediaSrc: 'https://other.example/intro.html' } } }, { locales: { en: { mediaSrc: '//other.example/intro.html' } } },
  ])('拒绝非法条件和语言配置，并保留公告原数据：%j', async (patch) => {
    const result = await login()
    const headers = { Cookie: result.cookie, 'X-CSRF-Token': result.csrfToken }
    const before = readAnnouncements(db)
    expect((await post('admin/announcements/2026-11-seedream', patch, headers)).status).toBe(400)
    expect(readAnnouncements(db)).toEqual(before)
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action LIKE 'announcement.%'").get()!.n).toBe(0)
  })

  it.each([
    { title: '' }, { content: '' }, { content: 'x'.repeat(5001) }, { enabled: 'true' }, { id: 'injected-id' },
    { action: { label: '执行', url: 'javascript:alert(1)' } },
    { media: { type: 'html', src: 'https://other.example/iframe', aspectRatio: '16/9' } },
    { media: { type: 'html', src: '//other.example/iframe', aspectRatio: '16/9' } },
    { media: { type: 'image', src: 'announcements/test.png', aspectRatio: '0/1' } },
    { locales: { en: { content: 123 } } },
  ])('拒绝非法公告内容且不修改已有数据：%j', async (patch) => {
    const result = await login()
    expect((await post('admin/announcements', { ...item, ...patch }, { Cookie: result.cookie, 'X-CSRF-Token': result.csrfToken })).status).toBe(400)
    expect(readAnnouncements(db)).toHaveLength(1)
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action LIKE 'announcement.%'").get()!.n).toBe(0)
  })
})

describe('管理后台身份与权限', () => {
  it('未登录只返回空会话，管理接口拒绝访问', async () => {
    const session = await fetch(`${base}/api/auth/session`)
    expect(await session.json()).toEqual({ user: null, csrfToken: null, bootstrapRequired: false })
    expect(session.headers.get('cache-control')).toBe('no-store')
    for (const path of ['overview', 'users', 'logs']) {
      expect((await fetch(`${base}/api/admin/${path}`)).status).toBe(401)
    }
  })

  it('登录使用安全 Cookie，数据库只保存会话摘要，不返回密码', async () => {
    const result = await login()
    const cookie = result.res.headers.get('set-cookie')!
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('SameSite=Strict')
    expect(cookie).toContain('Path=/')
    expect(result.data.user).not.toHaveProperty('passwordHash')
    const token = result.cookie.split('=')[1]
    const saved = db.prepare('SELECT token_hash FROM sessions').get()!
    expect(saved.token_hash).toBe(hashToken(token))
    expect(saved.token_hash).not.toBe(token)
    const session = await fetch(`${base}/api/auth/session`, { headers: { Cookie: result.cookie } })
    expect(await session.json()).toEqual(result.data)
  })

  it('不区分邮箱大小写，错误账号和停用账号返回同一种登录错误', async () => {
    const upper = await post('auth/login', { email: ' ADMIN@EXAMPLE.COM ', password: 'a-secure-test-password' })
    expect(upper.status).toBe(200)
    db.prepare("UPDATE users SET status = 'disabled'").run()
    for (const email of ['missing@example.com', 'admin@example.com']) {
      const res = await post('auth/login', { email, password: 'a-secure-test-password' })
      expect(res.status).toBe(401)
      expect(await res.json()).toEqual({ error: 'invalid_credentials' })
    }
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'auth.login_failed'").get()!.n).toBe(2)
  })

  it('错误密码无法建立会话', async () => {
    const res = await post('auth/login', { email: 'admin@example.com', password: 'wrong-password' })
    expect(res.status).toBe(401)
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()!.n).toBe(0)
  })

  it('拒绝跨站请求和没有自定义请求头的请求', async () => {
    const body = { email: 'admin@example.com', password: 'a-secure-test-password' }
    const crossSite = await post('auth/login', body, { Origin: 'https://other.example.com' })
    expect(crossSite.status).toBe(403)
    const noHeader = await post('auth/login', body, { 'X-Requested-With': '' })
    expect(noHeader.status).toBe(403)
    const noOrigin = await post('auth/login', body, { Origin: '' })
    expect(noOrigin.status).toBe(403)
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()!.n).toBe(0)
  })

  it('校验外部输入和 JSON 大小', async () => {
    for (const body of [null, [], { email: 'invalid', password: 'test' }, { email: 'admin@example.com', password: {} }]) {
      expect((await post('auth/login', body)).status).toBe(400)
    }
    expect((await post('auth/login', { email: 'admin@example.com', password: 'x'.repeat(33000) })).status).toBe(413)
  })

  it('达到账号尝试上限后限流，不继续校验密码', async () => {
    db.prepare('INSERT INTO auth_limits VALUES (?, ?, ?)').run(hashToken('email:admin@example.com'), 10, Date.now() + 60000)
    const res = await post('auth/login', { email: 'admin@example.com', password: 'a-secure-test-password' })
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe('900')
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()!.n).toBe(0)
  })

  it('登录失败会记录限流次数，过期窗口可以重新登录', async () => {
    await post('auth/login', { email: 'admin@example.com', password: 'wrong' })
    expect(db.prepare('SELECT attempts FROM auth_limits WHERE key = ?').get(hashToken('email:admin@example.com'))!.attempts).toBe(1)
    db.prepare('UPDATE auth_limits SET expires_at = 0').run()
    expect((await login()).res.status).toBe(200)
  })

  it('未信任代理时伪造转发地址无法绕过 IP 限流', async () => {
    db.prepare('INSERT INTO auth_limits VALUES (?, ?, ?)').run(hashToken('ip:127.0.0.1'), 20, Date.now() + 60000)
    const res = await post('auth/login', { email: 'admin@example.com', password: 'a-secure-test-password' }, { 'X-Forwarded-For': '198.51.100.4' })
    expect(res.status).toBe(429)
  })

  it('仅接受来自配置代理的访客地址', async () => {
    const proxied = createServer(createApp({ db, origin: ORIGIN, trustedProxies: ['127.0.0.1'] }))
    await new Promise<void>((resolve) => proxied.listen(0, '127.0.0.1', resolve))
    try {
      const addr = proxied.address()
      if (!addr || typeof addr === 'string') throw new Error('测试服务器未启动')
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/auth/login`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'X-Requested-With': 'playground', 'X-Forwarded-For': '198.51.100.4' },
        body: JSON.stringify({ email: 'admin@example.com', password: 'a-secure-test-password' }),
      })
      expect(res.status).toBe(200)
      expect(db.prepare("SELECT ip FROM audit_logs WHERE action = 'auth.login'").get()!.ip).toBe('198.51.100.4')
    } finally {
      proxied.closeAllConnections()
      await new Promise<void>((resolve) => proxied.close(() => resolve()))
    }
  })

  it('普通用户无法访问管理接口', async () => {
    db.prepare("UPDATE users SET role = 'user'").run()
    const result = await login()
    for (const path of ['overview', 'users', 'logs']) {
      expect((await fetch(`${base}/api/admin/${path}`, { headers: { Cookie: result.cookie } })).status).toBe(403)
    }
  })

  it('概览按北京时间整点和零点划分请求，跨月补齐空时段', async () => {
    const result = await login()
    const now = Date.parse('2027-01-01T00:10:00+08:00')
    const insert = db.prepare(`INSERT INTO generation_requests
      (id, user_id, channel_id, channel, model, fingerprint, requested, price, charged, state, created_at, expires_at)
      VALUES (?, 'admin-1', 'test', '{}', '{}', 'test', 3, 1, 3, ?, ?, ?)`)
    for (const [idx, [state, time]] of [
      ['completed', '2026-12-02T23:59:59'], ['failed', '2026-12-03T00:00:00'],
      ['completed', '2026-12-31T23:59:59'], ['completed', '2027-01-01T00:00:00'],
      ['failed', '2027-01-01T00:01:00'], ['unconfirmed', '2027-01-01T00:02:00'],
    ].entries()) insert.run(String(idx), state, Date.parse(time + '+08:00'), now)
    db.exec(`INSERT INTO generation_results VALUES ('2', 2, 12000), ('3', 1, 5000)`)
    const firstHour = Date.parse('2026-12-31T01:00:00+08:00')
    insert.run('hourly-start', 'failed', firstHour, now)
    insert.run('hourly-excluded', 'failed', firstHour - 1, now)
    insert.run('week-old', 'completed', Date.parse('2026-12-25T23:59:59+08:00'), now)
    for (const day of ['2026-12-02', '2026-12-25', '2026-12-26', '2027-01-01']) {
      db.prepare(`INSERT INTO credit_entries (user_id, amount, balance_after, kind, reason, request_id, checkin_date, created_at)
        VALUES ('admin-1', 1, 1, 'checkin', '', ?, ?, ?)`).run(day, day, Date.parse(day + 'T00:00:00+08:00'))
    }
    db.prepare("INSERT INTO credit_balances VALUES ('admin-1', 20)").run()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    try {
      db.prepare('UPDATE sessions SET expires_at = ?').run(now + 60_000)
      const get = (range: string) => fetch(`${base}/api/admin/overview?range=${range}`, { headers: { Cookie: result.cookie } })
      expect((await get('365d')).status).toBe(400)
      const hourly = await (await get('24h')).json()
      const admin = { name: 'Admin', email: 'admin@example.com' }
      expect(hourly).toMatchObject({ registeredUsers: 1, totalImages: 9, successRate: 0.5, averageDurationMs: 8500 })
      expect(hourly.trend).toHaveLength(24)
      expect(hourly.trend[0]).toEqual({ start: firstHour, completed: 0, failed: 1 })
      expect(hourly.trend.slice(-2)).toEqual([
        { start: Date.parse('2026-12-31T23:00:00+08:00'), completed: 1, failed: 0 },
        { start: Date.parse('2027-01-01T00:00:00+08:00'), completed: 1, failed: 1 },
      ])
      expect(hourly.checkins).toEqual([{ ...admin, value: 1 }])
      expect(hourly.generations).toEqual([{ ...admin, value: 2 }])
      const week = await (await get('7d')).json()
      expect(week.trend).toHaveLength(7)
      expect(week.checkins).toEqual([{ ...admin, value: 2 }])
      expect(week.generations).toEqual([{ ...admin, value: 2 }])
      const month = await (await get('30d')).json()
      expect(month).toMatchObject({ registeredUsers: 1, totalImages: 9, successRate: 0.5, averageDurationMs: 8500 })
      expect(month.checkins).toEqual([{ ...admin, value: 3 }])
      expect(month.generations).toEqual([{ ...admin, value: 3 }])
      expect(month.balances).toEqual([{ ...admin, value: 20 }])
      expect(month.trend).toHaveLength(30)
      expect(month.trend[0]).toEqual({ start: Date.parse('2026-12-03T00:00:00+08:00'), completed: 0, failed: 1 })
      expect(month.trend.slice(-3)).toEqual([
        { start: Date.parse('2026-12-30T00:00:00+08:00'), completed: 0, failed: 0 },
        { start: Date.parse('2026-12-31T00:00:00+08:00'), completed: 1, failed: 2 },
        { start: Date.parse('2027-01-01T00:00:00+08:00'), completed: 1, failed: 1 },
      ])
    } finally {
      clock.mockRestore()
    }
  })

  it('概览的签到、生图和积分排行各保留前十名', async () => {
    const result = await login()
    const now = Date.now() - 1000
    for (let i = 1; i <= 12; i++) {
      const id = `user-${i}`
      db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, id + '@example.com', id, passwordHash, 'user', 'active', now)
      db.prepare('INSERT INTO credit_balances VALUES (?, ?)').run(id, i)
      db.prepare(`INSERT INTO credit_entries (user_id, amount, balance_after, kind, reason, request_id, checkin_date, created_at)
        VALUES (?, 1, 1, 'checkin', '', ?, date(? / 1000, 'unixepoch', '+8 hours'), ?)`).run(id, id, now, now)
      db.prepare(`INSERT INTO generation_requests
        (id, user_id, channel_id, channel, model, fingerprint, requested, price, charged, state, created_at, expires_at)
        VALUES (?, ?, 'test', '{}', '{}', 'test', 1, 1, 1, 'completed', ?, ?)`).run(id, id, now, now)
    }
    const res = await fetch(`${base}/api/admin/overview`, { headers: { Cookie: result.cookie } })
    const stats = await res.json()
    expect(stats.checkins).toHaveLength(10)
    expect(stats.generations).toHaveLength(10)
    expect(stats.balances.map((row: { value: number }) => row.value)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3])
  })

  it('会话过期、用户停用和角色变化立即影响权限', async () => {
    const result = await login()
    const get = () => fetch(`${base}/api/admin/overview`, { headers: { Cookie: result.cookie } })
    expect((await get()).status).toBe(200)
    db.prepare("UPDATE users SET role = 'user'").run()
    expect((await get()).status).toBe(403)
    db.prepare("UPDATE users SET role = 'admin', status = 'disabled'").run()
    expect((await get()).status).toBe(401)
    db.prepare("UPDATE users SET status = 'active'").run()
    db.prepare('UPDATE sessions SET expires_at = 0').run()
    expect((await get()).status).toBe(401)
  })

  it('退出需要 CSRF 令牌，退出后服务端会话失效并记录日志', async () => {
    const result = await login()
    const rejected = await post('auth/logout', {}, { Cookie: result.cookie, 'X-CSRF-Token': 'wrong' })
    expect(rejected.status).toBe(403)
    const res = await post('auth/logout', {}, { Cookie: result.cookie, 'X-CSRF-Token': result.csrfToken })
    expect(res.status).toBe(200)
    expect(res.headers.get('set-cookie')).toContain('Expires=Thu, 01 Jan 1970')
    expect((await fetch(`${base}/api/admin/users`, { headers: { Cookie: result.cookie } })).status).toBe(401)
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'auth.logout'").get()!.n).toBe(1)
  })

  it('重新登录更换会话并撤销当前浏览器的旧会话', async () => {
    const first = await login()
    const res = await post('auth/login', { email: 'admin@example.com', password: 'a-secure-test-password' }, { Cookie: first.cookie })
    expect(res.status).toBe(200)
    expect(res.headers.get('set-cookie')).not.toContain(first.cookie)
    expect((await fetch(`${base}/api/admin/users`, { headers: { Cookie: first.cookie } })).status).toBe(401)
    expect(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()!.n).toBe(1)
  })

  it('管理员读取概览、分页用户和日志，不泄漏密码与令牌', async () => {
    const result = await login()
    for (let idx = 0; idx < 22; idx++) {
      db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)').run(`user-${idx}`, `user${idx}@example.com`, 'User', passwordHash, 'user', 'active', Date.now())
    }
    const headers = { Cookie: result.cookie }
    const overview = await fetch(`${base}/api/admin/overview`, { headers })
    const stats = await overview.json()
    expect(stats).toMatchObject({ registeredUsers: 23, totalImages: 0, successRate: null, averageDurationMs: null })
    expect(stats.trend).toHaveLength(24)
    expect(stats.trend.every((day: { completed: number; failed: number }) => !day.completed && !day.failed)).toBe(true)
    const users = await fetch(`${base}/api/admin/users?page=2`, { headers })
    const data = await users.json() as { items: unknown[]; total: number; page: number }
    expect(data.items).toHaveLength(3)
    expect(data.total).toBe(23)
    expect(data.page).toBe(2)
    expect(JSON.stringify(data)).not.toContain(passwordHash)
    const logs = await fetch(`${base}/api/admin/logs`, { headers })
    expect((await logs.json()).items[0]).toMatchObject({ actorEmail: 'admin@example.com', action: 'auth.login' })
    expect((await fetch(`${base}/api/admin/users?page=-1`, { headers })).status).toBe(400)
    expect((await fetch(`${base}/api/admin/users?page=1.2`, { headers })).status).toBe(400)
    expect((await fetch(`${base}/api/missing`, { headers })).status).toBe(404)
  })

  it('HTTPS 配置下会话 Cookie 使用 Secure', async () => {
    const app = createApp({ db, origin: 'https://image.example.com' })
    const secure = createServer(app)
    await new Promise<void>((resolve) => secure.listen(0, '127.0.0.1', resolve))
    try {
      const addr = secure.address()
      if (!addr || typeof addr === 'string') throw new Error('测试服务器未启动')
      const res = await fetch(`http://127.0.0.1:${addr.port}/api/auth/login`, {
        method: 'POST',
        headers: { Origin: 'https://image.example.com', 'Content-Type': 'application/json', 'X-Requested-With': 'playground' },
        body: JSON.stringify({ email: 'admin@example.com', password: 'a-secure-test-password' }),
      })
      expect(res.headers.get('set-cookie')).toContain('Secure')
    } finally {
      secure.closeAllConnections()
      await new Promise<void>((resolve) => secure.close(() => resolve()))
    }
  })

  it('SQLite 重启后保留用户、会话和网站设置，版本固定为 1', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gip-admin-db-'))
    const path = join(dir, 'test.sqlite')
    try {
      const first = openDatabase(path)
      first.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)').run('persisted', 'persist@example.com', 'User', passwordHash, 'admin', 'active', Date.now())
      first.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run(hashToken('saved-token'), 'persisted', 'csrf', Date.now() + 60000)
      first.prepare("UPDATE site_settings SET name = 'Persisted Site', allow_registration = 0").run()
      first.close()
      const second = openDatabase(path)
      expect(second.prepare('PRAGMA user_version').get()!.user_version).toBe(1)
      expect(second.prepare('SELECT email FROM users').get()!.email).toBe('persist@example.com')
      expect(second.prepare('SELECT COUNT(*) AS n FROM sessions').get()!.n).toBe(1)
      expect(second.prepare('SELECT name, allow_registration FROM site_settings').get()).toMatchObject({ name: 'Persisted Site', allow_registration: 0 })
      second.close()
    } finally {
      unlinkSync(path)
      rmdirSync(dir)
    }
  })
})

describe('普通账号注册', () => {
  it('注册只创建普通用户并签发会话，邮箱统一大小写', async () => {
    const res = await post('auth/register', { email: ' NEW@EXAMPLE.COM ', password: 'new-secure-password' })
    expect(res.status).toBe(201)
    const data = await res.json()
    expect(data.user).toMatchObject({ email: 'new@example.com', role: 'user', status: 'active' })
    expect(data.user).not.toHaveProperty('password_hash')
    const cookie = res.headers.get('set-cookie')!.split(';')[0]
    const session = await fetch(`${base}/api/auth/session`, { headers: { Cookie: cookie } })
    expect(await session.json()).toEqual(data)
    expect((await fetch(`${base}/api/admin/settings`, { headers: { Cookie: cookie } })).status).toBe(403)
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'auth.register'").get()!.n).toBe(1)
  })

  it('注册关闭或尚未初始化时不能创建账号', async () => {
    const body = { email: 'new@example.com', password: 'new-secure-password' }
    db.prepare('UPDATE site_settings SET allow_registration = 0').run()
    const closed = await post('auth/register', body)
    expect(closed.status).toBe(403)
    expect(await closed.json()).toEqual({ error: 'registration_disabled' })
    db.prepare('DELETE FROM users').run()
    db.prepare('DELETE FROM app_meta').run()
    const initial = await post('auth/register', body)
    expect(initial.status).toBe(409)
    expect(await initial.json()).toEqual({ error: 'bootstrap_required' })
    expect(db.prepare('SELECT COUNT(*) AS n FROM users').get()!.n).toBe(0)
  })

  it('拒绝弱密码和角色注入，并发重复注册只产生一个账号', async () => {
    const body = { email: 'new@example.com', password: 'new-secure-password' }
    expect((await post('auth/register', { ...body, password: 'short' })).status).toBe(400)
    expect((await post('auth/register', { ...body, role: 'admin' })).status).toBe(400)
    const results = await Promise.all([post('auth/register', body), post('auth/register', body)])
    expect(results.map((res) => res.status).sort()).toEqual([201, 409])
    expect(db.prepare("SELECT COUNT(*) AS n FROM users WHERE email = 'new@example.com'").get()!.n).toBe(1)
    expect(db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get()!.n).toBe(1)
  })
})

describe('网站设置与 SMTP 密码', () => {
  const settings = {
    name: '测试网站', allowRegistration: false, dailyCredits: 10, generationConcurrency: 16, userGenerationConcurrency: 4, imageRetentionHours: 24, preferredChannelId: '',
    smtp: { host: 'smtp.example.com', port: 465, secure: true, username: 'mail-user', from: 'mail@example.com', password: 'smtp-test-secret' },
  }

  it('修改设置需要管理员权限及正确的 CSRF', async () => {
    expect((await fetch(`${base}/api/admin/settings`)).status).toBe(401)
    expect((await post('admin/settings', settings)).status).toBe(401)
    const result = await login()
    expect((await post('admin/settings', settings, { Cookie: result.cookie })).status).toBe(403)
    db.prepare("UPDATE users SET role = 'user'").run()
    expect((await post('admin/settings', settings, { Cookie: result.cookie, 'X-CSRF-Token': result.csrfToken })).status).toBe(403)
    expect(db.prepare('SELECT name FROM site_settings').get()!.name).toBe('GPT Image Playground')
  })

  it('保存后公开接口只返回网站字段，密码在数据库加密且不进入响应或日志', async () => {
    const result = await login()
    const headers = { Cookie: result.cookie, 'X-CSRF-Token': result.csrfToken }
    const res = await post('admin/settings', settings, headers)
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data).toMatchObject({ name: settings.name, smtp: { hasPassword: true, port: 465 } })
    expect(JSON.stringify(data)).not.toContain(settings.smtp.password)
    const encrypted = db.prepare('SELECT smtp_password FROM site_settings').get()!.smtp_password as string
    expect(encrypted).not.toBe(settings.smtp.password)
    expect(decryptSecret(encrypted, secretKey)).toBe(settings.smtp.password)
    const publicRes = await fetch(`${base}/api/site`)
    expect(await publicRes.json()).toEqual({ name: settings.name, allowRegistration: false, emailEnabled: true, requireEmailVerification: false })
    const logs = await fetch(`${base}/api/admin/logs`, { headers })
    const logData = await logs.json()
    expect(logData.items[0]).toMatchObject({ action: 'site.update', target: settings.name })
    expect(JSON.stringify(logData)).not.toContain(settings.smtp.password)
  })

  it('密码留空保留密文，显式清除才删除，网站配置重读保持一致', async () => {
    const result = await login()
    const headers = { Cookie: result.cookie, 'X-CSRF-Token': result.csrfToken }
    await post('admin/settings', settings, headers)
    const encrypted = db.prepare('SELECT smtp_password FROM site_settings').get()!.smtp_password
    const kept = await post('admin/settings', { ...settings, smtp: { ...settings.smtp, password: '' } }, headers)
    expect((await kept.json()).smtp.hasPassword).toBe(true)
    expect(db.prepare('SELECT smtp_password FROM site_settings').get()!.smtp_password).toBe(encrypted)
    const read = await fetch(`${base}/api/admin/settings`, { headers })
    expect((await read.json()).name).toBe(settings.name)
    const cleared = await post('admin/settings', { ...settings, smtp: { ...settings.smtp, password: '', clearPassword: true } }, headers)
    expect((await cleared.json()).smtp.hasPassword).toBe(false)
    expect(db.prepare('SELECT smtp_password FROM site_settings').get()!.smtp_password).toBe('')
  })

  it('拒绝错误端口、SMTP 地址、邮箱和冲突的密码操作', async () => {
    const result = await login()
    const headers = { Cookie: result.cookie, 'X-CSRF-Token': result.csrfToken }
    for (const smtp of [{ port: 0 }, { port: 65536 }, { port: 1.5 }, { host: 'https://smtp.example.com' }, { from: 'invalid' }, { clearPassword: true }]) {
      expect((await post('admin/settings', { ...settings, smtp: { ...settings.smtp, ...smtp } }, headers)).status).toBe(400)
    }
    expect((await post('admin/settings', { ...settings, name: '   ' }, headers)).status).toBe(400)
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'site.update'").get()!.n).toBe(0)
  })

  it('并发设置有默认值，保存后持久化且仅管理员可见，拒绝越界与非整数', async () => {
    const result = await login()
    const headers = { Cookie: result.cookie, 'X-CSRF-Token': result.csrfToken }
    expect(await (await fetch(`${base}/api/admin/settings`, { headers })).json()).toMatchObject({ generationConcurrency: 16, userGenerationConcurrency: 4 })
    const updated = { ...settings, generationConcurrency: 8, userGenerationConcurrency: 2, imageRetentionHours: 72 }
    expect(await (await post('admin/settings', updated, headers)).json()).toMatchObject({ generationConcurrency: 8, userGenerationConcurrency: 2, imageRetentionHours: 72 })
    expect(await (await fetch(`${base}/api/admin/settings`, { headers })).json()).toMatchObject({ generationConcurrency: 8, userGenerationConcurrency: 2, imageRetentionHours: 72 })
    for (const key of ['generationConcurrency', 'userGenerationConcurrency', 'imageRetentionHours']) {
      for (const value of [0, 1001, 1.5, '4', null, undefined]) {
        expect((await post('admin/settings', { ...updated, [key]: value }, headers)).status).toBe(400)
      }
    }
    expect(db.prepare("SELECT value FROM app_meta WHERE key = 'generation_concurrency'").get()!.value).toBe('8')
    expect(db.prepare("SELECT value FROM app_meta WHERE key = 'user_generation_concurrency'").get()!.value).toBe('2')
    const publicSettings = await (await fetch(`${base}/api/site`)).json()
    expect(publicSettings).not.toHaveProperty('generationConcurrency')
    expect(publicSettings).not.toHaveProperty('userGenerationConcurrency')
    expect(publicSettings).not.toHaveProperty('imageRetentionHours')
    expect(db.prepare('PRAGMA user_version').get()!.user_version).toBe(1)
  })
})

describe('个人昵称', () => {
  beforeEach(() => {
    db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)').run('member', 'member@example.com', 'Member', passwordHash, 'user', 'active', Date.now())
    db.prepare('INSERT INTO credit_balances VALUES (?, ?)').run('member', 42)
  })

  it('普通用户可以修改自己的昵称，更新共享会话资料并保留角色、积分与会话', async () => {
    const login = await post('auth/login', { email: 'member@example.com', password: 'a-secure-test-password' })
    const account = await login.json()
    const headers = { Cookie: login.headers.get('set-cookie')!.split(';')[0], 'X-CSRF-Token': account.csrfToken }
    expect((await post('account/profile', { name: '新昵称' })).status).toBe(401)
    expect((await post('account/profile', { name: '新昵称' }, { Cookie: headers.Cookie })).status).toBe(403)
    const result = await post('account/profile', { name: ' 新昵称 ' }, headers)
    expect(result.status).toBe(200)
    expect(await result.json()).toEqual({ ...account.user, name: '新昵称' })
    expect((await (await fetch(`${base}/api/auth/session`, { headers })).json()).user).toEqual({ ...account.user, name: '新昵称' })
    expect(db.prepare("SELECT name, role, status FROM users WHERE id = 'member'").get()).toMatchObject({ name: '新昵称', role: 'user', status: 'active' })
    expect(db.prepare("SELECT name FROM users WHERE id = 'admin-1'").get()!.name).toBe('Admin')
    expect(db.prepare("SELECT balance FROM credit_balances WHERE user_id = 'member'").get()!.balance).toBe(42)
    expect(db.prepare("SELECT actor_id, target FROM audit_logs WHERE action = 'user.update'").get()).toMatchObject({ actor_id: 'member', target: 'member@example.com' })
    expect(db.prepare('PRAGMA user_version').get()!.user_version).toBe(1)
  })

  it('拒绝空昵称、超长昵称和越权字段，不修改账号数据', async () => {
    const login = await post('auth/login', { email: 'member@example.com', password: 'a-secure-test-password' })
    const account = await login.json()
    const headers = { Cookie: login.headers.get('set-cookie')!.split(';')[0], 'X-CSRF-Token': account.csrfToken }
    for (const name of ['', ' ', 'a'.repeat(81), null, 1, []]) expect((await post('account/profile', { name }, headers)).status).toBe(400)
    for (const extra of [{ id: 'admin-1' }, { role: 'admin' }, { status: 'disabled' }, { balance: 1000 }, { generationConcurrency: 100 }]) {
      expect((await post('account/profile', { name: 'New', ...extra }, headers)).status).toBe(400)
    }
    expect(db.prepare("SELECT name, role, status FROM users WHERE id = 'member'").get()).toMatchObject({ name: 'Member', role: 'user', status: 'active' })
    expect(db.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE action = 'user.update'").get()!.total).toBe(0)
  })
})

describe('用户管理', () => {
  beforeEach(() => {
    db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)').run('user-1', 'user@example.com', 'User', passwordHash, 'user', 'active', Date.now())
  })

  it('支持邮箱与名称搜索，通配字符按字面匹配并共用分页计数', async () => {
    const result = await login()
    db.prepare("UPDATE users SET name = '100%_User' WHERE id = 'user-1'").run()
    for (const search of ['user@example', '100%_', '%_']) {
      const res = await fetch(`${base}/api/admin/users?search=${encodeURIComponent(search)}`, { headers: { Cookie: result.cookie } })
      const data = await res.json()
      expect(data.total).toBe(1)
      expect(data.items[0]).toMatchObject({ id: 'user-1', balance: 0 })
    }
    expect((await fetch(`${base}/api/admin/users?search=${'a'.repeat(101)}`, { headers: { Cookie: result.cookie } })).status).toBe(400)
  })

  it('修改接口校验权限、CSRF、输入和目标账号', async () => {
    const body = { name: 'New User', role: 'user', status: 'active' }
    expect((await post('admin/users/user-1', body)).status).toBe(401)
    const result = await login()
    expect((await post('admin/users/user-1', body, { Cookie: result.cookie })).status).toBe(403)
    const headers = { Cookie: result.cookie, 'X-CSRF-Token': result.csrfToken }
    expect((await post('admin/users/user-1', { ...body, role: 'root' }, headers)).status).toBe(400)
    expect((await post('admin/users/user-1', { ...body, email: 'other@example.com' }, headers)).status).toBe(400)
    expect((await post('admin/users/missing', body, headers)).status).toBe(404)
    db.prepare("UPDATE users SET role = 'user' WHERE id = 'admin-1'").run()
    expect((await post('admin/users/user-1', body, headers)).status).toBe(403)
  })

  it('管理员为用户指定并发，省略字段保留设置，清除后使用网站默认且账号接口只返回本人上限', async () => {
    const user = await post('auth/login', { email: 'user@example.com', password: 'a-secure-test-password' })
    const cookie = user.headers.get('set-cookie')!.split(';')[0]
    const ownHeaders = { Cookie: cookie }
    const body = { name: 'User', role: 'user', status: 'active', generationConcurrency: 8 }
    expect((await fetch(`${base}/api/account/generation`)).status).toBe(401)
    expect(await (await fetch(`${base}/api/account/generation`, { headers: ownHeaders })).json()).toEqual({ activeRequests: 0, generationConcurrency: 4 })
    expect((await post('admin/users/user-1', body, ownHeaders)).status).toBe(403)
    const admin = await login()
    const headers = { Cookie: admin.cookie, 'X-CSRF-Token': admin.csrfToken }
    expect((await post('admin/users/user-1', body, { Cookie: admin.cookie })).status).toBe(403)
    expect(await (await post('admin/users/user-1', body, headers)).json()).toMatchObject({ generationConcurrency: 8 })
    const list = await (await fetch(`${base}/api/admin/users`, { headers })).json()
    expect(list.items.find((item: { id: string }) => item.id === 'user-1').generationConcurrency).toBe(8)
    expect(list.items.find((item: { id: string }) => item.id === 'admin-1').generationConcurrency).toBeNull()
    db.prepare("INSERT INTO app_meta VALUES ('user_generation_concurrency', '2')").run()
    expect(await (await fetch(`${base}/api/account/generation?userId=admin-1`, { headers: ownHeaders })).json()).toEqual({ activeRequests: 0, generationConcurrency: 8 })
    expect(await (await post('admin/users/user-1', { name: 'Renamed', role: 'user', status: 'active' }, headers)).json()).toMatchObject({ generationConcurrency: 8 })
    expect(await (await post('admin/users/user-1', { ...body, generationConcurrency: null }, headers)).json()).toMatchObject({ generationConcurrency: null })
    expect(await (await fetch(`${base}/api/account/generation`, { headers: ownHeaders })).json()).toEqual({ activeRequests: 0, generationConcurrency: 2 })
    expect(db.prepare("SELECT value FROM app_meta WHERE key = 'user_generation_concurrency:user-1'").get()).toBeUndefined()
    expect(db.prepare('PRAGMA user_version').get()!.user_version).toBe(1)
  })

  it('个人并发拒绝无效值，当前管理员可以调整自己的并发', async () => {
    const admin = await login()
    const headers = { Cookie: admin.cookie, 'X-CSRF-Token': admin.csrfToken }
    const body = { name: 'User', role: 'user', status: 'active' }
    for (const generationConcurrency of [-1, 0, 1001, 1.5, '8', true, {}, []]) {
      expect((await post('admin/users/user-1', { ...body, generationConcurrency }, headers)).status).toBe(400)
    }
    expect(db.prepare("SELECT value FROM app_meta WHERE key = 'user_generation_concurrency:user-1'").get()).toBeUndefined()
    expect(await (await post('admin/users/admin-1', { name: 'Admin', role: 'admin', status: 'active', generationConcurrency: 3 }, headers)).json()).toMatchObject({ generationConcurrency: 3 })
    expect(await (await fetch(`${base}/api/account/generation`, { headers })).json()).toEqual({ activeRequests: 0, generationConcurrency: 3 })
    expect((await fetch(`${base}/api/auth/session`, { headers })).status).toBe(200)
  })

  it('停用账号撤销其会话且阻止登录，编辑行为写入日志', async () => {
    const user = await post('auth/login', { email: 'user@example.com', password: 'a-secure-test-password' })
    const cookie = user.headers.get('set-cookie')!.split(';')[0]
    const admin = await login()
    const res = await post('admin/users/user-1', { name: 'Disabled User', role: 'user', status: 'disabled' }, { Cookie: admin.cookie, 'X-CSRF-Token': admin.csrfToken })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ name: 'Disabled User', status: 'disabled' })
    expect(db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id = 'user-1'").get()!.n).toBe(0)
    expect((await fetch(`${base}/api/auth/session`, { headers: { Cookie: cookie } })).status).toBe(401)
    expect((await post('auth/login', { email: 'user@example.com', password: 'a-secure-test-password' })).status).toBe(401)
    expect(db.prepare("SELECT target FROM audit_logs WHERE action = 'user.update'").get()!.target).toBe('user@example.com')
  })

  it('提升角色与重置密码后必须重新登录，密码和摘要不出现在响应或日志', async () => {
    await post('auth/login', { email: 'user@example.com', password: 'a-secure-test-password' })
    const admin = await login()
    const password = 'replacement-password'
    const res = await post('admin/users/user-1', { name: 'User Admin', role: 'admin', status: 'active', password }, { Cookie: admin.cookie, 'X-CSRF-Token': admin.csrfToken })
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.role).toBe('admin')
    expect(JSON.stringify(data)).not.toContain(password)
    expect(db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id = 'user-1'").get()!.n).toBe(0)
    expect((await post('auth/login', { email: 'user@example.com', password: 'a-secure-test-password' })).status).toBe(401)
    const changed = await post('auth/login', { email: 'user@example.com', password })
    expect(changed.status).toBe(200)
    expect((await changed.json()).user.role).toBe('admin')
    const logs = db.prepare('SELECT * FROM audit_logs').all()
    expect(JSON.stringify(logs)).not.toContain(password)
    expect(logs.some((log) => log.action === 'user.password_reset')).toBe(true)
  })

  it('保护最后一个正常管理员和当前账号，但允许修改自己的名称', async () => {
    const admin = await login()
    const headers = { Cookie: admin.cookie, 'X-CSRF-Token': admin.csrfToken }
    const own = { name: 'Renamed Admin', role: 'admin', status: 'active' }
    const last = await post('admin/users/admin-1', { ...own, role: 'user' }, headers)
    expect(await last.json()).toEqual({ error: 'last_admin' })
    db.prepare("UPDATE users SET role = 'admin' WHERE id = 'user-1'").run()
    const self = await post('admin/users/admin-1', { ...own, status: 'disabled' }, headers)
    expect(await self.json()).toEqual({ error: 'cannot_modify_self' })
    expect((await post('admin/users/admin-1', own, headers)).status).toBe(200)
    expect((await fetch(`${base}/api/auth/session`, { headers })).status).toBe(200)
    const reset = await post('admin/users/admin-1', { ...own, password: 'replacement-password' }, headers)
    expect(await reset.json()).toEqual({ error: 'cannot_modify_self' })
  })

  it('异步密码计算期间操作者失去管理员权限时拒绝修改', async () => {
    const admin = await login()
    let started!: () => void
    let finish!: (value: string) => void
    const waiting = new Promise<void>((resolve) => { started = resolve })
    const hash = new Promise<string>((resolve) => { finish = resolve })
    const spy = vi.spyOn(auth, 'hashPassword').mockImplementation(() => { started(); return hash })
    try {
      const request = post('admin/users/user-1', { name: 'Changed', role: 'admin', status: 'active', password: 'replacement-password' }, { Cookie: admin.cookie, 'X-CSRF-Token': admin.csrfToken })
      await waiting
      db.prepare("UPDATE users SET role = 'user' WHERE id = 'admin-1'").run()
      finish(passwordHash)
      const res = await request
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ error: 'forbidden' })
      expect(db.prepare("SELECT name FROM users WHERE id = 'user-1'").get()!.name).toBe('User')
    } finally {
      spy.mockRestore()
    }
  })
})

describe('首次登录初始化管理员', () => {
  beforeEach(() => {
    db.exec('DELETE FROM users; DELETE FROM app_meta')
  })

  it('空数据库首次登录创建管理员，后续未知账号不能通过登录创建', async () => {
    const session = await fetch(`${base}/api/auth/session`)
    expect(await session.json()).toEqual({ user: null, csrfToken: null, bootstrapRequired: true })
    const result = await login()
    expect(result.data.user).toMatchObject({ email: 'admin@example.com', role: 'admin' })
    expect(db.prepare("SELECT value FROM app_meta WHERE key = 'admin_initialized'").get()!.value).toBe('true')
    const other = await post('auth/login', { email: 'other@example.com', password: 'another-good-password' })
    expect(other.status).toBe(401)
    expect(db.prepare('SELECT COUNT(*) AS n FROM users').get()!.n).toBe(1)
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.create'").get()!.n).toBe(1)
  })

  it('首次登录校验密码长度，不创建弱密码账号', async () => {
    expect((await post('auth/login', { email: 'admin@example.com', password: 'short' })).status).toBe(400)
    expect(db.prepare('SELECT COUNT(*) AS n FROM users').get()!.n).toBe(0)
    expect(db.prepare('SELECT COUNT(*) AS n FROM app_meta').get()!.n).toBe(0)
  })

  it('并发首次登录只能产生一个管理员和一条初始化记录', async () => {
    const results = await Promise.all([
      post('auth/login', { email: 'first@example.com', password: 'first-secure-password' }),
      post('auth/login', { email: 'second@example.com', password: 'second-secure-password' }),
    ])
    expect(results.map((res) => res.status).sort()).toEqual([200, 401])
    expect(db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get()!.n).toBe(1)
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.create'").get()!.n).toBe(1)
  })

  it('已有普通用户时，首个正确登录的账号获得管理员权限', async () => {
    for (const id of ['one', 'two']) db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, `${id}@example.com`, id, passwordHash, 'user', 'active', Date.now())
    const wrong = await post('auth/login', { email: 'one@example.com', password: 'wrong' })
    expect(wrong.status).toBe(401)
    expect(db.prepare('SELECT COUNT(*) AS n FROM app_meta').get()!.n).toBe(0)
    const first = await post('auth/login', { email: 'two@example.com', password: 'a-secure-test-password' })
    expect((await first.json()).user.role).toBe('admin')
    const second = await post('auth/login', { email: 'one@example.com', password: 'a-secure-test-password' })
    expect((await second.json()).user.role).toBe('user')
  })

  it('管理员被移除后也不会重新开放初始化或提升普通用户', async () => {
    await login()
    db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)').run('ordinary', 'user@example.com', 'User', passwordHash, 'user', 'active', Date.now())
    db.prepare("DELETE FROM users WHERE role = 'admin'").run()
    const ordinary = await post('auth/login', { email: 'user@example.com', password: 'a-secure-test-password' })
    expect((await ordinary.json()).user.role).toBe('user')
    db.prepare('DELETE FROM users').run()
    expect((await post('auth/login', { email: 'new@example.com', password: 'new-secure-password' })).status).toBe(401)
    const session = await fetch(`${base}/api/auth/session`)
    expect((await session.json()).bootstrapRequired).toBe(false)
  })

  it('版本 1 数据库重启后保留初始化标记，即使管理员已被移除', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gip-admin-initialized-'))
    const path = join(dir, 'test.sqlite')
    try {
      const first = openDatabase(path)
      first.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)').run('old', 'old@example.com', 'Old', passwordHash, 'admin', 'active', Date.now())
      first.prepare("INSERT INTO app_meta VALUES ('admin_initialized', 'true')").run()
      first.prepare('DELETE FROM users').run()
      first.close()
      const second = openDatabase(path)
      expect(second.prepare("SELECT value FROM app_meta WHERE key = 'admin_initialized'").get()!.value).toBe('true')
      expect(second.prepare('PRAGMA user_version').get()!.user_version).toBe(1)
      expect(second.prepare('SELECT COUNT(*) AS n FROM users').get()!.n).toBe(0)
      second.close()
    } finally {
      unlinkSync(path)
      rmdirSync(dir)
    }
  })
})
