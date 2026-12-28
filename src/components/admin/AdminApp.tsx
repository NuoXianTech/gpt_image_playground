import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { AccountSession, AccountUser, AdminOverview, AdminPage, AuditEntry } from '../../types'
import { AdminApiError, adminRequest } from '../../lib/adminApi'
import { COLOR_MODE_KEY, resolveDarkMode } from '../../lib/colorMode'
import { getLanguage, setLanguageMode, syncAutoLanguage, t, useLanguage } from '../../lib/i18n'
import { readLocal } from '../../lib/localRecord'
import { CollectionManageIcon, DatabaseIcon, HistoryIcon, SettingsIcon } from '../icons'

type Tab = 'overview' | 'users' | 'logs'

const BUTTON_CLASS = 'inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed'
const INPUT_CLASS = 'w-full rounded-xl border border-line bg-fill px-3 py-2.5 text-sm text-fg outline-none focus:border-focus-line'
const ERROR_CODES = ['invalid_input', 'invalid_credentials', 'unauthorized', 'forbidden', 'too_many_attempts', 'invalid_origin', 'invalid_csrf', 'server_error'] as const
const ACTION_KEYS = { 'admin.create': 'admin_create', 'auth.login': 'auth_login', 'auth.login_failed': 'auth_login_failed', 'auth.logout': 'auth_logout' } as const

function errorMessage(err: unknown) {
  const code = err instanceof AdminApiError ? ERROR_CODES.find((value) => value === err.code) : undefined
  if (code) return t(`admin.errors.${code}`)
  return t('admin.errors.connection')
}

