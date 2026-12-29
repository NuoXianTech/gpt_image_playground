// @vitest-environment jsdom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AccountSession, GenerationChannel } from '../types'
import { DEFAULT_PARAMS } from '../types'
import { DEFAULT_SETTINGS, getActiveApiProfile, normalizeSettings } from '../store/settingsSchema'
import { createDefaultOpenAIProfile, DEFAULT_IMAGES_MODEL, validateApiProfile } from '../providers/profileConfig'
import { callImageApi, fetchProviderModels } from '../providers/registry'
import { isNetworkRecoverableError } from '../providers/httpTemplate'
import { apiFetch } from './platform'
import { bindManagedRequestContext, ManagedGenerationPendingError } from './managedRequest'
import { useAccount } from './account'
import { useStore } from '../store/state'
import { setLanguage } from './i18n'
import { prepareSettingsForCommit } from './settingsActions'
import { fetchServerChannels, mergeManagedProfiles, resolveServerSettings, useManagedCatalog, useManagedGeneration } from './managedGeneration'

const account = useAccount.getState()
const store = useStore.getState()
const initial = useManagedGeneration.getState()
const session: AccountSession = { user: { id: 'user', email: 'user@example.com', name: 'User', role: 'user', status: 'active', createdAt: 1 }, csrfToken: 'csrf-token', bootstrapRequired: false }
const channel: GenerationChannel = { id: 'channel', name: '内置渠道', provider: 'openai', settings: { timeout: 600, apiMode: 'images', codexCli: false, transparentBackgroundMethod: 'api' }, models: [{ id: 'model', channelId: 'channel', name: 'GPT Image', modelId: DEFAULT_IMAGES_MODEL, creditsPerImage: 7, enabled: true }] }
const serverSettings = normalizeSettings({ profiles: [createDefaultOpenAIProfile({ id: 'site', name: '网站生图', provider: 'openai', serverChannelId: channel.id, model: DEFAULT_IMAGES_MODEL, baseUrl: '', apiKey: '' })], activeProfileId: 'site' })

beforeEach(() => {
  setLanguage('zh-CN')
  useAccount.setState({ session, ready: true })
  useManagedGeneration.setState({ userId: 'user', channels: [channel] })
  vi.stubGlobal('fetch', vi.fn(async (url) => url === '/api/account/generation'
    ? Response.json({ generationConcurrency: 4 })
    : Response.json({ data: [{ b64_json: 'aW1hZ2U=' }] }, { headers: { 'X-Generation-Id': 'request', 'X-Generation-State': 'completed' } })))
})

afterEach(() => {
  vi.useRealTimers()
  useAccount.setState(account, true)
  useStore.setState(store, true)
  useManagedGeneration.setState(initial, true)
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('标准配置只在执行时解析内部地址，退出登录或切换用户时失效', () => {
  expect(resolveServerSettings(DEFAULT_SETTINGS)).toBe(DEFAULT_SETTINGS)
  const settings = resolveServerSettings(serverSettings)
  expect(settings.profiles).toHaveLength(serverSettings.profiles.length)
  expect(getActiveApiProfile(settings)).toMatchObject({ id: 'site', provider: 'openai', serverChannelId: channel.id, apiKey: 'managed', model: DEFAULT_IMAGES_MODEL, baseUrl: `${window.location.origin}/api/generation/channels/channel` })
  expect(serverSettings.profiles[0]).toMatchObject({ provider: 'openai', baseUrl: '', apiKey: '' })
  useAccount.setState({ session: { ...session, user: { ...session.user!, id: 'other' } } })
  expect(resolveServerSettings(serverSettings)).toBe(serverSettings)
  useAccount.setState({ session: null })
  expect(resolveServerSettings(serverSettings)).toBe(serverSettings)
})

it('实际生图复用现有供应商，发送后端请求与 CSRF，不发送管理员密钥或个人 API Key', async () => {
  vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'true')
  vi.stubEnv('VITE_API_PROXY_LOCKED', 'true')
  const result = await callImageApi({ settings: serverSettings, prompt: 'a cat', params: { ...DEFAULT_PARAMS, n: 1, size: '1024x1024', output_format: 'png' }, inputImageDataUrls: [] })
  expect(result.images).toEqual(['data:image/png;base64,aW1hZ2U='])
  expect(fetch).toHaveBeenCalledWith('/api/generation/channels/channel/request', expect.objectContaining({ headers: expect.objectContaining({ 'X-CSRF-Token': 'csrf-token', 'X-Requested-With': 'playground' }) }))
  const wire = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)
  expect(wire).toMatchObject({ path: 'v1/images/generations', method: 'POST', body: { model: DEFAULT_IMAGES_MODEL } })
  expect(JSON.stringify(wire)).not.toContain('personal-key')
  expect(useManagedGeneration.getState().revision).toBe(1)
})

