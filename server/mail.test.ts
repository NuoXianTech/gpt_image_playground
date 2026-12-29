// @vitest-environment node

import { randomBytes } from 'node:crypto'
import { createServer as createHttpServer } from 'node:http'
import { createServer as createSmtpServer } from 'node:net'
import type { Server as HttpServer } from 'node:http'
import type { Server as SmtpServer, Socket } from 'node:net'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createApp } from './app.ts'
import { hashPassword, hashToken, verifyPassword } from './auth.ts'
import { openDatabase } from './database.ts'
import { encryptSecret } from './secrets.ts'

let db: DatabaseSync
let server: HttpServer
let smtp: SmtpServer
let base: string
let passwordHash: string
let adminCookie: string
let userCookie: string
const secretKey = randomBytes(32)
const origin = 'http://localhost:3000'
const messages: string[] = []
const credentials: string[] = []
const sockets = new Set<Socket>()
let rejectMail = false

beforeAll(async () => { passwordHash = await hashPassword('original-secure-password') })

beforeEach(async () => {
  messages.length = 0
  credentials.length = 0
  rejectMail = false
  smtp = createSmtpServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.setEncoding('utf8')
    socket.write('220 localhost SMTP test\r\n')
    let buffer = ''
    let data: string[] | null = null
    socket.on('data', (chunk) => {
      buffer += chunk
      while (buffer.includes('\r\n')) {
        const idx = buffer.indexOf('\r\n')
        const line = buffer.slice(0, idx)
        buffer = buffer.slice(idx + 2)
        if (data) {
          if (line !== '.') { data.push(line); continue }
          messages.push(data.join('\r\n'))
          data = null
          socket.write('250 Message accepted\r\n')
          continue
        }
        if (line.startsWith('EHLO') || line.startsWith('HELO')) socket.write('250-localhost\r\n250 AUTH PLAIN\r\n')
        else if (line.startsWith('AUTH PLAIN ')) { credentials.push(Buffer.from(line.slice(11), 'base64').toString()); socket.write('235 Authenticated\r\n') }
        else if (line.startsWith('MAIL FROM')) socket.write(rejectMail ? '550 Rejected\r\n' : '250 OK\r\n')
        else if (line === 'DATA') { data = []; socket.write('354 Send message\r\n') }
        else if (line === 'QUIT') socket.end('221 Bye\r\n')
        else socket.write('250 OK\r\n')
      }
    })
  })
  await new Promise<void>((resolve) => smtp.listen(0, '127.0.0.1', resolve))
  const addr = smtp.address()
  if (!addr || typeof addr === 'string') throw new Error('测试 SMTP 未启动')
  db = openDatabase(':memory:')
  for (const id of ['admin', 'user']) db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, `${id}@example.com`, id, passwordHash, id, 'active', Date.now())
  db.prepare("INSERT INTO app_meta VALUES ('admin_initialized', 'true')").run()
  db.prepare('UPDATE site_settings SET smtp_host = ?, smtp_port = ?, smtp_from = ?, smtp_username = ?, smtp_password = ?').run('127.0.0.1', addr.port, 'sender@example.com', 'smtp-user', encryptSecret('smtp-secret', secretKey))
  for (const id of ['admin', 'user']) {
    const token = randomBytes(32).toString('base64url')
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run(hashToken(token), id, 'csrf-token', Date.now() + 60000)
    if (id === 'admin') adminCookie = `gip_session=${token}`
    else userCookie = `gip_session=${token}`
  }
  server = createHttpServer(createApp({ db, origin, secretKey }))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const httpAddr = server.address()
  if (!httpAddr || typeof httpAddr === 'string') throw new Error('测试 HTTP 未启动')
  base = `http://127.0.0.1:${httpAddr.port}`
})

afterEach(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  for (const socket of sockets) socket.destroy()
  await new Promise<void>((resolve) => smtp.close(() => resolve()))
  db.close()
  vi.restoreAllMocks()
})

function post(path: string, body: unknown, cookie?: string, csrf = 'csrf-token') {
  return fetch(`${base}/api/${path}`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Requested-With': 'playground', ...(cookie ? { Cookie: cookie, 'X-CSRF-Token': csrf } : {}) },
    body: JSON.stringify(body),
  })
}

function lastCode() {
  const match = /code: (\d{8})/.exec(messages.at(-1) ?? '')
  if (!match) throw new Error('邮件中没有验证码')
  return match[1]
}

