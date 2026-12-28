import type { AgentConversation, BatchProgress, TaskRecord } from '../types'
import { useSettingsDataTransfer } from './dataProgress'
import { isTaskActive } from './taskState'

export type DataOperationMode = NonNullable<ReturnType<typeof useSettingsDataTransfer.getState>['mode']>

export function hasActiveDataOperations(
  tasks: TaskRecord[],
  agentConversations: AgentConversation[],
  batchProgress?: BatchProgress | null,
) {
  return Boolean(batchProgress)
    || tasks.some(isTaskActive)
    || agentConversations.some((conversation) => conversation.rounds.some((round) => round.status === 'running'))
}

/** 互斥执行数据导入导出、清空或云同步操作，统一处理占用标记与结束复位 */
export async function runExclusiveDataOperation<T>(
  mode: DataOperationMode,
  run: () => Promise<T>,
  onBusy: () => T,
): Promise<T> {
  if (useSettingsDataTransfer.getState().mode) return onBusy()
  useSettingsDataTransfer.setState({ mode })
  try {
    return await run()
  } finally {
    useSettingsDataTransfer.setState({ mode: null })
  }
}
