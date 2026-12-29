import type { getGenerationResult } from '../shared/generationResponse.ts'
import type { StoredChannel } from './generation.ts'

export type Protocol = Parameters<typeof getGenerationResult>[1]

function taskProtocol(version: 'v1' | 'v3', protocol: 'task' | 'sub2api') {
  const prefix = protocol === 'sub2api' ? `${version}/images/tasks/` : `${version}/tasks/`
  return {
    version, protocol, prefix,
    path: (id: string) => prefix + encodeURIComponent(id),
    receipt: (requestId: string) => protocol === 'sub2api' ? { task_id: requestId } : { data: [{ task_id: requestId }] },
  }
}

const tasks = {
  standard: taskProtocol('v1', 'task'),
  bytedance: taskProtocol('v3', 'task'),
  sub2api: taskProtocol('v1', 'sub2api'),
}

export function getTaskProtocol(channel: StoredChannel) {
  if (channel.provider === 'sb2api-async') return tasks.sub2api
  return channel.provider === 'bytedance' ? tasks.bytedance : tasks.standard
}

// 先用本站 ID 查找提交时的配置，再按该配置校验完整路径。
export function getTaskRequestId(path: string) {
  const task = Object.values(tasks).find((item) => path.startsWith(item.prefix))
  if (!task) return null
  const id = path.slice(task.prefix.length)
  return id && !/[/?]/.test(id) ? decodeURIComponent(id) : null
}

export function getRequestProtocol(path: string, channel: StoredChannel): Protocol | null {
  const task = getTaskProtocol(channel)
  if (path === 'v1/responses' && ['openai', 'new-api'].includes(channel.provider)) return 'responses'
  if (/^v1beta\/models\/[^/]+:(?:generateContent|streamGenerateContent)(?:\?alt=sse)?$/.test(path) && ['google', 'new-api'].includes(channel.provider)) return 'gemini'
  if (task.protocol === 'sub2api') return /^v1\/images\/(?:generations|edits)\/async$/.test(path) ? 'sub2api' : null
  if (channel.provider !== 'google' && [`${task.version}/images/generations`, `${task.version}/images/edits`].includes(path)) return 'images'
  return null
}
