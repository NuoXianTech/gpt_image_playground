// @vitest-environment jsdom

import { act } from 'react'
import { createPortal } from 'react-dom'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AccountSession, AccountUser } from '../types'
import { useAccount } from '../lib/account'
import { useAppPage } from '../lib/appNavigation'
import { useSiteSettings } from '../lib/siteSettings'
import { buildExportZip, readExportZip } from '../lib/exportZip'
import { useStore } from '../store'
import AuthModal from './AuthModal'
import Header from './Header'
import SettingsModal from './SettingsModal'
import ImageManagement from './admin/ImageManagement'
import UserManagement from './admin/UserManagement'
import Toast from './Toast'

const user: AccountUser = { id: 'admin', email: 'admin@example.com', name: '管理员', role: 'admin', status: 'active', createdAt: 1 }
const session: AccountSession = { user, csrfToken: 'csrf-token', bootstrapRequired: false }
const site = { name: '测试站点', announcement: '', allowRegistration: true, emailEnabled: false, requireEmailVerification: false }
const credits = { balance: 0, dailyCredits: 10, timeZone: 'Asia/Shanghai', checkedIn: false, today: '2026-12-28', nextCheckinAt: Date.now() + 60000 }
const initialAccount = useAccount.getState()
const initialStore = useStore.getState()
const initialSite = useSiteSettings.getState()
const initialPage = useAppPage.getState()
const initialPath = window.location.href
let root: Root
let app: HTMLDivElement
let dialogs: HTMLDivElement

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn(async (url) => Response.json(url === '/api/account/credits' ? credits : url === '/api/account/generation' ? { activeRequests: 0, generationConcurrency: 4 } : site)))
  window.history.replaceState(null, '', '/')
  useAccount.setState({ ...initialAccount, ready: true, session: { user: null, csrfToken: null, bootstrapRequired: false } }, true)
  useSiteSettings.setState({ settings: site })
  app = document.createElement('div')
  app.id = 'app-layer'
  dialogs = document.createElement('div')
  dialogs.id = 'app-dialogs'
  document.body.append(app, dialogs)
  root = createRoot(app)
})

afterEach(() => {
  act(() => root.unmount())
  app.remove()
  dialogs.remove()
  useAccount.setState(initialAccount, true)
  useStore.setState(initialStore, true)
  useSiteSettings.setState(initialSite, true)
  useAppPage.setState(initialPage, true)
  window.history.replaceState(null, '', initialPath)
  vi.unstubAllGlobals()
})

function editInput(input: HTMLInputElement, value: string) {
  act(() => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('站点图片详情使用独立的服务器图片，确认删除不修改本地画廊', async () => {
  const item = { id: 'photo', email: 'user@example.com', channel: '站点配置', model: 'test-model', format: 'png', prompt: '山顶日落', width: 800, height: 600, bytes: 15000, createdAt: Date.now(), expiresAt: Date.now() + 3600000 }
  const tasks = useStore.getState().tasks
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ items: [item], page: 1, pageSize: 20, total: 1 }))
  await act(async () => root.render(<ImageManagement session={session} refresh={0} />))
  expect(app.querySelector('img')?.getAttribute('src')).toBe('/api/images/photo?thumbnail=1')
  act(() => app.querySelector('button')!.click())
  expect(dialogs.querySelector('.modal-panel img')?.getAttribute('src')).toBe('/api/images/photo')
  expect(dialogs.textContent).toContain(item.prompt)
  expect(dialogs.textContent).not.toContain('复用设置')
  act(() => Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '删除图片')!.click())
  expect(fetch).toHaveBeenCalledTimes(1)
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ok: true })).mockResolvedValueOnce(Response.json({ items: [], page: 1, pageSize: 20, total: 0 }))
  await act(async () => { await useStore.getState().confirmDialog!.action!(false) })
  expect(fetch).toHaveBeenCalledWith('/api/admin/images/photo/delete', expect.objectContaining({ method: 'POST', headers: expect.objectContaining({ 'X-CSRF-Token': session.csrfToken }) }))
  expect(dialogs.querySelector('.modal-panel')).toBeNull()
  expect(app.querySelector('img')).toBeNull()
  expect(useStore.getState().tasks).toBe(tasks)
})

