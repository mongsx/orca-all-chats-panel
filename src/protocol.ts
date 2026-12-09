// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
export {}

/** 작업 중 (the bot is on a turn), 답변 대기 (the bot waits on the owner), 작업 완료 (neither). See src/status.ts. */
export type ChatStatus = 'working' | 'waiting' | 'done'

/** One chat of one bot, as the panel draws it. */
export type ChatRow = {
  /** `<bot>:<chat id>`, unique across bots. */
  key: string
  bot: string
  chatId: string
  title: string
  home: boolean
  lastActivityAt: number
  lastAsked: string | null
  /** False while the latest question has no reply yet (`lastSaid` is empty). */
  answered: boolean
  status: ChatStatus
  /**
   * One line from the agent's last answer (its first meaningful sentence, Markdown stripped; see
   * src/summary.ts); null while there is no answer to the latest question.
   */
  summary: string | null
  /** The agent this chat runs on (`claude`, `codex`), which can differ from its bot's. */
  agent: string | null
  /** The chat's current model id and reasoning effort, from Orca's session record; null when unknown. */
  model: string | null
  effort: string | null
  /** Set when the last thing the chat received was agent mail rather than the owner's words. */
  mail: MailInfo | null
  /**
   * A chat left behind by a run of an automation the owner chose to hide in the plugin's settings
   * (`runChatPromptPrefix`, see src/run-chats.ts). The panel leaves these out unless the owner turns
   * on "자동화 실행 채팅도 보기".
   */
  runChat: boolean
}

/** Who mailed a chat and about what; never a handle or id. */
export type MailInfo = {
  /** worker: a task agent; coordinator: a Run's lead; bot: a bot (named when known); remote: an agent elsewhere. */
  from: 'worker' | 'coordinator' | 'bot' | 'agent' | 'remote'
  fromBot: string | null
  /** Orca's message type: worker_done, question, handoff, status, escalation, ... */
  type: string
  urgent: boolean
  subject: string | null
}

/** A bot's picture as bot.json records it: one of Orca's mascots, the owner's upload, an emoji, or none. */
export type BotAvatar =
  | { kind: 'mascot'; id: string }
  | { kind: 'upload' }
  | { kind: 'emoji'; emoji: string }
  | { kind: 'none' }

export type BotInfo = { name: string; id: string | null; avatar: BotAvatar }

export type ChatsAnswer = {
  chats: ChatRow[]
  /** Every bot by name, with its id (for opening its chats) and picture. */
  bots: BotInfo[]
  /** Bots whose chats could not be read; the others still show. */
  failedBots: { bot: string; message: string }[]
  botCount: number
  fetchedAt: number
  /** Chat ids the owner pinned ("고정"), gone chats already dropped; null when the pins could not be read. */
  pinned: string[] | null
  /** Why the pins could not be read, when `pinned` is null. */
  pinsError?: string
  /** What the statuses could not be checked against this round (Korean, for the panel); empty when all was read. */
  statusIssues?: string[]
}

declare module 'orca' {
  interface PluginRequests {
    /** Every open chat of every bot, newest activity first. */
    'chats.list': { output: ChatsAnswer }
    /**
     * Shows that chat in Orca's window, and answers only once Orca reports it as the tab shown
     * (see src/open-chat.ts). Only on the owner's press. `title` is for the log.
     */
    'chat.open': { input: { chatId: string; botId: string; title?: string }; output: { opened: true; ms: number } }
    /** Pins ("고정") or unpins one chat; answers every pinned chat id after the change. */
    'chat.pin': { input: { bot: string; chatId: string; pinned: boolean }; output: { pinned: string[] } }
  }
}
