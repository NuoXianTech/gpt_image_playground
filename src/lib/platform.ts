export const isMac = typeof navigator !== 'undefined' && /Mac|iPod|iPhone|iPad/.test(navigator.platform)
export const isIOS = typeof navigator !== 'undefined' && (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1))

export function apiFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
  if (typeof window !== 'undefined') {
    const url = new URL(input, window.location.origin)
    if (url.origin === window.location.origin && /^\/api\/generation\/channels\/[^/]+\//.test(url.pathname)) {
      return import('./managedGeneration').then((module) => module.fetchManagedGeneration(url, init))
    }
  }
  return globalThis.fetch(input, init)
}

export async function openExternal(url: string) {
  window.open(url, '_blank', 'noopener,noreferrer')
}
