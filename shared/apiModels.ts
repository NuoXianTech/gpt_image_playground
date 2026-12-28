import { getByPath } from './getByPath.ts'

export async function fetchModelPages(options: {
  endpoint: string
  headers: Record<string, string>
  listPath?: string
  idPath?: string
  nextCursorPath?: string
  cursorParam?: string
  query?: Record<string, string>
  stripModelPrefix?: boolean
  signal: AbortSignal
  requireMappedId?: boolean
}, fetchPage: (target: string, init: RequestInit) => Promise<Response> = globalThis.fetch, getError: (response: Response) => Promise<string> = async (response) => `HTTP ${response.status}`): Promise<string[]> {
  const { endpoint, headers, nextCursorPath, cursorParam, signal } = options
  const models = new Set<string>()
  const cursors = new Set<string>()
  let pages = 0
  if (Boolean(nextCursorPath) !== Boolean(cursorParam)) throw new Error('模型列表分页映射需要同时填写 nextCursorPath 和 cursorParam')
  const url = new URL(endpoint, 'http://localhost')
  for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, value)
  for (;;) {
    if (++pages > 100) throw new Error('模型列表分页数量过多')
    const target = endpoint.startsWith('/') ? url.pathname + url.search : url.href
    const response = await fetchPage(target, { headers, signal, cache: 'no-store' })
    if (!response.ok) throw new Error(await getError(response) || `HTTP ${response.status}`)
    const page = await response.json()
    const entries = getByPath(page, options.listPath)
    if (!Array.isArray(entries)) throw new Error('接口未返回有效的模型列表')
    let hasModelId = false
    for (const entry of entries) {
      const id = getByPath(entry, options.idPath)
      if (typeof id !== 'string') continue
      const model = (options.stripModelPrefix ? id.replace(/^models\//, '') : id).trim()
      if (!model) continue
      hasModelId = true
      models.add(model)
      if (models.size > 10000) throw new Error('模型列表数量过多')
    }

    if (options.requireMappedId && entries.length && !hasModelId) throw new Error('未能从列表项中读取模型 ID，请检查模型列表映射的 idPath')
    if (!nextCursorPath || !cursorParam) return [...models]
    const next = getByPath(page, nextCursorPath)
    if (next == null || next === '') return [...models]
    if (typeof next !== 'string' && typeof next !== 'number') throw new Error('模型列表分页游标无效')
    const cursor = String(next)
    if (cursors.has(cursor)) throw new Error('模型列表分页游标重复')
    cursors.add(cursor)
    url.searchParams.set(cursorParam, cursor)
  }
}
