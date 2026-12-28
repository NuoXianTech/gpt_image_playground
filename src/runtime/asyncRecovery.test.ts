// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS, type TaskRecord } from '../types'
import * as db from '../lib/db'
import * as registry from '../providers/registry'
import { createDefaultOpenAIProfile, DEFAULT_IMAGES_MODEL } from '../providers/profileConfig'
import { useAccount } from '../lib/account'
import { useManagedGeneration } from '../lib/managedGeneration'
import { useStore } from '../store'
import { normalizeSettings } from '../store/settingsSchema'
import { createTaskDonePatch, createTaskErrorPatch, getTaskRecoveryKind, markInterruptedRunningTasks } from '../lib/taskState'
import { clearAllTaskRecoveries, getTaskQueueCallbacks, pauseTaskForRecovery, scheduleTaskRecovery, stopTaskRequest, taskRequestControllers } from './asyncRecovery'

const account = useAccount.getState()
const managed = useManagedGeneration.getState()

afterEach(() => {
  clearAllTaskRecoveries()
  useAccount.setState(account, true)
  useManagedGeneration.setState(managed, true)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('重载后即使渠道已从目录移除，仍可按服务器快照恢复已提交的内置异步任务', async () => {
  vi.useFakeTimers()
  const task: TaskRecord = { id: 'managed-task', prompt: 'a cat', params: DEFAULT_PARAMS, inputImageIds: [], outputImages: [], apiProvider: 'sb2api-async',
    apiProfileId: 'site', apiServerChannelId: 'channel', apiProfileName: '网站生图', apiModel: DEFAULT_IMAGES_MODEL, status: 'error', createdAt: 1, elapsed: null, finishedAt: null, error: 'network',
    asyncJob: { kind: 'custom', jobId: 'job', recoverable: true } }
  const settings = normalizeSettings({})
  useStore.setState({ tasks: [task], settings })
  useAccount.setState({ session: { user: { id: 'user', email: 'user@example.com', name: 'User', role: 'user', status: 'active', createdAt: 1 }, csrfToken: 'csrf', bootstrapRequired: false } })
  useManagedGeneration.setState({ channels: [] })
  vi.spyOn(db, 'putTask').mockResolvedValue(task.id)
  const poll = vi.spyOn(registry, 'pollProviderAsyncJob').mockResolvedValue({ images: [] })
  scheduleTaskRecovery(task.id, 0)
  await vi.advanceTimersByTimeAsync(1)
  expect(poll).toHaveBeenCalledWith(settings, expect.objectContaining({ id: 'site', apiKey: 'managed', baseUrl: `${window.location.origin}/api/generation/channels/channel`, model: DEFAULT_IMAGES_MODEL }), task.asyncJob, DEFAULT_PARAMS, expect.any(AbortSignal))
  expect(useStore.getState().tasks[0].status).toBe('done')
})

it('保存异步回执并恢复断线任务，忽略停止后的迟到回执', async () => {
  vi.useFakeTimers()
  const profile = createDefaultOpenAIProfile()
  const settings = normalizeSettings({ profiles: [profile], activeProfileId: profile.id })
  const job = { kind: 'custom' as const, jobId: 'example-job', recoverable: false }
  const task: TaskRecord = {
    id: 'example', prompt: 'example', params: DEFAULT_PARAMS, inputImageIds: [], outputImages: [],
    apiProvider: profile.provider, apiProfileId: profile.id, status: 'running', createdAt: 1, elapsed: null, finishedAt: null, error: null,
  }
  useStore.setState({ tasks: [task], settings })
  const save = vi.spyOn(db, 'putTask').mockResolvedValue(task.id)
  const poll = vi.spyOn(registry, 'pollProviderAsyncJob').mockResolvedValue({ images: [] })
  const controller = new AbortController()
  taskRequestControllers.set(task.id, controller)
  const callbacks = getTaskQueueCallbacks(task.id, controller)
  callbacks.onCustomTaskEnqueued?.({ taskId: job.jobId })
  expect(save.mock.lastCall![0].asyncJob).toEqual(job)
  stopTaskRequest(task.id)
  callbacks.onCustomTaskEnqueued?.({ taskId: 'stale' })
  expect(save).toHaveBeenCalledTimes(1)
  expect(pauseTaskForRecovery(useStore.getState().tasks[0], new TypeError('Failed to fetch'))).toBe(true)
  expect(save.mock.lastCall![0]).toMatchObject({ status: 'error', asyncJob: { ...job, recoverable: true } })
  await vi.advanceTimersByTimeAsync(10_000)
  expect(poll).toHaveBeenCalledOnce()
  expect(poll).toHaveBeenCalledWith(settings, expect.objectContaining({ id: profile.id }), expect.objectContaining({ ...job, recoverable: true }), DEFAULT_PARAMS, expect.any(AbortSignal))
  expect(useStore.getState().tasks[0]).toMatchObject({ status: 'done', asyncJob: job })
})

it('站点任务在请求前保存账号、配置快照与槽位，刷新时保持可恢复状态', async () => {
  const profile = createDefaultOpenAIProfile({ id: 'site', serverChannelId: 'channel', apiKey: 'managed', baseUrl: 'internal', model: DEFAULT_IMAGES_MODEL })
  const task: TaskRecord = { id: 'persisted-task', prompt: 'a cat', params: DEFAULT_PARAMS, inputImageIds: [], outputImages: [], apiProvider: 'openai', apiServerChannelId: 'channel', apiModel: DEFAULT_IMAGES_MODEL, status: 'running', createdAt: 1, finishedAt: null, elapsed: null, error: null }
  useAccount.setState({ session: { user: { id: 'user', email: 'user@example.com', name: 'User', role: 'user', status: 'active', createdAt: 1 }, csrfToken: 'csrf', bootstrapRequired: false } })
  useStore.setState({ tasks: [task] })
  const save = vi.spyOn(db, 'putTask').mockResolvedValue(task.id)
  const controller = new AbortController()
  taskRequestControllers.set(task.id, controller)
  const callbacks = getTaskQueueCallbacks(task.id, controller, profile)
  await Promise.all([callbacks.managedRequest!.beforeSend!(0), callbacks.managedRequest!.beforeSend!(1)])
  const latest = useStore.getState().tasks[0]
  expect(latest.serverJob).toMatchObject({ userId: 'user', profile: { apiKey: '', baseUrl: '' }, requests: [0, 1], recoverable: true })
  expect(save.mock.lastCall![0].serverJob).toEqual(latest.serverJob)
  expect(markInterruptedRunningTasks([latest], 100).interruptedTasks).toEqual([])
  expect(getTaskRecoveryKind(latest)).toBe('server')
  expect(createTaskDonePatch(latest, 100).serverJob?.recoverable).toBe(false)
  expect(createTaskErrorPatch(latest, 'failed', 100).serverJob?.recoverable).toBe(false)
  stopTaskRequest(task.id)
  useStore.setState({ tasks: [task] })
  const retryController = new AbortController()
  taskRequestControllers.set(task.id, retryController)
  expect(getTaskQueueCallbacks(task.id, retryController, profile).managedRequest?.id).not.toBe(callbacks.managedRequest!.id)
  stopTaskRequest(task.id)
})

it('站点任务恢复保留原配置和请求 ID，只查询结果；切换账号时等待正确账号登录', async () => {
  vi.useFakeTimers()
  const profile = createDefaultOpenAIProfile({ id: 'site', serverChannelId: 'channel', model: DEFAULT_IMAGES_MODEL, codexCli: true })
  const task: TaskRecord = { id: 'recover-site', prompt: 'a cat', params: { ...DEFAULT_PARAMS, n: 2 }, inputImageIds: [], outputImages: [], apiProvider: 'openai', apiProfileId: 'site', apiServerChannelId: 'channel', apiModel: DEFAULT_IMAGES_MODEL, status: 'running', createdAt: 1, finishedAt: null, elapsed: null, error: null, serverJob: { id: 'saved-attempt', userId: 'user', profile, requests: [0, 1], recoverable: true } }
  useStore.setState({ tasks: [task], settings: normalizeSettings({}) })
  useAccount.setState({ session: null })
  vi.spyOn(db, 'putTask').mockResolvedValue(task.id)
  const call = vi.spyOn(registry, 'callImageApi').mockResolvedValue({ images: [] })
  scheduleTaskRecovery(task.id, 0)
  await vi.advanceTimersByTimeAsync(1)
  expect(call).not.toHaveBeenCalled()
  useAccount.setState({ session: { user: { id: 'user', email: 'user@example.com', name: 'User', role: 'user', status: 'active', createdAt: 1 }, csrfToken: 'csrf', bootstrapRequired: false } })
  await vi.advanceTimersByTimeAsync(10000)
  expect(call).toHaveBeenCalledOnce()
  expect(call).toHaveBeenCalledWith(expect.objectContaining({ managedRequest: { id: 'saved-attempt', userId: 'user', recoverOnly: true }, params: task.params, settings: expect.objectContaining({ profiles: [expect.objectContaining({ id: 'site', codexCli: true, apiKey: 'managed' })] }) }))
  expect(useStore.getState().tasks[0]).toMatchObject({ status: 'done', serverJob: { recoverable: false } })
})
