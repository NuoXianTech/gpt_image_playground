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
  config = { models: [{ id: 'model', channelId: 'channel', name: 'GPT Image', modelId: 'gpt-image-2.6-sunburst', creditsPerImage: 5, enabled: true }], channels: [{ id: 'channel', name: '内置渠道', provider: 'openai', baseUrl: 'https://api.example.com/v1', settings: { timeout: 600, apiMode: 'images', codexCli: false, transparentBackgroundMethod: 'api' }, enabled: true, hasApiKey: true }] }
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

it('渠道复用 API 配置控件，提供 New API 与 sub2api，保存连接参数和独立价格', async () => {
  await act(async () => root.render(<GenerationManagement session={session} refresh={0} onSessionChange={vi.fn()} />))
  expect(Array.from(app.querySelectorAll('th')).map((el) => el.textContent)).not.toContain('API Key')
  expect(Array.from(app.querySelectorAll('th')).map((el) => el.textContent)).toContain('服务商类型')
  expect(app.querySelector('tbody')?.textContent).toContain('OpenAI')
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

it('错误处理可以增删规则、切换退款，重复状态码不能保存', async () => {
  config.channels[0].errorRules = [{ status: 502, message: '网关错误', refund: false }]
  await act(async () => root.render(<GenerationManagement session={session} refresh={0} onSessionChange={vi.fn()} />))
  act(() => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '编辑')!.click())
  const click = (text: string) => act(() => Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === text)!.click())
  const submit = async () => act(async () => { dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
  click('添加规则')
  const code = dialogs.querySelectorAll<HTMLInputElement>('input[aria-label="HTTP 状态码"]')[1]
  editInput(code, '502')
  act(() => code.blur())
  await submit()
  expect(useStore.getState().toast?.message).toBe('同一配置的状态码不能重复')
  editInput(code, '401')
  act(() => code.blur())
  editInput(dialogs.querySelectorAll<HTMLInputElement>('input[maxlength="120"]')[1], '无效密钥')
  expect(dialogs.textContent).toContain('无效密钥，积分已退回')
  click('删除')
  const toggle = dialogs.querySelector<HTMLButtonElement>('[role="switch"][aria-label="自动退款"]')!
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  act(() => toggle.click())
  await submit()
  const posts = vi.mocked(fetch).mock.calls.filter(([, opts]) => opts?.method === 'POST')
  expect(posts).toHaveLength(1)
  expect(JSON.parse(posts[0][1]!.body as string).errorRules).toEqual([{ status: 401, message: '无效密钥', refund: false }])
})

it('新渠道缺少密钥时显示 Toast，保存失败时保持弹窗内容', async () => {
  await act(async () => root.render(<GenerationManagement session={session} refresh={0} onSessionChange={vi.fn()} />))
  act(() => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '新增配置')!.click())
  editInput(dialogs.querySelector('input')!, '新渠道')
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(useStore.getState().toast?.message).toBe('启用配置需要配置 API Key')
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

it('删除配置通过共享确认框执行，失败时保留列表', async () => {
  await act(async () => root.render(<GenerationManagement session={session} refresh={0} onSessionChange={vi.fn()} />))
  act(() => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '删除')!.click())
  expect(useStore.getState().confirmDialog?.message).toContain('内置渠道')
  expect(vi.mocked(fetch).mock.calls.some(([, opts]) => opts?.method === 'POST')).toBe(false)
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'server_error' }, { status: 500 }))
  await act(async () => { await useStore.getState().confirmDialog!.action?.() })
  expect(useStore.getState().toast?.type).toBe('error')
  expect(app.querySelector('[role="alert"]')).toBeNull()
  expect(app.textContent).toContain('GPT Image')
})

it('获取模型复用已有模型列表弹窗，使用保存的渠道密钥，选择后可配置价格', async () => {
  vi.mocked(fetch).mockImplementation(async (url) => Response.json(String(url).endsWith('fetch-models') ? ['gpt-image-2.6-sunburst', 'gpt-image-2.5'] : config))
  await act(async () => root.render(<GenerationManagement session={session} refresh={0} onSessionChange={vi.fn()} />))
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

it('模型列表失败使用界面错误文案', async () => {
  vi.mocked(fetch).mockImplementation(async (url) => String(url).endsWith('fetch-models') ? Response.json({ error: 'model_list_failed' }, { status: 502 }) : Response.json(config))
  await act(async () => root.render(<GenerationManagement session={session} refresh={0} onSessionChange={vi.fn()} />))
  act(() => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '编辑')!.click())
  await act(async () => Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '获取模型列表')!.click())
  expect(useStore.getState().toast?.message).toContain('获取模型列表失败，请检查配置地址、密钥和网络后重试')
  expect(dialogs.querySelector('[role="alert"]')).toBeNull()
  expect(dialogs.textContent).not.toContain('model_list_failed')
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(['gpt-image-2.6-sunburst']))
  await act(async () => Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '重试')!.click())
  expect(dialogs.querySelector('input[type="checkbox"]')).not.toBeNull()
  expect(dialogs.querySelector('[aria-label="获取模型列表"]')?.textContent).not.toContain('重试')
})

