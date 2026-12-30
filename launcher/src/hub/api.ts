// Typed wrappers for the hub commands and the chat events. A failure is
// thrown as a parsed `HubError`, never as the raw string.

import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import type { HubStatus } from '../types'
import type { Badge } from './badge'
import { parseHubError } from './errors'

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args)
  } catch (error) {
    throw parseHubError(error)
  }
}

export type RunsQuery = {
  track?: string
  virage?: string
  vendor?: string
  gpu?: string
  launcher?: string
  resolution?: string
  sort?: 'fps' | 'new'
  page?: number
}

export type HubRun = {
  id: number
  name: string
  badge?: Badge
  day: string
  boardGroup: string
  gpu: string | null
  fpsMean: number
  capped: boolean
  unusual: boolean
  profileLinked: boolean
  body: Record<string, unknown>
}

export type RunList = { runs: HubRun[]; more: boolean }
export type BoardRow = { name: string; badge?: Badge; gpu?: string | null; fpsMean?: number; day?: string; playtimeHours?: number; runsPosted?: number }
export type Profile = {
  name: string
  badge?: Badge
  joinedMonth?: string
  moderator?: boolean
  runsPosted?: number
  hardware?: Record<string, unknown>
  playtimeHours?: number
  runs?: { id: number; day: string; boardGroup: string; gpu: string | null; fpsMean: number; capped: boolean }[]
  /** The owner's own custom-name request, on their own profile only. */
  nameRequest?: NameAsk
}
export type NameAsk = { name: string; status: 'open' | 'declined'; day: string }
/** An open custom-name request as moderators see it. `playtimeHours` is null when the player doesn't share it. */
export type NameRequest = { id: number; name: string; currentName: string; playtimeHours: number | null; day: string }
export type Report = { id: number; day: string; minute: string; reporter: string; messageId: string; messageFrom: string; messageName: string; text: string }

export const hubStatus = () => call<HubStatus>('hub_status')
export const hubJoin = () => call<HubStatus>('hub_join')
export const hubOpen = () => call<HubStatus>('hub_open')
export const hubSetSharing = (hardware: boolean, playtime: boolean, runs: boolean) => call<HubStatus>('hub_set_sharing', { hardware, playtime, runs })
export const hubProfile = (name: string) => call<Profile>('hub_profile', { name })
export const hubRuns = (query: RunsQuery) => call<RunList>('hub_runs', { query })
export const hubPostRun = (id: string) => call<{ id: number }>('hub_post_run', { id })
export const hubDeleteRun = (id: number) => call<void>('hub_delete_run', { id })
export const hubLeaderboard = (kind: 'fastest' | 'groups' | 'playtime' | 'runs', group?: string) => call<Record<string, unknown>>('hub_leaderboard', { kind, group: group ?? null })
export const hubRename = () => call<HubStatus>('hub_rename')
export const hubDeleteAccount = () => call<void>('hub_delete_account')
export const hubStartOver = () => call<HubStatus>('hub_start_over')
export const hubExportKey = (path: string) => call<void>('hub_export_key', { path })
export const hubImportKey = (path: string) => call<HubStatus>('hub_import_key', { path })
export const hubCopyId = () => call<string>('hub_copy_id')
export const hubChatOpen = () => call<void>('hub_chat_open')
export const hubChatClose = () => call<void>('hub_chat_close')
export const hubChatSend = (text: string) => call<void>('hub_chat_send', { text })
export const hubChatReport = (id: string) => call<void>('hub_chat_report', { id })
export const hubChatMod = (frame: Record<string, unknown>) => call<void>('hub_chat_mod', { frame: { type: 'mod', ...frame } })
export const hubModReports = () => call<{ reports: Report[] }>('hub_mod_reports')
export const hubModCloseReport = (id: number) => call<void>('hub_mod_close_report', { id })
export const hubRequestName = (name: string) => call<{ nameRequest: NameAsk }>('hub_request_name', { name })
export const hubModNameRequests = () => call<{ requests: NameRequest[] }>('hub_mod_name_requests')
/** `name` is the name the moderator was shown; the hub refuses if the player has replaced the request since. */
export const hubModNameApprove = (id: number, name: string) => call<{ name: string }>('hub_mod_name_approve', { id, name })
export const hubModNameDecline = (id: number, name: string) => call<{ ok: boolean }>('hub_mod_name_decline', { id, name })
export const hubModSetName = (key: string, name: string) => call<{ name: string }>('hub_mod_set_name', { key, name })
export const hubModHideRun = (id: number, hidden: boolean) => call<void>('hub_mod_hide_run', { id, hidden })

/** `hub-chat` carries each room frame as it came; `hub-chat-state` the socket's own state. */
export function listenChat(onFrame: (frame: unknown) => void, onState: (state: unknown) => void): Promise<unknown> {
  return Promise.all([
    listen<unknown>('hub-chat', event => onFrame(event.payload)),
    listen<unknown>('hub-chat-state', event => onState(event.payload)),
  ])
}
