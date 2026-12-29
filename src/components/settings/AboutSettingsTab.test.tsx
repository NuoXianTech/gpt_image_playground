// @vitest-environment jsdom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkForUpdates, useReleaseUpdates } from '../../hooks/useReleaseUpdates'
import { setLanguage } from '../../lib/i18n'
import AboutSettingsTab from './AboutSettingsTab'

describe('AboutSettingsTab update check error localization', () => {
  afterEach(() => {
    setLanguage('zh-CN')
    useReleaseUpdates.setState({ releases: [], pages: 0, hasMore: false, checkError: '' })
    localStorage.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('dynamically updates app-generated update check errors on language switch while keeping external errors raw', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)

    try {
      setLanguage('en')
      localStorage.setItem('release-cache-v1', JSON.stringify({ fetchedAt: Date.now(), pages: 1, hasMore: false, releases: [{ tag: 'v9.0.0', version: '9.0.0', body: '', publishedAt: '', url: 'https://github.com/CookSleep/gpt_image_playground/releases/tag/v9.0.0' }] }))
      fetchMock.mockResolvedValueOnce(new Response('{}', { status: 429 }))
      await expect(checkForUpdates()).rejects.toThrow('GitHub 请求过于频繁，请稍后再试')
      expect(fetchMock).toHaveBeenCalledWith('https://api.github.com/repos/NuoXianTech/gpt_image_playground/releases?per_page=10&page=1', expect.anything())
      expect(useReleaseUpdates.getState().releases).toEqual([])

      act(() => root.render(<AboutSettingsTab onOpenFontLicenses={vi.fn()} />))
      expect(container.textContent).toContain('Too many requests to GitHub. Try again later.')
      expect(container.textContent).toContain('@CookSleep · @nuoxi4n')
      expect(container.textContent).not.toContain('Sponsor the author')
      expect(Array.from(container.querySelectorAll('a')).map((link) => link.href)).toEqual([
        'https://github.com/NuoXianTech/gpt_image_playground',
        'https://github.com/CookSleep',
        'https://github.com/nuoxi4n',
        'https://github.com/NuoXianTech/gpt_image_playground',
        'https://github.com/NuoXianTech/gpt_image_playground/issues',
        'https://github.com/NuoXianTech/gpt_image_playground/blob/main/LICENSE',
      ])

      act(() => setLanguage('zh-CN'))
      expect(container.textContent).toContain('GitHub 请求过于频繁，请稍后再试')

      // 无效发布数据格式同样随语言切换动态更新
      fetchMock.mockResolvedValueOnce(Response.json({ message: 'not array' }))
      await act(async () => {
        await expect(checkForUpdates(0)).rejects.toThrow('Release 数据格式不正确')
      })
      expect(container.textContent).toContain('Release 数据格式不正确')

      act(() => setLanguage('en'))
      expect(container.textContent).toContain('Invalid release data format')

      // 外部原始错误在切换语言后保持原样
      fetchMock.mockResolvedValueOnce(new Response('bad gateway', { status: 502 }))
      await act(async () => {
        await expect(checkForUpdates(0)).rejects.toThrow('HTTP 502')
      })
      expect(container.textContent).toContain('HTTP 502')

      act(() => setLanguage('zh-CN'))
      expect(container.textContent).toContain('HTTP 502')
    } finally {
      act(() => root.unmount())
      container.remove()
    }
  })
})