it('从账号设置打开登录弹窗，Escape 只关闭顶层弹窗，登录后共享账号状态', async () => {
  await act(async () => {
    useStore.getState().setShowSettings(true)
    root.render(<><SettingsModal /><AuthModal />{createPortal(<Toast />, document.body)}</>)
  })
  const login = Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '登录')!
  expect(dialogs.textContent).toContain('请登录或注册')
  const account = dialogs.querySelector('section[aria-label="账号"]')!
  expect(account.querySelector('h4')).toBeNull()
  expect(account.querySelector('svg[aria-hidden="true"] circle')).not.toBeNull()
  expect(dialogs.querySelector('[aria-label="API URL"]')).toBeNull()
  act(() => login.click())
  expect(dialogs.children).toHaveLength(2)
  expect(dialogs.firstElementChild?.hasAttribute('inert')).toBe(true)
  expect(document.activeElement).toBe(dialogs.querySelector('input[type="email"]'))
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
  expect(dialogs.children).toHaveLength(1)
  expect(useStore.getState().showSettings).toBe(true)
  expect(dialogs.firstElementChild?.hasAttribute('inert')).toBe(false)

  act(() => login.click())
  editInput(dialogs.querySelector<HTMLInputElement>('input[type="email"]')!, user.email)
  editInput(dialogs.querySelector<HTMLInputElement>('input[type="password"]')!, 'a-valid-password')
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'invalid_credentials' }, { status: 401 }))
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(useStore.getState().toast?.message).toBe('邮箱或密码不正确')
  expect(document.body.querySelector('[role="alert"]')?.textContent).toBe('邮箱或密码不正确')
  expect(dialogs.querySelector('[role="alert"]')).toBeNull()
  expect(dialogs.children).toHaveLength(2)

  vi.mocked(fetch).mockResolvedValueOnce(Response.json(session))
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(dialogs.children).toHaveLength(1)
  expect(dialogs.textContent).toContain(user.email)
  expect(dialogs.querySelector('nav')?.textContent).toContain('管理后台')
  expect(dialogs.querySelector('section[aria-label="账号"]')?.textContent).not.toContain('管理后台')
  expect(useAccount.getState().session).toEqual(session)
  expect(app.hasAttribute('inert')).toBe(true)
})

it('Header 在设置右侧显示登录注册入口，API 快捷入口仅在登录后可用', async () => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })))
  await act(async () => root.render(<><Header /><SettingsModal /><AuthModal /></>))
  const header = app.querySelector('header')!
  const settings = header.querySelector<HTMLButtonElement>('button[aria-label="设置"]')!
  const auth = Array.from(header.querySelectorAll('button')).find((button) => button.textContent === '登录 / 注册')!
  expect(Array.from(header.querySelectorAll('button')).indexOf(auth)).toBeGreaterThan(Array.from(header.querySelectorAll('button')).indexOf(settings))
  act(() => settings.click())
  expect(dialogs.textContent).toContain('请登录或注册')
  expect(dialogs.querySelector('[aria-label="API URL"]')).toBeNull()
  act(() => useStore.getState().setShowSettings(false))
  act(() => useStore.getState().setShowSettings(true, 'api'))
  expect(dialogs.querySelector('[aria-label="API URL"]')).toBeNull()
  expect(dialogs.textContent).toContain('请登录或注册')
  act(() => useStore.getState().setShowSettings(false))
  act(() => settings.click())
  expect(dialogs.querySelector('[aria-label="API URL"]')).toBeNull()
  act(() => useStore.getState().setShowSettings(false))
  act(() => auth.click())
  expect(dialogs.querySelector('h2')?.textContent).toBe('登录')
  act(() => useAccount.getState().setSession(session))
  expect(header.textContent).not.toContain('登录 / 注册')
  act(() => useStore.getState().setShowSettings(true, 'api'))
  expect(dialogs.querySelector('[aria-label="API URL"]')).not.toBeNull()
})

it.each(['credits', 'api', 'agent', 'sync', 'data'] as const)('未登录时隐藏私有设置，%s 快捷入口回到账号', async (tab) => {
  await act(async () => {
    useStore.getState().setShowSettings(true, tab)
    root.render(<SettingsModal />)
  })
  expect(Array.from(dialogs.querySelectorAll('nav button')).map((button) => button.textContent)).toEqual(['账号', '习惯配置', '外观配置', '关于'])
  expect(dialogs.querySelector('section[aria-label="账号"]')).not.toBeNull()
  expect(dialogs.querySelector('input')).toBeNull()
  expect(dialogs.querySelector('nav button svg circle')).not.toBeNull()
  expect(dialogs.querySelector('nav [role="separator"]')).toBeNull()
})

