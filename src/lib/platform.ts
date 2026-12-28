export const isMac = typeof navigator !== 'undefined' && /Mac|iPod|iPhone|iPad/.test(navigator.platform)
export const isIOS = typeof navigator !== 'undefined' && (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1))

export function apiFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
  return globalThis.fetch(input, init)
}

export async function openExternal(url: string) {
  window.open(url, '_blank', 'noopener,noreferrer')
}
