export type AccountUser = {
  id: string
  email: string
  name: string
  role: 'admin' | 'user'
  status: 'active' | 'disabled'
  createdAt: number
}

export type AccountSession = {
  user: AccountUser | null
  csrfToken: string | null
  bootstrapRequired: boolean
}

export type AdminOverview = {
  users: number
  activeUsers: number
  admins: number
  logs: number
}

export type AuditEntry = {
  id: number
  actorEmail: string | null
  action: 'admin.create' | 'auth.login' | 'auth.login_failed' | 'auth.logout' | 'auth.register' | 'user.update' | 'user.password_reset' | 'site.update' | 'announcement.create' | 'announcement.update' | 'announcement.delete'
  ip: string
  createdAt: number
  target: string | null
}

export type PublicSiteSettings = {
  name: string
  allowRegistration: boolean
}

export type ManagedAnnouncement = {
  id: string
  title: string
  content: string
  note?: string
  enabled: boolean
  action?: { label: string; url: string }
  media?: { type: 'html' | 'image'; src: string; aspectRatio: string }
  locales?: Record<string, { title?: string; content?: string; note?: string; actionLabel?: string; mediaSrc?: string }>
  when?: unknown
}

export type SiteSettings = PublicSiteSettings & {
  smtp: {
    host: string
    port: number
    secure: boolean
    username: string
    from: string
    hasPassword: boolean
  }
}

export type AdminPage<T> = {
  items: T[]
  total: number
  page: number
  pageSize: number
}
