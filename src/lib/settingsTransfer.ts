import type { AppSettings } from '../types'
import { createDefaultOpenAIProfile } from '../providers/profileConfig'
import { normalizeSettings } from '../store/settingsSchema'

export function getTransferSettings(settings: AppSettings): AppSettings {
  const profiles = settings.profiles.filter((profile) => !profile.serverChannelId)
  if (profiles.length === settings.profiles.length) return settings
  return normalizeSettings({
    ...settings,
    profiles: profiles.length ? profiles : [createDefaultOpenAIProfile()],
  })
}
