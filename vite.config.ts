/// <reference types="vitest/config" />
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { embedDefaultConfig } from './scripts/embedDefaultConfig'
import { normalizeDevProxyConfig } from './src/lib/devProxy'

const pkg = JSON.parse(readFileSync('./package.json', 'utf-8'))

function loadDevProxyConfig() {
  try {
    return normalizeDevProxyConfig(
      JSON.parse(readFileSync('./dev-proxy.config.json', 'utf-8')) as unknown,
    )
  } catch (error) {
    const err = error as NodeJS.ErrnoException
    if (err.code === 'ENOENT') return null
    throw error
  }
}

export default defineConfig(async ({ command, mode }) => {
  const envDir = process.cwd()
  const env = loadEnv(mode, envDir, '')
  const defaultApiUrl = await embedDefaultConfig(process.env.VITE_DEFAULT_API_URL ?? env.VITE_DEFAULT_API_URL ?? '')
  if (defaultApiUrl.startsWith('embedded-config:')) process.env.VITE_DEFAULT_API_URL = defaultApiUrl
  const devProxyConfig = command === 'serve' ? loadDevProxyConfig() : null

  return {
    plugins: [react()],
    base: './',
    build: {
      rollupOptions: {
        input: { main: resolve('index.html'), en: resolve('en/index.html') },
      },
    },
    envDir,
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
      __DEV_PROXY_CONFIG__: JSON.stringify(devProxyConfig),
    },
    test: {
      setupFiles: ['./src/test/setup.ts'],
      // Node 25+ 自带全局 localStorage，未指定 --localstorage-file 时为 undefined，还会挡住 jsdom 的实现
      execArgv: process.allowedNodeEnvironmentFlags.has('--no-experimental-webstorage') ? ['--no-experimental-webstorage'] : [],
    },
    server: {
      host: true,
      fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/data/**', '**/*.sqlite*', '**/*.gip-image', '**/*.gip-thumb'] },
      proxy:
        devProxyConfig?.enabled
          ? {
              ...Object.fromEntries(['v1/', 'v1beta/models/'].map((path) => [
                `${devProxyConfig.prefix}/new-api/${path}`,
                {
                  target: devProxyConfig.newApiRoot,
                  changeOrigin: devProxyConfig.changeOrigin,
                  secure: devProxyConfig.secure,
                  rewrite: (url: string) => url.slice(`${devProxyConfig.prefix}/new-api`.length),
                },
              ])),
              [devProxyConfig.prefix]: {
                target: devProxyConfig.target,
                changeOrigin: devProxyConfig.changeOrigin,
                secure: devProxyConfig.secure,
                rewrite: (path) =>
                  path.replace(
                    new RegExp(`^${devProxyConfig.prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
                    '',
                  ),
              },
            }
          : undefined,
    },
  }
})
