import { useEffect, useState } from 'react'
import { create } from 'zustand'
import type { ApiProfile, AppSettings, GenerationChannel, GenerationRequestInput } from '../types'
import { useStore } from '../store/state'
import { normalizeSettings } from '../store/settingsSchema'
import { normalizeApiProfile } from '../providers/profileConfig'
import { useAccount, useAccountSession } from './account'
import { AdminApiError, adminErrorMessage, adminRequest } from './adminApi'
import { getLanguage, t } from './i18n'
import { blobToDataUrl } from './dataUrl'
import { sleep } from './sleep'
import { getManagedRequestContext, ManagedGenerationPendingError, ManagedGenerationResultError } from './managedRequest'

export const useManagedGeneration = create<{
  userId: string | null
  channels: GenerationChannel[]
  generationConcurrency?: number
  revision: number
}>()(() => ({ userId: null, channels: [], revision: 0 }))

export function mergeManagedProfiles(settings: AppSettings, channels: GenerationChannel[], userId: string, reset = false): AppSettings {
  const existing = settings.profiles.filter((profile) => !profile.serverChannelId || profile.id.startsWith(`managed:${userId}:`))
  const initialized = !reset && existing.some((profile) => profile.serverChannelId)
  const incoming = channels.map((channel) => {
    const id = `managed:${userId}:${channel.id}`
    const previous = reset ? undefined : settings.profiles.find((profile) => profile.id === id)
    const models = channel.models.map((model) => model.modelId)
    return normalizeApiProfile({
      ...channel.settings,
      id, name: channel.name, provider: channel.provider, serverChannelId: channel.id,
      hideProvider: channel.settings.hideProvider !== false,
      baseUrl: '', apiKey: '', apiProxy: false,
      model: models.join(', '),
      selectedModel: previous?.selectedModel && models.includes(previous.selectedModel) ? previous.selectedModel : undefined,
      showInModelList: previous?.showInModelList !== false,
    })
  })
  const personal = existing.filter((profile) => !profile.serverChannelId)
  const available = [...incoming, ...personal]
  const order = existing.map((profile) => profile.id)
  const ordered = initialized ? order.flatMap((id) => available.find((profile) => profile.id === id) ?? []) : []
  const profiles = [...ordered, ...available.filter((profile) => !ordered.some((item) => item.id === profile.id))]
  const selected = initialized ? settings.activeProfileId : incoming[0]?.id ?? settings.activeProfileId
  const activeProfileId = profiles.some((profile) => profile.id === selected) ? selected : incoming[0]?.id ?? personal[0]?.id
  return normalizeSettings({ ...settings, profiles, activeProfileId })
}

export async function fetchServerChannels(signal: AbortSignal) {
  const userId = useAccount.getState().session?.user?.id
  if (!userId) {
    useAccount.getState().openAuth('login')
    throw new Error(adminErrorMessage(new AdminApiError('unauthorized', 401)))
  }
  const [channels, limits] = await Promise.all([
    adminRequest<GenerationChannel[]>('generation/channels', { signal }),
    adminRequest<{ generationConcurrency: number }>('account/generation', { signal }),
  ])
  if (!signal.aborted && userId === useAccount.getState().session?.user?.id) {
    useManagedGeneration.setState({ userId, channels, generationConcurrency: limits.generationConcurrency })
    const settings = useStore.getState().settings
    const next = mergeManagedProfiles(settings, channels, userId)
    if (JSON.stringify(next) !== JSON.stringify(settings)) useStore.getState().setSettings(next)
  }
  return channels
}

