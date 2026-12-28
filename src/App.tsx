import { lazy, Suspense, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { initStore, setPresetImportedSettings, syncCloudData, useStore } from './store'
import { isPresetConfigOnlyEnabled } from './lib/presetConfig'
import { hasSyncContentSelected, validateSyncConnectionConfig } from './lib/syncConfig'
import { clearUrlSettingParams, hasUrlSettingParams } from './lib/urlSettings'
import { createDefaultDeploymentProfile, hasDefaultPresetConfig } from './providers/profileConfig'
import { getCustomProviderConfigUrl, hasEmbeddedDefaultConfig, loadCustomProviderSettingsFromUrl, loadEmbeddedDefaultConfig } from './lib/customProviderConfigUrl'
import { createErrorDialog } from './lib/errorDialog'
import { t, useLanguage } from './lib/i18n'
import { useAppNavigation, useAppPage } from './lib/appNavigation'
import { usePublicSite } from './lib/siteSettings'
import { setPresetConfig } from './lib/presetConfig'
import { useAppFonts } from './hooks/useAppFonts'
import { useColorMode } from './hooks/useColorMode'
import { useLanguageSetting } from './hooks/useLanguageSetting'
import { promptImportLink } from './hooks/useImportLinks'
import { useAutoUpdateCheck } from './hooks/useReleaseUpdates'
import { usePrivacyModeShortcut } from './hooks/usePrivacyMode'
import Header from './components/Header'
import AuthModal from './components/AuthModal'
import SearchBar from './components/SearchBar'
import TaskGrid from './components/TaskGrid'
import AgentWorkspace from './components/AgentWorkspace'
import InputBar from './components/InputBar'
import DetailModal from './components/DetailModal'
import Lightbox from './components/Lightbox'
import SettingsModal from './components/SettingsModal'
import UpdateModal from './components/UpdateModal'
import ConfirmDialog from './components/ConfirmDialog'
import DataProgressDialog from './components/DataProgressDialog'
import Toast from './components/Toast'
import DbBlockedNotice from './components/DbBlockedNotice'
import MaskEditorModal from './components/MaskEditorModal'
import SketchBoardModal from './components/SketchBoardModal'
import ImageContextMenu from './components/ImageContextMenu'
import SupportPromptModal from './components/SupportPromptModal'
import AnnouncementModal from './components/AnnouncementModal'
import { preloadMarkdownRenderer } from './components/MarkdownRenderer'
import { FavoriteCollectionPickerModal, FavoriteCollectionsView, ManageCollectionsModal } from './components/FavoriteCollections'
import { useGlobalClickSuppression } from './lib/clickSuppression'

let defaultConfigImportStarted = false
const AdminApp = lazy(() => import('./components/admin/AdminApp'))

export default function App() {
  const page = useAppNavigation()
  const pendingAdmin = useAppPage((s) => s.pendingAdmin)
  const admin = page === 'admin'
  const site = usePublicSite()
  const language = useLanguage()
  const appMode = useStore((s) => s.appMode)
  const filterFavorite = useStore((s) => s.filterFavorite)
  const activeFavoriteCollectionId = useStore((s) => s.activeFavoriteCollectionId)
  const autoCheckUpdate = useStore((s) => s.settings.autoCheckUpdate)
  const privacyModeEpoch = useStore((s) => s.privacyModeEpoch)
  const settingsModalEpoch = useStore((s) => s.settingsModalEpoch)
  const [startupImportDone, setStartupImportDone] = useState(false)
  useAppFonts()
  useColorMode()
  useLanguageSetting()
  useGlobalClickSuppression()
  useAutoUpdateCheck(autoCheckUpdate)
  usePrivacyModeShortcut()

  useEffect(() => {
    document.title = admin ? `${t('admin.title')} · ${site?.name ?? t('common.appName')}` : site?.name ?? t('common.appName')
  }, [admin, site?.name, language])

  useEffect(() => {
    if (!('requestIdleCallback' in window)) {
      const timer = setTimeout(preloadMarkdownRenderer, 1_000)
      return () => clearTimeout(timer)
    }
    const id = window.requestIdleCallback(preloadMarkdownRenderer, { timeout: 3_000 })
    return () => window.cancelIdleCallback(id)
  }, [])

  useEffect(() => {
    if (defaultConfigImportStarted) return
    defaultConfigImportStarted = true

    // 链接中的设置参数先取出留待确认，再立即从地址栏清除，避免刷新后再次提示或密钥留在地址栏
    const searchParams = new URLSearchParams(window.location.search)
    const openAccount = searchParams.get('account') === '1'
    if (openAccount) searchParams.delete('account')
    const importParams = hasUrlSettingParams(searchParams) ? new URLSearchParams(searchParams) : null
    if (importParams || openAccount) {
      if (importParams) clearUrlSettingParams(searchParams)
      const nextSearch = searchParams.toString()
      window.history.replaceState(null, '', `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`)
    }

    const customProviderConfigUrl = getCustomProviderConfigUrl()
    const embeddedDefaultConfig = hasEmbeddedDefaultConfig()
    void initStore(async () => {
      const state = useStore.getState()
      const importedSettings = embeddedDefaultConfig
        ? loadEmbeddedDefaultConfig()
        : customProviderConfigUrl
          ? await loadCustomProviderSettingsFromUrl(customProviderConfigUrl)
          : hasDefaultPresetConfig()
            ? { customProviders: [], profiles: [{ ...createDefaultDeploymentProfile(), isDefault: true }] }
            : null
      setPresetConfig(importedSettings)

      if (importedSettings) {
        await setPresetImportedSettings(importedSettings)
      } else if (state.previousPresetConfig) {
        await setPresetImportedSettings({ customProviders: [], profiles: [] })
      }

      const syncedState = useStore.getState()
      if (!importedSettings) {
        useStore.setState({ dismissedPresetProfileIds: [], dismissedPresetProviderIds: [] })
        if (syncedState.settings.profiles.some((profile) => profile.isDefault)) {
          syncedState.setSettings({
            profiles: syncedState.settings.profiles.map((profile) => profile.isDefault ? { ...profile, isDefault: undefined } : profile),
          })
        }
      }
    })
      .then(() => {
        if (openAccount) useStore.getState().setShowSettings(true, 'account')
        if (importParams) {
          promptImportLink(importParams, true)
          return
        }
        const state = useStore.getState()
        if (
          state.syncConfig.enabled
          && state.syncConfig.autoSyncOnStartup
          && !state.confirmDialog
          && !validateSyncConnectionConfig(state.syncConfig)
          && hasSyncContentSelected(state.syncConfig, isPresetConfigOnlyEnabled())
        ) {
          void syncCloudData({ reason: 'startup' })
        }
      })
      .catch((error) => {
        console.warn('启动时加载配置失败', error)
        setPresetConfig(useStore.getState().previousPresetConfig)
        useStore.getState().setConfirmDialog(createErrorDialog(t('app.couldNotLoadPresetConfiguration'), error, t('app.theAppCouldNotLoadThePreset')))
      })
      .finally(() => {
        setStartupImportDone(true)
      })
  }, [])

  useEffect(() => {
    const preventPageImageDrag = (e: DragEvent) => {
      if ((e.target as HTMLElement | null)?.closest('img')) {
        e.preventDefault()
      }
    }

    document.addEventListener('dragstart', preventPageImageDrag)
    return () => document.removeEventListener('dragstart', preventPageImageDrag)
  }, [])

  // 进入隐私模式时重新挂载带有内部弹窗或菜单的组件，直接丢弃其中未保存的内容
  return (
    <>
      <div data-page-scroll>
        <Header />
        {admin ? <Suspense fallback={<p role="status" className="py-16 text-center text-sm text-fg-muted">{t('admin.loading')}</p>}><AdminApp /></Suspense> : appMode === 'agent' ? (
          <AgentWorkspace />
        ) : (
          <main data-home-main data-drag-select-surface className="pb-48">
            <div className="safe-area-x max-w-7xl mx-auto">
              <SearchBar />
              {filterFavorite && !activeFavoriteCollectionId ? <FavoriteCollectionsView /> : <TaskGrid />}
            </div>
          </main>
        )}
      </div>
      {!admin && <>
        <InputBar key={`input-${privacyModeEpoch}`} />
        <DetailModal key={`detail-${privacyModeEpoch}`} />
        <Lightbox key={`lightbox-${privacyModeEpoch}`} />
        <SupportPromptModal />
        {/* 启动数据加载后按图片数量等条件筛选公告 */}
        <AnnouncementModal ready={startupImportDone && !pendingAdmin} />
        <FavoriteCollectionPickerModal />
        <ManageCollectionsModal />
        <MaskEditorModal key={`mask-${privacyModeEpoch}`} />
        <SketchBoardModal key={`sketch-${privacyModeEpoch}`} />
        <ImageContextMenu key={`menu-${privacyModeEpoch}`} />
      </>}
      <SettingsModal key={`settings-${settingsModalEpoch}`} />
      <AuthModal />
      <UpdateModal />
      <DataProgressDialog />
      <ConfirmDialog />
      {createPortal(<>
        <Toast />
        <DbBlockedNotice />
      </>, document.body)}
    </>
  )
}
