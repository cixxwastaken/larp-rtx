// The News tab: news posts the LarpRTX team posts, laid out like a news page.
// The newest post leads in full; older ones list under Earlier and open in
// place. Opening it marks what it shows as read.

import { getLanguage } from '../i18n'
import { currentMessages, liveToday, markRead } from '../live/messages'
import { formatArticle, type LiveMessage, type Localized, localized, newsOrder, relativeDay } from '../live/rules'
import { tx } from '../render'
import { state } from '../state'
import { esc, renderSwitch } from '../ui'
import type { Page } from '../views'

/** Posts unread when this launcher first showed them: "New" until the launcher closes. */
const newThisSession = new Set<string>()

function shownPosts(): LiveMessage[] {
  return state.live?.enabled ? newsOrder(currentMessages(), state.live.firstSeen) : []
}

function postDay(m: LiveMessage): string | undefined {
  const from = m.when.from
  return m.date ?? (typeof from === 'string' ? from : undefined) ?? state.live?.firstSeen[m.id]
}

function postDate(m: LiveMessage): string {
  const day = postDay(m)
  const match = day ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(day) : null
  if (!day || !match) return ''
  const relative = relativeDay(day, liveToday())
  if (relative === 'today') return tx('Today')
  if (relative === 'yesterday') return tx('Yesterday')
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  try {
    return date.toLocaleDateString(getLanguage(), { dateStyle: 'medium' })
  } catch {
    return day
  }
}

function labelMarkup(m: LiveMessage, text: Localized): string {
  return text.tag ? esc(text.tag) : m.tone === 'warning' ? tx('Known issue') : tx('News')
}

function newMarkup(m: LiveMessage): string {
  return newThisSession.has(m.id) ? `<span class="news-new">${tx('New')}</span>` : ''
}

function kickerMarkup(m: LiveMessage, text: Localized): string {
  return `<div class="news-kicker"><span>${labelMarkup(m, text)}</span>${newMarkup(m)}</div>`
}

function dekMarkup(text: Localized): string {
  return text.summary ? `<p class="news-dek">${esc(text.summary)}</p>` : ''
}

function newsButtonMarkup(m: LiveMessage, label: string | undefined): string {
  return m.button && label
    ? `<div class="notice-actions"><button type="button" class="btn sm" data-live-button="${esc(m.id)}">${esc(label)}</button></div>`
    : ''
}

function bodyMarkup(m: LiveMessage, text: Localized): string {
  return `<div class="news-body">${formatArticle(text.text)}</div>${newsButtonMarkup(m, text.button)}`
}

function leadMarkup(m: LiveMessage): string {
  const text = localized(m, getLanguage())
  return `<article class="notice news-post news-lead tone-${esc(m.tone)}" data-live-id="${esc(m.id)}">
      ${kickerMarkup(m, text)}
      <h2 class="news-headline">${esc(text.title)}</h2>
      ${dekMarkup(text)}
      <div class="news-byline">${tx('LarpRTX team')} · ${esc(postDate(m))}</div>
      ${bodyMarkup(m, text)}
    </article>`
}

function itemMarkup(m: LiveMessage): string {
  const text = localized(m, getLanguage())
  return `<article class="news-post news-item tone-${esc(m.tone)}" data-live-id="${esc(m.id)}">
      ${kickerMarkup(m, text)}
      <h3 class="news-headline">${esc(text.title)}</h3>
      ${dekMarkup(text)}
      <div class="news-byline">${esc(postDate(m))}</div>
      <details class="news-more"><summary><span class="news-open">${tx('Read more')}</span><span class="news-close">${tx('Show less')}</span></summary>
        ${bodyMarkup(m, text)}
      </details>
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
  if (!posts.length) return newsEmptyMarkup()
  const read = state.live?.read ?? []
  for (const m of posts) if (!read.includes(m.id)) newThisSession.add(m.id)
  const [lead, ...rest] = posts
  return leadMarkup(lead) + earlierMarkup(rest)
}

function earlierMarkup(posts: LiveMessage[]): string {
  return posts.length
    ? `<div class="news-section">${tx('Earlier')}</div><div class="news-list">${posts.map(m => itemMarkup(m)).join('')}</div>`
    : ''
}

function mastMarkup(): string {
  return `<header class="news-mast"><h1>${tx('News')}</h1><p>${tx('From the LarpRTX team')}</p></header>`
}

export const newsPage: Page = {
  render: () => `<div class="news-page">${mastMarkup()}${newsListMarkup(shownPosts())}</div>`,
  mounted() {
    void markRead(shownPosts().map(m => m.id))
  },
}