export function useManagedCatalog(enabled = true) {
  const session = useAccountSession()
  const ready = useAccount((s) => s.ready)
  const userId = session?.user?.id
  const channels = useManagedGeneration((s) => s.channels)
  const generationConcurrency = useManagedGeneration((s) => s.generationConcurrency)
  const owner = useManagedGeneration((s) => s.userId)
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    if (!enabled || !ready) return
    if (useManagedGeneration.getState().userId !== (userId ?? null)) useManagedGeneration.setState({ userId: userId ?? null, channels: [], generationConcurrency: undefined })
    const settings = useStore.getState().settings
    const profiles = settings.profiles.filter((profile) => !profile.serverChannelId || Boolean(userId && profile.id.startsWith(`managed:${userId}:`)))
    if (profiles.length !== settings.profiles.length) useStore.getState().setSettings(normalizeSettings({ ...settings, profiles }))
    if (!userId) { setLoading(false); return }
    const controller = new AbortController()
    const load = () => {
      setLoading(true)
      void fetchServerChannels(controller.signal).catch((err: unknown) => {
        if (controller.signal.aborted) return
        if (err instanceof AdminApiError && err.status === 401) useAccount.getState().setSession(null)
        else useStore.getState().showToast(adminErrorMessage(err), 'error')
      }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    }
    load()
    window.addEventListener('focus', load)
    return () => { controller.abort(); window.removeEventListener('focus', load) }
  }, [userId, enabled, ready])
  const current = userId && owner === userId
  return { channels: current ? channels : [], generationConcurrency: current ? generationConcurrency : undefined, loading }
}

export function resolveServerProfile(profile: ApiProfile, recoverOnly = false): ApiProfile {
  if (!profile.serverChannelId) return profile
  const state = useManagedGeneration.getState()
  if (!useAccount.getState().session?.user) {
    useAccount.getState().openAuth('login')
    throw new ManagedGenerationPendingError(adminErrorMessage(new AdminApiError('unauthorized', 401)))
  }
  const channel = state.userId === useAccount.getState().session?.user?.id && state.channels.find((item) => item.id === profile.serverChannelId)
  if (!channel && !recoverOnly) throw new Error(t('serverGeneration.channelUnavailable'))
  return {
    ...profile,
    ...(!recoverOnly && channel ? { ...channel.settings, provider: channel.provider, hideProvider: channel.settings.hideProvider !== false } : {}),
    baseUrl: `${window.location.origin}/api/generation/channels/${encodeURIComponent(profile.serverChannelId)}`,
    apiKey: 'managed',
    apiProxy: false,
  }
}

export function resolveServerSettings(settings: AppSettings): AppSettings {
  const state = useManagedGeneration.getState()
  if (!state.userId || state.userId !== useAccount.getState().session?.user?.id) return settings
  const profiles = settings.profiles.map((profile) => profile.serverChannelId && state.channels.some((channel) => channel.id === profile.serverChannelId) ? resolveServerProfile(profile) : profile)
  if (profiles.every((profile, idx) => profile === settings.profiles[idx])) return settings
  const active = profiles.find((profile) => profile.id === settings.activeProfileId)
  return { ...settings, profiles, ...(active?.serverChannelId ? {
    baseUrl: active.baseUrl, apiKey: active.apiKey, model: active.model, timeout: active.timeout, apiMode: active.apiMode, codexCli: active.codexCli,
    apiProxy: active.apiProxy, streamImages: active.streamImages, streamPartialImages: active.streamPartialImages,
  } : {}) }
}

