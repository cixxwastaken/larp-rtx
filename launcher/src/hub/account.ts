// Key and account actions, shared by the Hub page and Settings → Launcher.

import { open, save } from '@tauri-apps/plugin-dialog'
import { confirmAction } from '../confirm'
import { flashSaved, setNotice } from '../feedback'
import { t } from '../i18n'
import { state } from '../state'
import { esc } from '../ui'
import { views } from '../views'
import { hubCopyId, hubDeleteAccount, hubExportKey, hubImportKey, hubStartOver, hubStatus } from './api'
import { hubErrorText, parseHubError } from './errors'

const filters = () => [{ name: t('Hub key'), extensions: ['json'] }]

/** The local status (no network call). Runs at start-up and after an account change: Rust's word, never patched by hand. */
export async function refreshHubStatus(): Promise<void> {
  try {
    state.hub = await hubStatus()
  } catch {
    // Without a bridge the Hub stays hidden.
  }
}

function showFailure(error: unknown): void {
  setNotice(hubErrorText(parseHubError(error)), true)
}

export async function backupKey(): Promise<void> {
  try {
    const path = await save({ title: t('Back up my hub key'), defaultPath: 'larprtx-hub-key.json', filters: filters() })
    if (!path) return
    await hubExportKey(path)
    setNotice(t('Hub key saved. Anyone who has this file can use your hub name.'))
  } catch (error) {
    showFailure(error)
  }
}

export async function restoreKey(): Promise<void> {
  // A readable key here may be the only copy of an account: one mis-pick in the file dialog would lose it for good.
  if (state.hub.joined === 'yes') {
    const confirmed = await confirmAction(t('Replace the hub key on this PC?'),
      `<p>${esc(t('This replaces the hub key on this PC. Back up the current one first.'))}</p>`,
      t('Replace the key'))
    if (!confirmed) return
  }
  try {
    const path = await open({ title: t('Restore a hub key'), filters: filters() })
    if (typeof path !== 'string') return
    state.hub = await hubImportKey(path)
    flashSaved(t('Saved'))
    views?.renderPane()
  } catch (error) {
    showFailure(error)
  }
}

export async function copyId(): Promise<void> {
  try {
    await navigator.clipboard.writeText(await hubCopyId())
    flashSaved(t('Copied'))
  } catch (error) {
    showFailure(error)
  }
}

export async function deleteAccount(): Promise<void> {
  const confirmed = await confirmAction(t('Delete my hub account?'),
    `<p>${esc(t('This removes your hub name, your posted runs and your profile from the hub, and the key on this PC. It cannot be undone.'))}</p>`,
    t('Delete my hub account'))
  if (!confirmed) return
  try {
    await hubDeleteAccount()
    await refreshHubStatus()
    setNotice(t('Your hub account is deleted.'))
    views?.renderPane()
  } catch (error) {
    showFailure(error)
  }
}

/** For a key this PC can't read: forget it so the player can join again. Asks first. */
export async function startOver(): Promise<void> {
  const confirmed = await confirmAction(t('Start over?'),
    `<p>${esc(t("This forgets the unreadable key on this PC. Your old hub name can't be used again unless you restore a backup of its key. You can then join the hub with a new name."))}</p>`,
    t('Start over'))
  if (!confirmed) return
  try {
    state.hub = await hubStartOver()
    views?.renderPane()
  } catch (error) {
    showFailure(error)
  }
}
