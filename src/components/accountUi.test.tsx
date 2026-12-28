// @vitest-environment jsdom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AccountSession, AccountUser } from '../types'
import { useAccount } from '../lib/account'
import { useAppPage } from '../lib/appNavigation'
import { useSiteSettings } from '../lib/siteSettings'
import { useStore } from '../store'
import AuthModal from './AuthModal'
import Header from './Header'
import SettingsModal from './SettingsModal'
import UserManagement from './admin/UserManagement'

const user: AccountUser = { id: 'admin', email: 'admin@example.com', name: '管理员', role: 'admin', status: 'active', createdAt: 1 }
const session: AccountSession = { user, csrfToken: 'csrf-token', bootstrapRequired: false }
const site = { name: '测试站点', announcement: '', allowRegistration: true }
const initialAccount = useAccount.getState()
const initialStore = useStore.getState()
const initialSite = useSiteSettings.getState()
const initialPage = useAppPage.getState()
let root: Root
let app: HTMLDivElement
let dialogs: HTMLDivElement

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(site)))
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
  vi.unstubAllGlobals()
})

function editInput(input: HTMLInputElement, value: string) {
  act(() => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('从账号设置打开登录弹窗，Escape 只关闭顶层弹窗，登录后共享账号状态', async () => {
  await act(async () => {
    useStore.getState().setShowSettings(true)
    root.render(<><SettingsModal /><AuthModal /></>)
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
  expect(dialogs.querySelector('[role="alert"]')?.textContent).toBe('邮箱或密码不正确')
  expect(dialogs.children).toHaveLength(2)

  vi.mocked(fetch).mockResolvedValueOnce(Response.json(session))
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(dialogs.children).toHaveLength(1)
  expect(dialogs.textContent).toContain(user.email)
  expect(dialogs.textContent).toContain('进入管理后台')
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

it.each(['api', 'agent', 'sync', 'data'] as const)('未登录时隐藏私有设置，%s 快捷入口回到账号', async (tab) => {
  await act(async () => {
    useStore.getState().setShowSettings(true, tab)
    root.render(<SettingsModal />)
  })
  expect(Array.from(dialogs.querySelectorAll('nav button')).map((button) => button.textContent)).toEqual(['账号', '习惯配置', '外观配置', '关于'])
  expect(dialogs.querySelector('section[aria-label="账号"]')).not.toBeNull()
  expect(dialogs.querySelector('input')).toBeNull()
  expect(dialogs.querySelector('nav button svg circle')).not.toBeNull()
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

it('登录和注册共用弹窗，注册请求期间阻止关闭，成功后关闭弹窗', async () => {
  await act(async () => {
    useAccount.getState().openAuth('login')
    root.render(<AuthModal />)
  })
  act(() => Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '没有账号？注册')!.click())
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

it.each([
  { email: '', password: '', mode: 'login' as const, error: '请输入邮箱' },
  { email: 'invalid', password: 'a-valid-password', mode: 'login' as const, error: '请输入有效的邮箱地址' },
  { email: 'member@example.com', password: '', mode: 'login' as const, error: '请输入密码' },
  { email: 'member@example.com', password: 'short', mode: 'register' as const, error: '12–128 字符' },
])('登录注册使用页面校验提示：$error', async (value) => {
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
  expect(dialogs.querySelector('[role="alert"]')?.textContent).toBe(value.error)
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).startsWith('/api/auth/'))).toBe(false)
})

it('用户编辑在弹窗中进行，取消保留列表，保存自身名称更新共享会话', async () => {
  let updated = user
  vi.mocked(fetch).mockImplementation(async (_input, opts) => {
    if (opts?.method === 'POST') {
      updated = { ...user, name: '新名称' }
      return Response.json(updated)
    }
    return Response.json({ items: [updated], total: 1, page: 1, pageSize: 20 })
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

it('过期会话退出时清除本地账号，用户可以再次登录', async () => {
  useAccount.setState({ session })
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'unauthorized' }, { status: 401 }))
  await useAccount.getState().logout()
  expect(useAccount.getState().session).toBeNull()
  expect(useAccount.getState().busy).toBe(false)
  expect(useAccount.getState().error).toBe('')
})

it('用户列表可快捷停用和启用，请求期间阻止重复操作并禁止停用自己', async () => {
  let updated: AccountUser = { ...user, id: 'member', email: 'member@example.com', role: 'user' }
  vi.mocked(fetch).mockImplementation(async () => Response.json({ items: [user, updated], total: 2, page: 1, pageSize: 20 }))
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
  updated = { ...updated, status: 'active' }
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(updated))
  await act(async () => enable.click())
  expect(app.querySelector<HTMLButtonElement>('button[aria-label="停用 member@example.com"]')?.disabled).toBe(false)
  expect(fetch).toHaveBeenCalledWith('/api/admin/users/member', expect.objectContaining({ body: JSON.stringify({ name: updated.name, role: 'user', status: 'active' }) }))
})

it('快捷停用失败保留用户状态并显示服务端错误', async () => {
  const member: AccountUser = { ...user, id: 'member', email: 'member@example.com' }
  vi.mocked(fetch).mockResolvedValue(Response.json({ items: [member], total: 1, page: 1, pageSize: 20 }))
  await act(async () => root.render(<UserManagement session={session} refresh={0} onSessionChange={vi.fn()} />))
  const disable = app.querySelector<HTMLButtonElement>('button[aria-label="停用 member@example.com"]')!
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'last_admin' }, { status: 403 }))
  await act(async () => disable.click())
  expect(app.querySelector('[role="alert"]')?.textContent).toBe('需要保留至少一个正常的管理员')
  expect(disable.disabled).toBe(false)
  expect(app.querySelector('tbody')?.textContent).toContain('正常')
  expect(app.querySelector('button[aria-label="启用 member@example.com"]')).toBeNull()
})
