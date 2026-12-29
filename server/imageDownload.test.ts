import { afterEach, expect, it, vi } from 'vitest'
import { lookup } from 'node:dns/promises'
import { get } from 'node:https'
import { Readable } from 'node:stream'
import { readImageBytes } from './imageDownload.ts'

vi.mock('node:dns/promises', () => ({ lookup: vi.fn() }))
vi.mock('node:https', () => ({ get: vi.fn() }))

afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

it('代理虚拟地址只用域名重新解析，固定到校验过的公网地址并保留原 HTTPS 域名', async () => {
  vi.mocked(lookup).mockResolvedValue([{ address: '198.18.0.7', family: 4 }])
  const dns = vi.fn(async () => Response.json({ Status: 0, Answer: [{ type: 5, data: 'cdn.example.org' }, { type: 1, data: '93.184.216.34' }] }))
  vi.stubGlobal('fetch', dns)
  const getImage = vi.fn((url, options, callback) => {
    expect(url.hostname).toBe('images.example.org')
    options.lookup(url.hostname, {}, (_err: unknown, address: string) => expect(address).toBe('93.184.216.34'))
    const response = Object.assign(Readable.from([Buffer.from('image')]), { statusCode: 200, headers: {} })
    callback(response)
    return response
  })
  vi.mocked(get).mockImplementation(getImage)
  const image = await readImageBytes('https://images.example.org/output/private?token=signed', AbortSignal.timeout(2000))
  expect(image.toString()).toBe('image')
  expect(dns).toHaveBeenCalledWith('https://cloudflare-dns.com/dns-query?name=images.example.org&type=A', expect.objectContaining({ redirect: 'error' }))
  expect(getImage).toHaveBeenCalledTimes(1)
})

it('拒绝直接指定的虚拟地址和非公网解析结果，不向图片服务器发送请求', async () => {
  vi.mocked(lookup).mockResolvedValue([{ address: '198.18.0.7', family: 4 }])
  const dns = vi.fn(async () => Response.json({ Status: 0, Answer: [{ type: 1, data: '192.168.1.1' }] }))
  vi.stubGlobal('fetch', dns)
  for (const host of ['198.18.0.7', 'images.example.org']) {
    await expect(readImageBytes('https://' + host + '/output', AbortSignal.timeout(2000))).rejects.toThrow('仅支持公网图片地址')
  }
  expect(dns).toHaveBeenCalledTimes(1)
  expect(get).not.toHaveBeenCalled()
})
