import { describe, expect, it } from 'vitest'
import { DEFAULT_PARAMS, IMAGE_PARAMETER_VALUES, IMAGE_THINKING_LEVELS } from '../types'
import type { TaskParams, TaskRecord } from '../types'
import { normalizeStoredTaskParams, pickActualParams } from '../domain/image'
import {
  normalizeActualParams,
  normalizeTaskImageMetadata,
  createTaskDonePatch,
  createTaskErrorPatch,
  deriveAgentImageActualParams,
  deriveGalleryActualParams,
  firstActualParams,
  getRecoverableTaskJob,
  getTaskAsyncJob,
  getTaskRecoveryKind,
  getTaskLifecycle,
  mapActualParamsByImage,
  mapRevisedPromptsByImage,
  markInterruptedRunningTasks,
} from './taskState'

it('草稿与响应接受定义表中的质量选项，各自处理未知值', () => {
  for (const quality of IMAGE_PARAMETER_VALUES.quality) {
    expect(normalizeStoredTaskParams({ quality }, DEFAULT_PARAMS).quality).toBe(quality)
    expect(pickActualParams({ quality })).toEqual({ quality })
  }
  for (const thinking_level of IMAGE_THINKING_LEVELS) {
    expect(normalizeStoredTaskParams({ thinking_level }, DEFAULT_PARAMS).thinking_level).toBe(thinking_level)
  }
  expect(normalizeStoredTaskParams({ quality: 'unknown' }, DEFAULT_PARAMS).quality).toBe(DEFAULT_PARAMS.quality)
  expect(pickActualParams({ quality: 'unknown' })).toEqual({})
})

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: 'task-a',
    prompt: 'prompt',
    params: { ...DEFAULT_PARAMS },
    inputImageIds: [],
    outputImages: [],
    status: 'done',
    error: null,
    createdAt: 1,
    finishedAt: 2,
    elapsed: 1,
    ...overrides,
  }
}

describe('task lifecycle patches', () => {
  it('仅恢复含有效异步回执的任务，终止状态保持不变', () => {
    const running = task({ id: 'running', apiProvider: 'openai', status: 'running', createdAt: 1000 })
    const pending = task({ id: 'pending', apiProvider: 'sb2api-async', status: 'error', asyncJob: { kind: 'custom', jobId: 'job', recoverable: true } })
    const missingProvider = task({ id: 'missing', status: 'running', asyncJob: { kind: 'custom', jobId: 'job', recoverable: true } })
    const done = { ...pending, id: 'done', status: 'done' as const }
    expect(getTaskAsyncJob(pending)).toEqual(pending.asyncJob)
    expect(getTaskRecoveryKind(pending)).toBe('custom')
    expect(getTaskLifecycle(pending)).toBe('recovering')
    expect(getRecoverableTaskJob(missingProvider)).toBeNull()
    const result = markInterruptedRunningTasks([running, pending, missingProvider, done], 4000)
    expect(result.interruptedTasks.map((item) => item.id)).toEqual(['running', 'missing'])
    expect(result.tasks[0]).toMatchObject({ status: 'error', error: '请求中断', finishedAt: 4000, elapsed: 3000 })
    expect(result.tasks[1]).toBe(pending)
    expect(result.tasks[3]).toBe(done)
    for (const patch of [createTaskDonePatch(pending, 4000), createTaskErrorPatch(pending, '失败', 4000)]) {
      expect(getRecoverableTaskJob({ ...pending, ...patch })).toBeNull()
      expect(patch.asyncJob?.recoverable).toBe(false)
    }
  })

  it('derives done and error terminal fields from the caller time', () => {
    const source = task({ createdAt: 1_000 })

    expect(createTaskDonePatch(source, 4_000)).toEqual({
      status: 'done',
      error: null,
      finishedAt: 4_000,
      elapsed: 3_000,
    })
    expect(createTaskErrorPatch(source, '失败', 4_000)).toEqual({
      status: 'error',
      error: '失败',
      finishedAt: 4_000,
      elapsed: 3_000,
    })
  })

  it('measures a retried attempt from its latest start without changing creation time', () => {
    const source = task({ createdAt: 1_000, startedAt: 7_000 })
    expect(createTaskDonePatch(source, 10_000).elapsed).toBe(3_000)
    expect(createTaskErrorPatch(source, '失败', 10_000).elapsed).toBe(3_000)
    expect(markInterruptedRunningTasks([{ ...source, status: 'running' }], 10_000).tasks[0].elapsed).toBe(3_000)
  })

  it('corrects saved cross-origin download failures only when the generated link is known', () => {
    const url = 'https://images.example.com/generated.png'
    const old = task({ status: 'error', rawImageUrls: [url], error: '图片已生成，但因服务商未允许跨域，图片链接下载失败。 可点链接按钮复制结果链接。' })
    expect(normalizeTaskImageMetadata(old)).toMatchObject({ status: 'done', error: null, remoteOutputs: [{ requestIndex: 0, url }] })
    const unknown = { ...old, error: '图片链接下载失败（可能因跨域限制、链接过期或网络异常）。' }
    expect(normalizeTaskImageMetadata(unknown)).toMatchObject({ status: 'done', remoteOutputs: [{ url, downloadError: unknown.error }] })
    const noLinks = { ...unknown, rawImageUrls: [] }
    expect(normalizeTaskImageMetadata(noLinks)).toBe(noLinks)
  })
})

