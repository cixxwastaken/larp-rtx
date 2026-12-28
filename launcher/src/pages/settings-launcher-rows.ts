import { createDesktopShortcut, removeDesktopShortcut, type CreateShortcutResult, type RemoveShortcutResult } from '../api/launcherShell'
import { invoke } from '@tauri-apps/api/core'
import { confirmAction } from '../confirm'
import { flashSaved, setNotice } from '../feedback'
import { t } from '../i18n'
import { saveConfig } from '../persistence'
import { el, isBusyProcess, tx } from '../render'
import { state } from '../state'
import { renderSwitch } from '../ui'
import { views } from '../views'
import { setPerformanceReports } from '../performance-reports'

let savingWindowState: boolean | undefined
let savingReports: boolean | undefined
let editingShortcut = false
let shortcutError: typeof state.notice

// The hub account: only in a build with a hub address.
function hubAccountRow(): string {
  const joined = state.hub.joined === 'yes'
  const action = (name: string, label: string, ghost = true) =>
    `<button type="button" class="btn sm${ghost ? ' ghost' : ''}" data-hub-account="${name}">${tx(label)}</button>`
  return `<div class="setting-row" data-row-key="hubAccount">
      <div class="setting-info">
        <span class="setting-label">${tx('Hub account')}</span>
        <p class="setting-desc">${tx('Anyone who has this file can use your hub name.')}</p>
      </div>
      <div class="setting-control-cell shortcut-actions" role="group" aria-label="${tx('Hub account')}">
        ${joined ? action('backup', 'Back up my hub key', false) : ''}
        ${action('restore', 'Restore a hub key')}
        ${joined ? action('copy', 'Copy my hub ID') : ''}
        ${joined ? action('delete', 'Delete my hub account') : ''}
      </div>
    </div>`
}

export function renderLauncherRows(): string {
  const checked = savingWindowState ?? state.config.rememberWindowState ?? true
  const disabled = editingShortcut ? ' disabled' : ''
  return `
    <div class="setting-row" data-row-key="rememberWindowState">
      <div class="setting-info">
        <label class="setting-label" for="launcher-rememberWindowState">${tx('Remember window size and maximized state')}</label>
      </div>
      <div class="setting-control-cell">
        ${renderSwitch('launcher', 'rememberWindowState', 'Remember window size and maximized state', checked, savingWindowState !== undefined)}
      </div>
    </div>
    ${state.performanceReports?.available ? `<div class="setting-row" data-row-key="performanceReports">
      <div class="setting-info">
        <label class="setting-label" for="launcher-performanceReports">${tx('Share performance reports')}</label>
        <p class="setting-desc">${tx('After each play session of 5 minutes or more, send an anonymous report of your hardware, settings and how smoothly the game ran. Never published.')}</p>
      </div>
      <div class="setting-control-cell">
        ${renderSwitch('launcher', 'performanceReports', 'Share performance reports', savingReports ?? state.performanceReports.answer === 'yes', savingReports !== undefined)}
      </div>
    </div>` : ''}
    <div class="setting-row" data-row-key="liveMessages">
      <div class="setting-info">
        <label class="setting-label" for="launcher-liveMessages">${tx('News and messages')}</label>
        <p class="setting-desc">${tx('Shows news, tips and known issues from the LarpRTX team. Checks GitHub every few minutes and sends nothing about you.')}</p>
      </div>
      <div class="setting-control-cell">
        ${renderSwitch('launcher', 'liveMessages', 'News and messages', state.live?.enabled ?? true)}
      </div>
    </div>
    <div class="setting-row" data-row-key="playtime">
      <div class="setting-info">
        <span class="setting-label">${tx('Total playtime')}</span>
      </div>
      <div class="setting-control-cell">
        <button type="button" class="btn sm" id="reset-playtime" data-action="reset-playtime">${tx('Reset')}</button>
      </div>
    </div>
    ${state.hub?.available ? hubAccountRow() : ''}
    ${state.boot?.platform?.shortcut === false ? '' : `<div class="setting-row" data-row-key="desktopShortcut">
      <div class="setting-info">
        <span class="setting-label" id="shortcut-label">${tx('Desktop shortcut')}</span>
        <p class="setting-desc">${tx('Creates a shortcut that launches straight into the game.')}</p>
      </div>
      <div class="setting-control-cell shortcut-actions" role="group" aria-labelledby="shortcut-label">
        <button type="button" class="btn sm" id="shortcut-create" data-shortcut="create"${disabled}>${tx('Create shortcut')}</button>
        <button type="button" class="btn sm ghost" id="shortcut-remove" data-shortcut="remove"${disabled}>${tx('Remove shortcut')}</button>
      </div>
    </div>`}`
}

