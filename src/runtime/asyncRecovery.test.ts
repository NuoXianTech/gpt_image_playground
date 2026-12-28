// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS, type TaskRecord } from '../types'
import * as db from '../lib/db'
import * as registry from '../providers/registry'
import { createDefaultOpenAIProfile } from '../providers/profileConfig'
import { useStore } from '../store'
import { normalizeSettings } from '../store/settingsSchema'
import { clearAllTaskRecoveries, getTaskQueueCallbacks, pauseTaskForRecovery, stopTaskRequest, taskRequestControllers } from './asyncRecovery'

afterEach(() => {
  clearAllTaskRecoveries()
  vi.useRealTimers()
  vi.restoreAllMocks()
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
