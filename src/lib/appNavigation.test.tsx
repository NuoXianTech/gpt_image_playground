// @vitest-environment jsdom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AccountSession } from '../types'
import AuthModal from '../components/AuthModal'
import AdminApp from '../components/admin/AdminApp'
import { useAccount } from './account'
import { navigateApp, useAppNavigation, useAppPage } from './appNavigation'
import { useSiteSettings } from './siteSettings'

const session: AccountSession = {
  user: { id: 'admin', email: 'admin@example.com', name: '管理员', role: 'admin', status: 'active', createdAt: 1 },
  csrfToken: 'csrf-token',
  bootstrapRequired: false,
}
const anonymous: AccountSession = { user: null, csrfToken: null, bootstrapRequired: false }
const site = { name: '测试站点', announcement: '', allowRegistration: true, emailEnabled: false, requireEmailVerification: false }
const initialAccount = useAccount.getState()
const initialPage = useAppPage.getState()
const initialSite = useSiteSettings.getState()
const initialPath = window.location.href
let root: Root
let app: HTMLDivElement
let dialogs: HTMLDivElement

function NavigationApp() {
  const page = useAppNavigation()
  return <>{page === 'admin' ? <AdminApp /> : <main>生图首页</main>}<AuthModal /></>
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn(async (url) => Response.json(String(url) === '/api/site' ? site : { registeredUsers: 1, totalImages: 0, successRate: null, averageDurationMs: null, range: '24h', trend: [], checkins: [], generations: [], balances: [] })))
  window.history.replaceState(null, '', '/')
  useAccount.setState({ ...initialAccount, ready: true, session: anonymous }, true)
  useAppPage.setState({ page: 'playground', pendingAdmin: false })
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
  useAppPage.setState(initialPage, true)
  useSiteSettings.setState(initialSite, true)
  window.history.replaceState(null, '', initialPath)
  vi.unstubAllGlobals()
})

it('直接访问后台时等待会话，在未登录时留在首页并打开登录弹窗', async () => {
  window.history.replaceState(null, '', '/admin')
  useAppPage.setState({ pendingAdmin: true })
  useAccount.setState({ ready: false, session: null })
  let complete!: (response: Response) => void
  vi.mocked(fetch).mockReturnValueOnce(new Promise<Response>((resolve) => { complete = resolve }))
  act(() => root.render(<NavigationApp />))
  expect(app.textContent).toBe('生图首页')
  expect(dialogs.children).toHaveLength(0)
  expect(fetch).toHaveBeenCalledWith('/api/auth/session', expect.anything())
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).startsWith('/api/admin/'))).toBe(false)
  await act(async () => complete(Response.json(anonymous)))
  expect(window.location.pathname).toBe('/')
  expect(app.textContent).toBe('生图首页')
  expect(dialogs.querySelector('h2')?.textContent).toBe('登录')
  expect(app.querySelector('h1')).toBeNull()
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).startsWith('/api/admin/'))).toBe(false)
})

it('直接访问后台时已登录的管理员正常进入后台', async () => {
  window.history.replaceState(null, '', '/admin')
  useAppPage.setState({ pendingAdmin: true })
  useAccount.setState({ ready: false, session: null })
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(session))
  await act(async () => root.render(<NavigationApp />))
  expect(window.location.pathname).toBe('/admin')
  expect(app.querySelector('main[aria-label="管理后台"]')).not.toBeNull()
  expect(app.querySelector('h1')).toBeNull()
  expect(app.querySelector('nav[aria-label="后台导航"]')).not.toBeNull()
  expect(app.querySelector('nav[aria-label="后台导航"]')?.textContent).not.toContain('积分管理')
  expect(dialogs.children).toHaveLength(0)
  expect(fetch).toHaveBeenCalledWith('/api/admin/overview?range=24h', expect.anything())
})

it('后台登录弹窗保留目标，切换登录注册模式后成功登录进入后台', async () => {
  await act(async () => root.render(<NavigationApp />))
  act(() => navigateApp('admin'))
  expect(window.location.pathname).toBe('/')
  expect(app.textContent).toBe('生图首页')
  act(() => Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '注册账号')!.click())
  expect(useAppPage.getState().pendingAdmin).toBe(true)
  expect(dialogs.querySelector('h2')?.textContent).toBe('注册')
  await act(async () => useAccount.getState().setSession(session))
  expect(window.location.pathname).toBe('/admin')
  expect(app.querySelector('main[aria-label="管理后台"]')).not.toBeNull()
  expect(dialogs.children).toHaveLength(0)
  expect(useAppPage.getState().pendingAdmin).toBe(false)
})

it('取消后台登录后不会重复弹窗，随后从首页登录仍留在首页', async () => {
  await act(async () => root.render(<NavigationApp />))
  act(() => navigateApp('admin'))
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
  expect(useAccount.getState().authMode).toBeNull()
  expect(useAppPage.getState().pendingAdmin).toBe(false)
  act(() => useAccount.getState().openAuth('login'))
  await act(async () => useAccount.getState().setSession(session))
  expect(window.location.pathname).toBe('/')
  expect(app.textContent).toBe('生图首页')
  expect(dialogs.children).toHaveLength(0)
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).startsWith('/api/admin/'))).toBe(false)
})

it('浏览器历史跳转到后台时使用同一登录拦截', async () => {
  await act(async () => root.render(<NavigationApp />))
  act(() => {
    window.history.pushState(null, '', '/admin')
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  expect(window.location.pathname).toBe('/')
  expect(app.textContent).toBe('生图首页')
  expect(dialogs.querySelector('h2')?.textContent).toBe('登录')
  act(() => {
    window.history.pushState(null, '', '/')
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  expect(useAppPage.getState().pendingAdmin).toBe(false)
})

it('后台会话过期时卸载后台，回到首页并打开登录弹窗', async () => {
  useAccount.setState({ session })
  useAppPage.setState({ page: 'admin' })
  window.history.replaceState(null, '', '/admin')
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'unauthorized' }, { status: 401 }))
  await act(async () => root.render(<NavigationApp />))
  expect(window.location.pathname).toBe('/')
  expect(app.textContent).toBe('生图首页')
  expect(app.querySelector('h1')).toBeNull()
  expect(dialogs.querySelector('h2')?.textContent).toBe('登录')
  expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).startsWith('/api/admin/'))).toHaveLength(1)
})

it('登录的普通用户不能请求后台数据', async () => {
  useAccount.setState({ session: { ...session, user: { ...session.user!, role: 'user' } } })
  useAppPage.setState({ pendingAdmin: true })
  window.history.replaceState(null, '', '/admin')
  await act(async () => root.render(<NavigationApp />))
  expect(app.querySelector('[role="alert"]')?.textContent).toBe('此账号没有管理员权限')
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).startsWith('/api/admin/'))).toBe(false)
})
