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

export type AdminUser = AccountUser & { generationConcurrency: number | null }

type RankedUser = { name: string; email: string; value: number }

export type AdminOverview = {
  registeredUsers: number
  totalImages: number
  successRate: number | null
  averageDurationMs: number | null
  range: '24h' | '7d' | '30d'
  trend: { start: number; completed: number; failed: number }[]
  checkins: RankedUser[]
  generations: RankedUser[]
  balances: RankedUser[]
}

export type AuditEntry = {
  id: number
  actorEmail: string | null
  action: 'admin.create' | 'auth.login' | 'auth.login_failed' | 'auth.logout' | 'auth.register' | 'auth.email_verified' | 'auth.password_reset' | 'mail.code_sent' | 'mail.test' | 'mail.failed' | 'user.update' | 'user.password_reset' | 'site.update' | 'announcement.create' | 'announcement.update' | 'announcement.delete' | 'model.create' | 'model.update' | 'model.delete' | 'channel.create' | 'channel.update' | 'channel.delete' | 'credit.checkin' | 'credit.adjustment' | 'credit.settings' | 'credit.refund' | 'generation.submit' | 'generation.completed' | 'generation.failed' | 'generation.unconfirmed' | 'generation.resolve.charge' | 'generation.resolve.refund' | 'image.delete'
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
  generationConcurrency: number
  userGenerationConcurrency: number
  imageRetentionHours: number
  preferredChannelId: string
  availableConfigurations: Array<{ id: string; name: string }>
  smtp: {
    host: string
    port: number
    secure: boolean
    username: string
    from: string
    hasPassword: boolean
  }
}

export type AdminImage = {
  id: string
  email: string
  channel: string
  model: string
  prompt: string
  width: number
  height: number
  format: 'jpeg' | 'png' | 'webp' | 'gif' | 'svg'
  bytes: number
  createdAt: number
  expiresAt: number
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

export type CreditUser = AdminUser & { balance: number }

export type CreditEntry = {
  id: number
  userId: string
  amount: number
  balanceAfter: number
  kind: 'checkin' | 'adjustment' | 'generation' | 'refund'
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

export type ChannelErrorRule = { status: number; message: string; refund: boolean }

export type ManagedChannel = {
  errorRules?: ChannelErrorRule[]
  id: string
  name: string
  provider: 'openai' | 'google' | 'xai' | 'bytedance' | 'new-api' | 'sb2api-async'
  baseUrl: string
  settings: ChannelSettings
  enabled: boolean
  hasApiKey: boolean
}

export type ChannelSettings = {
  hideProvider?: boolean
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
}

export type GenerationChannel = Pick<ManagedChannel, 'id' | 'name' | 'provider' | 'settings'> & { models: ManagedModel[] }

export type GenerationRequestInput = {
  requestId: string
  path: string
  method: 'GET' | 'POST'
  body?: Record<string, unknown>
  files?: Array<{ field: string; name: string; type: string; data: string }>
}
