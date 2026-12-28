// @vitest-environment jsdom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AccountSession, CreditAccount, CreditUser } from '../types'
import { setLanguage } from '../lib/i18n'
import { useStore } from '../store'
import AccountCredits from './settings/AccountCredits'
import UserManagement from './admin/UserManagement'
import CreditHistory from './CreditHistory'

const session: AccountSession = { user: { id: 'admin', email: 'admin@example.com', name: '管理员', role: 'admin', status: 'active', createdAt: 1 }, csrfToken: 'csrf-token', bootstrapRequired: false }
const initialStore = useStore.getState()
let account: CreditAccount
let member: CreditUser
let root: Root
let app: HTMLDivElement
let dialogs: HTMLDivElement

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  setLanguage('zh-CN')
  account = { balance: 25, dailyCredits: 10, timeZone: 'Asia/Shanghai', checkedIn: false, today: '2026-12-28', nextCheckinAt: Date.now() + 60000 }
  member = { ...session.user!, id: 'member', email: 'member@example.com', role: 'user', balance: 25, generationConcurrency: null }
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    if (String(url).includes('/entries')) return Response.json({ items: [{ id: 1, userId: 'member', userEmail: member.email, actorEmail: session.user!.email, amount: 25, balanceAfter: 25, kind: 'adjustment', reason: '活动奖励', createdAt: 1 }], page: 1, pageSize: 20, total: 1 })
    if (String(url).startsWith('/api/admin/users?')) return Response.json({ items: [member], page: 1, pageSize: 20, total: 1 })
    return Response.json(account)
  }))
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
  useStore.setState(initialStore, true)
  vi.unstubAllGlobals()
})

function editInput(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  act(() => {
    input.focus()
    const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('账号签到更新余额，请求期间阻止重复点击，积分流水在子选项卡中展示', async () => {
  await act(async () => root.render(<AccountCredits session={session} onSessionChange={vi.fn()} />))
  expect(app.textContent).toContain('25')
  expect(app.textContent).toContain('每日签到领取 10 积分')
  const checkin = app.querySelector<HTMLButtonElement>('button.btn-primary')!
  let complete!: (response: Response) => void
  vi.mocked(fetch).mockReturnValueOnce(new Promise<Response>((resolve) => { complete = resolve }))
  act(() => { checkin.click(); checkin.click() })
  expect(checkin.disabled).toBe(true)
  expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === '/api/account/checkin')).toHaveLength(1)
  account = { ...account, balance: 35, checkedIn: true }
  await act(async () => complete(Response.json(account)))
  expect(checkin.textContent).toBe('今日已签到')
  expect(app.textContent).toContain('35')
  expect(useStore.getState().toast?.message).toBe('签到成功，获得 10 积分')
  expect(fetch).toHaveBeenCalledWith('/api/account/checkin', expect.objectContaining({ body: '{}', headers: expect.objectContaining({ 'X-CSRF-Token': session.csrfToken }) }))
  await act(async () => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '积分流水')!.click())
  expect(dialogs.children).toHaveLength(0)
  expect(app.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('积分流水')
  expect(app.textContent).toContain('活动奖励')
  expect(app.textContent).not.toContain(session.user!.email)
  expect(app.querySelectorAll('th')).toHaveLength(5)
  expect(app.querySelector('button.btn-primary')).toBeNull()
  await act(async () => Array.from(app.querySelectorAll('[role="tab"]')).find((button) => button.textContent === '每日签到')!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  expect(app.querySelector('button.btn-primary')?.textContent).toBe('今日已签到')
  expect(app.querySelector('table')).toBeNull()
})

it('重复签到后刷新状态，关闭签到时保留两个选项卡并隐藏领取提示与按钮', async () => {
  await act(async () => root.render(<AccountCredits session={session} onSessionChange={vi.fn()} />))
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'already_checked_in' }, { status: 409 }))
  account = { ...account, checkedIn: true }
  await act(async () => app.querySelector<HTMLButtonElement>('button.btn-primary')!.click())
  expect(useStore.getState().toast?.message).toBe('今日已签到，请明天再来')
  expect(app.querySelector('[role="alert"]')).toBeNull()
  expect(Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '今日已签到')?.disabled).toBe(true)
  account = { ...account, checkedIn: false, dailyCredits: 0 }
  await act(async () => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '刷新')!.click())
  expect(Array.from(app.querySelectorAll('[role="tab"]')).map((tab) => tab.textContent)).toEqual(['每日签到', '积分流水'])
  expect(app.textContent).not.toContain('每日签到已关闭')
  expect(app.textContent).not.toContain('每日签到领取')
  expect(app.querySelector('button.btn-primary')).toBeNull()
  expect(app.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('每日签到')
  expect(app.querySelector('table')).toBeNull()
  await act(async () => app.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1].click())
  expect(app.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('积分流水')
  expect(app.textContent).toContain('活动奖励')
  expect(app.textContent).toContain('积分余额')
})

