import type { DatabaseSync } from 'node:sqlite'
import { settingsQueries } from './db/settings.ts'
import type { PublicSiteSettings, SiteSettings } from './types.ts'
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

export function readPublicSiteSettings(db: DatabaseSync): PublicSiteSettings {
  const row = settingsQueries(db).publicSite.get()!
  return {
    name: String(row.name),
    allowRegistration: Boolean(row.allow_registration),
    emailEnabled: Boolean(row.email_enabled),
    requireEmailVerification: row.require_verification === 'true',
  }
}

export function readSmtpSettings(db: DatabaseSync): SiteSettings['smtp'] {
  const row = settingsQueries(db).smtp.get()!
  return {
    host: String(row.smtp_host),
    port: Number(row.smtp_port),
    secure: Boolean(row.smtp_secure),
    username: String(row.smtp_username),
    from: String(row.smtp_from),
    hasPassword: Boolean(row.has_password),
  }
}

export function readSiteSettings(db: DatabaseSync): SiteSettings {
  const catalog = readGenerationCatalog(db)
  return {
    ...readPublicSiteSettings(db),
    smtp: readSmtpSettings(db),
    dailyCredits: readCreditSettings(db).dailyCredits,
    ...readGenerationLimits(db),
    imageRetentionHours: readImageRetentionHours(db),
    preferredChannelId: catalog.preferredChannelId,
    availableConfigurations: catalog.channels.map((channel) => ({ id: channel.id, name: channel.name })),
  }
}
