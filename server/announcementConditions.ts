import { compareVersions } from './compareVersions.ts'

export type AnnouncementOs = 'windows' | 'macos' | 'linux' | 'android' | 'ios' | 'other'

/** 条件中可用的变量；新增变量时同时登记到 VARIABLE_KINDS */
export interface AnnouncementContext {
  platform: 'web'
  os: AnnouncementOs
  /** 当前界面语言，如 zh-CN、en */
  language: string
  version: string
  /** 画廊中成功生成的图片数（不含 Agent 对话） */
  imageCount: number
  /** 画廊任务数（含失败） */
  taskCount: number
  /** 是否以 PWA 安装后运行 */
  standalone: boolean
  /** 当前时间，ISO 字符串 */
  now: string
}

type VariableKind = 'string' | 'number' | 'boolean' | 'version' | 'date'

const VARIABLE_KINDS: Record<keyof AnnouncementContext, VariableKind> = {
  platform: 'string',
  os: 'string',
  language: 'string',
  version: 'version',
  imageCount: 'number',
  taskCount: 'number',
  standalone: 'boolean',
  now: 'date',
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

class InvalidCondition extends Error {}

const invalid = (msg: string): never => {
  throw new InvalidCondition(msg)
}

function equals(kind: VariableKind, actual: unknown, expected: unknown) {
  if (kind === 'version' || kind === 'date') return order(kind, actual, expected) === 0
  if (typeof expected !== typeof actual) invalid(`类型不符：${JSON.stringify(expected)}`)
  if (kind === 'number' && !Number.isFinite(expected)) invalid('数值需为有限数字')
  return actual === expected
}

function order(kind: VariableKind, actual: unknown, expected: unknown) {
  if (kind === 'version' && typeof expected === 'string' && /^v?\d+(\.\d+)*$/.test(expected)) return compareVersions(String(actual), expected)
  if (kind === 'number' && typeof expected === 'number' && Number.isFinite(expected)) return (actual as number) - expected
  // 只接受带时间的 ISO 字符串：仅有日期时浏览器按 UTC 解析，容易与本地日期差一天
  if (kind === 'date' && typeof expected === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(expected)) {
    const time = Date.parse(expected)
    if (!Number.isNaN(time)) return Date.parse(String(actual)) - time
  }
  return invalid(`无法比较：${JSON.stringify(expected)}`)
}

function matchValue(kind: VariableKind, actual: unknown, spec: unknown): boolean {
  if (Array.isArray(spec)) return spec.map((item) => equals(kind, actual, item)).some(Boolean)
  if (!isPlainObject(spec)) return equals(kind, actual, spec)
  const ops = Object.entries(spec)
  if (!ops.length) invalid('比较对象为空')
  return ops.map(([op, expected]) => {
    switch (op) {
      case 'eq': return equals(kind, actual, expected)
      case 'ne': return !equals(kind, actual, expected)
      case 'in': return Array.isArray(expected) ? expected.map((item) => equals(kind, actual, item)).some(Boolean) : invalid('in 需要数组')
      case 'gt': return order(kind, actual, expected) > 0
      case 'gte': return order(kind, actual, expected) >= 0
      case 'lt': return order(kind, actual, expected) < 0
      case 'lte': return order(kind, actual, expected) <= 0
      default: return invalid(`未知运算符：${op}`)
    }
  }).every(Boolean)
}

// 不短路：每一项都要求值，保证任何位置的非法写法都能被发现，不会被 any 或 not 掩盖
const evaluateList = (value: unknown, ctx: AnnouncementContext, depth: number) => (Array.isArray(value) ? value : [value]).map((item) => evaluate(item, ctx, depth + 1))

function evaluate(cond: unknown, ctx: AnnouncementContext, depth = 0): boolean {
  if (depth > 32) return invalid('条件嵌套过深')
  if (!isPlainObject(cond)) return invalid(`条件需为对象：${JSON.stringify(cond)}`)
  return Object.entries(cond).map(([key, value]) => {
    if (key === 'all') return evaluateList(value, ctx, depth).every(Boolean)
    if (key === 'any') return evaluateList(value, ctx, depth).some(Boolean)
    if (key === 'not') return !evaluateList(value, ctx, depth).every(Boolean)
    if (!Object.prototype.hasOwnProperty.call(VARIABLE_KINDS, key)) return invalid(`未知变量：${key}`)
    const name = key as keyof AnnouncementContext
    return matchValue(VARIABLE_KINDS[name], ctx[name], value)
  }).every(Boolean)
}

const warned = new Set<string>()

export function isAnnouncementConditionValid(when: unknown) {
  if (when === undefined) return true
  try {
    evaluate(when, { platform: 'web', os: 'other', language: 'zh-CN', version: '0.0.0', imageCount: 0, taskCount: 0, standalone: false, now: '1970-01-01T00:00:00.000Z' })
    return true
  } catch (err) {
    if (!(err instanceof InvalidCondition)) throw err
    return false
  }
}

/**
 * 声明式条件求值，不执行任何代码：
 * - 对象中每个键都要满足（且）；键为变量名，值为字面量（相等）、数组（属于其一）或运算对象 { eq, ne, gt, gte, lt, lte, in }
 * - all / any / not 的值为条件或条件数组，not 表示“不全部满足”
 * - version 按版本号比较，now 按日期比较；未知变量或写法非法时整条不满足，并提示一次
 */
export function matchesWhen(when: unknown, ctx: AnnouncementContext, id = '') {
  if (when === undefined) return true
  try {
    return evaluate(when, ctx)
  } catch (err) {
    if (!(err instanceof InvalidCondition)) throw err
    const msg = `公告 ${id} 的显示条件无效：${err.message}`
    if (!warned.has(msg)) {
      warned.add(msg)
      console.warn(msg)
    }
    return false
  }
}
