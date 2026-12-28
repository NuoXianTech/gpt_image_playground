import type { StoredImage, StoredImageThumbnail } from '../types'
import { getImageExtension } from './dataUrl'
import { CURRENT_THUMBNAIL_VERSION, getImageThumbnail } from './db'
import { dataUrlToPayload } from './dataUrl'
import { getExportFileEstimatedBytes, type ExportImageFile, type ExportImageSize, type ExportThumbnailFile } from './exportZip'
import { getDataUrlDecodedByteSize } from '../providers/imagePipeline'
import { fromImageRecord, getStoredImageRecord, getStoredThumbnailRecord } from './imageBlob'
import { cacheThumbnail } from './imageCache'

/** 估算每张图片在备份中的大小，只取文件大小、不读出图片；缺少当前版本缩略图时不计缩略图 */
export async function getExportImageSizes(imageIds: string[], onProgress?: (done: number) => void): Promise<ExportImageSize[]> {
  const sizes: ExportImageSize[] = []
  for (const [idx, id] of imageIds.entries()) {
    onProgress?.(idx)
    const image = await getStoredImageRecord(id)
    if (!image) continue
    const thumbnail = await getStoredThumbnailRecord(id)
    const thumbnailBytes = thumbnail?.thumbnailVersion !== CURRENT_THUMBNAIL_VERSION
      ? undefined
      : thumbnail.blob?.size ?? (thumbnail.thumbnailDataUrl ? getDataUrlDecodedByteSize(thumbnail.thumbnailDataUrl) : undefined)
    sizes.push({ id, bytes: getExportFileEstimatedBytes(image.blob?.size ?? getDataUrlDecodedByteSize(image.dataUrl ?? ''), thumbnailBytes) })
  }
  return sizes
}

/** 逐张读取原图和缩略图，保持 ZIP 顺序，并报告已读取张数 */
export async function readExportImages(ids: string[], onProgress?: (done: number) => void) {
  const images: Array<StoredImage | ExportImageFile> = []
  const thumbnailsByImageId = new Map<string, StoredImageThumbnail | ExportThumbnailFile>()
  const batchSize = 1
  for (let start = 0; start < ids.length; start += batchSize) {
    const entries = await Promise.all(ids.slice(start, start + batchSize).map((id) => readExportImage(id)))
    for (const entry of entries) {
      if (!entry) continue
      images.push(entry.image)
      if (entry.thumbnail) {
        thumbnailsByImageId.set(entry.image.id, entry.thumbnail)
        continue
      }
      const thumbnail = await getImageThumbnail(entry.image.id)
      if (!thumbnail?.thumbnailDataUrl) continue
      thumbnailsByImageId.set(entry.image.id, thumbnail)
      cacheThumbnail(entry.image.id, {
        src: thumbnail.thumbnailDataUrl,
        width: thumbnail.width,
        height: thumbnail.height,
        thumbnailVersion: thumbnail.thumbnailVersion,
      })
    }
    onProgress?.(Math.min(start + batchSize, ids.length))
  }
  return { images, thumbnailsByImageId }
}

export interface LocalImageBytes {
  bytes: Uint8Array
  mime: string
  width?: number
  height?: number
  source?: StoredImage['source']
  createdAt?: number
}

/** 读取原图二进制与元数据，优先读取 Blob，旧版字符串记录回退解码 */
export async function readLocalImageBytes(id: string): Promise<LocalImageBytes | null> {
  const rec = await getStoredImageRecord(id)
  if (!rec) return null
  if (rec.blob && rec.blob.type) {
    try {
      return {
        bytes: new Uint8Array(await rec.blob.arrayBuffer()),
        mime: rec.blob.type,
        width: rec.width,
        height: rec.height,
        source: rec.source,
        createdAt: rec.createdAt,
      }
    } catch (err) {
      console.warn('读取图片失败', id, err)
      return null
    }
  }
  const dataUrl = rec.dataUrl ?? (await fromImageRecord(rec))?.dataUrl
  if (!dataUrl) return null
  const payload = dataUrlToPayload(dataUrl)
  return {
    bytes: payload.bytes,
    mime: payload.mime,
    width: rec.width,
    height: rec.height,
    source: rec.source,
    createdAt: rec.createdAt,
  }
}

/** 网页版：Blob 记录直接取二进制，省去 base64 编码再解码；旧版字符串记录仍经 dataUrl */
async function readExportImage(id: string): Promise<{ image: StoredImage | ExportImageFile; thumbnail?: ExportThumbnailFile } | undefined> {
  const rec = await getStoredImageRecord(id)
  if (!rec) return undefined
  const ext = rec.blob && getImageExtension(rec.blob.type)
  const { blob, dataUrl, ...meta } = rec
  const image = ext && blob
    ? { ...meta, ext, bytes: new Uint8Array(await blob.arrayBuffer()) }
    : await fromImageRecord(rec)
  if (!image) return undefined

  const thumbnail = await getStoredThumbnailRecord(id)
  const thumbnailExt = thumbnail?.blob && getImageExtension(thumbnail.blob.type)
  if (!thumbnail?.blob || !thumbnailExt || thumbnail.thumbnailVersion !== CURRENT_THUMBNAIL_VERSION) return { image }
  return {
    image,
    thumbnail: {
      id,
      ext: thumbnailExt,
      bytes: new Uint8Array(await thumbnail.blob.arrayBuffer()),
      width: thumbnail.width,
      height: thumbnail.height,
      thumbnailVersion: thumbnail.thumbnailVersion,
    },
  }
}
