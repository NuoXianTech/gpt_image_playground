// @vitest-environment jsdom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AccountSession, GenerationConfig } from '../../types'
import { setLanguage } from '../../lib/i18n'
import { useStore } from '../../store'
import GenerationManagement from './GenerationManagement'

const session: AccountSession = { user: { id: 'admin', email: 'admin@example.com', name: '管理员', role: 'admin', status: 'active', createdAt: 1 }, csrfToken: 'csrf-token', bootstrapRequired: false }
const initialStore = useStore.getState()
let config: GenerationConfig
let root: Root
let app: HTMLDivElement
let dialogs: HTMLDivElement

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  config = { modelDefaults: {}, models: [{ id: 'model', channelId: 'channel', name: 'GPT Image', modelId: 'gpt-image-2.6-sunburst', creditsPerImage: 5, enabled: true }], channels: [{ id: 'channel', name: '内置渠道', provider: 'openai', baseUrl: 'https://api.example.com/v1', settings: { timeout: 600, apiMode: 'images', codexCli: false, transparentBackgroundMethod: 'api' }, enabled: true, hasApiKey: true }] }
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(config)))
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
  app.remove()
  dialogs.remove()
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

it('模型使用共享弹窗和按钮保存，快捷停用只提交状态', async () => {
  vi.mocked(fetch).mockImplementation(async (_url, opts) => {
    if (opts?.method === 'POST') {
      const body = JSON.parse(opts.body as string)
      config.models[0] = { ...config.models[0], ...body }
      return Response.json(config.models[0])
    }
    return Response.json(config)
  })
  await act(async () => root.render(<GenerationManagement kind="models" session={session} refresh={0} onSessionChange={vi.fn()} />))
  act(() => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '编辑')!.click())
  expect(dialogs.querySelector('[role="dialog"]')).not.toBeNull()
  expect(dialogs.querySelector('form')?.noValidate).toBe(true)
  editInput(dialogs.querySelector('input')!, '新版模型')
  editInput(dialogs.querySelector('input[type="number"]')!, '10')
  act(() => (dialogs.querySelector('input[type="number"]') as HTMLInputElement).blur())
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(dialogs.children).toHaveLength(0)
  expect(app.textContent).toContain('新版模型')
  expect(fetch).toHaveBeenCalledWith('/api/admin/model-groups/gpt-image-2.6-sunburst', expect.objectContaining({ body: JSON.stringify({ name: '新版模型', modelId: 'gpt-image-2.6-sunburst', creditsPerImage: 10, channels: [{ id: 'model', creditsPerImage: null, enabled: true }] }), headers: expect.objectContaining({ 'X-CSRF-Token': 'csrf-token' }) }))
  await act(async () => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '停用')!.click())
  expect(app.textContent).toContain('已停用')
  expect(fetch).toHaveBeenCalledWith('/api/admin/model-groups/gpt-image-2.6-sunburst', expect.objectContaining({ body: JSON.stringify({ enabled: false }) }))
})

it('渠道复用 API 配置控件，提供 New API 与 sub2api，保存连接参数和独立价格', async () => {
  await act(async () => root.render(<GenerationManagement kind="channels" session={session} refresh={0} onSessionChange={vi.fn()} />))
  expect(Array.from(app.querySelectorAll('th')).map((el) => el.textContent)).not.toContain('API Key')
  expect(app.querySelector('tbody tr')?.children).toHaveLength(app.querySelector('thead tr')!.children.length)
  act(() => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '编辑')!.click())
  const key = dialogs.querySelector<HTMLInputElement>('input[type="password"]')!
  expect(key.value).toBe('')
  expect(key.placeholder).toContain('留空保留密钥')
  expect(dialogs.querySelector('select')).toBeNull()
  act(() => Array.from(dialogs.querySelectorAll('span')).find((span) => span.textContent === 'OpenAI 兼容接口')!.click())
  expect(dialogs.querySelector('[data-option-value="new-api"]')).not.toBeNull()
  expect(dialogs.querySelector('[data-option-value="sb2api-async"]')).not.toBeNull()
  act(() => (dialogs.querySelector('[data-option-value="new-api"]') as HTMLElement).click())
  editInput(dialogs.querySelector('input[aria-label="API URL"]')!, 'https://api.example.com/v1')
  const timeout = dialogs.querySelector<HTMLInputElement>('input[aria-label="请求超时 (秒)"]')!
  editInput(timeout, '120')
  act(() => timeout.blur())
  const cost = dialogs.querySelector<HTMLInputElement>('input[aria-label="每张图片积分"]')!
  editInput(cost, '12')
  act(() => cost.blur())
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  const saved = vi.mocked(fetch).mock.calls.find(([, opts]) => opts?.method === 'POST')!
  expect(saved[0]).toBe('/api/admin/channels/channel')
  expect(JSON.parse(saved[1]!.body as string)).toMatchObject({ provider: 'new-api', apiKey: '', clearApiKey: false, settings: { timeout: 120 }, models: [{ modelId: 'gpt-image-2.6-sunburst', creditsPerImage: 12 }] })
  expect(dialogs.children).toHaveLength(0)
})

