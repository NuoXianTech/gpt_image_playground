import type { ReactNode } from 'react'

export default function TabNavigation<T extends string>({ items, value, label, onChange, compact }: {
  items: Array<{ id: T; label: string; icon?: ReactNode }>
  compact?: boolean
  value: T
  label: string
  onChange: (value: T) => void
}) {
  return <nav aria-label={label} role="tablist" className="flex gap-1 overflow-x-auto rounded-2xl bg-fill p-1 custom-scrollbar">
    {items.map((item) => <button key={item.id} type="button" role="tab" aria-selected={value === item.id} aria-current={value === item.id ? 'page' : undefined} onClick={() => onChange(item.id)} className={`inline-flex shrink-0 items-center gap-2 rounded-xl ${compact ? 'px-2 py-2 text-xs sm:px-4 sm:text-sm' : 'px-4 py-2.5 text-sm'} transition-colors ${value === item.id ? 'raised font-medium text-tone-blue' : 'text-fg-secondary hover:bg-fill-hover'}`}>
      {item.icon}
      <span className="grid min-w-0 text-left">
        <span className="col-start-1 row-start-1 whitespace-nowrap">{item.label}</span>
        <span aria-hidden="true" data-sizer={item.label} className="invisible col-start-1 row-start-1 h-0 overflow-hidden font-medium after:content-[attr(data-sizer)]" />
      </span>
    </button>)}
  </nav>
}