export async function setReportsPreference(input: HTMLInputElement, value = input.checked): Promise<void> {
  if (savingReports !== undefined) return
  savingReports = value
  input.disabled = true
  try {
    await setPerformanceReports(value)
    flashSaved(t('Saved'))
  } catch (error) {
    setNotice(String(error), true)
  } finally {
    savingReports = undefined
    const current = el<HTMLInputElement>('launcher-performanceReports')
    if (current) {
      current.checked = state.performanceReports.answer === 'yes'
      current.disabled = false
    }
  }
}

export async function resetPlaytime(): Promise<void> {
  if (isBusyProcess() || state.updateInstalling) return
  const confirmed = await confirmAction(t('Reset total playtime?'),
    `<p>${tx('This clears the local counter for all profiles. Saves are unaffected.')}</p>`, t('Reset'))
  if (!confirmed || isBusyProcess() || state.updateInstalling) return
  try {
    await invoke<void>('reset_playtime')
    flashSaved(t('Saved'))
  } catch {
    setNotice(t('Could not reset playtime.'), true)
  }
}

export async function setWindowPreference(input: HTMLInputElement, value = input.checked): Promise<void> {
  if (state.updateInstalling || savingWindowState !== undefined) return
  savingWindowState = value
  input.disabled = true
  try {
    await saveConfig(undefined, { key: 'rememberWindowState', value }, async () => {
      // The row may have been rebuilt by search or a background refresh.
      const current = el<HTMLInputElement>('launcher-rememberWindowState') ?? input
      await setWindowPreference(current, value)
      views.refreshSettingsViewPreservingFocus()
    })
    flashSaved(t('Saved'))
  } catch {
    // The shared queue reports the error and leaves the committed value intact.
  } finally {
    savingWindowState = undefined
    const current = el<HTMLInputElement>('launcher-rememberWindowState')
    if (current) {
      current.checked = state.config.rememberWindowState ?? true
      current.disabled = false
      if (document.activeElement === document.body) current.focus({ preventScroll: true })
    }
  }
}

function shortcutMessage(result: CreateShortcutResult | RemoveShortcutResult): string {
  switch (result) {
    case 'created': return t('Shortcut "LarpRTX" created on the desktop')
    case 'updated': return t('Shortcut "LarpRTX" updated on the desktop')
    case 'removed': return t('Desktop shortcut removed')
    case 'absent': return t('No quick-play shortcut found')
  }
}

export async function editShortcut(action: string, flush: () => Promise<void>): Promise<void> {
  if (state.boot?.platform?.shortcut === false || editingShortcut || state.updateInstalling || (action !== 'create' && action !== 'remove')) return
  const revision = state.updateRevision
  const disable = (disabled: boolean) => {
    editingShortcut = disabled
    for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-shortcut]')) btn.disabled = disabled
  }
  disable(true)
  el('shortcut-toast')?.remove()
  if (shortcutError && state.notice === shortcutError) setNotice()
  try {
    if (action === 'create') await flush()
    if (state.updateInstalling || revision !== state.updateRevision) return
    const result = await (action === 'create' ? createDesktopShortcut() : removeDesktopShortcut())
    const toast = document.createElement('div')
    toast.id = 'shortcut-toast'
    toast.setAttribute('role', 'status')
    document.body.append(toast)
    toast.textContent = shortcutMessage(result)
    window.setTimeout(() => toast.remove(), 3200)
  } catch (error) {
    setNotice(error, true)
    shortcutError = state.notice
    el('notice')?.scrollIntoView({ block: 'nearest' })
  } finally {
    disable(false)
    if (document.activeElement === document.body) el('shortcut-' + action)?.focus({ preventScroll: true })
  }
}
