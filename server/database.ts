import { mkdirSync, chmodSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export function openDatabase(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(path)
  try {
    if (path !== ':memory:') chmodSync(path, 0o600)
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL')
    const version = db.prepare('PRAGMA user_version').get() as { user_version: number }
    if (version.user_version > 1) throw new Error('数据库版本高于当前程序支持的版本')
    if (version.user_version === 0) inTransaction(db, () => {
      db.exec(`
        CREATE TABLE users (
          id TEXT PRIMARY KEY,
          email TEXT NOT NULL COLLATE NOCASE UNIQUE,
          name TEXT NOT NULL,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('admin', 'user')),
          status TEXT NOT NULL CHECK (status IN ('active', 'disabled')),
          created_at INTEGER NOT NULL
        );
        CREATE TABLE sessions (
          token_hash TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          csrf_token TEXT NOT NULL,
          expires_at INTEGER NOT NULL
        );
        CREATE INDEX sessions_user ON sessions(user_id);
        CREATE INDEX sessions_expiry ON sessions(expires_at);
        CREATE TABLE audit_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
          action TEXT NOT NULL,
          ip TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          target TEXT
        );
        CREATE TABLE auth_limits (
          key TEXT PRIMARY KEY,
          attempts INTEGER NOT NULL,
          expires_at INTEGER NOT NULL
        );
        CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE site_settings (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          name TEXT NOT NULL DEFAULT 'GPT Image Playground',
          announcement TEXT NOT NULL DEFAULT '',
          allow_registration INTEGER NOT NULL DEFAULT 1 CHECK (allow_registration IN (0, 1)),
          smtp_host TEXT NOT NULL DEFAULT '',
          smtp_port INTEGER NOT NULL DEFAULT 587,
          smtp_secure INTEGER NOT NULL DEFAULT 0 CHECK (smtp_secure IN (0, 1)),
          smtp_username TEXT NOT NULL DEFAULT '',
          smtp_password TEXT NOT NULL DEFAULT '',
          smtp_from TEXT NOT NULL DEFAULT ''
        );
        INSERT INTO site_settings (id) VALUES (1);
        PRAGMA user_version = 1;
      `)
    })
    db.exec(`
      CREATE TABLE IF NOT EXISTS credit_balances (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        balance INTEGER NOT NULL CHECK (balance >= 0)
      );
      CREATE TABLE IF NOT EXISTS credit_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        amount INTEGER NOT NULL,
        balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
        kind TEXT NOT NULL,
        reason TEXT NOT NULL,
        actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        request_id TEXT NOT NULL UNIQUE,
        checkin_date TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS credit_entries_user ON credit_entries(user_id, id DESC);
      CREATE UNIQUE INDEX IF NOT EXISTS credit_entries_checkin ON credit_entries(user_id, checkin_date) WHERE checkin_date IS NOT NULL;
      CREATE TABLE IF NOT EXISTS generation_requests (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        channel_id TEXT NOT NULL,
        channel TEXT NOT NULL,
        model TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        requested INTEGER NOT NULL,
        price INTEGER NOT NULL,
        charged INTEGER NOT NULL,
        state TEXT NOT NULL,
        job_id TEXT,
        response_status INTEGER,
        response_type TEXT,
        response_body TEXT,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS generation_requests_state ON generation_requests(state, created_at);
      CREATE TABLE IF NOT EXISTS generation_images (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL REFERENCES generation_requests(id) ON DELETE CASCADE,
        mime TEXT NOT NULL,
        width INTEGER NOT NULL,
        height INTEGER NOT NULL,
        bytes INTEGER NOT NULL,
        metadata TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS generation_images_request ON generation_images(request_id);
      CREATE INDEX IF NOT EXISTS generation_images_expiry ON generation_images(expires_at);
      CREATE INDEX IF NOT EXISTS generation_images_created ON generation_images(created_at DESC);
    `)
    return db
  } catch (err) {
    db.close()
    throw err
  }
}

export function inTransaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = run()
    db.exec('COMMIT')
    return result
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}