it('网站设置加载期间不会展示未登录用户的私有配置', async () => {
  useSiteSettings.setState({ settings: null })
  await act(async () => {
    useStore.getState().setShowSettings(true, 'api')
    root.render(<SettingsModal />)
  })
  expect(Array.from(dialogs.querySelectorAll('nav button')).map((button) => button.textContent)).toEqual(['习惯配置', '外观配置', '关于'])
  expect(dialogs.querySelector('[aria-label="API URL"]')).toBeNull()
  act(() => useSiteSettings.setState({ settings: site }))
  expect(dialogs.textContent).toContain('请登录或注册')
})

it('登录后恢复私有设置，在配置页退出账号时立即回到账号', async () => {
  await act(async () => {
    useAccount.getState().setSession(session)
    useStore.getState().setShowSettings(true, 'api')
    root.render(<SettingsModal />)
  })
  const tabs = Array.from(dialogs.querySelectorAll('nav button')).map((button) => button.textContent)
  expect(tabs).toContain('API 配置')
  expect(tabs).toContain('Agent 配置')
  expect(tabs).toContain('云同步')
  expect(tabs).toContain('数据管理')
  expect(dialogs.querySelector('[aria-label="API URL"]')).not.toBeNull()
  act(() => useAccount.getState().setSession(null))
  expect(dialogs.querySelector('[aria-label="API URL"]')).toBeNull()
  expect(dialogs.textContent).toContain('请登录或注册')
  expect(dialogs.querySelectorAll('nav button')).toHaveLength(4)
})

it.each(['user', 'admin'] as const)('账号下方显示积分，关于后显示已登录操作并用分隔线隔开：%s', async (role) => {
  await act(async () => {
    useAccount.getState().setSession({ ...session, user: { ...user, role } })
    useStore.getState().setShowSettings(true)
    root.render(<SettingsModal />)
  })
  const labels = Array.from(dialogs.querySelectorAll('nav button')).map((button) => button.textContent)
  expect(labels.slice(0, 2)).toEqual(['账号', '积分'])
  expect(labels.slice(role === 'admin' ? -3 : -2)).toEqual(role === 'admin' ? ['关于', '管理后台', '退出登录'] : ['关于', '退出登录'])
  const separators = dialogs.querySelectorAll('nav [role="separator"]')
  expect(separators).toHaveLength(1)
  expect(separators[0].previousElementSibling?.textContent).toBe('关于')
  expect(separators[0].nextElementSibling?.textContent).toBe(role === 'admin' ? '管理后台' : '退出登录')
  const account = dialogs.querySelector('section[aria-label="账号"]')!
  expect(account.textContent).not.toContain('积分余额')
  expect(account.textContent).not.toContain('退出登录')
  expect(vi.mocked(fetch).mock.calls.some(([url]) => url === '/api/account/credits')).toBe(false)
  await act(async () => Array.from(dialogs.querySelectorAll<HTMLButtonElement>('nav button')).find((button) => button.textContent === '积分')!.click())
  expect(dialogs.querySelector('section[aria-label="积分"]')?.textContent).toContain('积分余额')
  expect(dialogs.querySelector('section[aria-label="账号"]')).toBeNull()
  expect(dialogs.querySelector('nav button[aria-current="page"]')?.textContent).toBe('积分')
  act(() => useAccount.getState().setSession(null))
  expect(Array.from(dialogs.querySelectorAll('nav button')).map((button) => button.textContent)).toEqual(['账号', '习惯配置', '外观配置', '关于'])
  expect(dialogs.querySelector('section[aria-label="积分"]')).toBeNull()
  expect(dialogs.querySelector('nav [role="separator"]')).toBeNull()
  expect(dialogs.textContent).toContain('请登录或注册')
})

it('侧栏退出登录保存配置草稿，请求期间阻止重复操作，退出后隐藏私有入口', async () => {
  await act(async () => {
    useAccount.getState().setSession(session)
    useStore.getState().setShowSettings(true, 'api')
    root.render(<SettingsModal />)
  })
  editInput(dialogs.querySelector<HTMLInputElement>('input[aria-label="API URL"]')!, 'https://configured.example.com/v1')
  let complete!: (response: Response) => void
  vi.mocked(fetch).mockReturnValueOnce(new Promise<Response>((resolve) => { complete = resolve }))
  const logout = Array.from(dialogs.querySelectorAll<HTMLButtonElement>('nav button')).find((button) => button.textContent === '退出登录')!
  act(() => { logout.click(); logout.click() })
  expect(logout.disabled).toBe(true)
  expect(Array.from(dialogs.querySelectorAll<HTMLButtonElement>('nav button')).find((button) => button.textContent === '管理后台')?.disabled).toBe(true)
  const settings = useStore.getState().settings
  expect(settings.profiles.find((profile) => profile.id === settings.activeProfileId)?.baseUrl).toBe('https://configured.example.com/v1')
  expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/auth/logout')).toHaveLength(1)
  expect(fetch).toHaveBeenLastCalledWith('/api/auth/logout', expect.objectContaining({ body: '{}', headers: expect.objectContaining({ 'X-CSRF-Token': session.csrfToken }) }))
  await act(async () => complete(Response.json({ ok: true })))
  expect(useAccount.getState().session?.user).toBeNull()
  expect(dialogs.querySelector('input[aria-label="API URL"]')).toBeNull()
  expect(Array.from(dialogs.querySelectorAll('nav button')).map((button) => button.textContent)).toEqual(['账号', '习惯配置', '外观配置', '关于'])
})

