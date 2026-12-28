import type { DatabaseSync } from 'node:sqlite'
import type { SiteSettings } from './types.ts'
import { readCreditSettings } from './credits.ts'

export function readSiteSettings(db: DatabaseSync): SiteSettings {
  const row = db.prepare('SELECT * FROM site_settings WHERE id = 1').get()!
  return {
    name: row.name as string,
    allowRegistration: Boolean(row.allow_registration),
    emailEnabled: Boolean(row.smtp_host && row.smtp_from),
    requireEmailVerification: db.prepare("SELECT value FROM app_meta WHERE key = 'email_verification_required'").get()?.value === 'true',
    dailyCredits: readCreditSettings(db).dailyCredits,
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
