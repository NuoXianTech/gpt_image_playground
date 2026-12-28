export const IMAGE_MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
}

const IMAGE_EXTENSION_BY_MIME = new Map(Object.entries(IMAGE_MIME_BY_EXTENSION).map(([ext, mime]) => [mime, ext]))

export function getImageExtension(mime: string) {
  const type = mime.split(';', 1)[0].toLowerCase()
  return IMAGE_EXTENSION_BY_MIME.get(type) ?? /^image\/(\w+)$/.exec(type)?.[1]
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export async function dataUrlToBytes(dataUrl: string) {
  const comma = dataUrl.indexOf(',')
  const header = dataUrl.slice(5, comma)
  const payload = dataUrl.slice(comma + 1)
  const ext = getImageExtension(header) ?? 'png'
  const bytes = ext === 'svg' && !header.toLowerCase().endsWith(';base64')
    ? new Uint8Array(await (await fetch(`data:image/svg+xml,${payload}`)).arrayBuffer())
    : base64ToBytes(payload)
  return { ext, bytes }
}

export function bytesToDataUrl(bytes: Uint8Array, filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() ?? 'png'
  const mime = ext === 'jpg' ? 'image/jpeg' : IMAGE_MIME_BY_EXTENSION[ext] ?? 'image/png'
  return `data:${mime};base64,${bytesToBase64(bytes)}`
}

export async function blobToDataUrl(blob: Blob, fallbackMime = 'application/octet-stream'): Promise<string> {
  return `data:${blob.type || fallbackMime};base64,${bytesToBase64(new Uint8Array(await blob.arrayBuffer()))}`
}

export function fileToDataUrl(file: File): Promise<string> {
  return blobToDataUrl(file, file.type || 'application/octet-stream')
}

export const RAW_DATA_URL_MIME = 'text/x-data-url'

/**
 * base64 dataUrl 解码成二进制。读回时会重新编码成规范 base64，因此只接受规范形式，
 * 保证读回的 dataUrl 与原串完全一致（图片 id 是原串的哈希）；其他情况按原文保存，读取时原样返回
 */
export function dataUrlToPayload(dataUrl: string): { mime: string; bytes: Uint8Array } {
  const raw = { mime: RAW_DATA_URL_MIME, bytes: new TextEncoder().encode(dataUrl) }
  const comma = dataUrl.indexOf(',')
  const head = comma > 0 ? dataUrl.slice(0, comma) : ''
  if (!head.startsWith('data:') || !head.endsWith(';base64')) return raw
  const mime = head.slice(5, -7)
  // mime 会放进请求头：只接受可打印 ASCII，且首尾不能有空格（请求头会去掉首尾空白）
  if (!/^[!-~]([ -~]*[!-~])?$/.test(mime) || mime === RAW_DATA_URL_MIME) return raw
  const base64 = dataUrl.slice(comma + 1)
  if (base64.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) return raw
  const bytes = base64ToBytes(base64)
  // 字符集和长度合规后，只有末尾一组可能含非零的多余比特，重新编码末尾一组即可确认是否规范
  const tailLen = 3 - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0)
  if (base64 && bytesToBase64(bytes.subarray(bytes.length - tailLen)) !== base64.slice(-4)) return raw
  return { mime, bytes }
}

export function payloadToDataUrl(mime: string, bytes: Uint8Array): string {
  if (mime === RAW_DATA_URL_MIME) return new TextDecoder().decode(bytes)
  return `data:${mime};base64,${bytesToBase64(bytes)}`
}
