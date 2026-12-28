// A board group is stored as `track|virage|profile|resolution|upscaler|mode|textures|rr|fg`
// (hub/runs.js boardGroup). Shown to players as words, always as text.

import { t } from '../i18n'

const TRACKS: Record<string, string> = {
  'virage-reference': 'VIrage Reference',
  atlantic: 'Atlantic',
  'atlantic-day-night': 'Atlantic Day Night',
}

const PROFILES: Record<string, string> = { 'series-s': 'Series S', 'series-x': 'Series X' }

const NAMES: Record<string, string> = { dlss: 'DLSS', fsr: 'FSR', xess: 'XeSS', dlaa: 'DLAA', default: 'Auto' }

/** The track's name as players know it. */
export function trackName(track: string): string {
  return TRACKS[track] ? t(TRACKS[track]) : track
}

/** A setting value in words: `ultra_performance` reads "Ultra Performance", known names keep their spelling. */
function choice(value: string): string {
  if (NAMES[value]) return t(NAMES[value])
  if (/^\d+x\d+$/.test(value)) return value.replace('x', '×')
  return t(value.split(/[_ ]/).filter(Boolean).map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' '))
}

export function boardGroupText(group: string): string {
  const parts = group.split('|')
  if (parts.length !== 9) return group
  const [track, virage, profile, resolution, upscaler, mode, textures, rr, fg] = parts
  return [
    trackName(track),
    'VIrage ' + virage,
    profile === 'current' ? t('Current') : PROFILES[profile] ?? profile,
    choice(resolution),
    upscaler === 'off' ? t('Upscaler') + ' ' + choice('off') : choice(upscaler) + ' ' + choice(mode),
    t('Textures {0}', choice(textures)),
    t('Ray Reconstruction') + ' ' + choice(rr),
    t('Frame generation') + ' ' + choice(fg),
  ].join(' · ')
}
