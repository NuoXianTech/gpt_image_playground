import type { DatabaseSync } from 'node:sqlite'
import type { SiteSettings } from './types.ts'
import { readCreditSettings } from './credits.ts'
import { readGenerationCatalog } from './generation.ts'

export function readGenerationLimits(db: DatabaseSync) {
  return {
    generationConcurrency: Number(db.prepare("SELECT value FROM app_meta WHERE key = 'generation_concurrency'").get()?.value ?? 16),
    userGenerationConcurrency: Number(db.prepare("SELECT value FROM app_meta WHERE key = 'user_generation_concurrency'").get()?.value ?? 4),
  }
}

export function readUserGenerationLimit(db: DatabaseSync, userId: string) {
  const row = db.prepare('SELECT value FROM app_meta WHERE key = ?').get(`user_generation_concurrency:${userId}`)
  const generationConcurrency = row ? Number(row.value) : null
  return { generationConcurrency, effectiveConcurrency: generationConcurrency ?? readGenerationLimits(db).userGenerationConcurrency }
}

export function readImageRetentionHours(db: DatabaseSync) {
  return Number(db.prepare("SELECT value FROM app_meta WHERE key = 'image_retention_hours'").get()?.value ?? 24)
}

export function readSiteSettings(db: DatabaseSync): SiteSettings {
  const row = db.prepare('SELECT * FROM site_settings WHERE id = 1').get()!
  const channels = readGenerationCatalog(db)
  const preferred = db.prepare("SELECT value FROM app_meta WHERE key = 'preferred_generation_channel'").get()?.value
  return {
    name: row.name as string,
    allowRegistration: Boolean(row.allow_registration),
    emailEnabled: Boolean(row.smtp_host && row.smtp_from),
    requireEmailVerification: db.prepare("SELECT value FROM app_meta WHERE key = 'email_verification_required'").get()?.value === 'true',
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
