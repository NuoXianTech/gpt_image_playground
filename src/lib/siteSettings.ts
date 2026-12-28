import { useEffect } from 'react'
import { create } from 'zustand'
import type { PublicSiteSettings } from '../types'
import { adminRequest } from './adminApi'

export const useSiteSettings = create<{ settings: PublicSiteSettings | null }>(() => ({ settings: null }))

let request: Promise<void> | undefined

export function usePublicSite() {
  const settings = useSiteSettings((s) => s.settings)
  useEffect(() => {
    request ??= adminRequest<PublicSiteSettings>('site')
      .then((settings) => {
        useSiteSettings.setState({ settings })
      })
      .catch((err: unknown) => console.warn('网站设置加载失败', err))
    void request
  }, [])
  return settings
}
