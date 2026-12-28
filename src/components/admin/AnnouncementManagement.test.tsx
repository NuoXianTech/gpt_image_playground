// @vitest-environment jsdom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AccountSession, ManagedAnnouncement } from '../../types'
import { DEFAULT_ANNOUNCEMENTS } from '../../../server/defaultAnnouncements'
import { setLanguage } from '../../lib/i18n'
import { useStore } from '../../store'
import AnnouncementManagement from './AnnouncementManagement'

const session: AccountSession = { user: { id: 'admin', email: 'admin@example.com', name: '管理员', role: 'admin', status: 'active', createdAt: 1 }, csrfToken: 'csrf-token', bootstrapRequired: false }
const initialStore = useStore.getState()
let root: Root
let app: HTMLDivElement
let dialogs: HTMLDivElement

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(DEFAULT_ANNOUNCEMENTS)))
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  setLanguage('zh-CN')
  app = document.createElement('div')
  app.id = 'app-layer'
  dialogs = document.createElement('div')
  dialogs.id = 'app-dialogs'
  document.body.append(app, dialogs)
  root = createRoot(app)
})

afterEach(() => {
  act(() => root.unmount())
  setLanguage('zh-CN')
  app.remove()
  dialogs.remove()
  useStore.setState(initialStore, true)
  localStorage.clear()
  vi.unstubAllGlobals()
})

function editInput(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  act(() => {
    input.focus()
    const prototype = input instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('预览复用公告卡片，保留内置媒体且不会改变公告已读状态', async () => {
  await act(async () => root.render(<AnnouncementManagement session={session} refresh={0} onSessionChange={vi.fn()} />))
  act(() => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '预览')!.click())
  expect(dialogs.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe(DEFAULT_ANNOUNCEMENTS[0].title)
  expect(dialogs.querySelector('iframe')?.getAttribute('sandbox')).toBe('allow-scripts')
  expect(dialogs.textContent).toContain('知道了')
  expect(dialogs.querySelector('select, [role="combobox"]')).toBeNull()
  act(() => setLanguage('en'))
  expect(dialogs.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe(DEFAULT_ANNOUNCEMENTS[0].locales!.en.title)
  act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
  expect(dialogs.children).toHaveLength(0)
  expect(localStorage.getItem('dismissed-announcements')).toBeNull()
  expect(vi.mocked(fetch).mock.calls.every(([, opts]) => opts?.method === 'GET')).toBe(true)
})

it('新增公告在弹窗中保存，支持快捷停用和确认删除', async () => {
  let items = [...DEFAULT_ANNOUNCEMENTS]
  vi.mocked(fetch).mockImplementation(async (url, opts) => {
    if (opts?.method === 'POST') {
      const body = JSON.parse(opts.body as string)
      if (String(url).endsWith('/delete')) { items = items.filter((item) => item.id !== 'new'); return Response.json({ ok: true }) }
      if (String(url).endsWith('/new')) { items[0] = { ...items[0], enabled: body.enabled }; return Response.json(items[0]) }
      const item = { ...body, id: 'new', action: undefined, media: undefined } as ManagedAnnouncement
      items = [item, ...items]
      return Response.json(item)
    }
    return Response.json(items)
  })
  await act(async () => root.render(<AnnouncementManagement session={session} refresh={0} onSessionChange={vi.fn()} />))
  act(() => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '新增公告')!.click())
  expect(dialogs.querySelector('h2')?.textContent).toBe('新增公告')
  editInput(dialogs.querySelector('input')!, '维护通知')
  editInput(dialogs.querySelector('textarea')!, '请保存任务。')
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(dialogs.children).toHaveLength(0)
  expect(app.querySelectorAll('article')).toHaveLength(2)
  expect(fetch).toHaveBeenCalledWith('/api/admin/announcements', expect.objectContaining({ body: expect.stringContaining('维护通知'), headers: expect.objectContaining({ 'X-CSRF-Token': 'csrf-token' }) }))
  const row = app.querySelector('article')!
  await act(async () => Array.from(row.querySelectorAll('button')).find((button) => button.textContent === '停用')!.click())
  expect(row.textContent).toContain('已停用')
  expect(fetch).toHaveBeenCalledWith('/api/admin/announcements/new', expect.objectContaining({ body: JSON.stringify({ enabled: false }) }))
  act(() => Array.from(row.querySelectorAll('button')).find((button) => button.textContent === '删除')!.click())
  expect(useStore.getState().confirmDialog?.message).toContain('维护通知')
  expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/delete'))).toBe(false)
  await act(async () => { await useStore.getState().confirmDialog!.action?.(); useStore.getState().setConfirmDialog(null) })
  expect(app.querySelectorAll('article')).toHaveLength(1)
  expect(app.textContent).not.toContain('维护通知')
})

it('保存失败保留编辑弹窗，取消不会改动列表', async () => {
  await act(async () => root.render(<AnnouncementManagement session={session} refresh={0} onSessionChange={vi.fn()} />))
  act(() => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '编辑')!.click())
  editInput(dialogs.querySelector('input')!, '未保存的标题')
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'invalid_input' }, { status: 400 }))
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(dialogs.querySelector('[role="alert"]')?.textContent).toBe('请检查填写的内容')
  expect(dialogs.querySelector<HTMLInputElement>('input')?.value).toBe('未保存的标题')
  act(() => Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '取消')!.click())
  expect(dialogs.children).toHaveLength(0)
  expect(app.textContent).toContain(DEFAULT_ANNOUNCEMENTS[0].title)
  expect(app.textContent).not.toContain('未保存的标题')
})

