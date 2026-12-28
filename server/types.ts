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
  action: 'admin.create' | 'auth.login' | 'auth.login_failed' | 'auth.logout'
  ip: string
  createdAt: number
}

export type AdminPage<T> = {
  items: T[]
  total: number
  page: number
  pageSize: number
}
