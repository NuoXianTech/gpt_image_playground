import { lazy, Suspense, useEffect, useState } from 'react'
import type { AdminOverview, AdminPage, AuditEntry } from '../../types'
import { useAccount, useAccountSession } from '../../lib/account'
import { AdminApiError, adminErrorMessage, adminRequest } from '../../lib/adminApi'
import { t, useLanguage } from '../../lib/i18n'
import { useStore } from '../../store'
import Button from '../Button'
import TabNavigation from '../TabNavigation'
import { CollectionManageIcon, DatabaseIcon, HistoryIcon, ImageIcon, InfoCircleIcon, LinkIcon, SettingsIcon } from '../icons'
import ImageManagement from './ImageManagement'
import UserManagement from './UserManagement'
import SiteSettingsTab from './SiteSettingsTab'
import AnnouncementManagement from './AnnouncementManagement'
import GenerationManagement from './GenerationManagement'

const GenerationTrend = lazy(() => import('./GenerationTrend'))

type Tab = 'overview' | 'users' | 'logs' | 'settings' | 'announcements' | 'channels' | 'images'

const ACTION_KEYS = { 'image.delete': 'image_delete', 'admin.create': 'admin_create', 'auth.login': 'auth_login', 'auth.login_failed': 'auth_login_failed', 'auth.logout': 'auth_logout', 'auth.register': 'auth_register', 'auth.email_verified': 'auth_email_verified', 'auth.password_reset': 'auth_password_reset', 'mail.code_sent': 'mail_code_sent', 'mail.test': 'mail_test', 'mail.failed': 'mail_failed', 'user.update': 'user_update', 'user.password_reset': 'user_password_reset', 'site.update': 'site_update', 'announcement.create': 'announcement_create', 'announcement.update': 'announcement_update', 'announcement.delete': 'announcement_delete', 'model.create': 'model_create', 'model.update': 'model_update', 'model.delete': 'model_delete', 'channel.create': 'channel_create', 'channel.update': 'channel_update', 'channel.delete': 'channel_delete', 'credit.checkin': 'credit_checkin', 'credit.adjustment': 'credit_adjustment', 'credit.settings': 'credit_settings', 'credit.refund': 'credit_refund', 'generation.submit': 'generation_submit', 'generation.completed': 'generation_completed', 'generation.failed': 'generation_failed', 'generation.unconfirmed': 'generation_unconfirmed', 'generation.resolve.charge': 'generation_resolve_charge', 'generation.resolve.refund': 'generation_resolve_refund' } as const

function auditTarget(log: AuditEntry) {
  if (!log.target) return '—'
  if (log.action === 'credit.checkin' || log.action === 'credit.settings') {
    return t('admin.auditCredits', { amount: log.target })
  }
  if (log.action === 'mail.code_sent' || log.action === 'mail.failed') {
    if (log.target === 'register') return t('account.register')
    if (log.target === 'reset') return t('account.resetPassword')
    if (log.target === 'verify') return t('account.verifyEmail')
    if (log.target === 'test') return t('admin.actions.mail_test')
  }
  return log.target
}