it('侧栏管理后台保存配置草稿并关闭设置，后台内仍提供入口', async () => {
  await act(async () => {
    useAccount.getState().setSession(session)
    useStore.getState().setShowSettings(true, 'api')
    root.render(<SettingsModal />)
  })
  editInput(dialogs.querySelector<HTMLInputElement>('input[aria-label="API URL"]')!, 'https://admin.example.com/v1')
  act(() => Array.from(dialogs.querySelectorAll<HTMLButtonElement>('nav button')).find((button) => button.textContent === '管理后台')!.click())
  expect(useStore.getState().showSettings).toBe(false)
  expect(useAppPage.getState().page).toBe('admin')
  expect(window.location.pathname).toBe('/admin')
  const settings = useStore.getState().settings
  expect(settings.profiles.find((profile) => profile.id === settings.activeProfileId)?.baseUrl).toBe('https://admin.example.com/v1')
  expect(dialogs.children).toHaveLength(0)
  await act(async () => useStore.getState().setShowSettings(true))
  expect(dialogs.querySelector('nav')?.textContent).toContain('管理后台')
})

it('登录和注册共用弹窗，注册请求期间阻止关闭，成功后关闭弹窗', async () => {
  await act(async () => {
    useAccount.getState().openAuth('login')
    root.render(<AuthModal />)
  })
  act(() => Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '注册账号')!.click())
  expect(dialogs.querySelector('h2')?.textContent).toBe('注册')
  editInput(dialogs.querySelector<HTMLInputElement>('input[type="email"]')!, 'new@example.com')
  editInput(dialogs.querySelector<HTMLInputElement>('input[type="password"]')!, 'a-valid-password')
  let complete!: (response: Response) => void
  vi.mocked(fetch).mockReturnValueOnce(new Promise<Response>((resolve) => { complete = resolve }))
  act(() => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(dialogs.querySelector('fieldset')?.disabled).toBe(true)
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
  expect(dialogs.querySelector('[role="dialog"]')).not.toBeNull()
  expect(fetch).toHaveBeenLastCalledWith('/api/auth/register', expect.objectContaining({ method: 'POST', body: JSON.stringify({ email: 'new@example.com', password: 'a-valid-password' }) }))
  await act(async () => complete(Response.json({ ...session, user: { ...user, role: 'user', email: 'new@example.com' } })))
  expect(dialogs.children).toHaveLength(0)
  expect(app.hasAttribute('inert')).toBe(false)
})

it('注册邮箱验证复用输入框和按钮，发送后倒计时，提交包含验证码', async () => {
  useSiteSettings.setState({ settings: { ...site, emailEnabled: true, requireEmailVerification: true } })
  await act(async () => { useAccount.getState().openAuth('register'); root.render(<AuthModal />) })
  editInput(dialogs.querySelector<HTMLInputElement>('input[type="email"]')!, 'new@example.com')
  editInput(dialogs.querySelector<HTMLInputElement>('input[type="password"]')!, 'a-valid-password')
  const send = Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '获取验证码')!
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ok: true }))
  await act(async () => send.click())
  expect(send.disabled).toBe(true)
  expect(send.textContent).toContain('秒后重发')
  expect(useStore.getState().toast).toMatchObject({ type: 'success', message: expect.stringContaining('验证码已发送') })
  expect(dialogs.textContent).not.toContain('验证码已发送')
  expect(fetch).toHaveBeenLastCalledWith('/api/auth/email-code', expect.objectContaining({ body: JSON.stringify({ email: 'new@example.com', purpose: 'register', language: 'zh-CN' }) }))
  editInput(dialogs.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!, '12345678')
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(session))
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(fetch).toHaveBeenLastCalledWith('/api/auth/register', expect.objectContaining({ body: JSON.stringify({ email: 'new@example.com', password: 'a-valid-password', code: '12345678' }) }))
  expect(dialogs.children).toHaveLength(0)
})

