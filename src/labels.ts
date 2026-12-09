// Panel side: the "Claude · Opus 5.5 · high" label and each bot's letter picture.
import type { BotAvatar, ChatRow, MailInfo } from './protocol'

const AGENTS: Record<string, string> = { claude: 'Claude', codex: 'Codex' }

function capitalize(word: string): string {
  return word ? word[0].toUpperCase() + word.slice(1) : word
}

export function agentLabel(agent: string | null): string | null {
  if (!agent) return null
  return AGENTS[agent] ?? capitalize(agent)
}

/** `claude-opus-5-5` -> "Opus 5.5", `gpt-6.2-astra` -> "GPT-6.2-Astra"; anything else as is. */
export function modelLabel(model: string | null): string | null {
  if (!model) return null
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(model)
  if (claude) return `${capitalize(claude[1])} ${claude[2]}${claude[3] ? `.${claude[3]}` : ''}`
  const gpt = /^gpt-([0-9.]+)((?:-[a-z]+)*)$/.exec(model)
  if (gpt) {
    const rest = gpt[2].split('-').filter(Boolean).map(capitalize).join('-')
    return `GPT-${gpt[1]}${rest ? `-${rest}` : ''}`
  }
  return model
}

/** "Claude · Opus 5.5 · high", leaving out whatever is unknown; null when nothing is known. */
export function runLabel(chat: Pick<ChatRow, 'agent' | 'model' | 'effort'>): string | null {
  const parts = [agentLabel(chat.agent), modelLabel(chat.model), chat.effort].filter(
    (part): part is string => !!part
  )
  return parts.length > 0 ? parts.join(' · ') : null
}

/**
 * Orca's mascot ids (its `BOT_MASCOT_IDS`), each bundled as `assets/mascots/<ID>.png`: see
 * assets/mascots/NOTICE.md. A newer Orca with more mascots falls back to the letter mark.
 */
export const MASCOT_IDS: readonly string[] = [
  'A1', 'B1', 'D1', 'E1', 'F1', 'G1', 'H1', 'H2', 'I1', 'J1',
  'K2', 'L2', 'M1', 'N1', 'O1', 'P3', 'Q1', 'R3', 'S2', 'T1'
]

/** The bundled picture for a `mascot:<ID>` avatar, or null (the panel then draws the letter mark). */
export function mascotImage(avatar: BotAvatar | undefined): string | null {
  return avatar?.kind === 'mascot' && MASCOT_IDS.includes(avatar.id) ? `assets/mascots/${avatar.id}.png` : null
}

const MAIL_TYPES: Record<string, string> = {
  worker_done: '보고',
  question: '질문',
  handoff: '인계',
  status: '소식',
  escalation: '도움 요청',
  decision_gate: '결정 요청',
  dispatch: '작업 지시',
  merge_ready: '병합 준비',
  heartbeat: '확인 신호'
}

/** "작업 에이전트 보고 · <제목>", "도우미 2 봇 질문 · <제목>". */
export function mailLabel(mail: MailInfo): string {
  const from =
    mail.from === 'worker'
      ? '작업 에이전트'
      : mail.from === 'coordinator'
        ? '총괄 에이전트'
        : mail.from === 'bot'
          ? mail.fromBot
            ? `${mail.fromBot} 봇`
            : '다른 봇'
          : mail.from === 'remote'
            ? '다른 컴퓨터의 에이전트'
            : '다른 에이전트'
  const kind = MAIL_TYPES[mail.type] ?? '메일'
  const head = `${mail.urgent ? '긴급 ' : ''}${from} ${kind}`
  return mail.subject ? `${head} · ${mail.subject}` : head
}

export type BadgeTone = 'accent' | 'success' | 'warning' | 'danger' | 'neutral'
const TONES: readonly BadgeTone[] = ['accent', 'success', 'warning', 'danger', 'neutral']

/** The bot's letter (or its emoji) and a colour that stays the same for the same name. */
export function botMark(name: string, avatar: BotAvatar | undefined): { glyph: string; tone: BadgeTone } {
  let hash = 0x811c9dc5
  for (const char of name) hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193) >>> 0
  const tone = TONES[hash % TONES.length]
  if (avatar?.kind === 'emoji') return { glyph: avatar.emoji, tone }
  const trimmed = name.trim()
  const first = (Array.from(trimmed)[0] ?? '?').toUpperCase()
  // "도우미" and "도우미 2" would both be "도": keep a trailing number.
  const number = /\s(\d{1,2})$/.exec(trimmed)?.[1] ?? ''
  return { glyph: `${first}${number}`, tone }
}
