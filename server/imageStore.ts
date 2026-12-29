import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { inTransaction } from './database.ts'
import { writeAudit } from './db/audit.ts'
import { imageQueries } from './db/images.ts'
import { ResizeFit, Transformer } from '@napi-rs/image'
import { readImageBytes } from './imageDownload.ts'

export type StoredImage = {
  id: string
  mime: string
  width: number
  height: number
  bytes: number
  metadata: string
}

export function createImageStore(db: DatabaseSync) {
  const database = db.location()
  const dir = database ? join(dirname(database), basename(database) === 'playground.sqlite' ? 'images' : basename(database) + '.images') : join(tmpdir(), 'gip-' + randomUUID())
  const path = (id: string, thumb = false) => join(dir, id + (thumb ? '.gip-thumb' : '.gip-image'))

  const queries = imageQueries(db)
  const pending = new Set<string>()
  // 文件删除无法随 SQLite 回滚，只清理已提交删除或从未登记的文件。
  const discard = (id: string) => {
    pending.delete(id)
    for (const thumb of [false, true]) {
      try { rmSync(path(id, thumb), { force: true }) } catch (err) {
        pending.add(id)
        console.warn('清理图片文件失败，将重试', err)
      }
    }
  }

  const remove = (id: string, actorId: string, ip: string) => {
    const removed = inTransaction(db, () => {
      const now = Date.now()
      if (!queries.removeActive.run(id, now).changes) return false
      writeAudit(db, actorId, 'image.delete', ip, now, id)
      return true
    })
    if (removed) discard(id)
    return removed
  }

  const cleanup = () => {
    if (!db.isOpen) return
    for (const id of [...pending]) discard(id)
    try {
      const expired = queries.removeExpired.all(Date.now())
      for (const row of expired) discard(String(row.id))
    } catch (err) { console.warn('清理过期图片失败', err) }
  }
  // 进程可能在写入文件后、登记前，或删除记录后、清理文件前退出。
  const orphans = new Set<string>()
  for (const file of existsSync(dir) ? readdirSync(dir) : []) {
    const id = file.match(/^([a-f0-9-]{36})\.gip-(?:image|thumb)$/)?.[1]
    if (id && !queries.exists.get(id)) orphans.add(id)
  }
  cleanup()
  for (const id of orphans) discard(id)
  const timer = setInterval(cleanup, 60_000)
  timer.unref()

  const save = async (value: string, metadata: string, signal: AbortSignal): Promise<StoredImage> => {
    const bytes = await readImageBytes(value, signal)
    signal.throwIfAborted()
    const svg = /^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/i.test(bytes.subarray(0, 512).toString())
    if (svg && (bytes.length > 4 * 1024 * 1024 || /<(?:script|foreignObject|!DOCTYPE)\b|\son\w+\s*=|(?:href|src)\s*=\s*['"](?!#)|@import|url\(\s*['"]?(?!#|['"]#)/i.test(bytes.toString()))) throw new Error('不支持的 SVG 内容')
    const image = svg ? Transformer.fromSvg(bytes, { loadLocalImages: false }) : new Transformer(bytes)
    const meta = await image.metadata()
    const format = svg ? 'svg+xml' : meta.format.toLowerCase()
    if (!['png', 'jpeg', 'gif', 'webp', 'svg+xml'].includes(format) || !meta.width || !meta.height || meta.width * meta.height > 64_000_000) throw new Error('不支持的图片格式或尺寸')
    if (Math.max(meta.width, meta.height) > 320) image.resize({ width: 320, height: 320, fit: ResizeFit.Inside })
    const thumbnail = await image.webp(78)
    signal.throwIfAborted()
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const id = randomUUID()
    try {
      await writeFile(path(id), bytes, { mode: 0o600, flag: 'wx' })
      await writeFile(path(id, true), thumbnail, { mode: 0o600, flag: 'wx' })
      return { id, mime: 'image/' + format, width: meta.width, height: meta.height, bytes: bytes.length, metadata }
    } catch (err) {
      discard(id)
      throw err
    }
  }

  return {
    save, remove, discard, path,
    stop() {
      clearInterval(timer)
      if (!database) rmSync(dir, { recursive: true, force: true })
    },
  }
}
