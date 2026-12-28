import type { AnnouncementContext, AnnouncementOs } from '../../server/announcementConditions'
import { matchesWhen } from '../../server/announcementConditions'

export type { AnnouncementContext, AnnouncementOs } from '../../server/announcementConditions'
export { matchesWhen } from '../../server/announcementConditions'

export interface AnnouncementLocale {
  title?: string
  content?: string
  note?: string
  actionLabel?: string
  /** 随应用打包的媒体相对路径，解析后为同源绝对地址 */
  mediaSrc?: string
}

export interface Announcement {
  id: string
  title: string
  /** Markdown 正文 */
  content: string
  /** 正文下方的次要说明，纯文本，以较小的灰色文字显示，换行符会保留 */
  note?: string
  /** 显示条件，缺省时总是显示；求值规则见 matchesWhen */
  when?: unknown
  action?: { label: string; url: string }
  /** 卡片顶部的动画或示意图，随应用打包；src 已解析为绝对地址 */
  media?: AnnouncementMedia
  /** 按语言代码覆盖显示的本地化文案与媒体地址 */
  locales?: Record<string, AnnouncementLocale>
}

export interface AnnouncementMedia {
  /** html 用沙箱 iframe 嵌入独立页面，image 为图片（含 gif、webp、svg） */
  type: 'html' | 'image'
  src: string
  /** CSS aspect-ratio，如 16 / 9 */
  aspectRatio: string
}

const DEFAULT_MEDIA_ASPECT_RATIO = '16 / 9'

const readString = (value: unknown) => typeof value === 'string' ? value.trim() : ''

const isPlainObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** 从 userAgentData.platform 或 UA 判断系统；iPadOS 的桌面 UA 靠触点数区分 */
export function detectOs(ua: string, uaPlatform = '', maxTouchPoints = 0): AnnouncementOs {
  const text = `${uaPlatform} ${ua}`
  if (/android/i.test(text)) return 'android'
  if (/iphone|ipad|ipod|\bios\b/i.test(text) || (/macintosh/i.test(ua) && maxTouchPoints > 1)) return 'ios'
  if (/windows|win32|win64/i.test(text)) return 'windows'
  if (/mac/i.test(text)) return 'macos'
  if (/linux|x11|cros/i.test(text)) return 'linux'
  return 'other'
}

function resolveMediaSrc(raw: unknown, baseUrl: string): string | undefined {
  const src = readString(raw)
  if (!src || src.startsWith('/')) return undefined
  // 媒体随应用打包，解析后必须与应用同源；反斜杠、控制字符等变形写法解析出的其他来源一律丢弃
  let url: URL
  try {
    url = new URL(src, baseUrl)
  } catch {
    return undefined
  }
  return url.origin === new URL(baseUrl).origin ? url.href : undefined
}

function normalizeMedia(raw: unknown, baseUrl: string): AnnouncementMedia | undefined {
  if (!isPlainObject(raw)) return undefined
  const type = raw.type
  if (type !== 'html' && type !== 'image') return undefined
  const src = resolveMediaSrc(raw.src, baseUrl)
  if (!src) return undefined
  const ratio = readString(raw.aspectRatio).match(/^(\d+(?:\.\d+)?)\s*[/:]\s*(\d+(?:\.\d+)?)$/)
  const aspectRatio = ratio && Number(ratio[1]) > 0 && Number(ratio[2]) > 0 ? `${ratio[1]} / ${ratio[2]}` : DEFAULT_MEDIA_ASPECT_RATIO
  return { type, src, aspectRatio }
}

function normalizeLocales(raw: unknown, baseUrl: string): Record<string, AnnouncementLocale> | undefined {
  if (!isPlainObject(raw)) return undefined
  const locales: Record<string, AnnouncementLocale> = {}
  for (const [rawLang, value] of Object.entries(raw)) {
    const lang = rawLang.trim()
    if (!lang || !isPlainObject(value)) continue
    const entry: AnnouncementLocale = {}
    const title = readString(value.title)
    if (title) entry.title = title
    if (typeof value.content === 'string') entry.content = value.content
    if (typeof value.note === 'string') entry.note = value.note.trim()
    const actionLabel = readString(value.actionLabel)
    if (actionLabel) entry.actionLabel = actionLabel
    const mediaSrc = resolveMediaSrc(value.mediaSrc, baseUrl)
    if (mediaSrc) entry.mediaSrc = mediaSrc
    if (Object.keys(entry).length) locales[lang] = entry
  }
  return Object.keys(locales).length ? locales : undefined
}

function normalizeAnnouncement(raw: unknown, baseUrl: string): Announcement | null {
  if (!isPlainObject(raw)) return null
  const id = readString(raw.id)
  const title = readString(raw.title)
  if (!id || !title || typeof raw.content !== 'string') return null

  const item: Announcement = { id, title, content: raw.content }
  const note = readString(raw.note)
  if (note) item.note = note
  // 条件原样保留，写法非法时在求值阶段判为不满足
  if (raw.when !== undefined) item.when = raw.when
  const action = isPlainObject(raw.action) ? raw.action : null
  const label = readString(action?.label)
  const url = readString(action?.url)
  if (label && /^https?:\/\//i.test(url)) item.action = { label, url }
  const media = normalizeMedia(raw.media, baseUrl)
  if (media) item.media = media
  const locales = normalizeLocales(raw.locales, baseUrl)
  if (locales) item.locales = locales
  return item
}

/** 按当前语言解析公告展示文案与媒体地址，保留同一 id 以共享已读状态 */
export function localizeAnnouncement(item: Announcement, language: string): Announcement {
  const locale = item.locales?.[language]
    ?? (language.includes('-') ? item.locales?.[language.split('-')[0]] : undefined)
  if (!locale) return item
  return {
    ...item,
    title: locale.title ?? item.title,
    content: locale.content ?? item.content,
    ...(locale.note !== undefined ? { note: locale.note } : {}),
    ...(item.action ? { action: { ...item.action, label: locale.actionLabel ?? item.action.label } } : {}),
    ...(item.media ? { media: { ...item.media, src: locale.mediaSrc ?? item.media.src } } : {}),
  }
}

/** 清洗公告响应：非法条目丢弃，重复 id 只保留第一条；媒体路径相对于应用自身的地址 baseUrl 解析 */
export function parseAnnouncements(data: unknown, baseUrl: string) {
  if (!Array.isArray(data)) return []
  const seen = new Set<string>()
  const list: Announcement[] = []
  for (const raw of data) {
    const item = normalizeAnnouncement(raw, baseUrl)
    if (!item || seen.has(item.id)) continue
    seen.add(item.id)
    list.push(item)
  }
  return list
}

/** 返回满足条件且未读的公告，保留列表顺序 */
export function filterAnnouncements(list: Announcement[], ctx: AnnouncementContext, dismissed: string[]) {
  return list.filter((item) => !dismissed.includes(item.id) && matchesWhen(item.when, ctx, item.id))
}

/** 本地保存的已关闭公告 id 列表；内容损坏时视为空 */
export function parseDismissedAnnouncements(raw: string | null) {
  if (!raw) return []
  try {
    const data: unknown = JSON.parse(raw)
    return Array.isArray(data) ? data.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}