it('忘记密码在共享弹窗中完成，发送提示不泄露账号，重置后返回登录', async () => {
  useSiteSettings.setState({ settings: { ...site, emailEnabled: true } })
  await act(async () => { useAccount.getState().openAuth('login'); root.render(<AuthModal />) })
  act(() => Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '忘记密码')!.click())
  expect(dialogs.querySelector('h2')?.textContent).toBe('重置密码')
  expect(dialogs.querySelector('form')?.noValidate).toBe(true)
  editInput(dialogs.querySelector<HTMLInputElement>('input[type="email"]')!, 'user@example.com')
  editInput(dialogs.querySelector<HTMLInputElement>('input[type="password"]')!, 'replacement-password')
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ok: true }))
  await act(async () => Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '获取验证码')!.click())
  expect(useStore.getState().toast?.message).toContain('如果该邮箱已注册且账号正常')
  expect(dialogs.textContent).not.toContain('如果该邮箱已注册且账号正常')
  editInput(dialogs.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!, '12345678')
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ok: true }))
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(fetch).toHaveBeenLastCalledWith('/api/auth/reset-password', expect.objectContaining({ body: JSON.stringify({ email: 'user@example.com', password: 'replacement-password', code: '12345678' }) }))
  expect(useStore.getState().toast?.message).toBe('密码已重置，请使用新密码登录')
  expect(useAccount.getState().session).toBeNull()
  expect(dialogs.querySelector('h2')?.textContent).toBe('登录')
})

it('账号设置验证邮箱，验证弹窗绑定已登录邮箱并携带 CSRF，关闭后刷新状态', async () => {
  let verified = false
  useSiteSettings.setState({ settings: { ...site, emailEnabled: true } })
  vi.mocked(fetch).mockImplementation(async (url) => {
    if (url === '/api/account/credits') return Response.json(credits)
    if (url === '/api/auth/email') return Response.json({ verified, available: true })
    if (url === '/api/auth/email/verify') verified = true
    return Response.json({ ok: true })
  })
  await act(async () => {
    useAccount.getState().setSession(session)
    useStore.getState().setShowSettings(true, 'account')
    root.render(<><SettingsModal /><AuthModal /></>)
  })
  expect(dialogs.textContent).toContain('邮箱未验证')
  act(() => Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '验证邮箱')!.click())
  const email = dialogs.querySelector<HTMLInputElement>('input[type="email"]')!
  expect(email.readOnly).toBe(true)
  expect(email.value).toBe(user.email)
  expect(dialogs.querySelector('input[type="password"]')).toBeNull()
  await act(async () => Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '获取验证码')!.click())
  expect(useStore.getState().toast?.message).toContain('验证码已发送')
  expect(dialogs.textContent).not.toContain('验证码已发送')
  editInput(dialogs.querySelector<HTMLInputElement>('input[autocomplete="one-time-code"]')!, '12345678')
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(fetch).toHaveBeenCalledWith('/api/auth/email/verify', expect.objectContaining({ body: JSON.stringify({ code: '12345678' }), headers: expect.objectContaining({ 'X-CSRF-Token': session.csrfToken }) }))
  expect(useStore.getState().toast).toMatchObject({ type: 'success', message: '邮箱已验证' })
  expect(Array.from(dialogs.querySelectorAll('span')).some((el) => el.textContent === '已验证')).toBe(true)
  expect(dialogs.children).toHaveLength(1)
})

it.each([
  { email: '', password: '', mode: 'login' as const, error: '请输入邮箱' },
  { email: 'invalid', password: 'a-valid-password', mode: 'login' as const, error: '请输入有效的邮箱地址' },
  { email: 'member@example.com', password: '', mode: 'login' as const, error: '请输入密码' },
  { email: 'member@example.com', password: 'short', mode: 'register' as const, error: '12–128 字符' },
])('登录注册使用 Toast 校验提示：$error', async (value) => {
  await act(async () => { useAccount.getState().openAuth(value.mode); root.render(<AuthModal />) })
  const form = dialogs.querySelector('form')!
  const email = dialogs.querySelector<HTMLInputElement>('input[type="email"]')!
  const password = dialogs.querySelector<HTMLInputElement>('input[type="password"]')!
  expect(form.noValidate).toBe(true)
  expect(email.required).toBe(false)
  expect(password.required).toBe(false)
  expect(password.minLength).toBe(-1)
  expect(email.validationMessage).toBe('')
  editInput(email, value.email)
  editInput(password, value.password)
  await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(useStore.getState().toast?.message).toBe(value.error)
  expect(dialogs.querySelector('[role="alert"]')).toBeNull()
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).startsWith('/api/auth/'))).toBe(false)
})

