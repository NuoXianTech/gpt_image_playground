// @vitest-environment jsdom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('../hooks/useReleaseUpdates', async (importOriginal) => {
  const original = await importOriginal<typeof import('../hooks/useReleaseUpdates')>()
  return {
    ...original,
    checkForUpdates: vi.fn(),
    loadOlderReleases: vi.fn(),
  }
})

import { checkForUpdates, useReleaseUpdates } from '../hooks/useReleaseUpdates'
import { setLanguage } from '../lib/i18n'
import UpdateModal from './UpdateModal'

afterEach(() => {
  setLanguage('zh-CN')
  useReleaseUpdates.setState({
    releases: [],
    pages: 0,
    hasMore: false,
    ignoredVersion: '',
    modalOpen: false,
    checkError: '',
  })
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it('translates checkError and load errors when rendering UpdateModal in English', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.mocked(checkForUpdates).mockRejectedValue(new Error('GitHub 请求过于频繁，请稍后再试'))
  const layer = document.createElement('div')
  layer.id = 'app-dialogs'
  const container = document.createElement('div')
  document.body.append(layer, container)
  const root = createRoot(container)
  try {
    setLanguage('en')
    useReleaseUpdates.setState({ modalOpen: true, releases: [], checkError: '' })
    await act(async () => {
      root.render(<UpdateModal />)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(document.body.textContent).toContain('Too many requests to GitHub. Try again later.')
    expect(document.body.textContent).not.toContain('请求过于频繁')

    // 已有缓存列表时，切换语言后 checkError 同样实时翻译
    act(() => {
      useReleaseUpdates.setState({
        releases: [{ tag: `v${__APP_VERSION__}`, version: __APP_VERSION__, publishedAt: '2026-01-01T00:00:00Z', body: '', url: 'https://example.test' }],
        checkError: 'GitHub 请求过于频繁，请稍后再试',
      })
    })
    expect(document.body.textContent).toContain('Too many requests to GitHub. Try again later.')
    expect(document.body.textContent).not.toContain('请求过于频繁')
  } finally {
    act(() => root.unmount())
    container.remove()
    layer.remove()
  }
})