it('新渠道缺少密钥时显示 Toast，保存失败时保持弹窗内容', async () => {
  await act(async () => root.render(<GenerationManagement kind="channels" session={session} refresh={0} onSessionChange={vi.fn()} />))
  act(() => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '新增渠道')!.click())
  editInput(dialogs.querySelector('input')!, '新渠道')
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(useStore.getState().toast?.message).toBe('启用渠道需要配置 API Key')
  expect(dialogs.querySelector('[role="alert"]')).toBeNull()
  expect(vi.mocked(fetch).mock.calls.some(([, opts]) => opts?.method === 'POST')).toBe(false)
  editInput(dialogs.querySelector('input[type="password"]')!, 'new-test-key')
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'invalid_input' }, { status: 400 }))
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(useStore.getState().toast?.message).toBe('请检查填写的内容')
  expect(dialogs.querySelector('[role="alert"]')).toBeNull()
  expect(dialogs.querySelector<HTMLInputElement>('input')?.value).toBe('新渠道')
  act(() => Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '取消')!.click())
  expect(dialogs.children).toHaveLength(0)
})

it('删除模型通过共享确认框执行，失败时保留列表', async () => {
  await act(async () => root.render(<GenerationManagement kind="models" session={session} refresh={0} onSessionChange={vi.fn()} />))
  act(() => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '删除')!.click())
  expect(useStore.getState().confirmDialog?.message).toContain('GPT Image')
  expect(vi.mocked(fetch).mock.calls.some(([, opts]) => opts?.method === 'POST')).toBe(false)
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'server_error' }, { status: 500 }))
  await act(async () => { await useStore.getState().confirmDialog!.action?.() })
  expect(useStore.getState().toast?.type).toBe('error')
  expect(app.querySelector('[role="alert"]')).toBeNull()
  expect(app.textContent).toContain('GPT Image')
})

it('获取模型复用已有模型列表弹窗，使用保存的渠道密钥，选择后可配置价格', async () => {
  vi.mocked(fetch).mockImplementation(async (url) => Response.json(String(url).endsWith('fetch-models') ? ['gpt-image-2.6-sunburst', 'gpt-image-2.5'] : config))
  await act(async () => root.render(<GenerationManagement kind="channels" session={session} refresh={0} onSessionChange={vi.fn()} />))
  act(() => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '编辑')!.click())
  await act(async () => Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '获取模型列表')!.click())
  expect(dialogs.querySelectorAll('[role="dialog"]')).toHaveLength(2)
  expect(fetch).toHaveBeenCalledWith('/api/admin/channels/fetch-models', expect.objectContaining({ body: expect.stringContaining('"id":"channel"') }))
  const list = dialogs.querySelector('[aria-label="获取模型列表"]')!
  act(() => list.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1].click())
  act(() => Array.from(list.querySelectorAll('button')).find((button) => button.textContent === '保存')!.click())
  expect(dialogs.querySelectorAll('[role="dialog"]')).toHaveLength(1)
  expect(dialogs.textContent).toContain('模型积分')
  expect(dialogs.querySelectorAll('input[aria-label="每张图片积分"]')).toHaveLength(2)
})

