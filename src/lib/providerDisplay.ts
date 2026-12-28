import type { ApiProvider, AppSettings, TaskRecord } from '../types'
import { getApiProviderLabel } from '../providers/profileConfig'
import { localizeApiProviderLabel } from './i18n'

export function getApiProviderDisplayLabel(settings: Pick<AppSettings, 'customProviders'>, provider: ApiProvider) {
  return localizeApiProviderLabel(provider, getApiProviderLabel(settings, provider))
}

export function isTaskProviderHidden(settings: Pick<AppSettings, 'profiles'>, task: Pick<TaskRecord, 'apiServerChannelId' | 'apiHideProvider'>) {
  if (!task.apiServerChannelId) return task.apiHideProvider === true
  const profile = settings.profiles.find((profile) => profile.serverChannelId === task.apiServerChannelId)
  return profile ? profile.hideProvider !== false : task.apiHideProvider !== false
}
