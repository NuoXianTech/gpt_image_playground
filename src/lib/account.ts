import { useEffect } from 'react'
import { create } from 'zustand'
import type { AccountSession } from '../types'
import { useStore } from '../store/state'
import { AdminApiError, adminErrorMessage, adminRequest } from './adminApi'

type AccountState = {
  session: AccountSession | null
  ready: boolean
  busy: boolean
  authMode: 'login' | 'register' | 'recover' | 'verify' | null
  load: (refresh?: boolean) => Promise<void>
  setSession: (session: AccountSession | null) => void
  openAuth: (mode: 'login' | 'register' | 'recover' | 'verify') => void
  closeAuth: () => void
  logout: () => Promise<void>
}

let request: Promise<void> | null = null

export const useAccount = create<AccountState>((set, get) => ({
  session: null,
  ready: false,
  busy: false,
  authMode: null,
  load: (refresh = false) => {
    if (request) return request
    if (get().ready && !refresh) return Promise.resolve()
    request = adminRequest<AccountSession>('auth/session')
      .then((session) => set({ session }))
      .catch((err: unknown) => {
        if (err instanceof AdminApiError && err.status === 401) set({ session: null })
        else useStore.getState().showToast(adminErrorMessage(err), 'error')
      })
      .finally(() => { set({ ready: true }); request = null })
    return request
  },
  setSession: (session) => set({ session, ready: true, ...(session?.user ? { authMode: null } : {}) }),
  openAuth: (authMode) => set({ authMode }),
  closeAuth: () => set({ authMode: null }),
  logout: async () => {
    if (get().busy) return
    set({ busy: true })
    try {
      await adminRequest('auth/logout', { body: {}, csrfToken: get().session?.csrfToken ?? undefined })
      set({ session: { user: null, csrfToken: null, bootstrapRequired: false } })
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 401) set({ session: null })
      else useStore.getState().showToast(adminErrorMessage(err), 'error')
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
