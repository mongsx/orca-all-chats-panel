// The card's one-line summary of the agent's last answer, made from the answer's own text: no model
// call. The first meaningful prose line (headings, rules, tables and code left out), Markdown
// stripped, its first sentence (two when the first is only a word or two), cut to one line.
import { mailLabel } from './labels'
import { isMail, parseMail } from './mail'

const DEFAULT_MAX = 100
/** What a bot writes in the chat when it has nothing to say there (Orca hides it). */
export const NO_REPLY = 'NO_REPLY'
/** A first sentence shorter than this ("네.", "됩니다.") takes the next one along. */
const SHORT_SENTENCE = 12

/** Inline Markdown to plain text. */
export function stripInline(line: string): string {
  return (
    line
      // Images keep their alt text, links their text; bot mentions read "@name".
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[Bot:\s*([^\]]*)\]\([^)]*\)/g, '@$1')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<((?:https?|mailto):[^>\s]+)>/g, '$1')
      .replace(/<\/?[A-Za-z][^>]*>/g, '')
      .replace(/`+([^`]*)`+/g, '$1')
      .replace(/(\*\*|__)(.+?)\1/g, '$2')
      .replace(/~~(.+?)~~/g, '$1')
      .replace(/(^|[^\w*])\*(?!\s)([^*]+?)\*(?!\w)/g, '$1$2')
      .replace(/(^|[^\w])_(?!\s)([^_]+?)_(?!\w)/g, '$1$2')
      .replace(/\s+/g, ' ')
      .trim()
  )
}

type Line = { text: string; heading: boolean }

/** The text's lines that carry words, with block Markdown taken off; code blocks and tables left out. */
function contentLines(text: string): Line[] {
  const lines: Line[] = []
  let fence: string | null = null
  for (const raw of text.split(/\r?\n/)) {
    const trimmed = raw.trim()
    const fenceMark = /^(`{3,}|~{3,})/.exec(trimmed)?.[1]
    if (fence) {
      if (fenceMark && fenceMark[0] === fence[0] && fenceMark.length >= fence.length) fence = null
      continue
    }
    if (fenceMark) {
      fence = fenceMark
      continue
    }
    if (trimmed === '' || /^([-*_])(\s*\1){2,}$/.test(trimmed) || trimmed.startsWith('|')) continue
    const heading = /^#{1,6}\s/.test(trimmed)
    const body = trimmed
      .replace(/^#{1,6}\s+/, '')
      .replace(/^(>\s?)+/, '')
      .replace(/^([-*+]|\d{1,3}[.)])\s+/, '')
      .replace(/^\[[ xX]\]\s+/, '')
    // A list number can sit inside bold ("**1. 질문?**"), so it is taken off again after stripping.
    const plain = stripInline(body).replace(/^\d{1,3}[.)]\s+/, '')
    if (/[\p{L}\p{N}]/u.test(plain)) lines.push({ text: plain, heading })
  }
  return lines
}

/**
 * The first sentence, or the first two when the first is very short or a question (answers often
 * restate the question first: "상자가 저절로 닫히나요? 네, 저절로 닫혀요.").
 */
function firstSentence(line: string): string {
  const ends = [...line.matchAll(/[.!?。！？](?=\s|$)/g)].map((m) => (m.index ?? 0) + 1)
  if (ends.length === 0) return line
  const first = line.slice(0, ends[0]).trim()
  if (Array.from(first).length >= SHORT_SENTENCE && !/[?？]$/.test(first)) return first
  return line.slice(0, ends[1] ?? line.length).trim()
}

/** Cuts to `max` characters (whole characters, never half an emoji), ending in "…". */
export function oneLine(text: string, max = DEFAULT_MAX): string {
  const chars = Array.from(text.replace(/\s+/g, ' ').trim())
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : chars.join('')
}

/**
 * The summary of one answer, or null when it has no words. Agent mail at the top reads
 * "작업 에이전트 보고 · <제목>", as the old question preview did.
 */
export function answerSummary(text: string | null | undefined, max = DEFAULT_MAX): string | null {
  if (!text || !text.trim() || text.trim() === NO_REPLY) return null
  if (isMail(text)) {
    const mail = parseMail(text)
    if (mail) return oneLine(mailLabel(mail), max)
  }
  const lines = contentLines(text)
  // Prose first: a heading ("## 결과", "### 1. …") names a part, the line under it says what happened.
  const chosen = lines.find((line) => !line.heading) ?? lines[0]
  if (!chosen) return null
  return oneLine(firstSentence(chosen.text), max)
}
