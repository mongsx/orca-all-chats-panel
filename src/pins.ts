// Worker side: which chats the owner pinned ("고정"). Kept in a small JSON file of the plugin's own
// in the user's app data folder (`%APPDATA%\orca-all-bot-chats\pins.json` on Windows), outside
// Orca's plugin folders: Orca replaces the install folder on every install and deletes the plugin's
// `plugins-data` folder on uninstall, so neither would keep pins across a reinstall. Plain Node file
// access (the worker's own code), no Orca capability.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'

/** One pinned chat: the bot it belongs to and its chat id (`orca_session_id`). */
export type Pin = { bot: string; chatId: string; pinnedAt: number }

type PinFile = { version: 1; pins: Pin[] }

const ID = /^[A-Za-z0-9_-]{1,128}$/
const MAX_PINS = 500

/** The pins file on this machine, or null when there is no app data folder. */
export function pinsFilePath(
  env: Record<string, string | undefined> = process.env,
  platform: string = process.platform
): string | null {
  const folder = 'orca-all-bot-chats'
  if (platform === 'win32') return env.APPDATA ? path.join(env.APPDATA, folder, 'pins.json') : null
  const home = env.HOME
  if (!home) return null
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', folder, 'pins.json')
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), folder, 'pins.json')
}

export function isChatId(value: unknown): value is string {
  return typeof value === 'string' && ID.test(value)
}

export function isBotName(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value.length <= 200
}

/** The pins a file holds; anything malformed is skipped, one entry per chat id. */
export function parsePins(text: string): Pin[] {
  const parsed = JSON.parse(text) as { pins?: unknown } | null
  const rows = Array.isArray(parsed?.pins) ? parsed.pins : []
  const seen = new Set<string>()
  const pins: Pin[] = []
  for (const row of rows as { bot?: unknown; chatId?: unknown; pinnedAt?: unknown }[]) {
    if (!row || !isBotName(row.bot) || !isChatId(row.chatId) || seen.has(row.chatId)) continue
    seen.add(row.chatId)
    pins.push({ bot: row.bot, chatId: row.chatId, pinnedAt: typeof row.pinnedAt === 'number' ? row.pinnedAt : 0 })
  }
  return pins
}

/** What one successful `chats.list` round saw. */
export type ListedView = {
  /** When that round started: pins made after it are kept whatever it saw. */
  startedAt: number
  /** Open chats it listed. */
  chats: readonly { bot: string; chatId: string }[]
  /** Bots whose chats it read; a bot that failed to read is not among them. */
  readBots: readonly string[]
  /** True when every bot was read (none failed). */
  complete: boolean
}

/**
 * The pins that still point at a listed chat. A pin whose chat is gone (deleted or closed) is
 * dropped only when its bot was read this round, or, for a bot that no longer exists, only when
 * no bot failed to read: a read failure never drops pins. A pinned chat's bot name follows the
 * list (a renamed bot keeps its pins).
 */
export function prunePins(pins: readonly Pin[], view: ListedView): Pin[] {
  const listed = new Map(view.chats.map((chat) => [chat.chatId, chat.bot]))
  const readBots = new Set(view.readBots)
  const kept: Pin[] = []
  for (const pin of pins) {
    const bot = listed.get(pin.chatId)
    if (bot !== undefined) kept.push(bot === pin.bot ? pin : { ...pin, bot })
    else if (pin.pinnedAt >= view.startedAt) kept.push(pin)
    else if (readBots.has(pin.bot)) continue
    else if (view.complete) continue
    else kept.push(pin)
  }
  return kept
}

export type PinStore = {
  /** Every pin, oldest first. */
  list(): Promise<Pin[]>
  /** Pins or unpins one chat and answers every pin after the change. */
  set(bot: string, chatId: string, pinned: boolean, now?: number): Promise<Pin[]>
  /** Drops pins whose chats are gone (see `prunePins`), writing only when something changed. */
  prune(view: ListedView): Promise<Pin[]>
}

export type PinFs = {
  readFile(file: string, encoding: 'utf8'): Promise<string>
  writeFile(file: string, text: string, encoding: 'utf8'): Promise<void>
  rename(from: string, to: string): Promise<void>
  mkdir(dir: string, options: { recursive: true }): Promise<unknown>
}

const nodeFs: PinFs = { readFile, writeFile, rename, mkdir }

/** A store over one JSON file. Changes run one at a time, so a pin is never lost to a prune. */
export function filePinStore(file: string | null, fs: PinFs = nodeFs): PinStore {
  let queue: Promise<unknown> = Promise.resolve()
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work)
    queue = next.catch(() => undefined)
    return next
  }

  const load = async (): Promise<Pin[]> => {
    if (!file) throw Object.assign(new Error('고정 목록을 둘 폴더를 찾지 못했어요'), { code: 'pins_unavailable' })
    let text: string
    try {
      text = await fs.readFile(file, 'utf8')
    } catch (error) {
      if ((error as { code?: unknown }).code === 'ENOENT') return []
      throw error
    }
    try {
      return parsePins(text)
    } catch {
      // A damaged file: keep it beside for the record and start over rather than refuse every pin.
      await fs.rename(file, `${file}.broken-${Date.now()}`).catch(() => undefined)
      return []
    }
  }

  const save = async (pins: Pin[]): Promise<void> => {
    if (!file) return
    await fs.mkdir(path.dirname(file), { recursive: true })
    const body: PinFile = { version: 1, pins }
    const temp = `${file}.tmp`
    await fs.writeFile(temp, `${JSON.stringify(body, null, 2)}\n`, 'utf8')
    await fs.rename(temp, file)
  }

  return {
    list: () => serial(load),
    set: (bot, chatId, pinned, now = Date.now()) =>
      serial(async () => {
        if (!isBotName(bot) || !isChatId(chatId)) {
          throw Object.assign(new Error('bad chat'), { code: 'invalid_input' })
        }
        const pins = await load()
        const at = pins.findIndex((pin) => pin.chatId === chatId)
        if (pinned && at === -1) {
          if (pins.length >= MAX_PINS) {
            throw Object.assign(new Error(`고정은 ${MAX_PINS}개까지 할 수 있어요`), { code: 'too_many' })
          }
          pins.push({ bot, chatId, pinnedAt: now })
        } else if (!pinned && at !== -1) {
          pins.splice(at, 1)
        } else {
          return pins
        }
        await save(pins)
        return pins
      }),
    prune: (view) =>
      serial(async () => {
        const pins = await load()
        const kept = prunePins(pins, view)
        const changed = kept.length !== pins.length || kept.some((pin, i) => pin !== pins[i])
        if (changed) await save(kept)
        return kept
      })
  }
}
