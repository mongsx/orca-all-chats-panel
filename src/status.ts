// A chat's status on its card and in the top chips: 작업 중, 답변 대기 or 작업 완료. Kept pure so the
// rule is tested on its own; the worker gathers the inputs (see README "상태는 어디서 오나").
import type { ChatStatus } from './protocol'

/** What `orca agent list` says about one chat; documented states are working, blocked, waiting, done. */
export type AgentState = string | null

/**
 * The rule, first match wins:
 * 1. Orca's own state for the chat is `blocked` or `waiting`: Orca says the agent needs a person
 *    (a permission or approval request, a question card). -> 답변 대기
 * 2. Orca's state is `working`: the bot is on a turn right now. -> 작업 중
 *    (It wins over an open item below: the owner has just answered and the bot is on it.)
 * 3. The bot has an item in "Needs you" that this chat owns: a question to the owner. -> 답변 대기
 * 4. Otherwise -> 작업 완료.
 *
 * `agentState` is null when Orca does not list the chat (a chat not loaded since Orca started is
 * not running) and undefined when `orca agent list` could not be read at all; then `fallbackWorking`
 * (asked, no reply yet: the old "답변 대기" sign) stands in for rule 2.
 */
export function chatStatus(input: {
  agentState: AgentState | undefined
  needsYou: boolean
  fallbackWorking: boolean
}): ChatStatus {
  const state = input.agentState
  if (state === 'blocked' || state === 'waiting') return 'waiting'
  if (state === 'working') return 'working'
  if (state === undefined && input.fallbackWorking) return 'working'
  if (input.needsYou) return 'waiting'
  return 'done'
}

export const STATUS_LABELS: Record<ChatStatus, string> = {
  working: '작업 중',
  waiting: '답변 대기',
  done: '작업 완료'
}

/** The label's tone: 답변 대기 stands out (warning), 작업 중 is the accent, 작업 완료 stays neutral. */
export const STATUS_TONES: Record<ChatStatus, 'warning' | 'accent' | 'neutral'> = {
  waiting: 'warning',
  working: 'accent',
  done: 'neutral'
}
