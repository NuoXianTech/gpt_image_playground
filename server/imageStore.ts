import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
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

  const remove = (id: string) => {
    for (const thumb of [false, true]) rmSync(path(id, thumb), { force: true })
    db.prepare('DELETE FROM generation_images WHERE id = ?').run(id)
  }
  const cleanup = () => {
    if (!db.isOpen) return
    for (const row of db.prepare('SELECT id FROM generation_images WHERE expires_at <= ? LIMIT 500').all(Date.now())) {
      try { remove(String(row.id)) } catch (err) { console.warn('清理过期图片失败', err) }
    }
  }
  // 进程可能在文件写入后、结算事务提交前退出。
  const exists = db.prepare('SELECT 1 FROM generation_images WHERE id = ?')
  for (const file of existsSync(dir) ? readdirSync(dir) : []) {
    const id = file.match(/^([a-f0-9-]{36})\.gip-(?:image|thumb)$/)?.[1]
    if (!id || exists.get(id)) continue
    try { rmSync(join(dir, file), { force: true }) }
    catch (err) { console.warn('清理未关联图片失败', err) }
  }
  cleanup()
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
      remove(id)
      throw err
    }
  }

  return {
    save, remove, path,
    stop() {
      clearInterval(timer)
      if (!database) rmSync(dir, { recursive: true, force: true })
    },
  }
}