it('后台调整积分使用弹窗，失败保留输入，重试复用请求 ID，成功刷新列表', async () => {
  await act(async () => root.render(<UserManagement session={session} refresh={0} onSessionChange={vi.fn()} />))
  expect(app.querySelector('input[aria-label="每日签到积分"]')).toBeNull()
  act(() => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '调整积分')!.click())
  const form = dialogs.querySelector('form')!
  expect(form.noValidate).toBe(true)
  await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(useStore.getState().toast?.message).toBe('请输入非零的变动积分并填写原因')
  const amount = dialogs.querySelector<HTMLInputElement>('input[type="number"]')!
  editInput(amount, '-30')
  act(() => amount.blur())
  editInput(dialogs.querySelector('textarea')!, '积分更正')
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'insufficient_credits' }, { status: 409 }))
  await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(useStore.getState().toast?.message).toBe('积分余额不足，请检查扣减数量')
  expect(dialogs.querySelector('textarea')?.value).toBe('积分更正')
  expect(dialogs.querySelector('[role="alert"]')).toBeNull()
  const failed = vi.mocked(fetch).mock.calls.find(([, opts]) => opts?.method === 'POST')!
  expect(JSON.parse(failed[1]!.body as string)).toMatchObject({ amount: -30, reason: '积分更正', requestId: expect.any(String) })
  member = { ...member, balance: 0 }
  await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  const posts = vi.mocked(fetch).mock.calls.filter(([, opts]) => opts?.method === 'POST')
  expect(posts[0][1]!.body).toBe(posts[1][1]!.body)
  expect(dialogs.children).toHaveLength(0)
  expect(app.querySelector('tbody tr')?.children[4].textContent).toBe('0')
})

it('后台查看指定用户和全部流水，共用同一表格并显示操作人', async () => {
  await act(async () => root.render(<UserManagement session={session} refresh={0} onSessionChange={vi.fn()} />))
  await act(async () => Array.from(app.querySelectorAll<HTMLButtonElement>('tbody button')).find((button) => button.textContent === '积分流水')!.click())
  expect(fetch).toHaveBeenCalledWith('/api/admin/credits/entries?page=1&userId=member', expect.anything())
  expect(dialogs.textContent).toContain(session.user!.email)
  expect(dialogs.querySelectorAll('th')).toHaveLength(7)
  act(() => (dialogs.querySelector('button[aria-label="关闭"]') as HTMLButtonElement).click())
  await act(async () => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '全部积分流水')!.click())
  expect(fetch).toHaveBeenCalledWith('/api/admin/credits/entries?page=1', expect.anything())
  expect(dialogs.textContent).toContain('活动奖励')
  expect(app.querySelectorAll('table')).toHaveLength(1)
})

it('积分会话过期清除账号并显示 Toast，英文流水文案完整', async () => {
  const change = vi.fn()
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'unauthorized' }, { status: 401 }))
  await act(async () => root.render(<AccountCredits session={session} onSessionChange={change} />))
  expect(change).toHaveBeenCalledWith(null)
  expect(useStore.getState().toast?.message).toBe('登录已过期，请重新登录')
  setLanguage('en')
  await act(async () => root.render(<CreditHistory admin onSessionChange={change} />))
  expect(app.textContent).toContain('Income')
  expect(app.textContent).toContain('Balance after change')
})

it.each([false, true])('个人与后台流水仅显示收入、支出，具体用途放在原因中：admin=%s', async (admin) => {
  const items = [
    { amount: 10, kind: 'checkin', reason: '' },
    { amount: -7, kind: 'generation', reason: '渠道A / GPT Image' },
    { amount: 3, kind: 'refund', reason: '渠道A / GPT Image' },
    { amount: -5, kind: 'adjustment', reason: '积分更正' },
    { amount: 5, kind: 'adjustment', reason: '活动奖励' },
  ].map((entry, idx) => ({ ...entry, id: idx + 1, userId: member.id, userEmail: member.email, actorEmail: session.user!.email, balanceAfter: 25, createdAt: 1 }))
  vi.mocked(fetch).mockResolvedValue(Response.json({ items, page: 1, pageSize: 20, total: items.length }))
  await act(async () => root.render(<CreditHistory admin={admin} onSessionChange={vi.fn()} />))
  const rows = () => Array.from(app.querySelectorAll('tbody tr')).map((row) => [row.children[admin ? 3 : 2].textContent, row.children[admin ? 4 : 3].textContent])
  expect(rows()).toEqual([
    ['收入', '每日签到'], ['支出', '生图 · 渠道A / GPT Image'], ['收入', '生图退款 · 渠道A / GPT Image'], ['支出', '积分更正'], ['收入', '活动奖励'],
  ])
  act(() => setLanguage('en'))
  expect(rows()).toEqual([
    ['Income', 'Daily check-in'], ['Expense', 'Generation · 渠道A / GPT Image'], ['Income', 'Generation refund · 渠道A / GPT Image'], ['Expense', '积分更正'], ['Income', '活动奖励'],
  ])
})

it('长生图原因复用截断文本和气泡，在原表格宽度内保留完整原因', async () => {
  const reason = '生图 · ' + 'very-long-model-name-'.repeat(15)
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ items: [{ id: 1, userId: 'member', amount: -5, balanceAfter: 20, kind: 'generation', reason: reason.slice(5), createdAt: 1 }], page: 1, pageSize: 20, total: 1 }))
  await act(async () => root.render(<CreditHistory onSessionChange={vi.fn()} />))
  const text = app.querySelector<HTMLElement>('td .truncate')!
  expect(text.textContent).toBe(reason)
  expect(text.classList.contains('max-w-40')).toBe(true)
  expect(text.closest('table')?.classList.contains('w-full')).toBe(true)
  Object.defineProperty(text, 'scrollWidth', { configurable: true, value: 1000 })
  Object.defineProperty(text, 'clientWidth', { configurable: true, value: 160 })
  const point = Object.getOwnPropertyDescriptor(document, 'elementFromPoint')
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => text })
  try {
    await act(async () => text.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    expect(document.body.querySelector('.fixed.pointer-events-none')?.textContent).toBe(reason)
  } finally {
    if (point) Object.defineProperty(document, 'elementFromPoint', point)
    else Reflect.deleteProperty(document, 'elementFromPoint')
  }
})
