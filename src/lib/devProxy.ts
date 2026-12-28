import type { ApiProfile } from '../types'
import { buildDirectApiUrl, getNewApiProxyRoot, normalizeBaseUrl } from '../../shared/apiUrl.ts'
import { readRuntimeEnv } from './runtimeEnv'

export { normalizeBaseUrl } from '../../shared/apiUrl.ts'

export interface DevProxyConfig {
  enabled: boolean
  prefix: string
  target: string
  newApiRoot: string
  changeOrigin: boolean
  secure: boolean
}

const DEFAULT_PROXY_PREFIX = '/api-proxy'

export function normalizeNewApiBaseUrl(baseUrl: string): string {
  try {
    return getNewApiProxyRoot(baseUrl)
  } catch {
    // 编辑中的地址可以暂存，发送请求时再报告格式错误。
    return baseUrl.trim()
  }
}

export function buildProfileApiUrl(
  profile: Pick<ApiProfile, 'provider' | 'baseUrl'>, path: string, proxy: DevProxyConfig | null, useProxy: boolean, version = 'v1',
) {
  if (/^https?:\/\/[^/]+\/api\/generation\/channels\/[^/]+\/?$/.test(profile.baseUrl)) return buildDirectApiUrl(profile.baseUrl, path, version)
  if (profile.provider !== 'new-api') return buildApiUrl(profile.baseUrl, path, proxy, useProxy, version)
  const base = useProxy ? `${proxy?.prefix ?? DEFAULT_PROXY_PREFIX}/new-api/${version}` : `${getNewApiProxyRoot(profile.baseUrl)}/${version}`
  return `${base}/${path.replace(/^\/+/, '')}`
}

export function normalizeDevProxyConfig(input: unknown): DevProxyConfig | null {
  if (!input || typeof input !== 'object') return null

  const record = input as Record<string, unknown>
  const target = typeof record.target === 'string' ? record.target.trim() : ''
  if (!target) return null

  const rawPrefix = typeof record.prefix === 'string' ? record.prefix : DEFAULT_PROXY_PREFIX
  const trimmedPrefix = rawPrefix.trim().replace(/^\/+/, '').replace(/\/+$/, '')
  const prefix = trimmedPrefix ? `/${trimmedPrefix}` : DEFAULT_PROXY_PREFIX

  return {
    enabled: Boolean(record.enabled),
    prefix,
    target: normalizeBaseUrl(target),
    newApiRoot: getNewApiProxyRoot(target),
    changeOrigin: record.changeOrigin !== false,
    secure: Boolean(record.secure),
  }
}

export function buildApiUrl(
  baseUrl: string,
  path: string,
  proxyConfig?: DevProxyConfig | null,
  useApiProxy = false,
  apiVersion = 'v1',
): string {
  if (useApiProxy) return `${proxyConfig?.prefix ?? DEFAULT_PROXY_PREFIX}/${path.replace(/^\/+/, '')}`
  return buildDirectApiUrl(baseUrl, path, apiVersion)
}

export function resolveDevProxyConfig(input: unknown, isDev: boolean): DevProxyConfig | null {
  return isDev ? normalizeDevProxyConfig(input) : null
}

export function readClientDevProxyConfig(): DevProxyConfig | null {
  return import.meta.env.DEV && typeof __DEV_PROXY_CONFIG__ !== 'undefined' ? __DEV_PROXY_CONFIG__ : null
}

export function isApiProxyAvailable(proxyConfig: DevProxyConfig | null = readClientDevProxyConfig()): boolean {
  return readRuntimeEnv(import.meta.env.VITE_API_PROXY_AVAILABLE) === 'true' || Boolean(proxyConfig?.enabled)
}

export function isApiProxyLocked(proxyConfig: DevProxyConfig | null = readClientDevProxyConfig()): boolean {
  return readRuntimeEnv(import.meta.env.VITE_API_PROXY_LOCKED) === 'true' && isApiProxyAvailable(proxyConfig)
}

export function shouldUseApiProxy(apiProxy: boolean, proxyConfig: DevProxyConfig | null = readClientDevProxyConfig()): boolean {
  return isApiProxyAvailable(proxyConfig) && (apiProxy || isApiProxyLocked(proxyConfig))
}
