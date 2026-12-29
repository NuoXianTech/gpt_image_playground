// @vitest-environment jsdom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AccountSession, SiteSettings } from '../../types'
import { setLanguage } from '../../lib/i18n'
import { useSiteSettings } from '../../lib/siteSettings'
import { useStore } from '../../store'
import SiteSettingsTab from './SiteSettingsTab'

const session: AccountSession = { user: { id: 'admin', email: 'admin@example.com', name: '管理员', role: 'admin', status: 'active', createdAt: 1 }, csrfToken: 'csrf-token', bootstrapRequired: false }
const initialSite = useSiteSettings.getState()
const initialStore = useStore.getState()
let settings: SiteSettings
let root: Root
let app: HTMLDivElement

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  setLanguage('zh-CN')
  settings = { name: 'Site', allowRegistration: true, emailEnabled: true, requireEmailVerification: false, dailyCredits: 10, generationConcurrency: 16, userGenerationConcurrency: 4, imageRetentionHours: 24, preferredChannelId: '', availableConfigurations: [{ id: 'first', name: '配置一' }, { id: 'second', name: '配置二' }], smtp: { host: 'smtp.example.com', port: 587, secure: false, username: 'mail-user', from: 'sender@example.com', hasPassword: true } }
  vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
    if (url === '/api/admin/mail/test') return Response.json({ ok: true })
    if (opts?.method === 'POST') settings = { ...JSON.parse(opts.body as string), emailEnabled: true }
    return Response.json(settings)
  }))
  app = document.createElement('div')
  document.body.append(app)
  root = createRoot(app)
})

afterEach(() => {
  act(() => root.unmount())
  app.remove()
  useSiteSettings.setState(initialSite, true)
  useStore.setState(initialStore, true)
  vi.unstubAllGlobals()
})

function editInput(input: HTMLInputElement, value: string) {
  act(() => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('生图并发复用有界输入，越界恢复原值，两个上限随网站设置保存', async () => {
  await act(async () => root.render(<SiteSettingsTab session={session} refresh={0} onSessionChange={vi.fn()} />))
  const total = app.querySelector<HTMLInputElement>('input[aria-label="全站生图并发"]')!
  const personal = app.querySelector<HTMLInputElement>('input[aria-label="单用户生图并发"]')!
  expect(total.value).toBe('16')
  expect(personal.value).toBe('4')
  expect(total.classList.contains('input-field')).toBe(true)
  editInput(total, '0')
  act(() => total.blur())
  expect(total.value).toBe('16')
  editInput(personal, '1001')
  act(() => personal.blur())
  expect(personal.value).toBe('4')
  editInput(total, '2')
  act(() => total.blur())
  editInput(personal, '1')
  act(() => personal.blur())
  await act(async () => app.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(JSON.parse(vi.mocked(fetch).mock.calls.find(([, opts]) => opts?.method === 'POST')![1]!.body as string)).toMatchObject({ generationConcurrency: 2, userGenerationConcurrency: 1 })
  expect(app.textContent).toContain('已保存')
})

it('首选配置复用设置下拉框，选择后随网站设置保存', async () => {
  await act(async () => root.render(<SiteSettingsTab session={session} refresh={0} onSessionChange={vi.fn()} />))
  expect(app.textContent).toContain('首选配置')
  const trigger = Array.from(app.querySelectorAll<HTMLElement>('.cursor-pointer')).find((el) => el.textContent === '首个可用配置')!
  act(() => trigger.click())
  act(() => (app.querySelector('[data-option-value="second"]') as HTMLElement).click())
  expect(app.textContent).toContain('配置二')
  await act(async () => app.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(JSON.parse(vi.mocked(fetch).mock.calls.find(([, opts]) => opts?.method === 'POST')![1]!.body as string).preferredChannelId).toBe('second')
})

it('测试邮件使用已保存配置，改动后先保存，更换收件邮箱不使配置变脏', async () => {
  await act(async () => root.render(<SiteSettingsTab session={session} refresh={0} onSessionChange={vi.fn()} />))
  const send = Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '发送测试邮件')!
  expect(send.disabled).toBe(false)
  const host = app.querySelector<HTMLInputElement>('input[placeholder="smtp.example.com"]')!
  editInput(host, 'other.example.com')
  expect(send.disabled).toBe(true)
  await act(async () => app.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(send.disabled).toBe(false)
  const emails = app.querySelectorAll<HTMLInputElement>('input[type="email"]')
  const recipient = emails[emails.length - 1]
  editInput(recipient, 'test@example.com')
  expect(send.disabled).toBe(false)
  await act(async () => send.click())
  expect(fetch).toHaveBeenLastCalledWith('/api/admin/mail/test', expect.objectContaining({ body: JSON.stringify({ email: 'test@example.com', language: 'zh-CN' }), headers: expect.objectContaining({ 'X-CSRF-Token': 'csrf-token' }) }))
  expect(app.textContent).toContain('测试邮件已提交')
})

it('注册验证开关需要保存，失败时显示错误并保留配置', async () => {
  const change = vi.fn()
  await act(async () => root.render(<SiteSettingsTab session={session} refresh={0} onSessionChange={change} />))
  const toggle = app.querySelector<HTMLButtonElement>('[role="switch"][aria-label="注册时验证邮箱"]')!
  expect(toggle.parentElement?.parentElement?.querySelector('[data-selectable-text]')).toBeNull()
  act(() => toggle.click())
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  expect(Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '发送测试邮件')!.disabled).toBe(true)
  await act(async () => app.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(useSiteSettings.getState().settings?.requireEmailVerification).toBe(true)
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'mail_delivery_failed' }, { status: 502 }))
  await act(async () => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '发送测试邮件')!.click())
  expect(useStore.getState().toast?.message).toContain('邮件发送失败')
  expect(app.querySelector('[role="alert"]')).toBeNull()
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  expect(change).not.toHaveBeenCalled()
})

it('每日签到积分随网站设置保存，越界恢复原值，失败时保留输入', async () => {
  await act(async () => root.render(<SiteSettingsTab session={session} refresh={0} onSessionChange={vi.fn()} />))
  const input = app.querySelector<HTMLInputElement>('input[aria-label="每日签到积分"]')!
  expect(input.classList.contains('input-field')).toBe(true)
  editInput(input, '1000001')
  act(() => input.blur())
  expect(input.value).toBe('10')
  editInput(input, '0')
  act(() => input.blur())
  await act(async () => app.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  const saved = vi.mocked(fetch).mock.calls.find(([, opts]) => opts?.method === 'POST')!
  expect(saved[0]).toBe('/api/admin/settings')
  expect(JSON.parse(saved[1]!.body as string)).toMatchObject({ dailyCredits: 0, name: 'Site' })
  expect(saved[1]!.headers).toMatchObject({ 'X-CSRF-Token': session.csrfToken })
  expect(app.textContent).toContain('已保存')
  editInput(input, '15')
  act(() => input.blur())
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'server_error' }, { status: 500 }))
  await act(async () => app.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(input.value).toBe('15')
  expect(useStore.getState().toast?.message).toBe('服务暂时不可用，请稍后重试')
})