it.each(['models', 'channels'] as const)('%s 模型列表失败使用界面错误文案', async (kind) => {
  vi.mocked(fetch).mockImplementation(async (url) => String(url).endsWith('fetch-models') ? Response.json({ error: 'model_list_failed' }, { status: 502 }) : Response.json(config))
  await act(async () => root.render(<GenerationManagement kind={kind} session={session} refresh={0} onSessionChange={vi.fn()} />))
  act(() => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '编辑')!.click())
  await act(async () => Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '获取模型列表')!.click())
  expect(useStore.getState().toast?.message).toContain('获取模型列表失败，请检查渠道地址、密钥和网络后重试')
  expect(dialogs.querySelector('[role="alert"]')).toBeNull()
  expect(dialogs.textContent).not.toContain('model_list_failed')
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(['gpt-image-2.6-sunburst']))
  await act(async () => Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '重试')!.click())
  expect(dialogs.querySelector('input[type="checkbox"]')).not.toBeNull()
  expect(dialogs.querySelector('[aria-label="获取模型列表"]')?.textContent).not.toContain('重试')
})

it('新渠道未填写配置名称时也能打开模型列表，保存仍要求名称', async () => {
  vi.mocked(fetch).mockImplementation(async (url) => Response.json(String(url).endsWith('fetch-models') ? ['gpt-image-2.6-sunburst'] : config))
  await act(async () => root.render(<GenerationManagement kind="channels" session={session} refresh={0} onSessionChange={vi.fn()} />))
  act(() => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '新增渠道')!.click())
  expect(dialogs.querySelector<HTMLInputElement>('input')?.value).toBe('')
  editInput(dialogs.querySelector('input[type="password"]')!, 'draft-key')
  await act(async () => Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '获取模型列表')!.click())
  expect(dialogs.querySelector('[aria-label="获取模型列表"] input[type="checkbox"]')).not.toBeNull()
  const request = vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith('fetch-models'))!
  expect(JSON.parse(request[1]!.body as string)).toMatchObject({ name: '', apiKey: 'draft-key' })
  act(() => dialogs.querySelector<HTMLButtonElement>('[aria-label="获取模型列表"] button[aria-label="关闭"]')!.click())
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(useStore.getState().toast?.message).toBe('请检查填写的内容')
  expect(vi.mocked(fetch).mock.calls.some(([url]) => url === '/api/admin/channels')).toBe(false)
})

it('连接与记录不存在错误使用 Toast，保留列表内容', async () => {
  await act(async () => root.render(<GenerationManagement kind="models" session={session} refresh={0} onSessionChange={vi.fn()} />))
  vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await act(async () => root.render(<GenerationManagement kind="models" session={session} refresh={1} onSessionChange={vi.fn()} />))
  expect(useStore.getState().toast?.type).toBe('error')
  expect(app.querySelector('[role="alert"]')).toBeNull()
  expect(app.textContent).toContain('GPT Image')
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'not_found' }, { status: 404 }))
  await act(async () => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '停用')!.click())
  expect(useStore.getState().toast?.message).toBe('找不到此记录')
  expect(app.querySelector('[role="alert"]')).toBeNull()
  expect(app.textContent).toContain('GPT Image')
})

it('相同模型 ID 合并展示，保留各渠道价格与状态，同名不同 ID 仍分别显示', async () => {
  config.channels.push({ ...config.channels[0], id: 'second', name: '第二渠道' })
  config.models.push({ ...config.models[0], id: 'second-model', channelId: 'second', creditsPerImage: 12, enabled: false }, { ...config.models[0], id: 'other', modelId: 'gpt-image-2.5' })
  await act(async () => root.render(<GenerationManagement kind="models" session={session} refresh={0} onSessionChange={vi.fn()} />))
  const rows = app.querySelectorAll('tbody tr')
  expect(rows).toHaveLength(2)
  expect(rows[0].textContent).toContain('内置渠道 (5)')
  expect(rows[0].textContent).toContain('第二渠道 (12)')
  expect(rows[0].textContent).toContain('部分启用')
  expect(rows[1].textContent).toContain('gpt-image-2.5')
  expect(rows[0].querySelectorAll('button')).toHaveLength(3)
})

