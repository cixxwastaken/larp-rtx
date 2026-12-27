# LarpRTX live messages

`live.json` holds the news, tips and known issues the launcher shows without an update. The
launcher reads it from
`https://raw.githubusercontent.com/cixxwastaken/larp-rtx/live/live.json` when it starts and
every 5 minutes. It sends nothing about the player.

**Before pushing, check the file** from a checkout of the main branch:

```
node scripts/check-live.mjs path/to/live.json
```

It prints `ok: N messages`, or one line per problem. The launcher drops a bad message (or a bad
button) and refuses the whole file if it is over 64 KiB, not JSON, or not `"version": 1`.
At most 50 messages are read.

## A message

```json
{
  "id": "2026-12-28-ps5-pro-tip",
  "kind": "banner",
  "tone": "info",
  "title": "Tried the PS5 Pro preset yet?",
  "text": "Sharper picture and more detail on cards with 12 GB or more.",
  "button": { "label": "Show me", "go": "setting", "target": "preset" },
  "when": { "from": "2026-12-28", "until": "2027-01-31", "launcher": ">=0.5.2", "vramGbAtLeast": 12 },
  "translations": { "de": { "title": "Schon das PS5-Pro-Preset probiert?", "button": "Zeigen" } }
}
```

- `id`: unique, at most 64 of `a-z 0-9 - _ .`. Dismissed and read state is kept by ID, so a
  changed message needs a new ID to show again.
- `tone`: `info` (default) or `warning`.
- `title`: at most 120 characters. `text`: at most 280 for banners and toasts, 2,000 for news
  and popups (required for those two).
- `date` (news): `YYYY-MM-DD`, shown on the post.
- Text may use `**bold**`, line breaks (`\n`) and `[words](https://...)` links to approved
  sites. Everything else shows as typed.
- `translations`: per language code (`de`, `pt-BR`, ...) `title`, `text`, `button`; English
  otherwise.

## Kinds

| `kind` | What the player sees |
|---|---|
| `banner` | A strip above the page on every tab, at most two at a time. Stays until dismissed or `until` passes. |
| `toast` | A small note in the bottom corner for 8 seconds (stays while hovered). Shown once. |
| `popup` | A centred dialog, at most one per launcher opening, never while the game runs or something installs. Shown once. |
| `news` | A post in the News tab. Unread posts put a dot on the tab. |

## Conditions (`when`)

All must hold; an unknown name hides the message.

| Name | Value |
|---|---|
| `from`, `until` | Dates, inclusive, in the player's local time |
| `launcher` | `>=0.5.2`, `<0.6.0`, `0.5.2`, or two joined by a space |
| `preset` | List of `series-s`, `series-x`, `ps5-pro` |
| `vramGbAtLeast`, `vramGbBelow` | Graphics memory in GB |
| `gpuVendor` | List of `nvidia`, `amd`, `intel` |
| `frameGeneration` | List of the setting's values: `off`, `2x`, `3x`, `4x` |
| `mods` | `true` or `false` |

## Buttons

| `go` | `target` | Does |
|---|---|---|
| `tab` | `Settings`, `Saves`, `Mods`, `System`, `News` | Opens that tab |
| `setting` | A settings row key, such as `preset` or `upscaler` | Opens it and highlights it |
| `link` | A launcher link name (`releases`, `fluxer`, `website`, `report-issue`, `nvidia-driver`, ...) or an approved URL | Opens the browser |
| `updates` | none | Opens the update menu, which checks for updates |

## Approved sites

Links open only on: `https://github.com/cixxwastaken/`, `https://fluxer.gg/`,
`https://discord.gg/`, `https://discord.com/invite/`, `https://www.nvidia.com/`. Adding a site
takes a launcher update.
