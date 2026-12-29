import { mkdirSync, chmodSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { BASE_SCHEMA, GENERATION_SCHEMA } from './db/schema.ts'

export function openDatabase(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(path)
  try {
    if (path !== ':memory:') chmodSync(path, 0o600)
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL')
    const version = db.prepare('PRAGMA user_version').get() as { user_version: number }
    if (version.user_version > 1) throw new Error('数据库版本高于当前程序支持的版本')
    if (version.user_version === 0) inTransaction(db, () => {
      db.exec(BASE_SCHEMA)
    })
    db.exec(GENERATION_SCHEMA)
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
