// Worker side: which chats are run chats of an Orca automation the owner chose to hide. Every run
// of an automation leaves a chat behind; an automation that runs often (a notifier, a poller) can
// bury the chats a person actually writes in. The owner names those automations by the start of
// their prompt in the plugin's settings (`runChatPromptPrefix`, empty by default: nothing hidden).
//
// The authoritative list is the automation's run history (`orca automations runs --id <id>`, each
// run with its `chatSessionId`). A chat's answer never changes (an id is a run's chat or it is not),
// so both answers are kept in memory and the CLI is asked only when a chat appears that was not
// seen yet, or when the prefix changes.
import type { ChatRow } from './protocol'

/** The setting that names the automations whose run chats are hidden. */
export const RUN_PREFIX_SETTING = 'runChatPromptPrefix'

/** Orca names a run's chat "<automation name> run <N>". */
const RUN_TITLE = / run \d+$/

type RunCli = (args: string[]) => Promise<unknown>

type CliAutomation = { id?: unknown; prompt?: unknown; bot?: { botId?: unknown } | null }
type CliRun = { status?: unknown; chatSessionId?: unknown; createdAt?: unknown }

/** A run without a chat this young may still get one; an older one never will (skipped, failed). */
const CHAT_PENDING_MS = 10 * 60_000

/** The prefix as the finder uses it: trimmed, and null when empty (nothing is hidden). */
export function cleanPrefix(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed.slice(0, 200)
}

/**
 * Both weaker markers at once: the prompt prefix as the last question and Orca's run title. Used
 * when the run history cannot settle it (it failed to read, or the automation was deleted). Either
 * marker alone is not enough: an ordinary chat can be titled "... run 2".
 */
export function looksLikeRunChat(chat: Pick<ChatRow, 'title' | 'lastAsked'>, prefix: string | null): boolean {
  if (!prefix) return false
  return (chat.lastAsked ?? '').startsWith(prefix) && RUN_TITLE.test(chat.title)
}

export type RunChatFinder = (
  run: RunCli,
  chats: readonly Pick<ChatRow, 'bot' | 'chatId' | 'title' | 'lastAsked'>[],
  bots: readonly { name: string; id: string | null }[],
  prefix: string | null
) => Promise<Set<string>>

/**
 * A finder that remembers its answers. One round with no unseen chat makes no CLI call; an unseen
 * chat costs `automations list` plus `automations runs --id` for its bot's matching automations.
 * With no prefix it hides nothing and calls nothing.
 */
export function runChatFinder(
  log: (line: string) => void = () => {},
  now: () => number = Date.now
): RunChatFinder {
  const runs = new Set<string>()
  const ordinary = new Set<string>()
  let knownPrefix: string | null = null
  return async (run, chats, bots, prefix) => {
    if (prefix !== knownPrefix) {
      // Another prefix names other automations: what was learned no longer holds.
      runs.clear()
      ordinary.clear()
      knownPrefix = prefix
    }
    if (!prefix) return new Set<string>()
    const unseen = chats.filter((chat) => !runs.has(chat.chatId) && !ordinary.has(chat.chatId))
    if (unseen.length > 0) {
      const settled = await askRunHistory(run, unseen, bots, prefix, now()).catch((error) => {
        log(`[run-chats] run history not read: ${error instanceof Error ? error.message : String(error)}`)
        return null
      })
      if (settled) {
        for (const id of settled.runs) runs.add(id)
        for (const id of settled.ordinary) ordinary.add(id)
      }
    }
    const found = new Set<string>()
    for (const chat of chats) {
      // Both markers still count for a chat the history did not list: its automation may have been
      // deleted or recreated, and the old one's runs are no longer listed.
      if (runs.has(chat.chatId) || looksLikeRunChat(chat, prefix)) found.add(chat.chatId)
    }
    return found
  }
}

/**
 * Reads the run history of the matching automations of the unseen chats' bots. Answers the
 * unseen chats it can settle: in a run's `chatSessionId` (a run), or not, when no listed run may
 * still be waiting for its chat (a chat that exists now was made by a run started before this read).
 * A bot without a matching automation has no such runs, so its chats are ordinary.
 */
async function askRunHistory(
  run: RunCli,
  unseen: readonly Pick<ChatRow, 'bot' | 'chatId'>[],
  bots: readonly { name: string; id: string | null }[],
  prefix: string,
  at: number
): Promise<{ runs: string[]; ordinary: string[] }> {
  const listed = (await run(['automations', 'list'])) as { automations?: CliAutomation[] } | null
  const matching = new Map<string, string[]>()
  for (const automation of listed?.automations ?? []) {
    const botId = automation.bot?.botId
    if (typeof automation.id !== 'string' || typeof botId !== 'string') continue
    if (typeof automation.prompt !== 'string' || !automation.prompt.startsWith(prefix)) continue
    matching.set(botId, [...(matching.get(botId) ?? []), automation.id])
  }
  const botIds = new Map(bots.map((bot) => [bot.name, bot.id]))
  const result = { runs: [] as string[], ordinary: [] as string[] }
  const byBot = new Map<string, string[]>()
  for (const chat of unseen) byBot.set(chat.bot, [...(byBot.get(chat.bot) ?? []), chat.chatId])
  await Promise.all(
    [...byBot].map(async ([bot, ids]) => {
      const botId = botIds.get(bot)
      if (!botId) return // Unknown bot id: leave it to the markers, ask again next round.
      const automations = matching.get(botId) ?? []
      const runChats = new Set<string>()
      let complete = true
      for (const id of automations) {
        const answer = (await run(['automations', 'runs', '--id', id])) as { runs?: CliRun[] } | null
        for (const row of answer?.runs ?? []) {
          if (typeof row.chatSessionId === 'string' && row.chatSessionId !== '') runChats.add(row.chatSessionId)
          else if (typeof row.createdAt !== 'number' || at - row.createdAt < CHAT_PENDING_MS) complete = false
        }
      }
      for (const id of ids) {
        if (runChats.has(id)) result.runs.push(id)
        else if (complete) result.ordinary.push(id)
      }
    })
  )
  return result
}
