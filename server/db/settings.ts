import { defineQueries } from './queries.ts'

export const settingsQueries = defineQueries((db) => ({
  update: db.prepare(`
    UPDATE site_settings
    SET name = ?, allow_registration = ?, smtp_host = ?, smtp_port = ?, smtp_secure = ?,
        smtp_username = ?, smtp_from = ?,
        smtp_password = CASE WHEN ? THEN '' WHEN ? IS NOT NULL THEN ? ELSE smtp_password END
    WHERE id = 1
  `),
  remove: db.prepare('DELETE FROM app_meta WHERE key = ?'),
  put: db.prepare(`
    INSERT INTO app_meta (key, value)
    VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `),
  announcement: db.prepare('SELECT announcement FROM site_settings WHERE id = 1'),
  insert: db.prepare('INSERT INTO app_meta (key, value) VALUES (?, ?)'),
  updateValue: db.prepare('UPDATE app_meta SET value = ? WHERE key = ?'),
  adminInitialized: db.prepare("SELECT 1 FROM app_meta WHERE key = 'admin_initialized'"),
  initializeAdmin: db.prepare("INSERT INTO app_meta VALUES ('admin_initialized', 'true')"),
  smtpPassword: db.prepare('SELECT smtp_password FROM site_settings WHERE id = 1'),
  value: db.prepare('SELECT value FROM app_meta WHERE key = ?'),
  clearExpiredCodes: db.prepare(`
    DELETE FROM app_meta
    WHERE key LIKE 'email_code:%' AND CAST(json_extract(value, '$.expiresAt') AS INTEGER) <= ?
  `),
  removeIfUnchanged: db.prepare('DELETE FROM app_meta WHERE key = ? AND value = ?'),
  publicSite: db.prepare(`
    SELECT name, allow_registration, (smtp_host <> '' AND smtp_from <> '') AS email_enabled,
      (SELECT value FROM app_meta WHERE key = 'email_verification_required') AS require_verification
    FROM site_settings WHERE id = 1
  `),
  smtp: db.prepare(`
    SELECT smtp_host, smtp_port, smtp_secure, smtp_username, smtp_from, smtp_password <> '' AS has_password
    FROM site_settings WHERE id = 1
  `),
}))
