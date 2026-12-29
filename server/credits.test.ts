import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from './app'
import { hashToken } from './auth'
import { openDatabase } from './database'
import { readCreditAccount } from './credits'

const ORIGIN = 'http://localhost:3000'
const settings = { name: 'Site', allowRegistration: true, requireEmailVerification: false, dailyCredits: 10, generationConcurrency: 16, userGenerationConcurrency: 4, imageRetentionHours: 24, preferredChannelId: '', smtp: { host: '', port: 587, secure: false, username: '', from: '' } }
let db: DatabaseSync
let server: Server
let base: string
let admin: Record<string, string>
let user: Record<string, string>
let now: number

beforeEach(async () => {
  now = Date.parse('2026-12-28T15:59:59Z')
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  db = openDatabase(':memory:')
  for (const id of ['admin', 'user', 'other']) {
    db.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, `${id}@example.com`, id, 'unused-test-hash', id === 'admin' ? 'admin' : 'user', 'active', now)
  }
  const auth = (id: string) => {
    const token = randomBytes(32).toString('base64url')
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run(hashToken(token), id, 'csrf-token', now + 7 * 24 * 60 * 60 * 1000)
    return { Cookie: `gip_session=${token}`, 'X-CSRF-Token': 'csrf-token' }
  }
  admin = auth('admin')
  user = auth('user')
  server = createServer(createApp({ db, origin: ORIGIN }))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('测试服务器未启动')
  base = `http://127.0.0.1:${address.port}`
})

afterEach(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()))
  db.close()
  vi.restoreAllMocks()
})

function post(path: string, body: unknown, auth = admin) {
  return fetch(`${base}/api/${path}`, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'X-Requested-With': 'playground', ...auth }, body: JSON.stringify(body) })
}

function adjust(amount: number, id = 'user', requestId = randomUUID(), reason = '积分调整') {
  return post(`admin/credits/users/${id}/adjust`, { amount, reason, requestId })
}