export default function AdminApp() {
  const language = useLanguage()
  const [session, setSession] = useState<AccountSession | null>(null)
  const [ready, setReady] = useState(false)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [tab, setTab] = useState<Tab>('overview')
  const [page, setPage] = useState(1)
  const [refresh, setRefresh] = useState(0)
  const [loading, setLoading] = useState(false)
  const [overview, setOverview] = useState<AdminOverview | null>(null)
  const [users, setUsers] = useState<AdminPage<AccountUser> | null>(null)
  const [logs, setLogs] = useState<AdminPage<AuditEntry> | null>(null)

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const saved = readLocal(COLOR_MODE_KEY)
      const mode = saved === 'light' || saved === 'dark' ? saved : 'system'
      document.documentElement.classList.toggle('dark', resolveDarkMode(mode, media.matches))
    }
    apply()
    media.addEventListener('change', apply)
    window.addEventListener('languagechange', syncAutoLanguage)
    return () => {
      media.removeEventListener('change', apply)
      window.removeEventListener('languagechange', syncAutoLanguage)
    }
  }, [])

  useEffect(() => {
    document.title = `${t('admin.title')} · ${t('common.appName')}`
  }, [language])

  useEffect(() => {
    const controller = new AbortController()
    void adminRequest<AccountSession>('auth/session', { signal: controller.signal })
      .then(setSession)
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        if (!(err instanceof AdminApiError && err.status === 401)) setError(errorMessage(err))
      })
      .finally(() => {
        if (!controller.signal.aborted) setReady(true)
      })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (session?.user?.role !== 'admin') return
    const controller = new AbortController()
    setLoading(true)
    setError('')
    const load = async () => {
      try {
        if (tab === 'overview') setOverview(await adminRequest<AdminOverview>('admin/overview', { signal: controller.signal }))
        if (tab === 'users') setUsers(await adminRequest<AdminPage<AccountUser>>(`admin/users?page=${page}`, { signal: controller.signal }))
        if (tab === 'logs') setLogs(await adminRequest<AdminPage<AuditEntry>>(`admin/logs?page=${page}`, { signal: controller.signal }))
      } catch (err) {
        if (controller.signal.aborted) return
        if (err instanceof AdminApiError && err.status === 401) setSession(null)
        setError(errorMessage(err))
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [session?.user?.id, tab, page, refresh])

  const login = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const next = await adminRequest<AccountSession>('auth/login', { body: { email, password } })
      setSession(next)
      setPassword('')
      setTab('overview')
      setPage(1)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const logout = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await adminRequest('auth/logout', { body: {}, csrfToken: session?.csrfToken ?? undefined })
      setSession(null)
      setOverview(null)
      setUsers(null)
      setLogs(null)
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 401) setSession(null)
      else setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const date = (value: number) => new Date(value).toLocaleString(language)
  const current = tab === 'users' ? users : logs
  const tabs = [
    { id: 'overview' as const, icon: DatabaseIcon },
    { id: 'users' as const, icon: CollectionManageIcon },
    { id: 'logs' as const, icon: HistoryIcon },
  ]

  return (
    <div className="min-h-screen bg-background text-fg" data-page-scroll data-selectable-text>
      <header className="safe-area-top border-b border-line bg-chrome/80 backdrop-blur">
        <div className="safe-area-x mx-auto flex max-w-7xl items-center justify-between gap-4 py-4">
          <a href="/" className="min-w-0 truncate text-lg font-bold tracking-tight">{t('common.appName')}</a>
          <div className="flex shrink-0 items-center gap-2">
            <button className={`${BUTTON_CLASS} hover:bg-fill-hover`} onClick={() => setLanguageMode(getLanguage() === 'en' ? 'zh-CN' : 'en')}>{language === 'en' ? '简体中文' : 'English'}</button>
            <a href="/" className={`${BUTTON_CLASS} hidden bg-fill hover:bg-fill-hover sm:inline-flex`}>{t('admin.back')}</a>
          </div>
        </div>
      </header>

      {!ready ? <p role="status" className="px-6 py-20 text-center text-sm text-fg-muted">{t('admin.loading')}</p> : !session?.user ? (
        <main className="mx-auto w-full max-w-md px-5 py-16 sm:py-24">
          <div className="rounded-2xl border border-line bg-card p-6 shadow-sm sm:p-8">
            <div className="mb-6">
              <SettingsIcon className="mb-4 h-8 w-8 text-primary" />
              <h1 className="text-xl font-bold">{t('admin.title')}</h1>
              <p className="mt-2 text-sm leading-relaxed text-fg-muted">{t(session?.bootstrapRequired ? 'admin.bootstrapDescription' : 'admin.loginDescription')}</p>
            </div>
            <form onSubmit={login} className="space-y-4">
              <label className="block text-sm font-medium">{t('admin.email')}
                <input type="email" autoComplete="username" required maxLength={254} value={email} onChange={(event) => setEmail(event.target.value)} className={`${INPUT_CLASS} mt-2`} />
              </label>
              <label className="block text-sm font-medium">{t('admin.password')}
                <input type="password" autoComplete={session?.bootstrapRequired ? 'new-password' : 'current-password'} required minLength={session?.bootstrapRequired ? 12 : undefined} maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} className={`${INPUT_CLASS} mt-2`} />
              </label>
              {error && <p role="alert" className="rounded-xl bg-tint-red px-3 py-2 text-sm text-tone-red">{error}</p>}
              <button type="submit" disabled={busy} className={`${BUTTON_CLASS} w-full bg-primary text-primary-foreground hover:opacity-90`}>{t(busy ? 'admin.loggingIn' : 'admin.login')}</button>
            </form>
          </div>
        </main>
      ) : (
        <div className="safe-area-x mx-auto grid max-w-7xl gap-6 py-6 md:grid-cols-[200px_minmax(0,1fr)]">
          <aside className="space-y-4">
            <h1 className="px-3 text-lg font-bold">{t('admin.title')}</h1>
            <div className="rounded-2xl border border-line bg-card p-3">
              <p className="truncate text-sm font-medium">{session.user.name}</p>
              <p className="mt-1 truncate text-xs text-fg-muted">{session.user.email}</p>
            </div>
            {session.user.role === 'admin' && <nav aria-label={t('admin.navigation')} className="flex gap-1 md:flex-col">
              {tabs.map((item) => <button key={item.id} aria-current={tab === item.id ? 'page' : undefined} onClick={() => { setTab(item.id); setPage(1) }} className={`${BUTTON_CLASS} min-w-0 flex-1 md:justify-start ${tab === item.id ? 'bg-tint-blue text-tone-blue' : 'text-fg-secondary hover:bg-fill-hover'}`}>
                <item.icon className="h-4 w-4 shrink-0" />{t(`admin.${item.id}`)}
              </button>)}
            </nav>}
            <button onClick={() => void logout()} disabled={busy} className={`${BUTTON_CLASS} w-full bg-fill hover:bg-fill-hover`}>{t('admin.logout')}</button>
          </aside>
          <main className="min-w-0 space-y-5">
            {session.user.role !== 'admin' ? <p role="alert" className="rounded-2xl border border-line bg-card p-6 text-sm text-fg-secondary">{t('admin.errors.forbidden')}</p> : <>
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-xl font-bold">{t(`admin.${tab}`)}</h2>
                <button disabled={loading} onClick={() => setRefresh((value) => value + 1)} className={`${BUTTON_CLASS} bg-fill hover:bg-fill-hover`}>{t('admin.refresh')}</button>
              </div>
              {error && <p role="alert" className="rounded-xl bg-tint-red px-4 py-3 text-sm text-tone-red">{error}</p>}
              {loading ? <p role="status" className="py-16 text-center text-sm text-fg-muted">{t('admin.loading')}</p> : <>
                {tab === 'overview' && overview && <>
                  <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                    {(['users', 'activeUsers', 'admins', 'logs'] as const).map((key) => <div key={key} className="rounded-2xl border border-line bg-card p-5">
                      <p className="text-sm text-fg-muted">{t(`admin.${key}`)}</p>
                      <p className="mt-3 text-3xl font-bold tabular-nums">{overview[key]}</p>
                    </div>)}
                  </div>
                  <div className="rounded-2xl border border-line bg-card p-5">
                    <h3 className="font-semibold">{t('admin.accountSecurity')}</h3>
                    <p className="mt-2 text-sm leading-relaxed text-fg-muted">{t('admin.accountSecurityDescription')}</p>
                  </div>
                </>}
                {tab === 'users' && users && <div className="overflow-x-auto rounded-2xl border border-line bg-card">
                  <table className="w-full whitespace-nowrap text-left text-sm">
                    <thead className="border-b border-line bg-fill-subtle text-fg-muted"><tr>
                      {[t('admin.email'), t('admin.name'), t('admin.role'), t('admin.status'), t('admin.createdAt')].map((label) => <th key={label} className="px-4 py-3 font-medium">{label}</th>)}
                    </tr></thead>
                    <tbody>{users.items.map((user) => <tr key={user.id} className="border-b border-line last:border-0">
                      <td className="px-4 py-3">{user.email}</td><td className="px-4 py-3">{user.name}</td>
                      <td className="px-4 py-3">{t(`admin.roles.${user.role}`)}</td>
                      <td className="px-4 py-3"><span className={`rounded-lg px-2 py-1 text-xs ${user.status === 'active' ? 'bg-tint-green text-tone-green' : 'bg-fill text-fg-muted'}`}>{t(`admin.statuses.${user.status}`)}</span></td>
                      <td className="px-4 py-3 text-fg-muted">{date(user.createdAt)}</td>
                    </tr>)}</tbody>
                  </table>
                  {!users.items.length && <p className="p-8 text-center text-sm text-fg-muted">{t('admin.empty')}</p>}
                </div>}
                {tab === 'logs' && logs && <div className="overflow-x-auto rounded-2xl border border-line bg-card">
                  <table className="w-full whitespace-nowrap text-left text-sm">
                    <thead className="border-b border-line bg-fill-subtle text-fg-muted"><tr>
                      {[t('admin.action'), t('admin.operator'), t('admin.ip'), t('admin.createdAt')].map((label) => <th key={label} className="px-4 py-3 font-medium">{label}</th>)}
                    </tr></thead>
                    <tbody>{logs.items.map((log) => <tr key={log.id} className="border-b border-line last:border-0">
                      <td className="px-4 py-3">{t(`admin.actions.${ACTION_KEYS[log.action]}`)}</td>
                      <td className="px-4 py-3">{log.actorEmail ?? t('admin.unknownOperator')}</td>
                      <td className="px-4 py-3 text-fg-muted">{log.ip}</td><td className="px-4 py-3 text-fg-muted">{date(log.createdAt)}</td>
                    </tr>)}</tbody>
                  </table>
                  {!logs.items.length && <p className="p-8 text-center text-sm text-fg-muted">{t('admin.empty')}</p>}
                </div>}
                {tab !== 'overview' && current && <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-fg-muted">
                  <span>{t('admin.pagination', { page, pages: Math.max(1, Math.ceil(current.total / current.pageSize)), total: current.total })}</span>
                  <div className="flex gap-2">
                    <button disabled={page <= 1} onClick={() => setPage((value) => value - 1)} className={`${BUTTON_CLASS} bg-fill hover:bg-fill-hover`}>{t('admin.previous')}</button>
                    <button disabled={page * current.pageSize >= current.total} onClick={() => setPage((value) => value + 1)} className={`${BUTTON_CLASS} bg-fill hover:bg-fill-hover`}>{t('admin.next')}</button>
                  </div>
                </div>}
              </>}
            </>}
          </main>
        </div>
      )}
    </div>
  )
}