it.each(['google', 'openai'] as const)('站点 %s 下载本站原图后保留可离线使用的图片数据和本站链接', async (provider) => {
  const model = provider === 'google' ? 'gemini-3-pro-image-preview' : DEFAULT_IMAGES_MODEL
  const managed = { ...channel, provider, models: [{ ...channel.models[0], modelId: model }] }
  useManagedGeneration.setState({ userId: 'user', channels: [managed] })
  const settings = mergeManagedProfiles(DEFAULT_SETTINGS, [managed], 'user')
  const url = window.location.origin + '/api/images/test'
  const result = provider === 'google'
    ? { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: url } }] }, finishReason: 'STOP' }] }
    : { data: [{ url }] }
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(result)).mockResolvedValueOnce(new Response('image', { headers: { 'Content-Type': 'image/png' } }))
  const output = await callImageApi({ settings, prompt: 'sunset', params: DEFAULT_PARAMS, inputImageDataUrls: [] })
  expect(output.images).toEqual(['data:image/png;base64,aW1hZ2U='])
  expect(output.downloadedImageUrls).toEqual([url])
  expect(output.rawImageUrls).toEqual([url])
})

it('下发配置获取模型列表使用账号接口，不要求配置名称或个人密钥', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json([channel]))
  expect(await fetchProviderModels({ ...serverSettings.profiles[0], name: '', apiKey: '' }, new AbortController().signal)).toEqual([DEFAULT_IMAGES_MODEL])
  expect(fetch).toHaveBeenCalledWith('/api/generation/channels', expect.objectContaining({ credentials: 'same-origin' }))
  vi.mocked(fetch).mockResolvedValueOnce(Response.json([channel]))
  await expect(fetchProviderModels({ ...serverSettings.profiles[0], serverChannelId: 'missing' }, new AbortController().signal)).rejects.toThrow('此配置不可用，请选择其他配置')
})

it('后台配置直接下发到标准 API 配置集合，更新名称与选项并保留用户展示、排序和模型选择', async () => {
  const personal = createDefaultOpenAIProfile({ id: 'personal', baseUrl: 'https://personal.example/v1', apiKey: 'personal-key', model: 'personal-model' })
  const original = normalizeSettings({ profiles: [personal], activeProfileId: personal.id })
  const received = mergeManagedProfiles(original, [channel, { ...channel, id: 'second', name: '第二配置' }], 'user')
  expect(received.profiles).toHaveLength(3)
  expect(received.activeProfileId).toBe('managed:user:channel')
  expect(received.profiles[2]).toEqual(personal)
  expect(received.profiles[0]).toMatchObject({ id: 'managed:user:channel', provider: 'openai', name: channel.name, model: DEFAULT_IMAGES_MODEL, baseUrl: '', apiKey: '', hideProvider: true, showInModelList: true })
  const selected = normalizeSettings({ ...received, profiles: [received.profiles[0], personal, received.profiles[1]].map((profile) => profile.serverChannelId === channel.id ? { ...profile, showInModelList: false, selectedModel: DEFAULT_IMAGES_MODEL } : profile), activeProfileId: received.profiles[0].id })
  const updated = mergeManagedProfiles(selected, [{ ...channel, name: '新配置名称', settings: { ...channel.settings, hideProvider: false, timeout: 120 } }], 'user')
  expect(updated.profiles.map((profile) => profile.id)).toEqual(['managed:user:channel', 'personal'])
  expect(updated.activeProfileId).toBe('managed:user:channel')
  expect(updated.profiles[0]).toMatchObject({ name: '新配置名称', hideProvider: false, timeout: 120, showInModelList: false, selectedModel: DEFAULT_IMAGES_MODEL })
  const committed = prepareSettingsForCommit(resolveServerSettings(updated))
  expect(committed.profiles[0]).toMatchObject({ serverChannelId: channel.id, provider: 'openai', baseUrl: '', apiKey: '', apiProxy: false })
  expect(validateApiProfile(committed.profiles[0])).toBeNull()
  useStore.getState().setSettings(original)
  vi.mocked(fetch).mockResolvedValueOnce(Response.json([channel]))
  await fetchServerChannels(new AbortController().signal)
  expect(useStore.getState().settings.profiles.map((profile) => profile.id)).toEqual(['managed:user:channel', 'personal'])
  expect(mergeManagedProfiles(updated, [], 'user').profiles).toEqual([personal])
  const other = mergeManagedProfiles(updated, [channel], 'other')
  expect(other.profiles.map((profile) => profile.id)).toEqual(['managed:other:channel', 'personal'])
  expect(other.profiles[0].showInModelList).toBe(true)
})

