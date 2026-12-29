import { useId } from 'react'
import { Area, AreaChart, CartesianGrid, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import type { AdminOverview } from '../../types'
import { t, useLanguage } from '../../lib/i18n'
import TruncatedText from '../TruncatedText'

const SERIES = [
  { key: 'completed', color: 'rgb(var(--tone-blue))' },
  { key: 'failed', color: 'rgb(var(--tone-red))' },
] as const

function CallTooltip({ label, items }: { label: string; items: { name: string; fill: string; value: number }[] }) {
  const language = useLanguage()
  return <div className="space-y-1 rounded-xl border border-line bg-card px-3 py-2 text-xs tabular-nums text-fg shadow-float">
    <p className="font-medium">{label}</p>
    {items.map((item) => <div key={item.name} className="flex justify-between gap-6">
      <span style={{ color: item.fill }}>{item.name}</span>
      <span className="font-medium">{item.value.toLocaleString(language)}</span>
    </div>)}
  </div>
}

export default function GenerationTrend({ overview }: { overview: AdminOverview }) {
  const language = useLanguage()
  const fillId = useId()
  const data = overview.trend
  const hourly = overview.range === '24h'
  const peak = Math.max(0, ...data.map((point) => Math.max(point.completed, point.failed)))
  const step = 10 ** Math.max(1, Math.ceil(Math.log10(Math.max(peak, 1))) - 1)
  const ticks = Array.from({ length: Math.ceil(peak / step) + 1 }, (_, i) => i * step)
  const results = SERIES.map(({ key, color }) => ({
    key, name: t(`admin.trend.${key}`), fill: color, value: data.reduce((sum, day) => sum + day[key], 0),
  }))
  const total = results[0].value + results[1].value
  const rankings = [
    { key: 'checkins', unit: 'days', users: overview.checkins },
    { key: 'generations', unit: 'requests', users: overview.generations },
    { key: 'balances', unit: 'credits', users: overview.balances },
  ] as const
  const dates = new Intl.DateTimeFormat(language, {
    timeZone: 'Asia/Shanghai',
    ...(hourly ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : { month: 'numeric', day: 'numeric' }),
  })
  const fullDate = new Intl.DateTimeFormat(language, { timeZone: 'Asia/Shanghai', dateStyle: 'medium' })
  const title = t('admin.trend.title')
  const cardClass = 'min-w-0 rounded-2xl border border-line p-4 sm:p-5'
  const chartClass = '[&_svg:focus:not(:focus-visible)]:outline-none [&_svg:focus-visible]:outline-tone-blue'
  const empty = <p className="flex h-full items-center justify-center text-center text-sm text-fg-muted">{t('admin.trend.empty')}</p>

  return <>
    <div className="grid gap-4 lg:grid-cols-3">
      <section aria-label={title} className={`${cardClass} space-y-4 lg:col-span-2`}>
        <h3 className="text-base font-semibold text-fg">{title}</h3>
        <div className="h-56 min-w-0 text-xs tabular-nums text-fg-muted sm:h-64">
          {total ? <ResponsiveContainer width="100%" height="100%">
            <AreaChart className={chartClass} data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }} aria-label={title}>
              <defs>
                <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={SERIES[0].color} stopOpacity={0.18} />
                  <stop offset="100%" stopColor={SERIES[0].color} stopOpacity={0.01} />
                </linearGradient>
              </defs>
              <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="4 4" />
              <XAxis dataKey="start" tickFormatter={(start) => dates.format(start)} interval="preserveStartEnd" minTickGap={16}
                tick={{ fill: 'currentColor' }} tickLine={false} axisLine={false} tickMargin={10} />
              <YAxis width="auto" ticks={ticks} domain={[0, ticks[ticks.length - 1]]} interval={0}
                tick={{ fill: 'currentColor' }} tickLine={false} axisLine={false} tickMargin={10} />
              <Tooltip isAnimationActive={false} cursor={{ stroke: 'rgb(var(--fg-faint))', strokeDasharray: '4 4' }}
                content={({ active, payload }) => {
                  const point = payload[0]?.payload as AdminOverview['trend'][number] | undefined
                  if (!active || !point) return null
                  const date = fullDate.format(point.start)
                  const label = hourly ? `${date} ${dates.format(point.start)}–${dates.format(point.start + 3600000)}` : date
                  return <CallTooltip label={label} items={results.map((item) => ({ ...item, value: point[item.key] }))} />
                }} />
              {SERIES.map(({ key, color }) => <Area key={key} dataKey={key} name={t(`admin.trend.${key}`)} type="linear"
                stroke={color} strokeWidth={2}
                fill={key === 'completed' ? `url(#${fillId})` : 'none'} fillOpacity={1}
                dot={overview.range === '7d' ? { r: 3, fill: color, stroke: 'var(--card)', strokeWidth: 1.5 } : false} activeDot={{ r: 4, stroke: 'var(--card)' }} isAnimationActive={false} />)}
            </AreaChart>
          </ResponsiveContainer> : empty}
        </div>
        <div className="flex flex-wrap justify-center gap-x-6 gap-y-2" aria-live="polite">
          {results.map((item) => <div key={item.key} className="flex items-center gap-2 text-sm text-fg-secondary">
            <span aria-hidden="true" className="w-5 border-t-2" style={{ borderColor: item.fill }} />
            {item.name}
            <span className="font-semibold tabular-nums text-fg">{item.value.toLocaleString(language)}</span>
          </div>)}
        </div>
      </section>
      <section aria-label={t('admin.trend.results')} className={`${cardClass} flex flex-col gap-4`}>
        <h3 className="text-base font-semibold text-fg">{t('admin.trend.results')}</h3>
        <div className="relative h-56 sm:h-64">
          {total ? <>
            <ResponsiveContainer width="100%" height="100%">
              <PieChart className={chartClass} aria-label={t('admin.trend.results')}>
                <Pie data={results} dataKey="value" nameKey="name" startAngle={90} endAngle={-270}
                  innerRadius="68%" outerRadius="92%" stroke="var(--card)" strokeWidth={2} isAnimationActive={false} />
                <Tooltip trigger={window.matchMedia('(pointer: coarse)').matches ? 'click' : 'hover'}
                  isAnimationActive={false} wrapperStyle={{ zIndex: 1 }} content={({ active, payload }) => {
                  const item = results.find((entry) => entry.name === payload[0]?.name)
                  return active && item ? <CallTooltip label={t('admin.trend.results')} items={[item]} /> : null
                }} />
              </PieChart>
            </ResponsiveContainer>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1">
              <span className="text-2xl font-semibold tabular-nums text-fg">{total.toLocaleString(language)}</span>
              <span className="text-sm text-fg-muted">{t('admin.trend.total')}</span>
            </div>
          </> : empty}
        </div>
        <div className="flex flex-wrap justify-center gap-x-5 gap-y-2 text-sm text-fg-secondary">
          {results.map((item) => <span key={item.key} className="flex items-center gap-1.5">
            <span aria-hidden="true" className="h-2 w-2 rounded-full" style={{ backgroundColor: item.fill }} />
            {item.name}
            <span className="font-semibold tabular-nums text-fg">{item.value.toLocaleString(language)}</span>
          </span>)}
        </div>
      </section>
    </div>
    <div className="grid gap-4 md:grid-cols-3">
      {rankings.map(({ key, unit, users }) => <section key={key} aria-label={t(`admin.trend.${key}`)} className={cardClass}>
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-base font-semibold text-fg">{t(`admin.trend.${key}`)}</h3>
          <span className="text-xs text-fg-muted">{t(`admin.trend.${unit}`)}</span>
        </div>
        {users.length ? <ol className="mt-3 divide-y divide-line text-sm">
          {users.map((user, index) => <li key={user.email} className="flex items-center gap-3 py-3 last:pb-0">
            <span aria-hidden="true" className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-xs font-medium tabular-nums ${index === 0 ? 'bg-tint-blue text-tone-blue' : 'bg-fill text-fg-muted'}`}>{index + 1}</span>
            <div className="min-w-0 flex-1">
              <TruncatedText as="p" text={user.name} className="truncate font-medium text-fg" />
              <TruncatedText as="p" text={user.email} className="truncate text-xs text-fg-muted" />
            </div>
            <span className="font-semibold tabular-nums text-fg">{user.value.toLocaleString(language)}</span>
          </li>)}
        </ol> : <p className="py-10 text-center text-sm text-fg-muted">{t('admin.empty')}</p>}
      </section>)}
    </div>
  </>
}
