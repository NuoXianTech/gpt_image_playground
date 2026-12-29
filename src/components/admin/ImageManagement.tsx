import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { AccountSession, AdminImage, AdminPage } from '../../types'
import { useDialogLayer } from '../../hooks/useDialogLayer'
import { useImageNavigationKeys } from '../../hooks/useImageNavigationKeys'
import { adminErrorMessage, adminRequest } from '../../lib/adminApi'
import { formatBytes } from '../../lib/formatBytes'
import { t, useLanguage } from '../../lib/i18n'
import { formatImageRatio } from '../../lib/size'
import { useStore } from '../../store'
import Button from '../Button'
import { ImageDetailModal } from '../DetailModal'
import { TaskImageStage } from '../detail/TaskMediaViewer'
import { TrashIcon } from '../icons'

export default function ImageManagement({ session, refresh }: { session: AccountSession; refresh: number }) {
  const language = useLanguage()
  const [page, setPage] = useState(1)
  const [revision, setRevision] = useState(0)
  const [data, setData] = useState<AdminPage<AdminImage> | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const showToast = useStore((s) => s.showToast)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    void adminRequest<AdminPage<AdminImage>>('admin/images?page=' + page, { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted) return
      if (!result.items.length && page > 1) setPage(Math.max(1, Math.ceil(result.total / result.pageSize)))
      else setData(result)
    }).catch((err: unknown) => {
      if (!controller.signal.aborted) showToast(adminErrorMessage(err), 'error')
    }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [page, refresh, revision, showToast])

  useEffect(() => {
    if (!data?.items.length) return
    const expires = Math.min(...data.items.map((item) => item.expiresAt))
    const timer = window.setTimeout(() => setRevision((value) => value + 1), Math.min(2147483647, Math.max(1000, expires - Date.now())))
    return () => window.clearTimeout(timer)
  }, [data])

  const items = data?.items ?? []
  const index = items.findIndex((item) => item.id === selected)
  const image = items[index]
  const close = () => setSelected(null)
  const layer = useDialogLayer(close, 'app-dialogs', Boolean(image))
  const select = (idx: number) => setSelected(items[idx].id)
  useImageNavigationKeys(Boolean(image) && items.length > 1, (step) => select((index + items.length + step) % items.length), { layer, mode: 'plain-horizontal' })

  const remove = () => setConfirmDialog({
    title: t('admin.image.delete'),
    message: t('admin.image.confirm'),
    tone: 'danger',
    action: async () => {
      try {
        await adminRequest('admin/images/' + image.id + '/delete', { body: {}, csrfToken: session.csrfToken ?? undefined })
        showToast(t('admin.image.deleted'), 'success')
        close()
        setData(null)
        setRevision((value) => value + 1)
      } catch (err) { showToast(adminErrorMessage(err), 'error') }
    },
  })

  if (loading && !data) return <p role="status" className="py-12 text-center text-sm text-fg-muted">{t('admin.loading')}</p>
  return <>
    {!items.length && <p className="p-8 text-center text-sm text-fg-muted">{t('admin.empty')}</p>}
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
      {items.map((item) => <button key={item.id} type="button" onClick={() => setSelected(item.id)}
        aria-label={t('admin.image.view') + ' · ' + item.email + ' · ' + item.model}
        className="overflow-hidden rounded-2xl border border-line text-left transition hover:bg-fill">
        <img loading="lazy" src={'/api/images/' + item.id + '?thumbnail=1'} alt="" className="aspect-square w-full bg-sunken object-cover" />
        <div className="space-y-1 p-3">
          <p className="truncate text-sm font-medium text-fg">{item.email}</p>
          <p className="truncate text-xs text-fg-secondary">{item.channel} · {item.model}</p>
          <p className="text-xs text-fg-muted">{new Date(item.createdAt).toLocaleString(language)}</p>
        </div>
      </button>)}
    </div>
    {data && data.total > 0 && <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-fg-muted">
      <span>{t('admin.pagination', { page: data.page, pages: Math.ceil(data.total / data.pageSize), total: data.total })}</span>
      <div className="flex gap-2">
        <Button disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}>{t('admin.previous')}</Button>
        <Button disabled={page * data.pageSize >= data.total || loading} onClick={() => setPage(page + 1)}>{t('admin.next')}</Button>
      </div>
    </div>}
    {image && createPortal(<ImageDetailModal key={image.id} onClose={close} media={
      <TaskImageStage className="md:w-1/2 w-full h-64 md:h-auto flex-shrink-0 min-h-[16rem]"
        src={'/api/images/' + image.id} imageId={image.id} ratio={formatImageRatio(image.width, image.height)}
        size={image.width + '×' + image.height} count={items.length} imageIndex={index} setImageIndex={select}
        onOpen={() => window.open('/api/images/' + image.id, '_blank', 'noopener,noreferrer')} />
    }>
      <div data-selectable-text className="flex-1 space-y-4 pb-5">
        <h3 className="pr-7 text-xs font-medium uppercase tracking-wider text-fg-faint">{t('detailModal.input')}</h3>
        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-fg-body">{image.prompt || t('common.noPrompt')}</p>
        <dl className="space-y-3 text-sm">
          {[
            [t('admin.email'), image.email],
            [t('taskParamSummary.source'), image.channel],
            [t('common.modelId'), image.model],
            [t('common.format'), image.format.toUpperCase() + ' · ' + formatBytes(image.bytes)],
            [t('admin.createdAt'), new Date(image.createdAt).toLocaleString(language)],
            [t('admin.image.expires'), new Date(image.expiresAt).toLocaleString(language)],
          ].map(([name, value]) => <div key={name} className="flex justify-between gap-4">
            <dt className="shrink-0 text-fg-muted">{name}</dt>
            <dd className="break-all text-right font-medium text-fg-body">{value}</dd>
          </div>)}
        </dl>
      </div>
      <div className="border-t border-line pt-4">
        <Button variant="danger-soft" className="w-full" onClick={remove}><TrashIcon className="h-4 w-4" />{t('admin.image.delete')}</Button>
      </div>
    </ImageDetailModal>, layer)}
  </>
}
