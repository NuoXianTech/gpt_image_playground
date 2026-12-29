import type { DatabaseSync } from 'node:sqlite'

// 预编译语句属于创建它的连接，不能跨数据库共用。
export function defineQueries<T extends object>(prepare: (db: DatabaseSync) => T) {
  const cache = new WeakMap<DatabaseSync, T>()
  return (db: DatabaseSync) => {
    const cached = cache.get(db)
    if (cached) return cached
    const queries = prepare(db)
    cache.set(db, queries)
    return queries
  }
}