it('统一积分与多个渠道的单独积分一起提交，失败时保留编辑内容，可一键恢复统一积分', async () => {
  config.channels.push({ ...config.channels[0], id: 'second', name: '第二渠道' }, { ...config.channels[0], id: 'third', name: '第三渠道' })
  config.models.push({ ...config.models[0], id: 'second-model', channelId: 'second', creditsPerImage: 12 }, { ...config.models[0], id: 'third-model', channelId: 'third' })
  config.modelDefaults = { 'gpt-image-2.6-sunburst': { name: 'GPT Image', creditsPerImage: 5, channelCredits: { second: 12 } } }
  await act(async () => root.render(<GenerationManagement kind="models" session={session} refresh={0} onSessionChange={vi.fn()} />))
  act(() => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '编辑')!.click())
  const uniform = dialogs.querySelector<HTMLInputElement>('input[aria-label="统一积分"]')!
  editInput(uniform, '10')
  act(() => uniform.blur())
  expect(dialogs.querySelector<HTMLInputElement>('input[aria-label="第二渠道 每张图片积分"]')?.value).toBe('12')
  act(() => dialogs.querySelector<HTMLButtonElement>('[role="switch"][aria-label="第三渠道 单独积分"]')!.click())
  const third = dialogs.querySelector<HTMLInputElement>('input[aria-label="第三渠道 每张图片积分"]')!
  editInput(third, '20')
  act(() => third.blur())
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'model_group_changed' }, { status: 409 }))
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  const body = JSON.parse(vi.mocked(fetch).mock.calls.find(([, opts]) => opts?.method === 'POST')![1]!.body as string)
  expect(body).toMatchObject({ creditsPerImage: 10, channels: [{ id: 'model', creditsPerImage: null }, { id: 'second-model', creditsPerImage: 12 }, { id: 'third-model', creditsPerImage: 20 }] })
  expect(uniform.value).toBe('10')
  expect(third.value).toBe('20')
  expect(useStore.getState().toast?.message).toContain('模型的渠道配置已变化')
  expect(dialogs.querySelector('[role="alert"]')).toBeNull()
  act(() => Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '全部使用统一积分')!.click())
  expect(dialogs.querySelector('input[aria-label="第二渠道 每张图片积分"]')).toBeNull()
  expect(dialogs.querySelector('input[aria-label="第三渠道 每张图片积分"]')).toBeNull()
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ok: true }))
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  const saved = JSON.parse(vi.mocked(fetch).mock.calls.filter(([, opts]) => opts?.method === 'POST')[1][1]!.body as string)
  expect(saved.channels.every((row: { creditsPerImage: number | null }) => row.creditsPerImage === null)).toBe(true)
  expect(dialogs.children).toHaveLength(0)
})

it('新增渠道中的已有模型默认使用统一名称与积分', async () => {
  config.modelDefaults = { 'gpt-image-2.6-sunburst': { name: '统一模型', creditsPerImage: 8, channelCredits: {} } }
  vi.mocked(fetch).mockImplementation(async (url) => Response.json(String(url).endsWith('fetch-models') ? ['gpt-image-2.6-sunburst'] : config))
  await act(async () => root.render(<GenerationManagement kind="channels" session={session} refresh={0} onSessionChange={vi.fn()} />))
  act(() => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '新增渠道')!.click())
  editInput(dialogs.querySelector('input')!, '新渠道')
  editInput(dialogs.querySelector('input[type="password"]')!, 'draft-key')
  await act(async () => Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '获取模型列表')!.click())
  const list = dialogs.querySelector('[aria-label="获取模型列表"]')!
  act(() => list.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
  act(() => Array.from(list.querySelectorAll('button')).find((button) => button.textContent === '保存')!.click())
  expect(dialogs.querySelector<HTMLInputElement>('input[aria-label="每张图片积分"]')?.value).toBe('8')
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  const saved = JSON.parse(vi.mocked(fetch).mock.calls.find(([url]) => url === '/api/admin/channels')![1]!.body as string)
  expect(saved.models).toEqual([{ modelId: 'gpt-image-2.6-sunburst', name: '统一模型', creditsPerImage: 8, enabled: true }])
})