it('使用保存的 SMTP 配置实际发送邮件，解密密码且管理员权限和 CSRF 生效', async () => {
  const body = { email: 'recipient@example.com', language: 'en' }
  expect((await post('admin/mail/test', body)).status).toBe(401)
  expect((await post('admin/mail/test', body, userCookie)).status).toBe(403)
  expect((await post('admin/mail/test', body, adminCookie, 'bad')).status).toBe(403)
  expect((await post('admin/mail/test', { email: 'bad' }, adminCookie)).status).toBe(400)
  const res = await post('admin/mail/test', body, adminCookie)
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ ok: true })
  expect(messages).toHaveLength(1)
  expect(messages[0]).toContain('To: recipient@example.com')
  expect(messages[0]).toContain('The SMTP configuration is working.')
  expect(credentials).toContain('\0smtp-user\0smtp-secret')
  expect(db.prepare("SELECT target FROM audit_logs WHERE action = 'mail.test'").get()!.target).toBe(body.email)
  expect(JSON.stringify(db.prepare('SELECT * FROM audit_logs').all())).not.toContain('smtp-secret')
})

it('注册验证码在创建账号的事务中消费，不能伪造、跨邮箱使用或重复使用', async () => {
  db.prepare("INSERT INTO app_meta VALUES ('email_verification_required', 'true')").run()
  const body = { email: 'new@example.com', password: 'new-secure-password' }
  expect((await post('auth/register', body)).status).toBe(400)
  expect((await post('auth/email-code', { email: body.email, purpose: 'register', language: 'en' })).status).toBe(200)
  const code = lastCode()
  const stored = db.prepare("SELECT value FROM app_meta WHERE key LIKE 'email_code:%'").get()!.value as string
  expect(stored).not.toContain(code)
  expect((await post('auth/register', { ...body, code: '00000000' })).status).toBe(400)
  expect((await post('auth/register', { ...body, email: 'other@example.com', code })).status).toBe(400)
  const results = await Promise.all([post('auth/register', { ...body, code }), post('auth/register', { ...body, code })])
  expect(results.map((res) => res.status).sort()).toEqual([201, 409])
  const success = results.find((res) => res.status === 201)!
  const session = await success.json()
  expect(session.user.role).toBe('user')
  expect(db.prepare('SELECT value FROM app_meta WHERE key = ?').get(`email_verified:${session.user.id}`)!.value).toBe(body.email)
  expect(db.prepare("SELECT COUNT(*) AS n FROM app_meta WHERE key LIKE 'email_code:%'").get()!.n).toBe(0)
})

it('生图目录不可读时，公开设置、验证码邮件和注册仍可用', async () => {
  db.exec("INSERT INTO app_meta VALUES ('generation_config', 'invalid'), ('email_verification_required', 'true')")
  const site = await fetch(base + '/api/site')
  expect(await site.json()).toEqual({ name: 'GPT Image Playground', allowRegistration: true, emailEnabled: true, requireEmailVerification: true })
  const email = 'another@example.com'
  expect((await post('auth/email-code', { email, purpose: 'register', language: 'en' })).status).toBe(200)
  expect((await post('auth/register', { email, password: 'new-secure-password', code: lastCode() })).status).toBe(201)
})

it('验证码发送限流，重新发送使旧码失效，过期验证码和五次猜测后均不可使用', async () => {
  const body = { email: 'user@example.com', purpose: 'reset', language: 'en' }
  await post('auth/email-code', body)
  const first = lastCode()
  expect((await post('auth/email-code', body)).status).toBe(429)
  db.prepare('DELETE FROM auth_limits').run()
  await post('auth/email-code', body)
  const second = lastCode()
  const reset = { email: body.email, password: 'replacement-password' }
  expect((await post('auth/reset-password', { ...reset, code: first })).status).toBe(400)
  for (let idx = 0; idx < 4; idx++) expect((await post('auth/reset-password', { ...reset, code: '00000000' })).status).toBe(400)
  expect((await post('auth/reset-password', { ...reset, code: second })).status).toBe(400)
  db.prepare('DELETE FROM auth_limits').run()
  await post('auth/email-code', body)
  const expired = lastCode()
  db.prepare("UPDATE app_meta SET value = json_set(value, '$.expiresAt', 0) WHERE key LIKE 'email_code:%'").run()
  expect((await post('auth/reset-password', { ...reset, code: expired })).status).toBe(400)
})

