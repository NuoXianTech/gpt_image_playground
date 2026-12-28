import { useEffect, useState } from 'react'
import type { Announcement, AnnouncementContext } from '../lib/announcements'
import { detectOs, filterAnnouncements, localizeAnnouncement, parseAnnouncements, parseDismissedAnnouncements } from '../lib/announcements'
import { getAppBase } from '../lib/appBase'
import { getLanguage, useLanguage } from '../lib/i18n'
import { readLocal, writeLocal } from '../lib/localRecord'
import { adminRequest } from '../lib/adminApi'
import { countSuccessfulOutputImages, isAgentTask, useStore } from '../store'

const DISMISSED_KEY = 'dismissed-announcements'

const APP_BASE = getAppBase()

function getContext(): AnnouncementContext {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string }; standalone?: boolean }
  const tasks = useStore.getState().tasks
  return {
    platform: 'web',
    os: detectOs(nav.userAgent, nav.userAgentData?.platform, nav.maxTouchPoints),
    language: getLanguage(),
    version: __APP_VERSION__,
    // 与赞助提示同一口径，直接用已加载到内存的任务列表计算
    imageCount: countSuccessfulOutputImages(tasks),
    taskCount: tasks.filter((task) => !isAgentTask(task)).length,
    standalone: (window.matchMedia('(display-mode: standalone)').matches || nav.standalone === true),
    now: new Date().toISOString(),
  }
}

/** 任务加载完成（ready）后读取一次公告，返回待显示的未读公告和标记已读的方法；读取失败时静默 */
export function useAnnouncements(ready: boolean) {
  const language = useLanguage()
  const [list, setList] = useState<Announcement[]>([])
  const [dismissed, setDismissed] = useState(() => parseDismissedAnnouncements(readLocal(DISMISSED_KEY)))

  useEffect(() => {
    if (!ready) return
    const controller = new AbortController()
    void (async () => {
      try {
        const data = await adminRequest<unknown>('announcements', { signal: controller.signal })
        // 条件只在启动时求值一次，之后生成图片等变化不会让公告突然出现或消失
        if (!controller.signal.aborted) setList(filterAnnouncements(parseAnnouncements(data, APP_BASE), getContext(), dismissed))
      } catch (err) {
        if (controller.signal.aborted) return
        console.warn('读取公告失败：', err)
      }
    })()
    return () => controller.abort()
  }, [ready])

  const pending = list
    .filter((item) => !dismissed.includes(item.id))
    .map((item) => localizeAnnouncement(item, language))
  const dismiss = (ids: string[]) => {
    const next = [...dismissed, ...ids]
    writeLocal(DISMISSED_KEY, JSON.stringify(next))
    setDismissed(next)
  }
  return { pending, dismiss }
}