it('用户编辑在弹窗中进行，取消保留列表，保存自身名称更新共享会话', async () => {
  let updated = { ...user, generationConcurrency: null }
  vi.mocked(fetch).mockImplementation(async (_input, opts) => {
    if (opts?.method === 'POST') {
      updated = { ...user, name: '新名称', generationConcurrency: null }
      return Response.json(updated)
    }
    return Response.json({ items: [{ ...updated, balance: 25 }], total: 1, page: 1, pageSize: 20 })
  })
  const changeSession = vi.fn()
  await act(async () => root.render(<UserManagement session={session} refresh={0} onSessionChange={changeSession} />))
  const edit = Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '编辑')!
  act(() => edit.click())
  expect(dialogs.querySelector('h2')?.textContent).toBe('编辑用户')
  expect(app.querySelector('input:not([type="search"])')).toBeNull()
  expect(Array.from(dialogs.querySelectorAll('select')).every((select) => select.disabled)).toBe(true)
  expect(dialogs.querySelector('input[type="password"]')).toBeNull()
  editInput(dialogs.querySelector('input')!, '未保存的名称')
  act(() => Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '取消')!.click())
  expect(dialogs.children).toHaveLength(0)
  expect(app.querySelector('tbody')?.textContent).toContain(user.name)
  expect(vi.mocked(fetch).mock.calls.filter(([, opts]) => opts?.method === 'POST')).toHaveLength(0)

  act(() => edit.click())
  editInput(dialogs.querySelector('input')!, '新名称')
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(changeSession).toHaveBeenCalledWith({ ...session, user: updated })
  expect(dialogs.children).toHaveLength(0)
  expect(app.querySelector('tbody')?.textContent).toContain('新名称')
  expect(fetch).toHaveBeenCalledWith('/api/admin/users/admin', expect.objectContaining({ headers: expect.objectContaining({ 'X-CSRF-Token': session.csrfToken }) }))
})

it('用户编辑可指定和清除生图并发，复用有界输入且失败时保留填写值', async () => {
  let member = { ...user, id: 'member', role: 'user' as const, generationConcurrency: null as number | null }
  vi.mocked(fetch).mockImplementation(async (_url, opts) => {
    if (opts?.method === 'POST') member = { ...member, ...JSON.parse(opts.body as string) }
    return Response.json(opts?.method === 'POST' ? member : { items: [{ ...member, balance: 25 }], total: 1, page: 1, pageSize: 20 })
  })
  await act(async () => root.render(<UserManagement session={session} refresh={0} onSessionChange={vi.fn()} />))
  const edit = Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '编辑')!
  act(() => edit.click())
  const input = dialogs.querySelector<HTMLInputElement>('input[aria-label="生图并发"]')!
  expect(input.value).toBe('0')
  expect(input.classList.contains('input-field')).toBe(true)
  editInput(input, '1001')
  act(() => input.blur())
  expect(input.value).toBe('0')
  editInput(input, '8')
  act(() => input.blur())
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'server_error' }, { status: 500 }))
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(input.value).toBe('8')
  expect(useStore.getState().toast?.message).toBe('服务暂时不可用，请稍后重试')
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(member.generationConcurrency).toBe(8)
  act(() => edit.click())
  const saved = dialogs.querySelector<HTMLInputElement>('input[aria-label="生图并发"]')!
  expect(saved.value).toBe('8')
  editInput(saved, '0')
  act(() => saved.blur())
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(member.generationConcurrency).toBeNull()
})

it('账号只显示有效个人并发，重新聚焦时刷新，管理数据不随配置导出', async () => {
  let activeRequests = 1
  let generationConcurrency = 6
  vi.mocked(fetch).mockImplementation(async (url) => Response.json(url === '/api/account/generation' ? { activeRequests, generationConcurrency } : site))
  await act(async () => {
    useAccount.getState().setSession({ ...session, user: { ...user, generationConcurrency: 6 } } as AccountSession)
    useStore.getState().setShowSettings(true, 'account')
    root.render(<SettingsModal />)
  })
  const account = dialogs.querySelector('section[aria-label="账号"]')!
  const label = Array.from(account.querySelectorAll('span')).find((el) => el.textContent === '生图并发')!
  expect(label.nextElementSibling?.textContent).toBe('1/6')
  expect(account.textContent).not.toContain('全站')
  activeRequests = 0
  generationConcurrency = 4
  await act(async () => window.dispatchEvent(new Event('focus')))
  expect(label.nextElementSibling?.textContent).toBe('0/4')
  const { bytes } = await buildExportZip({
    options: { exportConfig: true }, exportedAt: Date.now(), settings: useStore.getState().settings,
    tasks: [], images: [], thumbnailsByImageId: new Map(), favoriteCollections: [], defaultFavoriteCollectionId: null, agentConversations: [],
  })
  const exported = JSON.stringify((await readExportZip(bytes)).manifest)
  for (const key of ['activeRequests', 'generationConcurrency', 'userGenerationConcurrency', 'csrfToken', user.email]) expect(exported).not.toContain(key)
  await act(async () => useAccount.getState().setSession(null))
  expect(dialogs.textContent).not.toContain('生图并发')
})

