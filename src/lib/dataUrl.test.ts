import { describe, expect, it } from 'vitest'
import { blobToDataUrl, bytesToDataUrl, dataUrlToBytes, dataUrlToPayload, payloadToDataUrl, RAW_DATA_URL_MIME } from './dataUrl'

describe('dataUrl helpers', () => {
  it.each([
    'data:text/plain,hello%20世界',
    'data:image/png;base64,@@不是base64@@',
    'data:image/png;base64,AAAA\nAAAA',
    'data:image/png;base64,AAE',
    'data:image/png;base64,AAF=',
    'data:image/png;base64,AB==',
    'data:image/png;base64,A=AA',
    'data: image/png;base64,AAAA',
    'data:image/png ;base64,AAAA',
    'data:text/x-data-url;base64,AAAA',
  ])('保留非规范 data URL，避免备份或云同步改变图片哈希：%s', (url) => {
    const payload = dataUrlToPayload(url)
    expect(payload.mime).toBe(RAW_DATA_URL_MIME)
    expect(payloadToDataUrl(payload.mime, payload.bytes)).toBe(url)
  })

  it.each(['AAE=', 'AA==', '', 'AAAA'])('规范 base64 二进制往返保持一致：%s', (base64) => {
    const url = `data:image/png;base64,${base64}`
    const payload = dataUrlToPayload(url)
    expect(payload.mime).toBe('image/png')
    expect(payloadToDataUrl(payload.mime, payload.bytes)).toBe(url)
  })

  it('保留 MIME 参数', () => {
    const payload = dataUrlToPayload('data:image/svg+xml;charset=utf-8;base64,PHN2Zy8+')
    expect(payload.mime).toBe('image/svg+xml;charset=utf-8')
    expect(new TextDecoder().decode(payload.bytes)).toBe('<svg/>')
  })

  it('converts image data URLs to bytes with extension', async () => {
    const result = await dataUrlToBytes('data:image/png;base64,AQID')

    expect(result.ext).toBe('png')
    expect(Array.from(result.bytes)).toEqual([1, 2, 3])
  })

  it('按 UTF-8 读取 URL 编码的 SVG', async () => {
    const svg = '<svg><text>图</text></svg>'
    const result = await dataUrlToBytes(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`)
    expect(result.ext).toBe('svg')
    expect(new TextDecoder().decode(result.bytes)).toBe(svg)
  })

  it('converts bytes to image data URLs from file extension', () => {
    expect(bytesToDataUrl(new Uint8Array([1, 2, 3]), 'images/output.webp')).toBe('data:image/webp;base64,AQID')
  })

  it('converts blobs to data URLs with fallback MIME', async () => {
    await expect(blobToDataUrl(new Blob([new Uint8Array([1, 2, 3])]), 'image/png')).resolves.toBe('data:image/png;base64,AQID')
  })
})
