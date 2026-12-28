import { useId, useLayoutEffect } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useDialogLayer } from '../hooks/useDialogLayer'
import { t } from '../lib/i18n'
import { CloseIcon } from './icons'

export default function AppModal({ title, description, children, onClose, busy = false, className = 'max-w-md' }: { title: string; description?: string; children: ReactNode; onClose: () => void; busy?: boolean; className?: string }) {
  const id = useId()
  const layer = useDialogLayer(() => { if (!busy) onClose() })
  useLayoutEffect(() => {
    layer.querySelector<HTMLElement>('input, textarea, select')?.focus({ preventScroll: true })
  }, [layer])
  return createPortal(
    <div data-no-drag-select className="modal-shell z-[70]">
      <div className="modal-backdrop" onClick={() => { if (!busy) onClose() }} />
      <section role="dialog" aria-modal="true" aria-labelledby={id} aria-describedby={description ? `${id}-description` : undefined} className={`modal-panel animate-modal-in relative z-10 flex max-h-[calc(100dvh-2rem)] w-full flex-col overflow-hidden ${className}`}>
        <header className="shrink-0 border-b border-line p-5">
          <div className="flex items-center justify-between gap-4">
            <h2 id={id} className="text-base font-bold text-fg">{title}</h2>
            <button type="button" disabled={busy} onClick={onClose} aria-label={t('common.close')} className="modal-close shrink-0 disabled:opacity-50"><CloseIcon className="h-5 w-5" /></button>
          </div>
          {description && <p id={`${id}-description`} className="mt-2 break-words text-sm leading-relaxed text-fg-muted">{description}</p>}
        </header>
        <div className="min-h-0 overflow-y-auto overscroll-contain p-5 custom-scrollbar [scrollbar-gutter:stable]" data-selectable-text>{children}</div>
      </section>
    </div>, layer,
  )
}