it('过期用户请求与已取消目录请求不写入配置', async () => {
  let complete!: (res: Response) => void
  vi.mocked(fetch).mockReturnValueOnce(new Promise<Response>((resolve) => { complete = resolve }))
  const settings = useStore.getState().settings
  const promise = fetchServerChannels(new AbortController().signal)
  useAccount.setState({ session: { ...session, user: { ...session.user!, id: 'other' } } })
  complete(Response.json([channel]))
  await promise
  expect(useStore.getState().settings).toBe(settings)
  useAccount.setState({ session })
  vi.mocked(fetch).mockResolvedValueOnce(Response.json([channel]))
  const controller = new AbortController()
  controller.abort()
  await fetchServerChannels(controller.signal)
  expect(useStore.getState().settings).toBe(settings)
})

it('保留当前排序与选择，新配置追加，失效配置回退，重新登录采用首选配置', () => {
  const personal = createDefaultOpenAIProfile({ id: 'personal', model: 'personal-model' })
  const second = { ...channel, id: 'second', name: '第二配置' }
  const third = { ...channel, id: 'third', name: '第三配置' }
  const received = mergeManagedProfiles(normalizeSettings({ profiles: [personal] }), [second, channel], 'user')
  expect(received.profiles.map((profile) => profile.id)).toEqual(['managed:user:second', 'managed:user:channel', 'personal'])
  expect(received.activeProfileId).toBe('managed:user:second')
  useStore.getState().setSettings({ ...received, profiles: [personal, received.profiles[1], received.profiles[0]], activeProfileId: 'personal' })
  expect(useStore.getState().settings.activeProfileId).toBe('personal')
  useStore.getState().setSettings({ profiles: useStore.getState().settings.profiles.map((profile) => profile.id === 'managed:user:channel' ? { ...profile, showInModelList: false, selectedModel: DEFAULT_IMAGES_MODEL } : profile) })
  const saved = useStore.getState().settings
  const loggedOut = normalizeSettings({ ...saved, profiles: [personal], activeProfileId: personal.id })
  const returned = mergeManagedProfiles(saved, [channel, second, third], 'user')
  expect(returned.profiles.map((profile) => profile.id)).toEqual(['personal', 'managed:user:channel', 'managed:user:second', 'managed:user:third'])
  expect(returned.activeProfileId).toBe(personal.id)
  expect(returned.profiles[1]).toMatchObject({ showInModelList: false, selectedModel: DEFAULT_IMAGES_MODEL })
  const expanded = mergeManagedProfiles(returned, [{ ...channel, models: [...channel.models, { ...channel.models[0], id: 'extra', modelId: 'extra-model' }] }, second, third], 'user')
  expect(expanded.profiles[1].model).toBe(`${DEFAULT_IMAGES_MODEL}, extra-model`)
  useStore.getState().setSettings({ ...returned, activeProfileId: 'managed:user:second' })
  const removed = mergeManagedProfiles(useStore.getState().settings, [third, channel], 'user')
  expect(removed.activeProfileId).toBe('managed:user:third')
  expect(removed.profiles.map((profile) => profile.id)).toEqual(['personal', 'managed:user:channel', 'managed:user:third'])
  const reset = mergeManagedProfiles(returned, [third, channel, second], 'user', true)
  expect(reset.profiles.map((profile) => profile.id)).toEqual(['managed:user:third', 'managed:user:channel', 'managed:user:second', 'personal'])
  expect(reset.activeProfileId).toBe('managed:user:third')
  expect(reset.profiles.every((profile) => !profile.serverChannelId || profile.showInModelList)).toBe(true)
  const relogged = mergeManagedProfiles(loggedOut, [second, channel], 'user')
  expect(relogged.profiles.map((profile) => profile.id)).toEqual(['managed:user:second', 'managed:user:channel', 'personal'])
  expect(relogged.activeProfileId).toBe('managed:user:second')
  expect(relogged.profiles[1]).toMatchObject({ showInModelList: true, selectedModel: undefined })
  const other = mergeManagedProfiles(loggedOut, [channel, second], 'other')
  expect(other.activeProfileId).toBe('managed:other:channel')
  expect(other.profiles[0].showInModelList).toBe(true)
})