it('新渠道未填写配置名称时也能打开模型列表，保存仍要求名称', async () => {
  vi.mocked(fetch).mockImplementation(async (url) => Response.json(String(url).endsWith('fetch-models') ? ['gpt-image-2.6-sunburst'] : config))
  await act(async () => root.render(<GenerationManagement session={session} refresh={0} onSessionChange={vi.fn()} />))
  act(() => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '新增配置')!.click())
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
  await act(async () => root.render(<GenerationManagement session={session} refresh={0} onSessionChange={vi.fn()} />))
  vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await act(async () => root.render(<GenerationManagement session={session} refresh={1} onSessionChange={vi.fn()} />))
  expect(useStore.getState().toast?.type).toBe('error')
  expect(app.querySelector('[role="alert"]')).toBeNull()
  expect(app.textContent).toContain('GPT Image')
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'not_found' }, { status: 404 }))
  await act(async () => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '停用')!.click())
  expect(useStore.getState().toast?.message).toBe('找不到此记录')
  expect(app.querySelector('[role="alert"]')).toBeNull()
  expect(app.textContent).toContain('GPT Image')
})

it('新增配置中的模型使用独立名称与积分', async () => {
  vi.mocked(fetch).mockImplementation(async (url) => Response.json(String(url).endsWith('fetch-models') ? ['gpt-image-2.6-sunburst'] : config))
  await act(async () => root.render(<GenerationManagement session={session} refresh={0} onSessionChange={vi.fn()} />))
  act(() => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '新增配置')!.click())
  editInput(dialogs.querySelector('input')!, '新渠道')
  editInput(dialogs.querySelector('input[type="password"]')!, 'draft-key')
  await act(async () => Array.from(dialogs.querySelectorAll('button')).find((button) => button.textContent === '获取模型列表')!.click())
  const list = dialogs.querySelector('[aria-label="获取模型列表"]')!
  act(() => list.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
  act(() => Array.from(list.querySelectorAll('button')).find((button) => button.textContent === '保存')!.click())
  expect(dialogs.querySelector<HTMLInputElement>('input[aria-label="每张图片积分"]')?.value).toBe('1')
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  const saved = JSON.parse(vi.mocked(fetch).mock.calls.find(([url]) => url === '/api/admin/channels')![1]!.body as string)
  expect(saved.models).toEqual([{ modelId: 'gpt-image-2.6-sunburst', name: 'gpt-image-2.6-sunburst', creditsPerImage: 1, enabled: true }])
})

it('隐藏服务商开关复用 Switch，管理员列表始终显示类型，快捷启停只提交状态', async () => {
  vi.mocked(fetch).mockImplementation(async (_url, opts) => {
    if (opts?.method === 'POST') {
      config.channels[0] = { ...config.channels[0], ...JSON.parse(opts.body as string) }
      return Response.json(config.channels[0])
    }
    return Response.json(config)
  })
  await act(async () => root.render(<GenerationManagement session={session} refresh={0} onSessionChange={vi.fn()} />))
  expect(app.querySelector('tbody')?.textContent).toContain('OpenAI')
  act(() => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '编辑')!.click())
  const toggle = dialogs.querySelector<HTMLButtonElement>('[role="switch"][aria-label="隐藏服务商"]')!
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  act(() => toggle.click())
  await act(async () => dialogs.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(JSON.parse(vi.mocked(fetch).mock.calls.find(([, opts]) => opts?.method === 'POST')![1]!.body as string).settings.hideProvider).toBe(false)
  expect(app.querySelector('tbody')?.textContent).toContain('OpenAI')
  await act(async () => Array.from(app.querySelectorAll('button')).find((button) => button.textContent === '停用')!.click())
  expect(fetch).toHaveBeenCalledWith('/api/admin/channels/channel', expect.objectContaining({ body: JSON.stringify({ enabled: false }) }))
  expect(app.textContent).toContain('已停用')
})
