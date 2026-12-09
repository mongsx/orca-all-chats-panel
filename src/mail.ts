// Agent mail that lands in a bot chat, as Orca writes it (orchestration message text, Orca 1.4.285):
//
//   ──── From: <sender label>[ [URGENT]| [HIGH]][ [LEGACY …]] (<type>) ────
//   Subject: <subject>
//   <body>
//   [Payload: …]  [Reply: …]
//   ────────────────────────────────────────────────────────────
//
// The sender label is `<HANDLE IN CAPITALS> (<handle>)` (handles: `structworker_<uuid>` and
// `dispatch:<id>` for workers, `run:<id>` for a Run's coordinator, `orca_session_id:<id>` for a chat,
// `bot:<name>`), or for mail from another computer `<bot name> on <computer>` / `an agent on
// <computer>`. Types: status, dispatch, worker_done, merge_ready, escalation, handoff, decision_gate,
// question (and Orca's own heartbeat). Only what the panel shows is kept: never handles or ids.
import type { MailInfo } from './protocol'

const HEADER =
  /^─{4} From: (.+?)( \[(?:URGENT|HIGH)\])?( \[LEGACY[^\]]*\])* \(([a-z_]+)\) ─{4}/

export function isMail(text: string | null | undefined): boolean {
  return typeof text === 'string' && /^─{4} From: /.test(text.trimStart())
}

/**
 * Reads a mail's sender, type, priority and subject. `names` maps chat ids and bot ids to bot names,
 * so mail from another bot is named after that bot. Null for anything that is not this form.
 */
export function parseMail(text: string, names: ReadonlyMap<string, string> = new Map()): MailInfo | null {
  const trimmed = text.trimStart()
  const header = HEADER.exec(trimmed)
  if (!header) return null
  const [, label, priority, , type] = header
  // The subject is the next line; text with its line breaks folded away has no reliable end.
  const rest = trimmed.slice(header[0].length)
  const subjectLine = /^\r?\n[ \t]*Subject: ?([^\r\n]*)/.exec(rest)
  const subject = subjectLine ? subjectLine[1].trim() || null : null
  return {
    ...sender(label, names),
    type,
    urgent: priority !== undefined,
    subject
  }
}

const ID_LIKE = /^[0-9a-f]{8}-[0-9a-f]{4}-/i

function sender(label: string, names: ReadonlyMap<string, string>): Pick<MailInfo, 'from' | 'fromBot'> {
  const own = /^(.+) \((.+)\)$/.exec(label)
  if (own && own[1] === own[2].toUpperCase()) {
    const handle = own[2]
    if (/^structworker_/i.test(handle) || handle.startsWith('dispatch:')) return { from: 'worker', fromBot: null }
    if (handle.startsWith('run:')) return { from: 'coordinator', fromBot: null }
    if (handle.startsWith('bot:')) {
      const value = handle.slice(4)
      const name = names.get(value) ?? (ID_LIKE.test(value) ? null : value)
      return { from: 'bot', fromBot: name || null }
    }
    if (handle.startsWith('orca_session_id:')) {
      const bot = names.get(handle.slice('orca_session_id:'.length))
      return bot ? { from: 'bot', fromBot: bot } : { from: 'agent', fromBot: null }
    }
    return { from: 'agent', fromBot: null }
  }
  const remote = /^(.+) on (.+)$/.exec(label)
  if (remote) {
    return remote[1] === 'an agent' ? { from: 'remote', fromBot: null } : { from: 'bot', fromBot: remote[1] }
  }
  return { from: 'agent', fromBot: null }
}
