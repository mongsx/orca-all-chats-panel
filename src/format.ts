// Korean text helpers shared by the panel and its tests.

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

function startOfDay(ms: number): number {
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** "방금", "3분 전", "2시간 전", "어제", "4일 전", "11월 3일", "2025. 11. 3." */
export function relativeKo(at: number, now: number): string {
  if (!at) return '알 수 없음'
  const diff = Math.max(0, now - at)
  if (diff < MINUTE) return '방금'
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)}분 전`
  if (diff < DAY) return `${Math.floor(diff / HOUR)}시간 전`
  const days = Math.round((startOfDay(now) - startOfDay(at)) / DAY)
  if (days <= 1) return '어제'
  if (days < 7) return `${days}일 전`
  const then = new Date(at)
  if (then.getFullYear() === new Date(now).getFullYear()) {
    return `${then.getMonth() + 1}월 ${then.getDate()}일`
  }
  return `${then.getFullYear()}. ${then.getMonth() + 1}. ${then.getDate()}.`
}

/** "Home" is the bot's Home Chat. */
export function chatTitleKo(title: string, home: boolean): string {
  if (home || title === 'Home') return '홈'
  return title.trim() || '(제목 없음)'
}

/** One line of plain text: bot mentions lose their link, whitespace collapses, long text ends in "…". */
export function questionPreview(text: string | null, max = 90): string {
  if (!text) return '(아직 질문이 없어요)'
  const plain = text
    .replace(/\[Bot:\s*([^\]]*)\]\(bot:[^)]*\)/g, '@$1')
    .replace(/\[([^\]]*)\]\((?:bot|chat|https?):[^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  const chars = Array.from(plain)
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : plain
}