describe('task actual params', () => {
  it('异步结果保留单张参数，同步结果按最终图片数量汇总', () => {
    const list: Array<Partial<TaskParams>> = [{ output_format: 'png', size: '1254x1254' }]
    expect(deriveGalleryActualParams(true, { n: 8 }, list, 1)).toEqual({ output_format: 'png' })
    expect(deriveGalleryActualParams(false, { output_format: 'png' }, list, 2)).toEqual({ output_format: 'png', n: 2 })
  })

  it('清理尺寸类响应字段，保留请求参数和其他响应属性', () => {
    const source = task({
      outputImages: ['a', 'b'],
      actualParams: { size: '2K', aspect_ratio: '1:1', resolution: '2K', quality: 'high' },
      actualParamsByImage: { a: { size: '1024x1024' }, b: { resolution: '1K', output_format: 'png' } },
    })
    const result = normalizeTaskImageMetadata(source)
    expect(result.actualParams).toEqual({ quality: 'high' })
    expect(result.actualParamsByImage).toEqual({ b: { output_format: 'png' } })
    expect(result.params).toBe(source.params)
    expect(source.actualParams?.size).toBe('2K')
    expect(normalizeTaskImageMetadata(result)).toBe(result)
    expect(normalizeActualParams({ size: '2K' })).toBeUndefined()
  })

  it('清理不属于剩余输出的逐图参数和提示词，保留同图的其他槽位', () => {
    const source = task({
      outputImages: ['a', 'a'],
      actualParamsByImage: { a: { quality: 'high' }, deleted: { quality: 'low' } },
      revisedPromptByImage: { a: 'A', deleted: 'Deleted' },
    })
    const result = normalizeTaskImageMetadata(source)
    expect(result.actualParamsByImage).toEqual({ a: { quality: 'high' } })
    expect(result.revisedPromptByImage).toEqual({ a: 'A' })
    expect(normalizeTaskImageMetadata(result)).toBe(result)
    expect(source.revisedPromptByImage?.deleted).toBe('Deleted')
  })

  it('maps only non-empty actual params to matching output ids', () => {
    const paramsList: Array<Partial<TaskParams> | undefined> = [undefined, {}, { size: '1024x1024', quality: 'high' }, { output_format: 'webp' }]

    expect(firstActualParams(paramsList)).toEqual({ quality: 'high' })
    expect(mapActualParamsByImage(['image-a', 'image-b', 'image-c'], paramsList)).toEqual({
      'image-c': { quality: 'high' },
    })
  })

  it('derives Agent single-image params with a fixed output count', () => {
    expect(deriveAgentImageActualParams({ output_format: 'webp' })).toEqual({
      output_format: 'webp',
      n: 1,
    })
    expect(deriveAgentImageActualParams({ size: '1024x1024' })).toEqual({
      n: 1,
    })
  })

  it('maps only non-blank revised prompts without trimming stored values', () => {
    expect(mapRevisedPromptsByImage(['image-a', 'image-b', 'image-c'], [' revised ', ' ', undefined])).toEqual({
      'image-a': ' revised ',
    })
    expect(mapRevisedPromptsByImage(['image-a'], [])).toBeUndefined()
  })
})
