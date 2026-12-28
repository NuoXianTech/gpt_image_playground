import { createPortal } from 'react-dom'
import { useSettingsDataTransfer } from '../lib/dataProgress'
import { useLanguage } from '../lib/i18n'
import { useAccount } from '../lib/account'
import { useStore } from '../store'
import { useAnnouncements } from '../hooks/useAnnouncements'
import { useDialogLayer } from '../hooks/useDialogLayer'
import { useReleaseUpdates } from '../hooks/useReleaseUpdates'
import AnnouncementCard from './AnnouncementCard'

export default function AnnouncementModal({ ready }: { ready: boolean }) {
  useLanguage()
  const { pending, dismiss } = useAnnouncements(ready)
  const announcement = pending[0]
  // 启动时可能同时出现导入确认、存储错误等弹窗，公告让位于其他弹窗，关闭后再显示；隐私模式中暂不显示，不记为已读
  const blocked = useStore((s) => Boolean(
    s.privacyMode || s.confirmDialog || s.supportPromptOpen || s.showSettings || s.detailTaskId || s.lightboxImageId || s.maskEditorImageId || s.sketchBoard
    || s.isManageCollectionsModalOpen || s.favoritePickerTaskIds,
  ))
  const dataTransferActive = useSettingsDataTransfer((s) => Boolean(s.mode))
  const updateModalOpen = useReleaseUpdates((s) => s.modalOpen)
  const authOpen = useAccount((s) => Boolean(s.authMode))
  const visible = Boolean(announcement) && !blocked && !authOpen && !updateModalOpen && !dataTransferActive
  // X、Esc、点遮罩表示不想看公告，把剩下的未读公告一并记为已读；“下一条”和主按钮只读掉当前一条
  const close = () => dismiss(pending.map((item) => item.id))
  const next = () => dismiss([announcement.id])

  const hasDialogRoot = typeof document !== 'undefined' && Boolean(document.getElementById('app-dialogs'))
  const layer = useDialogLayer(close, 'app-dialogs', visible && hasDialogRoot)

  if (!visible || !announcement) return null
  const content = <AnnouncementCard announcement={announcement} close={close} next={next} hasNext={pending.length > 1} />

  return hasDialogRoot ? createPortal(content, layer) : content
}