export default function AdminApp() {
  const language = useLanguage()
  const session = useAccountSession()
  const setSession = useAccount((s) => s.setSession)
  const loadSession = useAccount((s) => s.load)
  const showToast = useStore((s) => s.showToast)
  const [tab, setTab] = useState<Tab>('overview')
  const [page, setPage] = useState(1)
  const [refresh, setRefresh] = useState(0)
  const [loading, setLoading] = useState(false)
  const [range, setRange] = useState<AdminOverview['range']>('24h')
  const [overview, setOverview] = useState<AdminOverview | null>(null)
  const [logs, setLogs] = useState<AdminPage<AuditEntry> | null>(null)

  useEffect(() => {
    if (session?.user?.role !== 'admin' || (tab !== 'overview' && tab !== 'logs')) {
      setLoading(false)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    const load = async () => {
      try {
        if (tab === 'overview') {
          const data = await adminRequest<AdminOverview>(`admin/overview?range=${range}`, { signal: controller.signal })
          if (!controller.signal.aborted) setOverview(data)
        }
        if (tab === 'logs') setLogs(await adminRequest<AdminPage<AuditEntry>>(`admin/logs?page=${page}`, { signal: controller.signal }))
      } catch (err) {
        if (controller.signal.aborted) return
        if (err instanceof AdminApiError && err.status === 401) setSession(null)
        if (err instanceof AdminApiError && err.status === 403) await loadSession(true)
        showToast(adminErrorMessage(err), 'error')
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [session?.user?.id, session?.user?.role, tab, page, range, refresh, setSession, loadSession, showToast])

  const stats = overview ? [
    { label: t('admin.registeredUsers'), value: overview.registeredUsers.toLocaleString(language) },
    { label: t('admin.totalImages'), value: overview.totalImages.toLocaleString(language) },
    { label: t('admin.successRate'), value: overview.successRate === null ? '—' : overview.successRate.toLocaleString(language, { style: 'percent', maximumFractionDigits: 1 }) },
    { label: t('admin.averageDuration'), value: overview.averageDurationMs === null ? '—' : (overview.averageDurationMs / 1000).toLocaleString(language, { style: 'unit', unit: 'second', unitDisplay: 'narrow', maximumFractionDigits: 1 }) },
  ] : []

  const tabs = [
    { id: 'overview' as const, icon: DatabaseIcon },
    { id: 'users' as const, icon: CollectionManageIcon },
    { id: 'channels' as const, icon: LinkIcon },
    { id: 'images' as const, icon: ImageIcon },
    { id: 'logs' as const, icon: HistoryIcon },
    { id: 'settings' as const, icon: SettingsIcon },
    { id: 'announcements' as const, icon: InfoCircleIcon },
  ]
  if (!session?.user) return null

  return (
    <main aria-label={t('admin.title')} className="safe-area-x mx-auto max-w-7xl space-y-6 py-6 pb-12" data-selectable-text>
      {session.user.role !== 'admin' ? <p role="alert" className="rounded-2xl bg-fill p-6 text-sm text-fg-secondary">{t('admin.errors.forbidden')}</p> : <>
        <TabNavigation items={tabs.map((item) => ({ id: item.id, label: t(`admin.${item.id}`), icon: <item.icon className="h-4 w-4 shrink-0" /> }))} value={tab} label={t('admin.navigation')} onChange={(value) => { setTab(value); setPage(1) }} />
        <section className="min-w-0 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-fg">{t(`admin.${tab}`)}</h2>
            <div className="ml-auto flex min-w-0 items-center gap-2 sm:gap-3">
              {tab === 'overview' && <TabNavigation compact label={t('admin.trend.range')} value={range} onChange={setRange} items={[
                { id: '24h', label: t('admin.trend.hours') },
                { id: '7d', label: t('admin.trend.week') },
                { id: '30d', label: t('admin.trend.month') },
              ]} />}
              <Button className="shrink-0" disabled={loading} onClick={() => setRefresh((value) => value + 1)}>{t('admin.refresh')}</Button>
            </div>
          </div>
          {tab === 'users' && <UserManagement session={session} refresh={refresh} onSessionChange={setSession} />}
          {tab === 'images' && <ImageManagement session={session} refresh={refresh} />}
          {tab === 'settings' && <SiteSettingsTab session={session} refresh={refresh} onSessionChange={setSession} />}
          {tab === 'announcements' && <AnnouncementManagement session={session} refresh={refresh} onSessionChange={setSession} />}
          {tab === 'channels' && <GenerationManagement session={session} refresh={refresh} onSessionChange={setSession} />}
          {loading && ((tab === 'overview' && overview?.range !== range) || tab === 'logs') ? <p role="status" className="py-16 text-center text-sm text-fg-muted">{t('admin.loading')}</p> : <>
            {tab === 'overview' && overview?.range === range && <>
              <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
                {stats.map((item) => <div key={item.label} className="rounded-2xl bg-fill p-4 sm:p-5">
                  <p className="text-sm text-fg-muted">{item.label}</p>
                  <p className="mt-3 text-2xl font-semibold tabular-nums text-fg sm:text-3xl">{item.value}</p>
                </div>)}
              </div>
              <Suspense fallback={<p role="status" className="py-16 text-center text-sm text-fg-muted">{t('admin.loading')}</p>}>
                <GenerationTrend overview={overview} />
              </Suspense>
            </>}
            {tab === 'logs' && logs && <>
              <div className="overflow-x-auto rounded-2xl border border-line">
                <table className="w-full whitespace-nowrap text-left text-sm">
                  <thead className="border-b border-line bg-fill text-fg-muted"><tr>
                    {[t('admin.action'), t('admin.operator'), t('admin.target'), t('admin.ip'), t('admin.createdAt')].map((label) => <th key={label} className="px-4 py-3 font-medium">{label}</th>)}
                  </tr></thead>
                  <tbody>{logs.items.map((log) => <tr key={log.id} className="border-b border-line last:border-0">
                    <td className="px-4 py-3 text-fg-body">{t(`admin.actions.${ACTION_KEYS[log.action]}`)}</td>
                    <td className="px-4 py-3 text-fg-body">{log.actorEmail ?? t('admin.unknownOperator')}</td>
                    <td className="min-w-36 max-w-xs whitespace-normal px-4 py-3 text-fg-body [overflow-wrap:anywhere]">{auditTarget(log)}</td>
                    <td className="px-4 py-3 text-fg-muted">{log.ip}</td><td className="px-4 py-3 text-fg-muted">{new Date(log.createdAt).toLocaleString(language)}</td>
                  </tr>)}</tbody>
                </table>
                {!logs.items.length && <p className="p-8 text-center text-sm text-fg-muted">{t('admin.empty')}</p>}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-fg-muted">
                <span>{t('admin.pagination', { page, pages: Math.max(1, Math.ceil(logs.total / logs.pageSize)), total: logs.total })}</span>
                <div className="flex gap-2">
                  <Button disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>{t('admin.previous')}</Button>
                  <Button disabled={page * logs.pageSize >= logs.total} onClick={() => setPage((value) => value + 1)}>{t('admin.next')}</Button>
                </div>
              </div>
            </>}
          </>}
        </section>
      </>}
    </main>
  )
}
