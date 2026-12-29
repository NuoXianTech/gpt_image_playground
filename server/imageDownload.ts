import { lookup } from 'node:dns/promises'
import { get as httpGet, type IncomingMessage } from 'node:http'
import { get as httpsGet } from 'node:https'
import { BlockList, isIP } from 'node:net'

const ipv4 = new BlockList()
const ipv6 = new BlockList()
for (const subnet of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12',
  '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16', '198.18.0.0/15', '198.51.100.0/24',
  '203.0.113.0/24', '224.0.0.0/3', '::/3', '4000::/2', '8000::/1', '2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20',
]) {
  const [address, prefix] = subnet.split('/')
  if (address.includes(':')) ipv6.addSubnet(address, Number(prefix), 'ipv6')
  else ipv4.addSubnet(address, Number(prefix))
}

const MAX_BYTES = 32 * 1024 * 1024

export class ImageDownloadError extends Error {}

export async function readImageBytes(value: string, signal: AbortSignal) {
  value = value.trim()
  if (!/^https?:\/\//i.test(value)) {
    const data = value.replace(/^data:image\/[\w.+-]+(?:;charset=[\w-]+)?;base64,/i, '').replace(/\s/g, '')
    if (data.length > Math.ceil(MAX_BYTES / 3) * 4 || !/^[a-z0-9+/_-]+={0,2}$/i.test(data)) throw new ImageDownloadError('无效图片数据')
    const bytes = Buffer.from(data, 'base64')
    if (bytes.length > MAX_BYTES) throw new ImageDownloadError('图片过大')
    return bytes
  }
  let url = new URL(value)
  for (let redirects = 0; redirects <= 3; redirects++) {
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) throw new ImageDownloadError('不支持的图片地址')
    const hostname = url.hostname.replace(/^\[|\]$/g, '')
    const family = isIP(hostname)
    const addresses = family ? [{ address: hostname, family }] : await lookup(hostname, { all: true })
    let target = addresses.find((item) => item.family === 6 ? !ipv6.check(item.address, 'ipv6') : !ipv4.check(item.address))
    // 代理的 Fake-IP 仅用于域名映射，不能直接视为公网地址。只向解析器发送域名。
    if (!target && !family && hostname.includes('.') && addresses.length && addresses.every((item) => /^198\.(18|19)\./.test(item.address))) {
      const dns = await fetch('https://cloudflare-dns.com/dns-query?name=' + encodeURIComponent(hostname) + '&type=A', {
        headers: { Accept: 'application/dns-json' }, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      })
      if (!dns.ok) throw new ImageDownloadError('图片域名解析失败')
      const result = await dns.json() as { Status: number; Answer?: { type: number; data: string }[] }
      if (result.Status === 0 && Array.isArray(result.Answer)) {
        const record = result.Answer.find((item) => item?.type === 1 && isIP(item.data) === 4 && !ipv4.check(item.data))
        if (record) target = { address: record.data, family: 4 }
      }
    }
    if (!target) throw new ImageDownloadError('仅支持公网图片地址')
    // 每次跳转都重新校验，连接固定到已检查的地址，不携带上游授权头。
    const get = url.protocol === 'https:' ? httpsGet : httpGet
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      get(url, {
        signal, agent: false, family: target.family,
        lookup: (_host, _options, callback) => callback(null, target.address, target.family),
        headers: { Accept: 'image/*' },
      }, resolve).on('error', reject)
    })
    try {
      if ([301, 302, 303, 307, 308].includes(response.statusCode!) && response.headers.location) {
        url = new URL(response.headers.location, url)
        continue
      }
      if (response.statusCode !== 200) throw new ImageDownloadError(`图片下载失败 HTTP ${response.statusCode}`)
      if (Number(response.headers['content-length']) > MAX_BYTES) throw new ImageDownloadError('图片过大')
      const chunks: Buffer[] = []
      let bytes = 0
      for await (const chunk of response) {
        bytes += chunk.length
        if (bytes > MAX_BYTES) throw new ImageDownloadError('图片过大')
        chunks.push(chunk)
      }
      return Buffer.concat(chunks)
    } finally { response.destroy() }
  }
  throw new ImageDownloadError('图片跳转次数过多')
}
