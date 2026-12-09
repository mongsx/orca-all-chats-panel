// Worker side: what kind of picture a bot has, from the `avatar` field of its bot.json, parsed the
// way Orca's own BotAvatar does: `mascot:<ID>` is one of Orca's bundled mascot drawings (an SVG in
// the app's renderer assets), `upload:<v>` is the owner's own PNG, anything else is an emoji.
//
// A components panel can only draw images that are files inside the plugin (png/jpg/webp, no URLs
// or data URIs), so the mascots are bundled as small PNGs (assets/mascots, MIT, see NOTICE.md).
// An uploaded picture lives only on this computer and cannot be drawn: it gets the letter mark,
// as does an empty avatar; an emoji is drawn as the emoji.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { BotAvatar } from './protocol'

const MASCOT_ID = /^[A-Z][0-9]$/

export function parseAvatar(value: unknown): BotAvatar {
  if (typeof value !== 'string' || value.trim() === '') return { kind: 'none' }
  if (value.startsWith('mascot:')) {
    const id = value.slice('mascot:'.length)
    return MASCOT_ID.test(id) ? { kind: 'mascot', id } : { kind: 'none' }
  }
  if (value.startsWith('upload:')) return { kind: 'upload' }
  return { kind: 'emoji', emoji: Array.from(value.trim()).slice(0, 4).join('') }
}

/** Reads `<home>/bot.json`'s `avatar`, or undefined. */
export function readBotAvatarValue(home: string, read: (p: string) => string = (p) => readFileSync(p, 'utf8')): unknown {
  try {
    const parsed = JSON.parse(read(path.join(home, 'bot.json'))) as { avatar?: unknown }
    return parsed?.avatar
  } catch {
    return undefined
  }
}
