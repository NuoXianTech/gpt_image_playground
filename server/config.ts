import { resolve } from 'node:path'

export function loadConfig() {
  const port = Number(process.env.PORT ?? 3000)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 必须为 1–65535 的整数')
  const origin = new URL(process.env.APP_ORIGIN ?? `http://localhost:${port}`)
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new Error('APP_ORIGIN 必须为完整的网站来源地址，例如 https://image.example.com')
  }
  return {
    port,
    host: process.env.HOST ?? '127.0.0.1',
    origin: origin.origin,
    trustedProxies: process.env.TRUST_PROXY?.split(',').map((value) => value.trim()).filter(Boolean) ?? [],
    databasePath: resolve(process.env.DATABASE_PATH ?? 'data/playground.sqlite'),
  }
}