it('个人 API 继续直接调用自己的地址，未登录的内置请求打开登录弹窗', async () => {
  await apiFetch('https://personal.example/v1/images/generations', { method: 'POST', headers: { Authorization: 'Bearer personal-key' }, body: '{}' })
  expect(fetch).toHaveBeenCalledWith('https://personal.example/v1/images/generations', expect.objectContaining({ headers: { Authorization: 'Bearer personal-key' } }))
  vi.mocked(fetch).mockClear()
  useAccount.setState({ session: null })
  await expect(apiFetch(`${window.location.origin}/api/generation/channels/channel/v1/images/generations`, { method: 'POST', body: '{}' })).rejects.toThrow('登录已过期')
  expect(useAccount.getState().authMode).toBe('login')
  expect(fetch).not.toHaveBeenCalled()
})

it.each(['generation_concurrency_limit', 'generation_user_concurrency_limit'])('并发拒绝 %s 显示未扣积分，不进入请求恢复', async (error) => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error }, { status: 429 }))
  const result = await apiFetch(`${window.location.origin}/api/generation/channels/channel/v1/images/generations`, { method: 'POST', body: '{}' }).catch((err: unknown) => err)
  expect(result).toBeInstanceOf(Error)
  expect(result).not.toBeInstanceOf(ManagedGenerationPendingError)
  expect((result as Error).message).toContain('此请求未扣积分')
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('站点请求已失败时刷新积分余额并结束恢复', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'generation_failed' }, { status: 409, headers: { 'X-Generation-State': 'failed' } }))
  await expect(apiFetch(`${window.location.origin}/api/generation/channels/channel/v1/images/generations`, { method: 'POST', body: '{}' })).rejects.toThrow('积分已退回')
  expect(useManagedGeneration.getState().revision).toBe(1)
})

it('站点明确拦截后提示退款，结束请求而不触发网络恢复', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'generation_blocked' }, { status: 409, headers: { 'X-Generation-State': 'failed' } }))
  const error = await apiFetch(window.location.origin + '/api/generation/channels/channel/v1/images/generations', { method: 'POST', body: '{}' }).catch((err) => err)
  expect(error).not.toBeInstanceOf(ManagedGenerationPendingError)
  expect(error.message).toContain('安全策略拦截，积分已退回')
  expect(useManagedGeneration.getState().revision).toBe(1)
})

it.each([
  ['failed', 'generation_failed', '无效密钥', '积分已退回'],
  ['unconfirmed', 'generation_unconfirmed', '上游连接中断', '积分暂时保留'],
])('站点配置提示 %s 显示积分状态，不触发登录或网络恢复', async (state, code, message, credits) => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: code, message }, { status: 409, headers: { 'X-Generation-State': state } }))
  const error = await callImageApi({ settings: serverSettings, prompt: 'a cat', params: { ...DEFAULT_PARAMS, n: 1 }, inputImageDataUrls: [], managedRequest: { id: 'rule' } }).catch((err) => err)
  expect(error.message).toContain(message + '，' + credits)
  expect(isNetworkRecoverableError(error)).toBe(false)
  expect(error).not.toBeInstanceOf(ManagedGenerationPendingError)
  expect(useAccount.getState().session).toEqual(session)
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('无法确认是否提交的临时限流仍保留请求恢复', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'server_error' }, { status: 429 }))
  await expect(apiFetch(`${window.location.origin}/api/generation/channels/channel/v1/images/generations`, { method: 'POST', body: '{}' })).rejects.toBeInstanceOf(ManagedGenerationPendingError)
})

