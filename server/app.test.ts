import { createServer } from 'node:http'
import type { Server } from 'node:http'
import { mkdtempSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from './app'
import { hashPassword, hashToken } from './auth'
import { openDatabase } from './database'

let passwordHash: string
let db: DatabaseSync
let server: Server
let base: string
const ORIGIN = 'http://localhost:3000'

beforeAll(async () => {
  passwordHash = await hashPassword('a-secure-test-password')
})

beforeEach(async () => {
  db = openDatabase(':memory:')
  db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)').run('admin-1', 'admin@example.com', 'Admin', passwordHash, 'admin', 'active', Date.now())
  db.prepare("INSERT INTO app_meta VALUES ('admin_initialized', 'true')").run()
  server = createServer(createApp({ db, origin: ORIGIN }))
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
    expect((await post('auth/login', { email: 'admin@example.com', password: 'x'.repeat(17000) })).status).toBe(413)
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
    expect(await overview.json()).toEqual({ users: 23, activeUsers: 23, admins: 1, logs: 1 })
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

  it('SQLite 重启后保留用户，会话和迁移版本', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gip-admin-db-'))
    const path = join(dir, 'test.sqlite')
    try {
      const first = openDatabase(path)
      first.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)').run('persisted', 'persist@example.com', 'User', passwordHash, 'admin', 'active', Date.now())
      first.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run(hashToken('saved-token'), 'persisted', 'csrf', Date.now() + 60000)
      first.close()
      const second = openDatabase(path)
      expect(second.prepare('PRAGMA user_version').get()!.user_version).toBe(2)
      expect(second.prepare('SELECT email FROM users').get()!.email).toBe('persist@example.com')
      expect(second.prepare('SELECT COUNT(*) AS n FROM sessions').get()!.n).toBe(1)
      second.close()
    } finally {
      unlinkSync(path)
      rmdirSync(dir)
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

  it('旧版数据库已有管理员时，迁移会关闭初始化', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gip-admin-migrate-'))
    const path = join(dir, 'test.sqlite')
    try {
      const first = openDatabase(path)
      first.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)').run('old', 'old@example.com', 'Old', passwordHash, 'admin', 'active', Date.now())
      first.exec('DROP TABLE app_meta; PRAGMA user_version = 1')
      first.close()
      const second = openDatabase(path)
      expect(second.prepare("SELECT value FROM app_meta WHERE key = 'admin_initialized'").get()!.value).toBe('true')
      second.close()
    } finally {
      unlinkSync(path)
      rmdirSync(dir)
    }
  })
})
