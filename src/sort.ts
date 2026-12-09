// The panel's sort and bot filter, kept pure so tests can check the order without a panel.
import type { ChatRow, ChatStatus } from './protocol'

export type SortMode = 'newest' | 'oldest' | 'waiting' | 'bot'

export const SORT_OPTIONS: readonly { value: SortMode; label: string }[] = [
  { value: 'newest', label: '최신순' },
  { value: 'oldest', label: '오래된순' },
  { value: 'waiting', label: '답변 대기 먼저' },
  { value: 'bot', label: '봇별' }
]

/** The filter value that shows every bot. */
export const ALL_BOTS = '*all*'

export function isSortMode(value: unknown): value is SortMode {
  return SORT_OPTIONS.some((option) => option.value === value)
}

const newestFirst = (a: ChatRow, b: ChatRow) => b.lastActivityAt - a.lastActivityAt
const byBotName = (a: string, b: string) => a.localeCompare(b, 'ko')

/** A new array in the chosen order; ties keep the newest first. */
export function sortChats(chats: readonly ChatRow[], mode: SortMode): ChatRow[] {
  const rows = [...chats]
  switch (mode) {
    case 'oldest':
      return rows.sort((a, b) => a.lastActivityAt - b.lastActivityAt)
    case 'waiting':
      // 답변 대기 (the bot waits on the owner) first, then everything else newest first.
      return rows.sort(
        (a, b) => Number(b.status === 'waiting') - Number(a.status === 'waiting') || newestFirst(a, b)
      )
    case 'bot':
      return rows.sort((a, b) => byBotName(a.bot, b.bot) || newestFirst(a, b))
    default:
      return rows.sort(newestFirst)
  }
}

/** Consecutive rows of the same bot, for the "봇별" headings. */
export function groupByBot(chats: readonly ChatRow[]): { bot: string; chats: ChatRow[] }[] {
  const groups: { bot: string; chats: ChatRow[] }[] = []
  for (const chat of chats) {
    const last = groups[groups.length - 1]
    if (last && last.bot === chat.bot) last.chats.push(chat)
    else groups.push({ bot: chat.bot, chats: [chat] })
  }
  return groups
}

/** Bot names that have chats, in name order. */
export function botNames(chats: readonly ChatRow[]): string[] {
  return [...new Set(chats.map((chat) => chat.bot))].sort(byBotName)
}

/** Only the chosen bot's chats; a bot that no longer has chats shows everything. */
export function filterByBot(chats: readonly ChatRow[], bot: string): readonly ChatRow[] {
  if (bot === ALL_BOTS || !chats.some((chat) => chat.bot === bot)) return chats
  return chats.filter((chat) => chat.bot === bot)
}

/** The "봇 고르기" dropdown: every bot first, then one entry per bot. */
export function botOptions(names: readonly string[]): { value: string; label: string }[] {
  return [{ value: ALL_BOTS, label: '모든 봇' }, ...names.map((name) => ({ value: name, label: name }))]
}

/** The "전체" / "고정" tabs. */
export type ViewTab = 'all' | 'pinned'

export function isViewTab(value: unknown): value is ViewTab {
  return value === 'all' || value === 'pinned'
}

/** Only the pinned chats, in the order given. */
export function onlyPinned(chats: readonly ChatRow[], pinned: ReadonlySet<string>): ChatRow[] {
  return chats.filter((chat) => pinned.has(chat.chatId))
}

/** Leaves out the hidden automations' run chats unless the owner asked to see them. */
export function withoutRunChats(chats: readonly ChatRow[], show: boolean): readonly ChatRow[] {
  return show ? chats : chats.filter((chat) => !chat.runChat)
}

/** The statuses the top chips filter by: "작업 중 N" and "답변 대기 N". */
export type StatusFilter = Exclude<ChatStatus, 'done'>

export function isStatusFilter(value: unknown): value is StatusFilter {
  return value === 'working' || value === 'waiting'
}

/** The chats in one status: what a chip counts and, pressed, shows. */
export function onlyStatus(chats: readonly ChatRow[], status: ChatStatus): ChatRow[] {
  return chats.filter((chat) => chat.status === status)
}