export async function fetchManagedGeneration(url: URL, init: RequestInit): Promise<Response> {
  const match = url.pathname.match(/^\/api\/generation\/channels\/([^/]+)\/(.+)$/)!
  const session = useAccount.getState().session
  if (!session?.user) {
    useAccount.getState().openAuth('login')
    throw new ManagedGenerationPendingError(adminErrorMessage(new AdminApiError('unauthorized', 401)))
  }
  const context = getManagedRequestContext(init.signal)
  const requestIndex = context?.requestIndex ?? 0
  const requestId = context ? `${context.id}:${requestIndex}` : crypto.randomUUID()
  const method = init.method === 'GET' || !init.method ? 'GET' : 'POST'
  const headers = { 'Content-Type': 'application/json', 'X-Requested-With': 'playground', 'X-CSRF-Token': session.csrfToken ?? '', 'Accept-Language': getLanguage() }
  const send = async (path: string, body?: GenerationRequestInput) => {
    if (context?.userId && useAccount.getState().session?.user?.id !== context.userId) throw new ManagedGenerationPendingError(t('serverGeneration.recovering'))
    try {
      return await fetch(path, { method: body ? 'POST' : 'GET', ...(body ? { body: JSON.stringify(body) } : {}), credentials: 'same-origin', cache: 'no-store', signal: init.signal, headers })
    } catch (err) {
      throw new ManagedGenerationPendingError(err instanceof Error ? err.message : String(err))
    }
  }
  const check = async (res: Response) => {
    if (res.ok) return res
    if (res.status === 401) {
      useAccount.getState().setSession(null)
      useAccount.getState().openAuth('login')
      throw new ManagedGenerationPendingError(adminErrorMessage(new AdminApiError('unauthorized', 401)))
    }
    const body = await res.json().catch(() => null) as { error?: string; message?: string } | null
    if (res.status === 409 && typeof body?.message === 'string' && body.message) {
      if (state === 'failed' && body.error === 'generation_failed') throw new ManagedGenerationResultError(t('serverGeneration.refunded', { message: body.message }))
      if (state === 'unconfirmed' && body.error === 'generation_unconfirmed') throw new ManagedGenerationResultError(t('serverGeneration.held', { message: body.message }))
    }
    if (res.status === 429 && (body?.error === 'generation_concurrency_limit' || body?.error === 'generation_user_concurrency_limit')) throw new Error(adminErrorMessage(new AdminApiError(body.error, res.status)))
    if (res.status === 408 || res.status === 429 || res.status >= 500) throw new ManagedGenerationPendingError(adminErrorMessage(new AdminApiError('server_error', res.status)))
    throw new Error(adminErrorMessage(new AdminApiError(body?.error ?? 'generation_failed', res.status)))
  }
  let res: Response
  if (context?.recoverOnly || method === 'GET' && context) {
    res = await send(`/api/generation/requests/${encodeURIComponent(requestId)}?phase=${method === 'GET' ? 'result' : 'submit'}`)
  } else {
    const input: GenerationRequestInput = { requestId, path: `${match[2]}${url.search}`, method }
    if (typeof init.body === 'string') input.body = JSON.parse(init.body) as Record<string, unknown>
    else if (init.body instanceof FormData) {
      input.body = {}
      input.files = []
      for (const [field, value] of init.body.entries()) {
        if (typeof value === 'string') { input.body[field] = value; continue }
        const dataUrl = await blobToDataUrl(value)
        input.files.push({ field, name: value.name, type: value.type, data: dataUrl.slice(dataUrl.indexOf(',') + 1) })
      }
    }
    if (method === 'POST') await context?.beforeSend?.(requestIndex)
    res = await send(`/api/generation/channels/${match[1]}/request`, input)
  }
  while (res.status === 202) {
    await res.body?.cancel()
    await sleep(1000, init.signal ?? undefined)
    res = await send(`/api/generation/requests/${encodeURIComponent(requestId)}?phase=${method === 'GET' ? 'result' : 'submit'}`)
  }
  const state = res.headers.get('X-Generation-State')
  if (state === 'completed' || state === 'failed' || state === 'resolved' || state === 'unconfirmed') useManagedGeneration.setState((s) => ({ revision: s.revision + 1 }))
  await check(res)
  if (res.body) {
    const reader = res.body.getReader()
    return new Response(new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const chunk = await reader.read()
          if (chunk.done) {
            if (state === 'processing') useManagedGeneration.setState((s) => ({ revision: s.revision + 1 }))
            controller.close()
          } else controller.enqueue(chunk.value)
        } catch (err) {
          controller.error(new ManagedGenerationPendingError(err instanceof Error ? err.message : String(err)))
        }
      },
      cancel(reason) { return reader.cancel(reason) },
    }), { status: res.status, headers: res.headers })
  }
  return res
}