it('账号使用头像和分隔信息行，昵称图标打开复用弹窗，取消与失败保留资料，保存更新共享会话', async () => {
  await act(async () => {
    useAccount.getState().setSession(session)
    useStore.getState().setShowSettings(true, 'account')
    root.render(<SettingsModal />)
  })
  const account = dialogs.querySelector('section[aria-label="账号"]')!
  expect(account.querySelector('dl')).toBeNull()
  expect(account.querySelector('h3')?.textContent).toBe(user.name)
  expect(account.querySelector('svg[aria-hidden="true"] circle')).not.toBeNull()
  const edit = account.querySelector<HTMLButtonElement>('button[aria-label="修改昵称"]')!
  expect(edit.classList.contains('modal-close')).toBe(true)
  expect(edit.hasAttribute('title')).toBe(false)
  act(() => edit.click())
  expect(dialogs.children).toHaveLength(2)
  expect(dialogs.querySelector('h2')?.textContent).toBe('修改昵称')
  expect(dialogs.firstElementChild?.hasAttribute('inert')).toBe(true)
  const first = dialogs.querySelector<HTMLInputElement>('input[autocomplete="nickname"]')!
  expect(first.value).toBe(user.name)
  expect(document.activeElement).toBe(first)
  editInput(first, '未保存')
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
  expect(dialogs.children).toHaveLength(1)
  expect(account.querySelector('h3')?.textContent).toBe(user.name)
  act(() => edit.click())
  const input = dialogs.querySelector<HTMLInputElement>('input[autocomplete="nickname"]')!
  expect(input.value).toBe(user.name)
  expect(input.required).toBe(false)
  editInput(input, ' ')
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(useStore.getState().toast?.message).toBe('请输入昵称')
  expect(vi.mocked(fetch).mock.calls.some(([url]) => url === '/api/account/profile')).toBe(false)
  editInput(input, ' 测试昵称 ')
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'server_error' }, { status: 500 }))
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(input.value).toBe(' 测试昵称 ')
  expect(account.querySelector('h3')?.textContent).toBe(user.name)
  expect(useStore.getState().toast?.message).toBe('服务暂时不可用，请稍后重试')
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ...user, name: '测试昵称' }))
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(fetch).toHaveBeenCalledWith('/api/account/profile', expect.objectContaining({ body: JSON.stringify({ name: '测试昵称' }), headers: expect.objectContaining({ 'X-CSRF-Token': session.csrfToken }) }))
  expect(dialogs.children).toHaveLength(1)
  expect(account.querySelector('h3')?.textContent).toBe('测试昵称')
  expect(useAccount.getState().session).toEqual({ ...session, user: { ...user, name: '测试昵称' } })
})

it('昵称保存期间切换账号，迟到结果不会覆盖新账号资料', async () => {
  let finish!: (value: Response) => void
  vi.mocked(fetch).mockImplementation(async (url) => {
    if (url === '/api/account/profile') return new Promise<Response>((resolve) => { finish = resolve })
    return Response.json({ activeRequests: 0, generationConcurrency: 4 })
  })
  await act(async () => {
    useAccount.getState().setSession(session)
    useStore.getState().setShowSettings(true, 'account')
    root.render(<SettingsModal />)
  })
  act(() => dialogs.querySelector<HTMLButtonElement>('button[aria-label="修改昵称"]')!.click())
  editInput(dialogs.querySelector<HTMLInputElement>('input[autocomplete="nickname"]')!, '旧账号昵称')
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  const other = { ...session, user: { ...user, id: 'other', name: '另一个账号' } }
  await act(async () => useAccount.getState().setSession(other))
  await act(async () => finish(Response.json({ ...user, name: '旧账号昵称' })))
  expect(useAccount.getState().session).toEqual(other)
  expect(dialogs.children).toHaveLength(1)
  expect(dialogs.querySelector('section[aria-label="账号"] h3')?.textContent).toBe('另一个账号')
})

