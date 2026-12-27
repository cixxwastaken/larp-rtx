// The News tab: news posts the LarpRTX team posts, newest first. Opening it
// marks what it shows as read.

import { getLanguage } from '../i18n'
import { currentMessages, markRead } from '../live/messages'
import { formatText, type LiveMessage, localized, newsOrder } from '../live/rules'
import { tx } from '../render'
import { state } from '../state'
import { esc, renderSwitch } from '../ui'
import type { Page } from '../views'

function shownPosts(): LiveMessage[] {
  return state.live?.enabled ? newsOrder(currentMessages(), state.live.firstSeen) : []
}

function postDate(m: LiveMessage): string {
  const from = m.when.from
  const day = m.date ?? (typeof from === 'string' ? from : undefined) ?? state.live?.firstSeen[m.id]
  const match = day ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(day) : null
  if (!match) return ''
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  try {
    return date.toLocaleDateString(getLanguage(), { dateStyle: 'medium' })
  } catch {
    return day ?? ''
  }
}

function newsButtonMarkup(m: LiveMessage, label: string | undefined): string {
  return m.button && label
    ? `<div class="notice-actions"><button type="button" class="btn sm" data-live-button="${esc(m.id)}">${esc(label)}</button></div>`
    : ''
}

function newsPostMarkup(m: LiveMessage): string {
  const text = localized(m, getLanguage())
  return `<article class="notice news-post tone-${esc(m.tone)}" data-live-id="${esc(m.id)}">
      <div class="notice-body">
        <time class="news-date">${esc(postDate(m))}</time>
        <h2 class="live-title">${esc(text.title)}</h2>
        <div class="live-text">${formatText(text.text)}</div>
        ${newsButtonMarkup(m, text.button)}
      </div>
    </article>`
}

function newsEmptyMarkup(): string {
  const live = state.live
  if (live && !live.enabled) {
    return `<div class="news-empty">
        <p>${tx('News and messages are turned off.')}</p>
        <label class="news-switch">${renderSwitch('launcher', 'liveMessages', 'News and messages', false)}
          <span>${tx('News and messages')}</span></label>
      </div>`
  }
  if (live?.failed && !live.feed) return `<p class="news-empty">${tx("News couldn't be loaded. It will try again in a few minutes.")}</p>`
  return `<p class="news-empty">${tx('No news yet.')}</p>`
}

function newsListMarkup(posts: LiveMessage[]): string {
  return posts.length ? posts.map(m => newsPostMarkup(m)).join('') : newsEmptyMarkup()
}

export const newsPage: Page = {
  render: () => `<div class="news-page">${newsListMarkup(shownPosts())}</div>`,
  mounted() {
    void markRead(shownPosts().map(m => m.id))
  },
}
