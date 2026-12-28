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
  action: 'admin.create' | 'auth.login' | 'auth.login_failed' | 'auth.logout' | 'auth.register' | 'auth.email_verified' | 'auth.password_reset' | 'mail.code_sent' | 'mail.test' | 'mail.failed' | 'user.update' | 'user.password_reset' | 'site.update' | 'announcement.create' | 'announcement.update' | 'announcement.delete' | 'model.create' | 'model.update' | 'model.delete' | 'channel.create' | 'channel.update' | 'channel.delete' | 'credit.checkin' | 'credit.adjustment' | 'credit.settings'
  ip: string
  createdAt: number
  target: string | null
}

export type PublicSiteSettings = {
  name: string
  allowRegistration: boolean
  emailEnabled: boolean
  requireEmailVerification: boolean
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
  dailyCredits: number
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

export type CreditSettings = {
  dailyCredits: number
  timeZone: string
}

export type CreditAccount = CreditSettings & {
  balance: number
  today: string
  checkedIn: boolean
  nextCheckinAt: number
}

export type CreditUser = AccountUser & { balance: number }

export type CreditEntry = {
  id: number
  userId: string
  amount: number
  balanceAfter: number
  kind: 'checkin' | 'adjustment'
  reason: string
  createdAt: number
  userEmail?: string
  actorEmail?: string | null
}

export type ManagedModel = {
  id: string
  channelId: string
  name: string
  modelId: string
  creditsPerImage: number
  enabled: boolean
}

export type ManagedChannel = {
  id: string
  name: string
  provider: 'openai' | 'google' | 'xai' | 'bytedance' | 'new-api' | 'sb2api-async'
  baseUrl: string
  settings: ChannelSettings
  enabled: boolean
  hasApiKey: boolean
}

export type ChannelSettings = {
  timeout: number
  apiMode: 'images' | 'responses'
  codexCli: boolean
  streamImages?: boolean
  streamPartialImages?: number
  responseFormatB64Json?: boolean
  imageGenerationModel?: string
  reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  svgModel?: string
  svgReasoningEffort?: ChannelSettings['reasoningEffort']
  transparentBackgroundMethod: 'api' | 'local'
}

export type GenerationConfig = {
  models: ManagedModel[]
  channels: ManagedChannel[]
  modelDefaults: Record<string, ManagedModelDefault>
}

export type ManagedModelDefault = {
  name: string
  creditsPerImage: number
  channelCredits: Record<string, number>
}

export type ManagedModelGroup = ManagedModelDefault & {
  modelId: string
  models: ManagedModel[]
}