it('过期会话退出时清除本地账号，用户可以再次登录', async () => {
  useAccount.setState({ session })
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'unauthorized' }, { status: 401 }))
  await useAccount.getState().logout()
  expect(useAccount.getState().session).toBeNull()
  expect(useAccount.getState().busy).toBe(false)
  expect(useStore.getState().toast).toBeNull()
})

it('登录弹窗中的注册账号和忘记密码共用一行，注册仍可返回登录', async () => {
  useSiteSettings.setState({ settings: { ...site, emailEnabled: true } })
  await act(async () => { useAccount.getState().openAuth('login'); root.render(<AuthModal />) })
  const register = Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '注册账号')!
  const recover = Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '忘记密码')!
  expect(register.parentElement).toBe(recover.parentElement)
  expect(register.parentElement?.classList.contains('flex')).toBe(true)
  act(() => register.click())
  expect(dialogs.textContent).not.toContain('忘记密码')
  expect(Array.from(dialogs.querySelectorAll('button')).some((button) => button.textContent === '已有账号？登录')).toBe(true)
})

it('账号连接与退出失败使用共享 Toast，保留已登录账号', async () => {
  vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await useAccount.getState().load(true)
  expect(useStore.getState().toast).toMatchObject({ type: 'error', message: '无法连接服务，请检查网络后重试' })
  useAccount.getState().setSession(session)
  vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await useAccount.getState().logout()
  expect(useStore.getState().toast?.type).toBe('error')
  expect(useAccount.getState().session).toEqual(session)
  expect(useAccount.getState().busy).toBe(false)
})

it('用户列表可快捷停用和启用，请求期间阻止重复操作并禁止停用自己', async () => {
  let updated: AccountUser = { ...user, id: 'member', email: 'member@example.com', role: 'user' }
  vi.mocked(fetch).mockImplementation(async () => Response.json({ items: [{ ...user, balance: 0 }, { ...updated, balance: 25 }], total: 2, page: 1, pageSize: 20 }))
  await act(async () => root.render(<UserManagement session={session} refresh={0} onSessionChange={vi.fn()} />))
  const own = app.querySelector<HTMLButtonElement>(`button[aria-label="停用 ${user.email}"]`)!
  expect(own.disabled).toBe(true)
  const disable = app.querySelector<HTMLButtonElement>('button[aria-label="停用 member@example.com"]')!
  let complete!: (response: Response) => void
  vi.mocked(fetch).mockReturnValueOnce(new Promise<Response>((resolve) => { complete = resolve }))
  act(() => disable.click())
  expect(disable.disabled).toBe(true)
  expect(fetch).toHaveBeenLastCalledWith('/api/admin/users/member', expect.objectContaining({
    body: JSON.stringify({ name: updated.name, role: 'user', status: 'disabled' }),
    headers: expect.objectContaining({ 'X-CSRF-Token': session.csrfToken }),
  }))
  updated = { ...updated, status: 'disabled' }
  await act(async () => complete(Response.json(updated)))
  const enable = app.querySelector<HTMLButtonElement>('button[aria-label="启用 member@example.com"]')!
  expect(enable.disabled).toBe(false)
  expect(enable.closest('tr')?.textContent).toContain('停用')
  expect(enable.closest('tr')?.children[4].textContent).toBe('25')
  updated = { ...updated, status: 'active' }
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(updated))
  await act(async () => enable.click())
  expect(app.querySelector<HTMLButtonElement>('button[aria-label="停用 member@example.com"]')?.disabled).toBe(false)
  expect(fetch).toHaveBeenCalledWith('/api/admin/users/member', expect.objectContaining({ body: JSON.stringify({ name: updated.name, role: 'user', status: 'active' }) }))
})

it('快捷停用失败保留用户状态并显示服务端错误', async () => {
  const member: AccountUser = { ...user, id: 'member', email: 'member@example.com' }
  vi.mocked(fetch).mockResolvedValue(Response.json({ items: [{ ...member, balance: 25 }], total: 1, page: 1, pageSize: 20 }))
  await act(async () => root.render(<UserManagement session={session} refresh={0} onSessionChange={vi.fn()} />))
  const disable = app.querySelector<HTMLButtonElement>('button[aria-label="停用 member@example.com"]')!
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'last_admin' }, { status: 403 }))
  await act(async () => disable.click())
  expect(useStore.getState().toast?.message).toBe('需要保留至少一个正常的管理员')
  expect(disable.disabled).toBe(false)
  expect(app.querySelector('tbody')?.textContent).toContain('正常')
  expect(app.querySelector('button[aria-label="启用 member@example.com"]')).toBeNull()
})