it('编辑已有条件和全部语言字段，保存时保留其他语言并支持添加语言', async () => {
  const item: ManagedAnnouncement = {
    ...DEFAULT_ANNOUNCEMENTS[0],
    when: { imageCount: { gte: 10 } },
    locales: {
      en: { title: 'English', content: 'Body', note: '', actionLabel: 'Read', mediaSrc: 'announcements/intro.en.html' },
      fr: { title: 'Titre', content: 'Contenu', mediaSrc: 'announcements/intro.fr.html' },
    },
  }
  vi.mocked(fetch).mockImplementation(async () => Response.json([item]))
  await act(async () => root.render(<AnnouncementManagement session={session} refresh={0} onSessionChange={vi.fn()} />))
  act(() => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '编辑')!.click())
  const condition = Array.from(dialogs.querySelectorAll('label')).find((label) => label.textContent?.startsWith('条件 JSON'))!.querySelector('textarea')!
  expect(JSON.parse(condition.value)).toEqual(item.when)
  expect(dialogs.querySelector<HTMLInputElement>('input[aria-label="en 媒体路径"]')?.value).toBe('announcements/intro.en.html')
  expect(dialogs.querySelector<HTMLInputElement>('input[aria-label="fr 标题"]')?.value).toBe('Titre')
  editInput(condition, '{ "all": [{ "os": "windows" }, { "imageCount": { "gte": 20 } }] }')
  editInput(dialogs.querySelector('input[aria-label="en 媒体路径"]')!, 'announcements/updated.en.html')
  act(() => Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '添加语言')!.click())
  editInput(dialogs.querySelectorAll<HTMLInputElement>('input[placeholder="en / zh-CN / en-US"]')[2], 'de')
  editInput(dialogs.querySelector('input[aria-label="de 标题"]')!, 'Deutsch')
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  const call = vi.mocked(fetch).mock.calls.find(([, opts]) => opts?.method === 'POST')!
  const body = JSON.parse(call[1]!.body as string)
  expect(body.when).toEqual({ all: [{ os: 'windows' }, { imageCount: { gte: 20 } }] })
  expect(body.locales).toEqual({ en: { ...item.locales!.en, mediaSrc: 'announcements/updated.en.html' }, fr: item.locales!.fr, de: { title: 'Deutsch' } })
  expect(dialogs.children).toHaveLength(0)
})

it.each([
  { value: '{', error: '显示条件需为合法的 JSON 对象' },
  { value: '{ "imageCount": { "gt": "10" } }', error: '请检查显示条件中的变量、运算符和值类型' },
])('显示条件在提交前校验：$error', async (value) => {
  await act(async () => root.render(<AnnouncementManagement session={session} refresh={0} onSessionChange={vi.fn()} />))
  act(() => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '编辑')!.click())
  const condition = Array.from(dialogs.querySelectorAll('label')).find((label) => label.textContent?.startsWith('条件 JSON'))!.querySelector('textarea')!
  editInput(condition, value.value)
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(dialogs.querySelector('[role="alert"]')?.textContent).toBe(value.error)
  expect(vi.mocked(fetch).mock.calls.some(([, opts]) => opts?.method === 'POST')).toBe(false)
})

it('可以清除条件及移除语言，重复语言代码会阻止提交', async () => {
  vi.mocked(fetch).mockImplementation(async () => Response.json([{ ...DEFAULT_ANNOUNCEMENTS[0], when: { os: 'windows' } }]))
  await act(async () => root.render(<AnnouncementManagement session={session} refresh={0} onSessionChange={vi.fn()} />))
  act(() => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '编辑')!.click())
  const condition = Array.from(dialogs.querySelectorAll('label')).find((label) => label.textContent?.startsWith('条件 JSON'))!.querySelector('textarea')!
  editInput(condition, '')
  act(() => Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '添加语言')!.click())
  editInput(dialogs.querySelectorAll<HTMLInputElement>('input[placeholder="en / zh-CN / en-US"]')[1], 'en')
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(dialogs.querySelector('[role="alert"]')?.textContent).toContain('不重复的语言代码')
  const remove = Array.from(dialogs.querySelectorAll('button')).filter((button) => button.textContent === '移除语言')
  act(() => remove[1].click())
  act(() => Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '移除语言')!.click())
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  const call = vi.mocked(fetch).mock.calls.find(([, opts]) => opts?.method === 'POST')!
  expect(JSON.parse(call[1]!.body as string)).toMatchObject({ when: null, locales: {} })
})