describe('积分与每日签到', () => {
  it('初始积分为 0，默认每日奖励 10，数据库版本为 1', async () => {
    expect(await (await fetch(`${base}/api/account/credits`, { headers: user })).json()).toEqual({ balance: 0, dailyCredits: 10, timeZone: 'Asia/Shanghai', checkedIn: false, today: '2026-12-28', nextCheckinAt: Date.parse('2026-12-28T16:00:00Z') })
    expect(db.prepare('PRAGMA user_version').get()!.user_version).toBe(1)
    expect(db.prepare('SELECT COUNT(*) AS total FROM credit_entries').get()!.total).toBe(0)
  })

  it('要求登录、管理员权限、CSRF 和同源请求', async () => {
    for (const path of ['account/credits', 'account/credits/entries', 'admin/settings', 'admin/users', 'admin/credits/entries']) {
      expect((await fetch(`${base}/api/${path}`)).status).toBe(401)
      if (path.startsWith('admin')) expect((await fetch(`${base}/api/${path}`, { headers: user })).status).toBe(403)
    }
    for (const path of ['account/checkin', 'admin/settings', 'admin/credits/users/user/adjust']) {
      expect((await post(path, {}, {})).status).toBe(401)
      expect((await post(path, {}, { Cookie: admin.Cookie })).status).toBe(403)
      expect((await fetch(`${base}/api/${path}`, { method: 'POST', headers: { ...admin, 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(403)
      if (path.startsWith('admin')) expect((await post(path, {}, user)).status).toBe(403)
    }
    db.prepare("UPDATE users SET status = 'disabled' WHERE id = 'user'").run()
    expect((await post('account/checkin', {}, user)).status).toBe(401)
    expect(db.prepare('SELECT COUNT(*) AS total FROM credit_entries').get()!.total).toBe(0)
  })

  it('并发签到只领取一次，余额、流水和操作日志一致', async () => {
    const replies = await Promise.all(Array.from({ length: 8 }, () => post('account/checkin', {}, user)))
    expect(replies.filter((reply) => reply.status === 201)).toHaveLength(1)
    expect(replies.filter((reply) => reply.status === 409)).toHaveLength(7)
    expect(readCreditAccount(db, 'user')).toMatchObject({ balance: 10, checkedIn: true })
    expect(db.prepare('SELECT amount, balance_after, kind, checkin_date FROM credit_entries').all()).toEqual([{ amount: 10, balance_after: 10, kind: 'checkin', checkin_date: '2026-12-28' }])
    expect(db.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE action = 'credit.checkin'").get()!.total).toBe(1)
  })

  it('北京时间跨日可以再次签到，客户端不能指定日期或奖励', async () => {
    for (const body of [{ date: '2026-12-29' }, { amount: 999 }, []]) expect((await post('account/checkin', body, user)).status).toBe(400)
    expect((await post('account/checkin', {}, user)).status).toBe(201)
    now = Date.parse('2026-12-28T16:00:00Z')
    expect(readCreditAccount(db, 'user')).toMatchObject({ today: '2026-12-29', checkedIn: false })
    expect((await post('account/checkin', {}, user)).status).toBe(201)
    expect(readCreditAccount(db, 'user')).toMatchObject({ balance: 20, checkedIn: true })
    now = Date.parse('2026-12-29T15:59:59Z')
    expect((await post('account/checkin', {}, user)).status).toBe(409)
  })

  it('奖励设为 0 关闭签到，修改奖励不会给当天已签到用户重复发放', async () => {
    expect((await post('admin/settings', { ...settings, dailyCredits: 0 })).status).toBe(200)
    expect((await post('account/checkin', {}, user)).status).toBe(403)
    expect((await post('admin/settings', { ...settings, dailyCredits: 25 })).status).toBe(200)
    expect(await (await post('account/checkin', {}, user)).json()).toMatchObject({ balance: 25, dailyCredits: 25 })
    await post('admin/settings', { ...settings, dailyCredits: 50 })
    expect((await post('account/checkin', {}, user)).status).toBe(409)
    expect(readCreditAccount(db, 'user').balance).toBe(25)
    expect(db.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE action = 'credit.settings'").get()!.total).toBe(3)
    expect(await (await fetch(`${base}/api/admin/settings`, { headers: admin })).json()).toMatchObject({ dailyCredits: 50 })
  })

  it('拒绝非法奖励及积分调整，不写入余额或流水', async () => {
    for (const dailyCredits of [-1, 1.5, '10', 1000001, null, undefined]) expect((await post('admin/settings', { ...settings, dailyCredits })).status).toBe(400)
    const valid = { amount: 10, reason: '奖励', requestId: randomUUID() }
    for (const body of [{ ...valid, amount: 0 }, { ...valid, amount: 1.5 }, { ...valid, amount: '10' }, { ...valid, amount: 1000001 }, { ...valid, reason: ' ' }, { ...valid, reason: 'x'.repeat(201) }, { ...valid, requestId: 'bad-id' }, { ...valid, userId: 'other' }]) {
      expect((await post('admin/credits/users/user/adjust', body)).status).toBe(400)
    }
    expect((await adjust(10, 'missing')).status).toBe(404)
    expect(db.prepare('SELECT COUNT(*) AS total FROM credit_entries').get()!.total).toBe(0)
    expect(readCreditAccount(db, 'user').balance).toBe(0)
  })

  it('调整积分支持增减、原因和操作人，禁止负余额', async () => {
    expect(await (await adjust(30)).json()).toMatchObject({ balance: 30 })
    expect(await (await adjust(-12)).json()).toMatchObject({ balance: 18 })
    expect(await (await adjust(-19)).json()).toEqual({ error: 'insufficient_credits' })
    expect(readCreditAccount(db, 'user').balance).toBe(18)
    expect(db.prepare('SELECT amount, balance_after, reason, actor_id FROM credit_entries ORDER BY id').all()).toEqual([{ amount: 30, balance_after: 30, reason: '积分调整', actor_id: 'admin' }, { amount: -12, balance_after: 18, reason: '积分调整', actor_id: 'admin' }])
    expect(db.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE action = 'credit.adjustment'").get()!.total).toBe(2)
  })

  it('同一调整请求重试只执行一次，改变对象、金额或原因时拒绝复用', async () => {
    const requestId = randomUUID()
    const replies = await Promise.all([adjust(20, 'user', requestId), adjust(20, 'user', requestId)])
    expect(replies.every((reply) => reply.status === 200)).toBe(true)
    expect(readCreditAccount(db, 'user').balance).toBe(20)
    for (const [amount, id, reason] of [[21, 'user', '积分调整'], [20, 'other', '积分调整'], [20, 'user', '其他原因']] as const) {
      expect(await (await adjust(amount, id, requestId, reason)).json()).toEqual({ error: 'credit_request_conflict' })
    }
    expect(db.prepare('SELECT COUNT(*) AS total FROM credit_entries').get()!.total).toBe(1)
    expect(db.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE action = 'credit.adjustment'").get()!.total).toBe(1)
  })

  it('并发扣减不会透支余额', async () => {
    await adjust(10)
    const replies = await Promise.all([adjust(-7), adjust(-7)])
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 409])
    expect(readCreditAccount(db, 'user').balance).toBe(3)
    expect(db.prepare('SELECT COUNT(*) AS total FROM credit_entries').get()!.total).toBe(2)
  })

  it('余额上限不会产生多余的签到流水或调整流水', async () => {
    db.prepare('INSERT INTO credit_balances VALUES (?, ?)').run('user', 1000000000)
    expect(await (await post('account/checkin', {}, user)).json()).toEqual({ error: 'credit_limit_exceeded' })
    expect(await (await adjust(1)).json()).toEqual({ error: 'credit_limit_exceeded' })
    expect(readCreditAccount(db, 'user')).toMatchObject({ balance: 1000000000, checkedIn: false })
    expect(db.prepare('SELECT COUNT(*) AS total FROM credit_entries').get()!.total).toBe(0)
    expect((await adjust(-10)).status).toBe(200)
    expect((await post('account/checkin', {}, user)).status).toBe(201)
    expect(readCreditAccount(db, 'user').balance).toBe(1000000000)
  })

  it('日志失败时回滚余额与流水，之后可以重新签到', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    db.exec("CREATE TRIGGER reject_credit_log BEFORE INSERT ON audit_logs WHEN NEW.action = 'credit.checkin' BEGIN SELECT RAISE(ABORT, 'test rollback'); END")
    expect((await post('account/checkin', {}, user)).status).toBe(500)
    expect(readCreditAccount(db, 'user')).toMatchObject({ balance: 0, checkedIn: false })
    expect(db.prepare('SELECT COUNT(*) AS total FROM credit_entries').get()!.total).toBe(0)
    db.exec('DROP TRIGGER reject_credit_log')
    expect((await post('account/checkin', {}, user)).status).toBe(201)
  })

  it('用户只能读取自己的流水，后台可查看全部及指定用户，按最新记录分页', async () => {
    await adjust(1, 'other')
    for (let idx = 0; idx < 22; idx++) await adjust(1)
    const own = await (await fetch(`${base}/api/account/credits/entries?userId=other`, { headers: user })).json()
    expect(own).toMatchObject({ total: 22, page: 1, pageSize: 20 })
    expect(own.items).toHaveLength(20)
    expect(own.items[0]).toMatchObject({ userId: 'user', balanceAfter: 22 })
    expect(own.items.every((entry: { userId: string; actorEmail?: string; requestId?: string }) => entry.userId === 'user' && !entry.actorEmail && !entry.requestId)).toBe(true)
    const all = await (await fetch(`${base}/api/admin/credits/entries`, { headers: admin })).json()
    expect(all.total).toBe(23)
    expect(all.items[0]).toMatchObject({ userEmail: 'user@example.com', actorEmail: 'admin@example.com' })
    const second = await (await fetch(`${base}/api/account/credits/entries?page=2`, { headers: user })).json()
    expect(second.items).toHaveLength(2)
    expect(await (await fetch(`${base}/api/admin/credits/entries?userId=other`, { headers: admin })).json()).toMatchObject({ total: 1 })
    for (const query of ['page=0', 'page=1.5', 'page=1000001', 'userId=x&userId=y']) expect((await fetch(`${base}/api/admin/credits/entries?${query}`, { headers: admin })).status).toBe(400)
  })

  it('用户管理包含积分余额，未领取用户显示 0，搜索转义通配符', async () => {
    await adjust(8)
    expect(await (await fetch(`${base}/api/admin/users?search=user`, { headers: admin })).json()).toMatchObject({ total: 1, items: [{ id: 'user', balance: 8 }] })
    const all = await (await fetch(`${base}/api/admin/users`, { headers: admin })).json()
    expect(all.items.find((item: { id: string }) => item.id === 'other').balance).toBe(0)
    expect(await (await fetch(`${base}/api/admin/users?search=%25`, { headers: admin })).json()).toMatchObject({ total: 0 })
    expect((await fetch(`${base}/api/admin/users?page=-1`, { headers: admin })).status).toBe(400)
    expect((await fetch(`${base}/api/admin/users?search=x&search=y`, { headers: admin })).status).toBe(400)
  })

  it('重新打开数据库保留账号、网站配置和积分，版本仍为 1', () => {
    const dir = mkdtempSync(join(tmpdir(), 'playground-credits-'))
    const path = join(dir, 'test.sqlite')
    try {
      const first = openDatabase(path)
      first.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?, ?, ?)').run('saved', 'saved@example.com', 'Saved', 'hash', 'admin', 'active', now)
      first.prepare('INSERT INTO credit_balances VALUES (?, ?)').run('saved', 12)
      first.prepare("UPDATE site_settings SET name = 'Saved site'").run()
      first.close()
      const second = openDatabase(path)
      try {
        expect(second.prepare('PRAGMA user_version').get()!.user_version).toBe(1)
        expect(second.prepare('SELECT name FROM site_settings').get()!.name).toBe('Saved site')
        expect(readCreditAccount(second, 'saved').balance).toBe(12)
      } finally { second.close() }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
