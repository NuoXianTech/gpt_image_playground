export type ManagedRequestContext = {
  id: string
  userId?: string
  requestIndex?: number
  recoverOnly?: boolean
  beforeSend?: (requestIndex: number) => Promise<void>
}

export class ManagedGenerationPendingError extends Error {}
export class ManagedGenerationResultError extends Error {}

const contexts = new WeakMap<AbortSignal, ManagedRequestContext>()

export function getManagedRequestContext(signal?: AbortSignal | null) {
  return signal ? contexts.get(signal) : undefined
}

export function bindManagedRequestContext(signal: AbortSignal, context?: ManagedRequestContext) {
  if (context) contexts.set(signal, context)
}
