import { Trans } from 'react-i18next'
import type { AppSettings } from '../../types'
import { requestBrowserNotificationPermission, type BrowserNotificationPermissionResult } from '../../lib/browserNotification'
import { DEFAULT_PRIVACY_MODE_SHORTCUT } from '../../lib/keyboardShortcut'
import { useStore } from '../../store'
import Select from '../Select'
import { Switch } from '../Switch'
import { SETTING_ACTION_BUTTON_CLASS, SETTING_SELECT_SM_CLASS, SETTING_SELECT_WRAPPER_CLASS, SettingRow } from './settingFields'
import ShortcutRecorder from './ShortcutRecorder'
import { ZIP_DOWNLOAD_ROUTE_OPTIONS } from './ZipDownloadRouteModal'
import { i18n, t, useLanguage } from '../../lib/i18n'

interface GeneralSettingsTabProps {
  draft: AppSettings
  commitSettings: (nextDraft: AppSettings) => void
  onOpenZipDownloadRouteManager: () => void
}

export default function GeneralSettingsTab({
  draft,
  commitSettings,
  onOpenZipDownloadRouteManager,
}: GeneralSettingsTabProps) {
  useLanguage()
  const showToast = useStore((s) => s.showToast)

  const enabledZipDownloadRouteCount = ZIP_DOWNLOAD_ROUTE_OPTIONS
    .filter((option) => draft.zipDownloadRoutes.includes(option.route))
    .length

  const zipDownloadRouteSummary = enabledZipDownloadRouteCount
    ? t('generalSettingsTab.zipDownloadsEnabledInPlaces', { count: enabledZipDownloadRouteCount })
    : t('generalSettingsTab.zipDownloadsAreDisabledEverywhere')

  const showNotificationPermissionMessage = (result: Exclude<BrowserNotificationPermissionResult, { ok: true }>) => {
    if (result.reason === 'unsupported') {
      showToast(t('generalSettingsTab.thisBrowserDoesNotSupportSystemNotifications'), 'error')
    } else if (result.reason === 'insecure') {
      showToast(t('generalSettingsTab.systemNotificationsRequireHttpsOrLocalhost'), 'error')
    } else if (result.reason === 'denied') {
      showToast(t('generalSettingsTab.notificationsAreBlockedAllowThemInThis'), 'error')
    } else {
      showToast(t('generalSettingsTab.systemNotificationsWereNotEnabled'), 'info')
    }
  }

  const toggleTaskCompletionNotification = async () => {
    if (draft.taskCompletionNotification) {
      commitSettings({ ...draft, taskCompletionNotification: false })
      return
    }

    const result = await requestBrowserNotificationPermission()
    if (result.ok) {
      commitSettings({ ...draft, taskCompletionNotification: true })
      showToast(t('generalSettingsTab.taskNotificationsEnabled'), 'success')
    } else {
      showNotificationPermissionMessage(result)
    }
  }

  const submitKeyLabel = navigator.userAgent.includes('Mac') ? '⌘ + Enter' : 'Ctrl + Enter'

  return (
    <div className="space-y-8">
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-fg">{t('generalSettingsTab.input')}</h4>
        <SettingRow
          className="hidden sm:block"
          label={t('generalSettingsTab.submitTasksWith')}
          control={(
            <div className={SETTING_SELECT_WRAPPER_CLASS}>
              <Select
                fitOptions
                value={draft.enterSubmit ? 'enter' : 'ctrl-enter'}
                onChange={(val) => commitSettings({ ...draft, enterSubmit: val === 'enter' })}
                options={[
                  { label: submitKeyLabel, value: 'ctrl-enter' },
                  { label: 'Enter', value: 'enter' },
                ]}
                className={SETTING_SELECT_SM_CLASS}
              />
            </div>
          )}
          description={t('generalSettingsTab.withPressEnterForANewLine', { submitKeyLabel })}
        />
        <SettingRow
          className="sm:hidden"
          label={t('generalSettingsTab.submitTasksWith')}
          control={(
            <div className={SETTING_SELECT_WRAPPER_CLASS}>
              <Select
                fitOptions
                value={draft.enterSubmit ? 'enter' : 'button'}
                onChange={(val) => commitSettings({ ...draft, enterSubmit: val === 'enter' })}
                options={[
                  { label: t('generalSettingsTab.sendButton'), value: 'button' },
                  { label: t('generalSettingsTab.enterOrSendButton'), value: 'enter' },
                ]}
                className={SETTING_SELECT_SM_CLASS}
              />
            </div>
          )}
          description={t('generalSettingsTab.selectEnterOrSendButtonToSubmit')}
        />
        <SettingRow
          label={t('generalSettingsTab.showAllProfilesInModelList')}
          control={(
            <Switch
              checked={draft.showAllProfilesInModelList}
              onChange={(checked) => commitSettings({ ...draft, showAllProfilesInModelList: checked })}
              label={t('generalSettingsTab.showAllProfilesInModelList')}
            />
          )}
          description={t('generalSettingsTab.showAllProfilesInModelListDescription')}
        />
        <SettingRow
          label={t('generalSettingsTab.submitMultiplePromptsInABatch')}
          control={(
            <Switch
              checked={draft.showBatchPrompt}
              onChange={(checked) => commitSettings({ ...draft, showBatchPrompt: checked })}
              label={t('generalSettingsTab.submitMultiplePromptsInABatch')}
            />
          )}
          description={t('generalSettingsTab.showBatchInTheHomeScreenSettings')}
        />
        <SettingRow
          label={t('generalSettingsTab.clearInputAfterSubmitting')}
          control={(
            <Switch
              checked={draft.clearInputAfterSubmit}
              onChange={(checked) => commitSettings({ ...draft, clearInputAfterSubmit: checked })}
              label={t('generalSettingsTab.clearInputAfterSubmitting')}
            />
          )}
          description={t('generalSettingsTab.clearThePromptAndReferenceImagesOnce')}
        />
        <SettingRow
          label={t('generalSettingsTab.restoreInputOnRestart')}
          control={(
            <Switch
              checked={draft.persistInputOnRestart}
              onChange={(checked) => commitSettings({ ...draft, persistInputOnRestart: checked })}
              label={t('generalSettingsTab.restoreInputOnRestart')}
            />
          )}
          description={t('generalSettingsTab.whenOffPromptsAndReferenceImagesAre')}
        />
        <SettingRow
          label={t('generalSettingsTab.referenceImageEditor')}
          control={(
            <div className={SETTING_SELECT_WRAPPER_CLASS}>
              <Select
                fitOptions
                value={draft.referenceImageEditAction}
                onChange={(val) => commitSettings({ ...draft, referenceImageEditAction: val as AppSettings['referenceImageEditAction'] })}
                options={[
                  { label: t('generalSettingsTab.askEachTime'), value: 'ask' },
                  { label: t('common.sketchBoard'), value: 'sketch' },
                  { label: t('common.mask'), value: 'mask' },
                ]}
                className={SETTING_SELECT_SM_CLASS}
              />
            </div>
          )}
          description={t('generalSettingsTab.chooseWhatOpensWhenYouSelectEdit')}
        />
      </section>
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-fg">{t('generalSettingsTab.tasksAndDownloads')}</h4>
        <SettingRow
          label={t('generalSettingsTab.temporarilyReuseTheTaskSApiConfiguration')}
          control={(
            <Switch
              checked={draft.reuseTaskApiProfileTemporarily}
              onChange={(checked) => commitSettings({ ...draft, reuseTaskApiProfileTemporarily: checked })}
              label={t('generalSettingsTab.temporarilyReuseTheTaskSApiConfiguration')}
            />
          )}
          description={t('generalSettingsTab.whenOnReusingAPastTaskAlso')}
        />
        <SettingRow
          label={t('generalSettingsTab.addNewTasksToTheCurrentCollection')}
          control={(
            <Switch
              checked={draft.saveTasksToActiveFavoriteCollection}
              onChange={(checked) => commitSettings({ ...draft, saveTasksToActiveFavoriteCollection: checked })}
              label={t('generalSettingsTab.addNewTasksToTheCurrentCollection')}
            />
          )}
          description={t('generalSettingsTab.tasksSubmittedOrRetriedWithinACollection')}
        />
        <SettingRow
          label={t('generalSettingsTab.showRetryOnSuccessfulTasks')}
          control={(
            <Switch
              checked={draft.alwaysShowRetryButton}
              onChange={(checked) => commitSettings({ ...draft, alwaysShowRetryButton: checked })}
              label={t('generalSettingsTab.showRetryOnSuccessfulTasks')}
            />
          )}
          description={t('generalSettingsTab.showTheRetryButtonOnTaskCards')}
        />
        <SettingRow
          label={t('generalSettingsTab.retryBehavior')}
          control={(
            <div className={SETTING_SELECT_WRAPPER_CLASS}>
              <Select
                fitOptions
                value={draft.retryMode}
                onChange={(val) => commitSettings({ ...draft, retryMode: val as AppSettings['retryMode'] })}
                options={[
                  { label: t('generalSettingsTab.createANewTask'), value: 'new' },
                  { label: t('generalSettingsTab.overwriteFailedTasks'), value: 'overwriteFailed' },
                  ...(draft.alwaysShowRetryButton ? [{ label: t('generalSettingsTab.overwriteAnyTask'), value: 'overwriteAll' }] : []),
                ]}
                className={SETTING_SELECT_SM_CLASS}
              />
            </div>
          )}
          description={t('generalSettingsTab.overwritingKeepsTheOriginalCreationTimeAnd')}
        />
        <SettingRow
          label={t('generalSettingsTab.showTaskNavigationBar')}
          control={(
            <Switch
              checked={draft.showTaskNavigationBar}
              onChange={(checked) => commitSettings({ ...draft, showTaskNavigationBar: checked })}
              label={t('generalSettingsTab.showTaskNavigationBar')}
            />
          )}
          description={t('generalSettingsTab.showTaskNavigationBarDescription')}
        />
        <SettingRow
          label={t('generalSettingsTab.addImageGenerationInstructions')}
          control={(
            <Switch
              checked={draft.imagePromptHints}
              onChange={(checked) => commitSettings({ ...draft, imagePromptHints: checked })}
              label={t('generalSettingsTab.addImageGenerationInstructions')}
            />
          )}
          description={t('generalSettingsTab.addsThePrefixToNativeGeminiImage')}
        />
        <SettingRow
          label={t('generalSettingsTab.allowModelsToRewritePrompts')}
          control={(
            <Switch
              checked={draft.allowPromptRewrite}
              onChange={(checked) => commitSettings({ ...draft, allowPromptRewrite: checked })}
              label={t('generalSettingsTab.allowModelsToRewritePrompts')}
            />
          )}
          description={t('generalSettingsTab.allowProviderPromptOptimizationByRemovingAnti')}
        />
        <SettingRow
          label={t('generalSettingsTab.zipDownloadLocations')}
          control={(
            <button type="button" onClick={onOpenZipDownloadRouteManager} className={SETTING_ACTION_BUTTON_CLASS}>
              {t('generalSettingsTab.manage')}
            </button>
          )}
          description={zipDownloadRouteSummary}
        />
      </section>
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-fg">{t('generalSettingsTab.notifications')}</h4>
        <SettingRow
          label={t('generalSettingsTab.notifyWhenTasksSucceedOrFail')}
          control={(
            <Switch
              checked={draft.taskCompletionNotification}
              onChange={() => { void toggleTaskCompletionNotification() }}
              label={t('generalSettingsTab.notifyWhenTasksSucceedOrFail')}
            />
          )}
          description={t('generalSettingsTab.sendBrowserNotificationsWhenGalleryGenerationOr')}
        />
      </section>
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-fg">{t('generalSettingsTab.privacy')}</h4>
        <SettingRow
          label={t('generalSettingsTab.privacyModeShortcut')}
          control={(
            <ShortcutRecorder
              value={draft.privacyModeShortcut}
              defaultValue={DEFAULT_PRIVACY_MODE_SHORTCUT}
              onChange={(value) => commitSettings({ ...draft, privacyModeShortcut: value })}
            />
          )}
          description={t('generalSettingsTab.closeDialogsHideHistoryFavoritesAndInput')}
        />
      </section>
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-fg">{t('generalSettingsTab.agentChat')}</h4>
        <SettingRow
          label={t('generalSettingsTab.scrollToBottomAfterSendingAMessage')}
          control={(
            <Switch
              checked={draft.agentScrollToBottomAfterSubmit}
              onChange={(checked) => commitSettings({ ...draft, agentScrollToBottomAfterSubmit: checked })}
              label={t('generalSettingsTab.scrollToBottomAfterSendingAMessage')}
            />
          )}
          description={t('generalSettingsTab.scrollToTheBottomAfterSendingA')}
        />
        <SettingRow
          label={t('generalSettingsTab.mathFormattingInstructions')}
          control={(
            <Switch
              checked={draft.agentMathFormattingPrompt}
              onChange={(checked) => commitSettings({ ...draft, agentMathFormattingPrompt: checked })}
              label={t('generalSettingsTab.mathFormattingInstructions')}
            />
          )}
          description={(
            <Trans
              i18n={i18n}
              i18nKey="generalSettingsTab.mathFormattingDescription"
              components={{
                inline: <code className="inline-code text-[0.9em]" />,
                block: <code className="inline-code text-[0.9em]" />,
              }}
            />
          )}
        />
      </section>
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-fg">{t('generalSettingsTab.updates')}</h4>
        <SettingRow
          label={t('generalSettingsTab.checkForUpdatesAutomatically')}
          control={(
            <Switch
              checked={draft.autoCheckUpdate}
              onChange={(checked) => commitSettings({ ...draft, autoCheckUpdate: checked })}
              label={t('generalSettingsTab.checkForUpdatesAutomatically')}
            />
          )}
          description={t('generalSettingsTab.checkGithubOnStartupAndShowNew')}
        />
      </section>
    </div>
  )
}
