import { useEffect, useState } from 'react'
import type { AccountSession, AccountUser, AdminPage } from '../../types'
import { AdminApiError, adminErrorMessage, adminRequest } from '../../lib/adminApi'
import { t, useLanguage } from '../../lib/i18n'
import Button from '../Button'
import { SETTING_INPUT_CLASS } from '../settings/settingFields'
import UserEditModal from './UserEditModal'

export default function UserManagement({ session, refresh, onSessionChange }: { session: AccountSession; refresh: number; onSessionChange: (session: AccountSession | null) => void }) {
  const language = useLanguage()
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [data, setData] = useState<AdminPage<AccountUser> | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const [revision, setRevision] = useState(0)
  const [editing, setEditing] = useState<AccountUser | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    void adminRequest<AdminPage<AccountUser>>(`admin/users?page=${page}&search=${encodeURIComponent(search)}`, { signal: controller.signal })
      .then(setData)
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        if (err instanceof AdminApiError && err.status === 401) onSessionChange(null)
        setError(adminErrorMessage(err))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [page, search, refresh, revision, onSessionChange])

  const toggleStatus = async (user: AccountUser) => {
    if (busyId || loading || user.id === session.user?.id) return
    setBusyId(user.id)
    setError('')
    setSaved(false)
    try {
      const updated = await adminRequest<AccountUser>(`admin/users/${encodeURIComponent(user.id)}`, {
        body: { name: user.name, role: user.role, status: user.status === 'active' ? 'disabled' : 'active' },
        csrfToken: session.csrfToken ?? undefined,
      })
      setData((value) => value ? { ...value, items: value.items.map((item) => item.id === updated.id ? updated : item) } : value)
      setSaved(true)
      setRevision((value) => value + 1)
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 401) onSessionChange(null)
      setError(adminErrorMessage(err))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="space-y-4">
      <form onSubmit={(event) => { event.preventDefault(); setSearch(query.trim()); setPage(1); setRevision((value) => value + 1) }} className="flex gap-2">
        <input type="search" aria-label={t('admin.user.search')} placeholder={t('admin.user.search')} maxLength={100} value={query} onChange={(event) => setQuery(event.target.value)} className={`${SETTING_INPUT_CLASS} min-w-0 flex-1`} />
        <Button type="submit" disabled={loading} className="shrink-0">{t('admin.user.searchButton')}</Button>
      </form>
      {error && <p role="alert" className="rounded-xl bg-tint-red px-4 py-3 text-sm text-tone-red">{error}</p>}
      {saved && <p role="status" className="text-sm text-tone-green">{t('admin.saved')}</p>}
      {editing && <UserEditModal key={editing.id} user={editing} session={session} onClose={() => setEditing(null)} onSessionChange={onSessionChange} onSaved={(user) => {
        if (user.id === session.user?.id) onSessionChange({ ...session, user })
        setEditing(null)
        setSaved(true)
        setRevision((value) => value + 1)
      }} />}
      {loading && <p role="status" className="text-sm text-fg-muted">{t('admin.loading')}</p>}
      {data && <>
        <div className="overflow-x-auto rounded-2xl border border-line">
          <table className="w-full whitespace-nowrap text-left text-sm">
            <thead className="border-b border-line bg-fill text-fg-muted"><tr>
              {[t('admin.email'), t('admin.name'), t('admin.role'), t('admin.status'), t('admin.createdAt'), t('admin.action')].map((label) => <th key={label} className="px-4 py-3 font-medium">{label}</th>)}
            </tr></thead>
            <tbody>{data.items.map((user) => <tr key={user.id} className="border-b border-line last:border-0">
              <td className="px-4 py-3">{user.email}</td><td className="px-4 py-3">{user.name}</td>
              <td className="px-4 py-3">{t(`admin.roles.${user.role}`)}</td>
              <td className="px-4 py-3"><span className={`rounded-lg px-2 py-1 text-xs ${user.status === 'active' ? 'bg-tint-green text-tone-green' : 'bg-fill text-fg-muted'}`}>{t(`admin.statuses.${user.status}`)}</span></td>
              <td className="px-4 py-3 text-fg-muted">{new Date(user.createdAt).toLocaleString(language)}</td>
              <td className="px-4 py-2"><div className="flex items-center gap-2">
                <Button disabled={busyId !== null || loading} onClick={() => { setEditing(user); setError(''); setSaved(false) }}>{t('admin.user.edit')}</Button>
                <Button variant={user.status === 'active' ? 'danger-soft' : 'secondary'} disabled={busyId !== null || loading || user.id === session.user?.id} aria-label={`${t(user.status === 'active' ? 'admin.user.disable' : 'admin.user.enable')} ${user.email}`} onClick={() => void toggleStatus(user)}>{t(busyId === user.id ? 'admin.saving' : user.status === 'active' ? 'admin.user.disable' : 'admin.user.enable')}</Button>
              </div></td>
            </tr>)}</tbody>
          </table>
          {!data.items.length && <p className="p-8 text-center text-sm text-fg-muted">{t('admin.empty')}</p>}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-fg-muted">
          <span>{t('admin.pagination', { page, pages: Math.max(1, Math.ceil(data.total / data.pageSize)), total: data.total })}</span>
          <div className="flex gap-2">
            <Button disabled={page <= 1 || loading} onClick={() => setPage((value) => value - 1)}>{t('admin.previous')}</Button>
            <Button disabled={page * data.pageSize >= data.total || loading} onClick={() => setPage((value) => value + 1)}>{t('admin.next')}</Button>
          </div>
        </div>
      </>}
    </div>
  )
}
