import type { DatabaseSync } from 'node:sqlite'
import { settingsQueries } from './db/settings.ts'
import type { SiteSettings } from './types.ts'
import { readCreditSettings } from './credits.ts'
import { readGenerationCatalog } from './generation.ts'

export function readGenerationLimits(db: DatabaseSync) {
  return {
    generationConcurrency: Number(settingsQueries(db).value.get('generation_concurrency')?.value ?? 16),
    userGenerationConcurrency: Number(settingsQueries(db).value.get('user_generation_concurrency')?.value ?? 4),
  }
}

export function readUserGenerationLimit(db: DatabaseSync, userId: string) {
  const row = settingsQueries(db).value.get(`user_generation_concurrency:${userId}`)
  const generationConcurrency = row ? Number(row.value) : null
  return { generationConcurrency, effectiveConcurrency: generationConcurrency ?? readGenerationLimits(db).userGenerationConcurrency }
}

export function readImageRetentionHours(db: DatabaseSync) {
  return Number(settingsQueries(db).value.get('image_retention_hours')?.value ?? 24)
}

export function readSiteSettings(db: DatabaseSync): SiteSettings {
  const row = settingsQueries(db).site.get()!
  const channels = readGenerationCatalog(db)
  const preferred = settingsQueries(db).value.get('preferred_generation_channel')?.value
  return {
    name: row.name as string,
    allowRegistration: Boolean(row.allow_registration),
    emailEnabled: Boolean(row.smtp_host && row.smtp_from),
    requireEmailVerification: settingsQueries(db).value.get('email_verification_required')?.value === 'true',
    dailyCredits: readCreditSettings(db).dailyCredits,
    ...readGenerationLimits(db),
    imageRetentionHours: readImageRetentionHours(db),
    preferredChannelId: channels.find((channel) => channel.id === preferred)?.id ?? '',
    availableConfigurations: channels.map((channel) => ({ id: channel.id, name: channel.name })),
    smtp: {
      host: row.smtp_host as string,
      port: row.smtp_port as number,
      secure: Boolean(row.smtp_secure),
      username: row.smtp_username as string,
      from: row.smtp_from as string,
      hasPassword: Boolean(row.smtp_password),
    },
  }
}
