import { t } from '../i18n'
import { knownBadge } from './badge'
import { h } from './dom'

/** A small Dev tag to put after a name, or null. */
export function badgeTag(value: unknown): HTMLElement | null {
  return knownBadge(value) === 'dev' ? h('span', { class: 'hub-tag dev' }, t('Dev')) : null
}
