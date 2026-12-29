import { existsSync, mkdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { openDatabase } from './database.ts'
import { createImageStore } from './imageStore.ts'

it('删除提交后缩略图清理失败，不恢复记录，定时清理会重试', async () => {
  const db = openDatabase(':memory:')
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const store = createImageStore(db)
  try {
    const img = await store.save('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', '{}', AbortSignal.timeout(5000))
    db.exec(`
      INSERT INTO users VALUES ('admin', 'a@example.com', 'Admin', 'hash', 'admin', 'active', 1);
      INSERT INTO generation_requests (id,user_id,channel_id,channel,model,fingerprint,requested,price,charged,state,created_at,expires_at)
      VALUES ('r','admin','c','{}','{}','f',1,1,1,'completed',1,2)
    `)
    db.prepare("INSERT INTO generation_images VALUES (?, 'r', 'image/png', 1, 1, 1, '{}', 1, ?)").run(img.id, Date.now() + 3600000)
    const thumb = store.path(img.id, true)
    // 同名目录让单文件删除失败，不依赖操作系统对只读文件的处理。
    unlinkSync(thumb)
    mkdirSync(thumb)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(store.remove(img.id, 'admin', '127.0.0.1')).toBe(true)
    expect(existsSync(store.path(img.id))).toBe(false)
    expect(db.prepare('SELECT id FROM generation_images').get()).toBeUndefined()
    expect(db.prepare('SELECT action FROM audit_logs').all()).toEqual([{ action: 'image.delete' }])
    rmdirSync(thumb)
    writeFileSync(thumb, 'retry')
    vi.advanceTimersByTime(60_000)
    expect(existsSync(thumb)).toBe(false)
  } finally {
    store.stop()
    vi.useRealTimers()
    vi.restoreAllMocks()
    db.close()
  }
})
