import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

let child: ChildProcess | undefined
let dir: string | undefined
let base: string

beforeAll(async () => {
  const probe = createServer()
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const addr = probe.address()
  if (!addr || typeof addr === 'string') throw new Error('无法取得测试端口')
  const port = addr.port
  await new Promise<void>((resolve) => probe.close(() => resolve()))
  dir = mkdtempSync(join(tmpdir(), 'gip-web-test-'))
  base = `http://127.0.0.1:${port}`
  child = spawn(process.execPath, ['build/server/index.js'], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), APP_ORIGIN: base, DATABASE_PATH: join(dir, 'test.sqlite'), TRUST_PROXY: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('测试服务启动超时')), 10000)
    let output = ''
    const fail = (err: Error) => { clearTimeout(timer); reject(err) }
    child!.once('error', fail)
    child!.once('exit', (code) => fail(new Error(`测试服务退出：${code} ${output}`)))
    child!.stderr!.on('data', (chunk) => { output += String(chunk) })
    child!.stdout!.on('data', (chunk) => {
      output += String(chunk)
      if (output.includes('服务已启动')) { clearTimeout(timer); resolve() }
    })
  })
}, 15000)

afterAll(async () => {
  if (child && child.exitCode === null && child.signalCode === null) {
    await new Promise<void>((resolve) => {
      child!.once('exit', () => resolve())
      child!.kill()
    })
  }
  if (dir) {
    for (const name of ['test.sqlite', 'test.sqlite-wal', 'test.sqlite-shm', 'test.sqlite.key']) {
      const path = join(dir, name)
      if (existsSync(path)) unlinkSync(path)
    }
    rmdirSync(dir)
  }
})

describe('Node 生产网页与接口', () => {
  it('从接口提供内置公告，公告数据文件不作为静态资源发布', async () => {
    const res = await fetch(`${base}/api/announcements`)
    expect(res.status).toBe(200)
    expect((await res.json())[0].id).toBe('2026-11-seedream')
    expect((await fetch(`${base}/announcements.json`)).status).toBe(404)
  })
  it('旧账号链接跳转到主页的账号设置入口，禁用跳转缓存', async () => {
    for (const path of ['/account', '/account/']) {
      const redirect = await fetch(`${base}${path}`, { redirect: 'manual' })
      expect(redirect.status).toBe(302)
      expect(redirect.headers.get('location')).toBe('/?account=1')
      expect(redirect.headers.get('cache-control')).toBe('no-store')
    }
    const page = await fetch(`${base}/?account=1`)
    expect(page.status).toBe(200)
    expect((await fetch(`${base}/api/site`)).status).toBe(200)
  })
  it('后台入口只进行一次规范化跳转，页面和脚本正常加载', async () => {
    const redirect = await fetch(`${base}/admin/`, { redirect: 'manual' })
    expect(redirect.status).toBe(308)
    expect(redirect.headers.get('location')).toBe('/admin')
    const res = await fetch(`${base}/admin`, { redirect: 'manual' })
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('x-robots-tag')).toBe('noindex')
    const html = await res.text()
    const script = /<script[^>]+src="([^"]+)"/.exec(html)
    expect(script).not.toBeNull()
    const asset = await fetch(new URL(script![1], `${base}/admin`))
    expect(asset.status).toBe(200)
  })

  it('同一端口提供主页、英文页面和受保护接口', async () => {
    expect((await fetch(`${base}/`)).status).toBe(200)
    const en = await fetch(`${base}/en`, { redirect: 'manual' })
    expect([301, 308]).toContain(en.status)
    expect(en.headers.get('location')).toBe('/en/')
    expect((await fetch(`${base}/en/`)).status).toBe(200)
    const health = await fetch(`${base}/api/health`)
    expect(await health.json()).toEqual({ ok: true })
    expect((await fetch(`${base}/api/admin/overview`)).status).toBe(401)
    expect((await fetch(`${base}/api/admin/users`)).status).toBe(401)
  })

  it('错误路径返回 404，接口响应禁用缓存', async () => {
    const health = await fetch(`${base}/api/health`)
    expect(health.headers.get('cache-control')).toBe('no-store')
    expect((await fetch(`${base}/unknown-page`)).status).toBe(404)
    expect((await fetch(`${base}/api/unknown`)).status).toBe(404)
  })
})
