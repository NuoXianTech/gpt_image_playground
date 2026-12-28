import { useEffect } from 'react'
import { create } from 'zustand'
import type { AccountSession } from '../types'
import { AdminApiError, adminErrorMessage, adminRequest } from './adminApi'

type AccountState = {
  session: AccountSession | null
  ready: boolean
  busy: boolean
  error: string
  authMode: 'login' | 'register' | null
  load: (refresh?: boolean) => Promise<void>
  setSession: (session: AccountSession | null) => void
  openAuth: (mode: 'login' | 'register') => void
  closeAuth: () => void
  logout: () => Promise<void>
}

let request: Promise<void> | null = null

export const useAccount = create<AccountState>((set, get) => ({
  session: null,
  ready: false,
  busy: false,
  error: '',
  authMode: null,
  load: (refresh = false) => {
    if (request) return request
    if (get().ready && !refresh) return Promise.resolve()
    request = adminRequest<AccountSession>('auth/session')
      .then((session) => set({ session, error: '' }))
      .catch((err: unknown) => {
        if (err instanceof AdminApiError && err.status === 401) set({ session: null, error: '' })
        else set({ error: adminErrorMessage(err) })
      })
      .finally(() => { set({ ready: true }); request = null })
    return request
  },
  setSession: (session) => set({ session, ready: true, error: '', ...(session?.user ? { authMode: null } : {}) }),
  openAuth: (authMode) => set({ authMode }),
  closeAuth: () => set({ authMode: null }),
  logout: async () => {
    if (get().busy) return
    set({ busy: true, error: '' })
    try {
      await adminRequest('auth/logout', { body: {}, csrfToken: get().session?.csrfToken ?? undefined })
      set({ session: { user: null, csrfToken: null, bootstrapRequired: false } })
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 401) set({ session: null })
      else set({ error: adminErrorMessage(err) })
    } finally {
      set({ busy: false })
    }
  },
}))

export function useAccountSession() {
  const session = useAccount((s) => s.session)
  const load = useAccount((s) => s.load)
  useEffect(() => { void load() }, [load])
  return session
}
