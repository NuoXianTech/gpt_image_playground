import type { SettingsTab } from '../store'

const ACCOUNT_TABS = new Set<SettingsTab>(['credits', 'api', 'agent', 'sync', 'data'])

export function isSettingsTabAvailable(tab: SettingsTab, hasAccount: boolean, signedIn: boolean) {
  if (tab === 'account') return hasAccount
  return signedIn || !ACCOUNT_TABS.has(tab)
}
