import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import express from 'express'
import { createApp } from './app.ts'
import { loadConfig } from './config.ts'
import { openDatabase } from './database.ts'
import { loadSecretKey } from './secrets.ts'

async function main() {
  const dev = process.argv.includes('--dev')
  if (!dev) process.env.NODE_ENV ??= 'production'
  const config = loadConfig()
  const db = openDatabase(config.databasePath)
  const app = createApp({ db, origin: config.origin, trustedProxies: config.trustedProxies, secretKey: loadSecretKey(`${config.databasePath}.key`) })
  const server = createServer(app)
  const vite = dev ? await (await import('vite')).createServer({
    server: { middlewareMode: true, hmr: { server } },
    appType: 'custom',
  }) : null

  app.get(/^\/admin\/$/, (_req, res) => res.redirect(308, '/admin'))
  app.get(['/account', '/account/'], (_req, res) => res.set('Cache-Control', 'no-store').redirect(302, '/?account=1'))
  app.use('/admin', (_req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' })
    next()
  })
  if (vite) app.use(vite.middlewares)
  else {
    app.use('/assets', express.static(resolve('dist/assets'), { immutable: true, maxAge: '1y' }))
    app.use(express.static(resolve('dist'), { index: false }))
  }
  app.get(['/', '/index.html', '/en/', '/en/index.html', '/admin'], async (req, res, next) => {
    try {
      const entry = req.path.startsWith('/en/') ? 'en/index.html' : 'index.html'
      if (!vite) {
        res.sendFile(resolve('dist', entry))
        return
      }
      const html = await readFile(resolve(entry), 'utf8')
      res.type('html').send(await vite.transformIndexHtml(req.originalUrl, html))
    } catch (err) {
      vite?.ssrFixStacktrace(err as Error)
      next(err)
    }
  })
  app.get('/en', (_req, res) => res.redirect(308, '/en/'))
  app.use((_req, res) => res.status(404).send('Not found'))
  server.on('error', async (err) => {
    console.error('服务器启动失败', err)
    await app.locals.stopGenerationWorker()
    db.close()
    void vite?.close()
    process.exitCode = 1
  })
  const stop = () => {
    server.close(async () => {
      await app.locals.stopGenerationWorker()
      db.close()
      void vite?.close()
    })
    server.closeAllConnections()
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  server.listen(config.port, config.host, () => console.log(`服务已启动：${config.origin}，管理后台：${config.origin}/admin`))
}

main().catch((err: unknown) => {
  console.error('服务器启动失败', err)
  process.exitCode = 1
})