it('异步查询的临时错误可恢复，断开浏览器连接不会取消服务端任务', async () => {
  const controller = new AbortController()
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ task_id: 'job' }, { headers: { 'X-Generation-Id': 'queued-request', 'X-Generation-State': 'queued' } }))
  await apiFetch(`${window.location.origin}/api/generation/channels/channel/v1/images/generations/async`, { method: 'POST', body: '{}', signal: controller.signal })
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'generation_failed' }, { status: 502 }))
  await expect(apiFetch(`${window.location.origin}/api/generation/channels/channel/v1/images/tasks/job`, { method: 'GET', signal: controller.signal })).rejects.toBeInstanceOf(ManagedGenerationPendingError)
  controller.abort()
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(vi.mocked(fetch).mock.calls.every(([url]) => !String(url).includes('/cancel'))).toBe(true)
})

it('提交前等待稳定任务 ID 持久化，202 后读取原请求结果', async () => {
  vi.useFakeTimers()
  const beforeSend = vi.fn(async () => {})
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ requestId: 'attempt:0' }, { status: 202 }))
  const promise = callImageApi({ settings: serverSettings, prompt: 'a cat', params: { ...DEFAULT_PARAMS, n: 1, size: '1024x1024' }, inputImageDataUrls: [], managedRequest: { id: 'attempt', beforeSend } })
  await vi.advanceTimersByTimeAsync(1001)
  expect((await promise).images).toEqual(['data:image/png;base64,aW1hZ2U='])
  expect(beforeSend).toHaveBeenCalledWith(0)
  const wire = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)
  expect(wire.requestId).toBe('attempt:0')
  expect(fetch).toHaveBeenLastCalledWith('/api/generation/requests/attempt%3A0?phase=submit', expect.objectContaining({ method: 'GET' }))
})

it('刷新恢复只读取原任务，不需要渠道目录，未提交的槽位不会触发新的生成', async () => {
  useManagedGeneration.setState({ channels: [] })
  const profile = { ...serverSettings.profiles[0], baseUrl: `${window.location.origin}/api/generation/channels/channel`, apiKey: 'managed' }
  const settings = normalizeSettings({ ...serverSettings, profiles: [profile] })
  const result = await callImageApi({ settings, prompt: 'a cat', params: { ...DEFAULT_PARAMS, n: 1, size: '1024x1024' }, inputImageDataUrls: [], managedRequest: { id: 'saved-attempt', recoverOnly: true } })
  expect(result.images).toHaveLength(1)
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch).toHaveBeenCalledWith('/api/generation/requests/saved-attempt%3A0?phase=submit', expect.objectContaining({ method: 'GET' }))
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ error: 'not_found' }, { status: 404 }))
  await expect(callImageApi({ settings, prompt: 'a cat', params: { ...DEFAULT_PARAMS, n: 1, size: '1024x1024' }, inputImageDataUrls: [], managedRequest: { id: 'missing-attempt', recoverOnly: true } })).rejects.toThrow('找不到此记录')
  expect(vi.mocked(fetch).mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true)
})

it('异步任务恢复使用同一个请求 ID 读取最终结果，不依赖服务商任务 ID', async () => {
  const controller = new AbortController()
  bindManagedRequestContext(controller.signal, { id: 'attempt', requestIndex: 2, recoverOnly: true })
  await apiFetch(`${window.location.origin}/api/generation/channels/channel/v1/images/tasks/provider-job`, { method: 'GET', signal: controller.signal })
  expect(fetch).toHaveBeenCalledWith('/api/generation/requests/attempt%3A2?phase=result', expect.objectContaining({ method: 'GET' }))
})

