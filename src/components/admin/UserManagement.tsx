import { useEffect, useState } from 'react'
import type { AccountSession, AccountUser, AdminUser, AdminPage, CreditUser } from '../../types'
import { AdminApiError, adminErrorMessage, adminRequest } from '../../lib/adminApi'
import { t, useLanguage } from '../../lib/i18n'
import { useStore } from '../../store'
import AppModal from '../AppModal'
import Button from '../Button'
import CreditHistory from '../CreditHistory'
import { SETTING_INPUT_CLASS } from '../settings/settingFields'
import CreditAdjustmentModal from './CreditAdjustmentModal'
import UserEditModal from './UserEditModal'
import GenerationReconciliation from './GenerationReconciliation'

export default function UserManagement({ session, refresh, onSessionChange }: { session: AccountSession; refresh: number; onSessionChange: (session: AccountSession | null) => void }) {
  const language = useLanguage()
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [data, setData] = useState<AdminPage<CreditUser> | null>(null)
  const [loading, setLoading] = useState(false)
  const showToast = useStore((s) => s.showToast)
  const [saved, setSaved] = useState(false)
  const [revision, setRevision] = useState(0)
  const [editing, setEditing] = useState<AdminUser | null>(null)
  const [adjusting, setAdjusting] = useState<CreditUser | null>(null)
  const [history, setHistory] = useState<CreditUser | 'all' | null>(null)
  const [reconciling, setReconciling] = useState<CreditUser | 'all' | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    void adminRequest<AdminPage<CreditUser>>(`admin/users?page=${page}&search=${encodeURIComponent(search)}`, { signal: controller.signal })
      .then(setData)
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        if (err instanceof AdminApiError && err.status === 401) onSessionChange(null)
        showToast(adminErrorMessage(err), 'error')
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [page, search, refresh, revision, onSessionChange, showToast])

  const toggleStatus = async (user: AccountUser) => {
    if (busyId || loading || user.id === session.user?.id) return
    setBusyId(user.id)
    setSaved(false)
    try {
      const updated = await adminRequest<AccountUser>(`admin/users/${encodeURIComponent(user.id)}`, {
        body: { name: user.name, role: user.role, status: user.status === 'active' ? 'disabled' : 'active' },
        csrfToken: session.csrfToken ?? undefined,
      })
      setData((value) => value ? { ...value, items: value.items.map((item) => item.id === updated.id ? { ...item, ...updated } : item) } : value)
      setSaved(true)
      setRevision((value) => value + 1)
    } catch (err) {
      if (err instanceof AdminApiError && err.status === 401) onSessionChange(null)
      showToast(adminErrorMessage(err), 'error')
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="space-y-4">
      <form onSubmit={(event) => { event.preventDefault(); setSearch(query.trim()); setPage(1); setRevision((value) => value + 1) }} className="flex flex-wrap gap-2">
        <input type="search" aria-label={t('admin.user.search')} placeholder={t('admin.user.search')} maxLength={100} value={query} onChange={(event) => setQuery(event.target.value)} className={`${SETTING_INPUT_CLASS} min-w-0 flex-1`} />
        <Button type="submit" disabled={loading} className="shrink-0">{t('admin.user.searchButton')}</Button>
        <Button onClick={() => setHistory('all')} className="shrink-0">{t('credits.allHistory')}</Button>
        <Button onClick={() => setReconciling('all')} className="shrink-0">{t('serverGeneration.reconciliation')}</Button>
      </form>
      {saved && <p role="status" className="text-sm text-tone-green">{t('admin.saved')}</p>}
      {editing && <UserEditModal key={editing.id} user={editing} session={session} onClose={() => setEditing(null)} onSessionChange={onSessionChange} onSaved={(user) => {
        if (user.id === session.user?.id) onSessionChange({ ...session, user })
        setEditing(null)
        setSaved(true)
        setRevision((value) => value + 1)
      }} />}
      {adjusting && <CreditAdjustmentModal key={adjusting.id} user={adjusting} session={session} onClose={() => setAdjusting(null)} onSessionChange={onSessionChange} onSaved={() => {
        setAdjusting(null)
        setRevision((value) => value + 1)
      }} />}
      {history && <AppModal title={t(history === 'all' ? 'credits.allHistory' : 'credits.history')} description={history === 'all' ? undefined : history.email} onClose={() => setHistory(null)} className="max-w-4xl">
        <CreditHistory admin userId={history === 'all' ? undefined : history.id} refresh={refresh + revision} onSessionChange={onSessionChange} />
      </AppModal>}
      {loading && <p role="status" className="text-sm text-fg-muted">{t('admin.loading')}</p>}
      {reconciling && <AppModal title={t('serverGeneration.reconciliation')} description={reconciling === 'all' ? undefined : reconciling.email} onClose={() => setReconciling(null)} className="max-w-4xl">
        <GenerationReconciliation userId={reconciling === 'all' ? undefined : reconciling.id} session={session} onResolved={() => setRevision((value) => value + 1)} />
      </AppModal>}
      {data && <>
        <div className="overflow-x-auto rounded-2xl border border-line">
          <table className="w-full whitespace-nowrap text-left text-sm">
            <thead className="border-b border-line bg-fill text-fg-muted"><tr>
              {[t('admin.email'), t('admin.name'), t('admin.role'), t('admin.status'), t('credits.balance'), t('admin.createdAt'), t('admin.action')].map((label) => <th key={label} className="px-4 py-3 font-medium">{label}</th>)}
            </tr></thead>
            <tbody>{data.items.map((user) => <tr key={user.id} className="border-b border-line last:border-0">
              <td className="px-4 py-3">{user.email}</td><td className="px-4 py-3">{user.name}</td>
              <td className="px-4 py-3">{t(`admin.roles.${user.role}`)}</td>
              <td className="px-4 py-3"><span className={`rounded-lg px-2 py-1 text-xs ${user.status === 'active' ? 'bg-tint-green text-tone-green' : 'bg-fill text-fg-muted'}`}>{t(`admin.statuses.${user.status}`)}</span></td>
              <td className="px-4 py-3 tabular-nums">{user.balance.toLocaleString(language)}</td>
              <td className="px-4 py-3 text-fg-muted">{new Date(user.createdAt).toLocaleString(language)}</td>
              <td className="px-4 py-2"><div className="flex items-center gap-2">
                <Button disabled={busyId !== null || loading} onClick={() => { setEditing(user); setSaved(false) }}>{t('admin.user.edit')}</Button>
                <Button variant={user.status === 'active' ? 'danger-soft' : 'secondary'} disabled={busyId !== null || loading || user.id === session.user?.id} aria-label={`${t(user.status === 'active' ? 'admin.user.disable' : 'admin.user.enable')} ${user.email}`} onClick={() => void toggleStatus(user)}>{t(busyId === user.id ? 'admin.saving' : user.status === 'active' ? 'admin.user.disable' : 'admin.user.enable')}</Button>
                <Button disabled={busyId !== null || loading} onClick={() => setAdjusting(user)}>{t('credits.adjust')}</Button>
                <Button onClick={() => setHistory(user)}>{t('credits.history')}</Button>
                <Button onClick={() => setReconciling(user)}>{t('serverGeneration.reconciliation')}</Button>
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
