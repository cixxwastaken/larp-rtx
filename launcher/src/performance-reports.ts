import { invoke } from '@tauri-apps/api/core'
import { confirmAction } from './confirm'
import { t } from './i18n'
import { shouldAskForReports } from './reportsGate'
import { state } from './state'
import type { PerformanceReports } from './types'
import { esc } from './ui'

let asking = false

function questionBody(): string {
  return `
    <p>${esc(t('After you play for 5 minutes or more, the launcher can send the developers a short report: your graphics card, processor, memory, Windows version and display, your graphics settings, and how smoothly the game ran. It also sends a random number that this launcher made, so that we can tell reports from the same PC apart from others. That number is not linked to you or your hardware.'))}</p>
    <p>${esc(t('Names, folder paths, saves and your list of mods are never sent, and your network address is never stored. The reports are only for finding problems and are never published.'))}</p>
    <p>${esc(t('You can change your answer at any time under Settings → Launcher.'))}</p>
    <details data-report-example>
      <summary>${esc(t('Show an example report'))}</summary>
      <p class="setting-desc">${esc(t('Example: the session figures are not real.'))}</p>
      <pre class="report-example"></pre>
    </details>`
}

function wireExample(): void {
  const details = document.querySelector<HTMLDetailsElement>('dialog[open] details[data-report-example]')
  const pre = details?.querySelector<HTMLElement>('pre')
  if (!details || !pre) return
  details.addEventListener('toggle', async () => {
    if (!details.open || pre.textContent) return
    try {
      pre.textContent = await invoke<string>('performance_report_example')
    } catch (error) {
      pre.textContent = String(error)
    }
  })
}

// Asks once: after first-run setup, with no game running and no other dialog open.
export async function maybeAskForReports(): Promise<void> {
  const ready = shouldAskForReports({
    available: state.performanceReports.available,
    answer: state.performanceReports.answer,
    firstRunPending: state.firstRunPending,
    processActive: !!state.process?.active,
    dialogOpen: !!document.querySelector('dialog[open]'),
  })
  if (!ready || asking) return
  asking = true
  try {
    const question = confirmAction(t('Help us see how LarpRTX runs on different PCs?'), questionBody(), t('Yes, send reports'), t('No thanks'))
    wireExample()
    await setPerformanceReports(await question)
  } finally {
    asking = false
  }
}

// Closing the question or choosing No thanks is a no; the Settings switch changes it later.
export async function setPerformanceReports(yes: boolean): Promise<void> {
  state.performanceReports = await invoke<PerformanceReports>('set_performance_reports', { yes })
}