it('多图中任一请求断线时整批保持可恢复，重读各槽位的结果不会再次提交', async () => {
  const model = 'gemini-3-pro-image-preview'
  const google = { ...channel, provider: 'google' as const, models: [{ ...channel.models[0], modelId: model }] }
  useManagedGeneration.setState({ userId: 'user', channels: [google] })
  const profile = createDefaultOpenAIProfile({ id: 'site', provider: 'google', model, serverChannelId: channel.id })
  const settings = normalizeSettings({ profiles: [profile], activeProfileId: profile.id })
  const payload = { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'aW1hZ2U=' } }] } }] }
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(payload)).mockRejectedValueOnce(new TypeError('Failed to fetch'))
  const options = { settings, prompt: 'a cat', params: { ...DEFAULT_PARAMS, n: 2 }, inputImageDataUrls: [] }
  await expect(callImageApi({ ...options, managedRequest: { id: 'batch' } })).rejects.toBeInstanceOf(ManagedGenerationPendingError)
  expect(vi.mocked(fetch).mock.calls.map(([, init]) => JSON.parse(init!.body as string).requestId).sort()).toEqual(['batch:0', 'batch:1'])
  vi.mocked(fetch).mockClear()
  vi.mocked(fetch).mockImplementation(async () => Response.json(payload))
  const result = await callImageApi({ ...options, managedRequest: { id: 'batch', recoverOnly: true } })
  expect(result.images).toHaveLength(2)
  expect(vi.mocked(fetch).mock.calls.map(([url]) => url).sort()).toEqual(['/api/generation/requests/batch%3A0?phase=submit', '/api/generation/requests/batch%3A1?phase=submit'])
  expect(vi.mocked(fetch).mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true)
})

it('已接收响应头后断流仍可恢复，不发送取消请求', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(new Response(new ReadableStream({ start(controller) { controller.error(new TypeError('terminated')) } }), { headers: { 'X-Generation-State': 'completed' } }))
  await expect(callImageApi({ settings: serverSettings, prompt: 'a cat', params: { ...DEFAULT_PARAMS, n: 1 }, inputImageDataUrls: [], managedRequest: { id: 'interrupted' } })).rejects.toBeInstanceOf(ManagedGenerationPendingError)
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('会话初始化保留配置偏好，退出登录后移除后台配置并保留个人配置', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const personal = createDefaultOpenAIProfile({ id: 'personal', apiKey: 'personal-key' })
  const received = mergeManagedProfiles(normalizeSettings({ profiles: [personal] }), [channel], 'user')
  const saved = normalizeSettings({ ...received, profiles: received.profiles.map((profile) => profile.serverChannelId ? { ...profile, showInModelList: false } : profile), activeProfileId: received.profiles[0].id })
  useStore.getState().setSettings(saved)
  useAccount.setState({ ready: false, session: null, load: vi.fn(async () => {}) })
  const el = document.createElement('div')
  document.body.append(el)
  const root = createRoot(el)
  function Catalog() { useManagedCatalog(); return null }
  try {
    await act(async () => root.render(<Catalog />))
    expect(useStore.getState().settings.profiles).toHaveLength(2)
    vi.mocked(fetch).mockResolvedValueOnce(Response.json([channel]))
    await act(async () => useAccount.setState({ ready: true, session }))
    expect(useManagedGeneration.getState().generationConcurrency).toBe(4)
    expect(useStore.getState().settings.profiles[0].showInModelList).toBe(false)
    expect(useStore.getState().settings.activeProfileId).toBe('managed:user:channel')
    await act(async () => useAccount.getState().setSession(null))
    expect(useStore.getState().settings.profiles).toEqual([personal])
    expect(useManagedGeneration.getState().channels).toEqual([])
    expect(useManagedGeneration.getState().generationConcurrency).toBeUndefined()
    vi.mocked(fetch).mockResolvedValueOnce(Response.json([channel]))
    await act(async () => useAccount.setState({ ready: true, session }))
    expect(useStore.getState().settings.activeProfileId).toBe('managed:user:channel')
    expect(useStore.getState().settings.profiles[0].showInModelList).toBe(true)
  } finally {
    act(() => root.unmount())
    el.remove()
  }
})
