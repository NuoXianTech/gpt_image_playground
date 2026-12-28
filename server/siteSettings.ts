import type { DatabaseSync } from 'node:sqlite'
import type { SiteSettings } from './types.ts'

export function readSiteSettings(db: DatabaseSync): SiteSettings {
  const row = db.prepare('SELECT * FROM site_settings WHERE id = 1').get()!
  return {
    name: row.name as string,
    allowRegistration: Boolean(row.allow_registration),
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
