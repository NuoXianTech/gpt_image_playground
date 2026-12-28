export function normalizeBaseUrl(baseUrl: string, apiVersion = 'v1'): string {
  const trimmed = baseUrl.trim()
  if (!trimmed) return ''

  const input = /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//.test(trimmed)
    ? trimmed
    : `https://${trimmed}`

  try {
    const url = new URL(input)
    if (trimmed.endsWith('/')) return `${url.origin}${url.pathname.replace(/\/+$/, '/')}`

    const pathSegments = url.pathname.split('/').filter(Boolean)
    const versionIndex = pathSegments.indexOf(apiVersion)
    const normalizedSegments = versionIndex >= 0
      ? pathSegments.slice(0, versionIndex + 1)
      : pathSegments.length
        ? [...pathSegments, apiVersion]
        : []
    const pathname = normalizedSegments.length ? `/${normalizedSegments.join('/')}` : ''
    return `${url.origin}${pathname}`
  } catch {
    return trimmed.replace(/\/+$/, '')
  }
}

export function getNewApiProxyRoot(baseUrl: string): string {
  const base = baseUrl.trim()
  if (!base) throw new Error('请先填写 API URL')
  try {
    const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(base) && !/^[^/?#:]+:\d+(?:[/?#]|$)/.test(base)
    const input = hasScheme ? base : `https://${base}`
    if (!/^https?:\/\/[^/?#\s\\]/i.test(input) || base.includes('\\')) throw new Error()
    const url = new URL(input)
    return url.origin + url.pathname.replace(/\/+$/, '').replace(/\/(?:api\/v3|v1(?:beta)?)$/, '')
  } catch {
    throw new Error('API URL 格式无效')
  }
}

export function buildDirectApiUrl(baseUrl: string, path: string, apiVersion = 'v1'): string {
  const trimmedBaseUrl = baseUrl.trim()
  const endpointPath = path.replace(/^\/+/, '')
  const normalizedBaseUrl = normalizeBaseUrl(trimmedBaseUrl, apiVersion)
  if (trimmedBaseUrl.endsWith('/')) return `${normalizedBaseUrl.replace(/\/+$/, '')}/${endpointPath}`

  const apiPath = normalizedBaseUrl.endsWith(`/${apiVersion}`)
    ? endpointPath
    : [apiVersion, endpointPath].join('/')
  return normalizedBaseUrl ? `${normalizedBaseUrl}/${apiPath}` : `/${apiPath}`
}
