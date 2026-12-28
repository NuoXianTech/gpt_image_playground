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
    if (version.user_version > 2) throw new Error('数据库版本高于当前程序支持的版本')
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
          created_at INTEGER NOT NULL
        );
        CREATE TABLE auth_limits (
          key TEXT PRIMARY KEY,
          attempts INTEGER NOT NULL,
          expires_at INTEGER NOT NULL
        );
        PRAGMA user_version = 1;
      `)
    })
    if (version.user_version < 2) inTransaction(db, () => {
      db.exec(`
        CREATE TABLE app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        INSERT INTO app_meta (key, value)
          SELECT 'admin_initialized', 'true' WHERE EXISTS (SELECT 1 FROM users WHERE role = 'admin');
        PRAGMA user_version = 2;
      `)
    })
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
