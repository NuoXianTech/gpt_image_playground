import { useEffect } from 'react'
import { create } from 'zustand'
import { useAccount, useAccountSession } from './account'

export const useAppPage = create<{ page: 'playground' | 'admin'; pendingAdmin: boolean }>(() => ({ page: 'playground', pendingAdmin: window.location.pathname === '/admin' }))

export function navigateApp(page: 'playground' | 'admin', replace = false) {
  const account = useAccount.getState()
  const blocked = page === 'admin' && !account.session?.user
  const nextPage = blocked ? 'playground' : page
  const path = nextPage === 'admin' ? '/admin' : '/'
  if (window.location.pathname !== path) window.history[replace ? 'replaceState' : 'pushState'](null, '', path)
  useAppPage.setState({ page: nextPage, pendingAdmin: blocked })
  if (blocked && account.ready) account.openAuth('login')
}

export function useAppNavigation() {
  const page = useAppPage((s) => s.page)
  const pendingAdmin = useAppPage((s) => s.pendingAdmin)
  const session = useAccountSession()
  const ready = useAccount((s) => s.ready)

  useEffect(() => {
    const sync = () => navigateApp(window.location.pathname === '/admin' ? 'admin' : 'playground', true)
    window.addEventListener('popstate', sync)
    return () => window.removeEventListener('popstate', sync)
  }, [])

  useEffect(() => {
    if (ready && (pendingAdmin || (page === 'admin' && !session?.user))) navigateApp('admin', !session?.user)
  }, [ready, pendingAdmin, page, session?.user?.id])

  return page === 'admin' && session?.user ? 'admin' : 'playground'
}