it('找回密码隐藏邮箱是否存在，停用账号不发信，成功后撤销全部会话并防止并发复用', async () => {
  const request = { purpose: 'reset', language: 'en' }
  const unknown = await post('auth/email-code', { ...request, email: 'unknown@example.com' })
  expect(await unknown.json()).toEqual({ ok: true })
  expect(messages).toHaveLength(0)
  db.prepare("UPDATE users SET status = 'disabled' WHERE id = 'admin'").run()
  expect(await (await post('auth/email-code', { ...request, email: 'admin@example.com' })).json()).toEqual({ ok: true })
  expect(messages).toHaveLength(0)
  await post('auth/email-code', { ...request, email: 'user@example.com' })
  const code = lastCode()
  const body = { email: 'user@example.com', code, password: 'replacement-password' }
  const results = await Promise.all([post('auth/reset-password', body), post('auth/reset-password', body)])
  expect(results.map((res) => res.status).sort()).toEqual([200, 400])
  const hash = db.prepare("SELECT password_hash FROM users WHERE id = 'user'").get()!.password_hash as string
  expect(await verifyPassword(body.password, hash)).toBe(true)
  expect(db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE user_id = 'user'").get()!.n).toBe(0)
  expect((await fetch(`${base}/api/auth/session`, { headers: { Cookie: userCookie } })).status).toBe(401)
  expect((await post('auth/reset-password', body)).status).toBe(400)
  expect(JSON.stringify(db.prepare('SELECT * FROM audit_logs').all())).not.toContain(code)
  expect(JSON.stringify(db.prepare('SELECT * FROM audit_logs').all())).not.toContain(body.password)
})

it('管理员重置密码后旧邮件验证码失效', async () => {
  await post('auth/email-code', { email: 'user@example.com', purpose: 'reset', language: 'en' })
  const code = lastCode()
  await post('admin/users/user', { name: 'user', role: 'user', status: 'active', password: 'admin-replacement-password' }, adminCookie)
  expect((await post('auth/reset-password', { email: 'user@example.com', code, password: 'attacker-password' })).status).toBe(400)
})

it('已登录用户可验证邮箱，需要正确 CSRF，验证码绑定账号并仅可消费一次', async () => {
  expect((await post('auth/email/send', {}, userCookie, 'bad')).status).toBe(403)
  expect((await post('auth/email/send', { language: 'en' }, userCookie)).status).toBe(200)
  const code = lastCode()
  expect((await post('auth/email/verify', { code }, adminCookie)).status).toBe(400)
  expect((await post('auth/email/verify', { code }, userCookie)).status).toBe(200)
  expect((await post('auth/email/verify', { code }, userCookie)).status).toBe(400)
  const status = await fetch(`${base}/api/auth/email`, { headers: { Cookie: userCookie } })
  expect(await status.json()).toEqual({ verified: true, available: true })
  expect(db.prepare('PRAGMA user_version').get()!.user_version).toBe(1)
})

it('SMTP 缺失或拒收时给出中性错误，不保留失败验证码，不泄露账户或 SMTP 密码', async () => {
  db.prepare("UPDATE site_settings SET smtp_host = ''").run()
  expect((await post('admin/mail/test', { email: 'test@example.com' }, adminCookie)).status).toBe(503)
  expect((await post('auth/email-code', { email: 'new@example.com', purpose: 'register' })).status).toBe(503)
  db.prepare("UPDATE site_settings SET smtp_host = '127.0.0.1'").run()
  rejectMail = true
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const test = await post('admin/mail/test', { email: 'test@example.com' }, adminCookie)
  expect(test.status).toBe(502)
  expect(await test.json()).toEqual({ error: 'mail_delivery_failed' })
  expect((await post('auth/email-code', { email: 'new@example.com', purpose: 'register' })).status).toBe(502)
  const reset = await post('auth/email-code', { email: 'user@example.com', purpose: 'reset' })
  expect(reset.status).toBe(200)
  expect(await reset.json()).toEqual({ ok: true })
  expect(db.prepare("SELECT COUNT(*) AS n FROM app_meta WHERE key LIKE 'email_code:%'").get()!.n).toBe(0)
  expect(warn.mock.calls.flat().join(' ')).not.toContain('smtp-secret')
})

it('没有 SMTP 配置不能开启注册验证，关闭注册或未初始化时不发送注册验证码', async () => {
  const settings = { name: 'Site', allowRegistration: true, requireEmailVerification: true, dailyCredits: 10, generationConcurrency: 16, userGenerationConcurrency: 4, imageRetentionHours: 24, preferredChannelId: '', smtp: { host: '', port: 587, secure: false, username: '', from: '' } }
  expect((await post('admin/settings', settings, adminCookie)).status).toBe(400)
  db.prepare('UPDATE site_settings SET allow_registration = 0').run()
  const body = { email: 'new@example.com', purpose: 'register' }
  expect((await post('auth/email-code', body)).status).toBe(403)
  db.prepare('UPDATE site_settings SET allow_registration = 1').run()
  db.prepare("DELETE FROM app_meta WHERE key = 'admin_initialized'").run()
  expect((await post('auth/email-code', body)).status).toBe(403)
  expect(messages).toHaveLength(0)
})
