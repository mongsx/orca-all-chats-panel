// The plugin's worker: the host API has no bot or chat methods, so it asks the `orca` CLI
// (`orca bot list --json`, then `orca bot chats --bot <name> --json` per bot) and merges. It adds
// each bot's picture (bot.json + Orca's bundled mascot art), each chat's agent, model and effort
// (Orca's session record, read-only), its status (Orca's agent states and the bots' "Needs you"
// items, see src/status.ts) and a one-line summary of its last answer (src/summary.ts).
import type { OrcaWorkerApi } from 'orca/worker'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { parseAvatar, readBotAvatarValue } from './avatar'
import { isMail, parseMail } from './mail'
import { cleanPrefix, RUN_PREFIX_SETTING, runChatFinder, type RunChatFinder } from './run-chats'
import { loadRuntimeCall, openChat, type RuntimeCall } from './open-chat'
import { filePinStore, pinsFilePath, type PinStore } from './pins'
import type { BotAvatar, BotInfo, ChatRow, ChatsAnswer } from './protocol'
import { orcaUserDataDir, sessionDbReader, type SessionInfo, type SessionReader } from './session-info'
import { questionPreview } from './format'
import { mailLabel } from './labels'
import { chatStatus } from './status'
import { answerSummary, NO_REPLY } from './summary'

const CLI_TIMEOUT_MS = 20_000

/**
 * Finds the `orca` executable: `ORCA_CLI_COMMAND` when it is an absolute path, next to the app, or
 * the default install. Null when none of these exists: a bare `orca` is never looked up on PATH, so
 * the worker cannot end up running some other program of that name.
 */
export function resolveOrcaCli(
  env: Record<string, string | undefined> = process.env,
  exists: (p: string) => boolean = existsSync
): string | null {
  const exe = process.platform === 'win32' ? 'orca.exe' : 'orca'
  const candidates: string[] = []
  const fromEnv = env.ORCA_CLI_COMMAND
  if (fromEnv && path.isAbsolute(fromEnv)) candidates.push(fromEnv)
  const resourcesPath = (process as { resourcesPath?: string }).resourcesPath
  if (resourcesPath) candidates.push(path.join(resourcesPath, 'bin', exe))
  candidates.push(path.join(path.dirname(process.execPath), 'resources', 'bin', exe))
  if (process.platform === 'win32' && env.LOCALAPPDATA) {
    candidates.push(path.join(env.LOCALAPPDATA, 'Programs', 'orca', 'resources', 'bin', exe))
  }
  if (process.platform === 'darwin') {
    candidates.push('/Applications/Orca.app/Contents/Resources/bin/orca')
  }
  for (const candidate of candidates) if (exists(candidate)) return candidate
  return null
}

export const CLI_NOT_FOUND_MESSAGE =
  'orca CLI를 찾지 못했어요. Orca 설치 폴더의 resources/bin에 orca가 있는지 확인하거나, ORCA_CLI_COMMAND에 그 절대 경로를 지정해 주세요. (orca CLI not found in the known install locations; set ORCA_CLI_COMMAND to its absolute path.)'

export type RunCli = (args: string[]) => Promise<unknown>

/**
 * Runs `orca <args> --json` and answers its `result`, or throws with the CLI's message. Without a
 * found CLI (null) every call fails with `cli_not_found`.
 */
export function cliRunner(cli: string | null): RunCli {
  if (!cli) {
    return async () => {
      throw Object.assign(new Error(CLI_NOT_FOUND_MESSAGE), { code: 'cli_not_found' })
    }
  }
  // A bot chat's own session would make `bot chats` answer for that bot; the worker is nobody's.
  const env = { ...process.env }
  delete env.ORCA_AGENT_SESSION_ID
  return (args) =>
    new Promise((resolve, reject) => {
      execFile(
        cli,
        [...args, '--json'],
        { timeout: CLI_TIMEOUT_MS, windowsHide: true, maxBuffer: 16 * 1024 * 1024, env },
        (error, stdout, stderr) => {
          let parsed: { ok?: boolean; result?: unknown; error?: { message?: string } } | null = null
          try {
            parsed = JSON.parse(stdout)
          } catch {
            parsed = null
          }
          if (parsed?.ok) return resolve(parsed.result)
          const message =
            parsed?.error?.message || (stderr || '').trim() || (error ? error.message : 'orca CLI failed')
          reject(Object.assign(new Error(message), { code: 'cli_failed' }))
        }
      )
    })
}

type CliBot = { name?: unknown; id?: unknown }
type CliChat = {
  id?: unknown
  title?: unknown
  lastActivityAt?: unknown
  lastAsked?: unknown
  lastSaid?: unknown
  home?: unknown
  closed?: unknown
}

export type ListDeps = {
  /** Model and effort per chat id. */
  sessions?: SessionReader
  /** Bot name -> picture. */
  avatars?: (run: RunCli) => Promise<Map<string, BotAvatar>>
  /** Chat ids that are run chats of the automations the user chose to hide (see src/run-chats.ts). */
  runChats?: RunChatFinder
  /** The `runChatPromptPrefix` setting, cleaned; null (the default) hides nothing. */
  runChatPrefix?: () => Promise<string | null>
  /**
   * The full text of each answered chat's last answer, by chat id (null when it could not be read).
   * Without it the summary comes from `orca bot chats`'s `lastSaid`, which has its line breaks
   * folded away and is cut at 200 characters.
   */
  answers?: AnswerTexts
}

/** One answered chat whose answer text is wanted; `lastSaid` says when it changed. */
export type AnswerRequest = { chatId: string; lastActivityAt: number; lastSaid: string }
export type AnswerTexts = (run: RunCli, chats: readonly AnswerRequest[]) => Promise<Map<string, string | null>>

/** What `orca agent list` says per chat id: its agent and state. Null when it could not be read. */
async function readAgents(run: RunCli): Promise<Map<string, { agent: string | null; state: string | null }> | null> {
  try {
    const listed = (await run(['agent', 'list'])) as {
      agents?: { orcaSessionId?: unknown; agent?: unknown; state?: unknown }[]
    } | null
    const byId = new Map<string, { agent: string | null; state: string | null }>()
    for (const row of listed?.agents ?? []) {
      if (typeof row.orcaSessionId !== 'string') continue
      byId.set(row.orcaSessionId, {
        agent: typeof row.agent === 'string' ? row.agent : null,
        state: typeof row.state === 'string' ? row.state : null
      })
    }
    return byId
  } catch {
    return null
  }
}

/**
 * Chat ids that own an item in the bot's "Needs you" (`status: needs_you`, an open question to the
 * user). Read-only: `orca bot item list` only lists.
 */
async function readNeedsYou(run: RunCli, bot: string): Promise<Set<string>> {
  const listed = (await run(['bot', 'item', 'list', '--bot', bot, '--status', 'needs_you', '--limit', '100'])) as {
    items?: { status?: unknown; chat?: { id?: unknown } | null }[]
  } | null
  const ids = new Set<string>()
  for (const item of listed?.items ?? []) {
    if (item.status === 'needs_you' && typeof item.chat?.id === 'string') ids.add(item.chat.id)
  }
  return ids
}

const BOT_ID = /^[A-Za-z0-9_-]{1,128}$/

/** Reads every bot's chats and merges them, newest first, skipping closed ones. */
export async function listAllChats(run: RunCli, now = Date.now(), deps: ListDeps = {}): Promise<ChatsAnswer> {
  const avatarsPromise = (deps.avatars ?? (async () => new Map<string, BotAvatar>()))(run).catch(
    () => new Map<string, BotAvatar>()
  )
  const agentsPromise = readAgents(run)
  const listed = (await run(['bot', 'list'])) as { bots?: CliBot[] } | null
  const failedBots: ChatsAnswer['failedBots'] = []
  const botRows = (listed?.bots ?? [])
    .map((bot) => ({
      name: typeof bot.name === 'string' ? bot.name : '',
      id: typeof bot.id === 'string' && BOT_ID.test(bot.id) ? bot.id : null
    }))
    .filter((bot) => {
      if (bot.name === '') return false
      // The name goes to the CLI as the value of `--bot`; one starting with "-" could be read as
      // an option instead, so that bot is reported, not asked about.
      if (!bot.name.startsWith('-')) return true
      failedBots.push({ bot: bot.name, message: '이름이 "-"로 시작해서 읽지 않았어요.' })
      return false
    })
  const names = botRows.map((bot) => bot.name)
  const chats: ChatRow[] = []
  const lastSaid = new Map<string, string>()
  const needsYou = new Set<string>()
  const itemFailures: string[] = []
  await Promise.all(
    names.map(async (bot) => {
      const items = readNeedsYou(run, bot).then(
        (ids) => ids.forEach((id) => needsYou.add(id)),
        () => void itemFailures.push(bot)
      )
      try {
        const answer = (await run(['bot', 'chats', '--bot', bot])) as { chats?: CliChat[] } | null
        for (const chat of answer?.chats ?? []) {
          if (chat.closed === true || typeof chat.id !== 'string') continue
          if (typeof chat.lastSaid === 'string' && chat.lastSaid !== '') lastSaid.set(chat.id, chat.lastSaid)
          chats.push({
            key: `${bot}:${chat.id}`,
            bot,
            chatId: chat.id,
            title: typeof chat.title === 'string' ? chat.title : '',
            home: chat.home === true,
            lastActivityAt: typeof chat.lastActivityAt === 'number' ? chat.lastActivityAt : 0,
            lastAsked: typeof chat.lastAsked === 'string' ? chat.lastAsked : null,
            answered: typeof chat.lastSaid === 'string' && chat.lastSaid !== '',
            status: 'done',
            summary: null,
            agent: null,
            model: null,
            effort: null,
            mail: null,
            runChat: false
          })
        }
      } catch (error) {
        failedBots.push({ bot, message: error instanceof Error ? error.message : String(error) })
      }
      await items
    })
  )
  const infos = await (deps.sessions ?? (async () => new Map<string, SessionInfo>()))(
    chats.map((chat) => chat.chatId)
  ).catch(() => new Map<string, SessionInfo>())
  for (const chat of chats) {
    const info = infos.get(chat.chatId)
    if (info) Object.assign(chat, info)
  }
  const agents = await agentsPromise
  const statusIssues: string[] = []
  if (!agents) statusIssues.push('Orca의 대화 상태를 읽지 못해서, 답이 아직 없는 대화를 작업 중으로 보여요.')
  if (itemFailures.length > 0) {
    itemFailures.sort((a, b) => a.localeCompare(b))
    statusIssues.push(`이 봇의 "Needs you" 항목을 읽지 못했어요: ${itemFailures.join(', ')}.`)
  }
  for (const chat of chats) {
    // Without the session record, `orca agent list` still says which agent each chat runs on.
    const listedAgent = agents?.get(chat.chatId)
    chat.agent ??= listedAgent?.agent ?? null
    chat.status = chatStatus({
      agentState: agents ? (listedAgent?.state ?? null) : undefined,
      needsYou: needsYou.has(chat.chatId),
      fallbackWorking: !chat.answered && !!chat.lastAsked
    })
  }
  const prefix = await (deps.runChatPrefix ?? (async () => null))().catch(() => null)
  const runChats = await (deps.runChats ?? (async () => new Set<string>()))(run, chats, botRows, prefix).catch(
    () => new Set<string>()
  )
  for (const chat of chats) chat.runChat = runChats.has(chat.chatId)
  await describeMail(run, chats, botRows)
  await addSummaries(run, chats, lastSaid, deps.answers)
  const avatars = await avatarsPromise
  const bots: BotInfo[] = botRows.map((bot) => ({
    name: bot.name,
    id: bot.id,
    avatar: avatars.get(bot.name) ?? { kind: 'none' }
  }))
  chats.sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  failedBots.sort((a, b) => a.bot.localeCompare(b.bot))
  return { chats, bots, failedBots, botCount: names.length, fetchedAt: now, pinned: null, statusIssues }
}

/**
 * The answer with the user's pins, after dropping pins whose chats this round no longer lists.
 * Bots that failed to read keep their pins (see `prunePins`); a pins file that cannot be read
 * leaves the list as it is and says why.
 */
export async function withPins(answer: ChatsAnswer, store: PinStore, startedAt: number): Promise<ChatsAnswer> {
  const failed = new Set(answer.failedBots.map((f) => f.bot))
  try {
    const pins = await store.prune({
      startedAt,
      chats: answer.chats,
      readBots: answer.bots.map((bot) => bot.name).filter((name) => !failed.has(name)),
      complete: failed.size === 0
    })
    return { ...answer, pinned: pins.map((pin) => pin.chatId) }
  } catch (error) {
    return { ...answer, pinned: null, pinsError: error instanceof Error ? error.message : String(error) }
  }
}

export async function setPin(store: PinStore, input: { bot?: unknown; chatId?: unknown; pinned?: unknown }) {
  if (typeof input?.bot !== 'string' || typeof input.chatId !== 'string' || typeof input.pinned !== 'boolean') {
    throw Object.assign(new Error('bad pin'), { code: 'invalid_input' })
  }
  const pins = await store.set(input.bot, input.chatId, input.pinned)
  return { pinned: pins.map((pin) => pin.chatId) }
}

/**
 * The card's one line per answered chat: from the last answer's full text when `answers` can read
 * it, else from `lastSaid`. A bot that answered agent mail by mail leaves "NO_REPLY" in the chat
 * (Orca hides it); the card says so and names what came in, instead of showing an older reply.
 */
async function addSummaries(
  run: RunCli,
  chats: ChatRow[],
  lastSaid: ReadonlyMap<string, string>,
  answers: AnswerTexts | undefined
): Promise<void> {
  const answered = chats.filter((chat) => chat.answered)
  const texts = await (answers ?? (async () => new Map<string, string | null>()))(
    run,
    answered.map((chat) => ({ chatId: chat.chatId, lastActivityAt: chat.lastActivityAt, lastSaid: lastSaid.get(chat.chatId) ?? '' }))
  ).catch(() => new Map<string, string | null>())
  for (const chat of answered) {
    const text = texts.get(chat.chatId)
    if (text?.trim() === NO_REPLY) {
      const came = chat.mail ? mailLabel(chat.mail) : questionPreview(chat.lastAsked, 60)
      chat.summary = `채팅에는 답하지 않았어요 · 받은 것: ${came}`
    } else {
      chat.summary = answerSummary(text) ?? answerSummary(lastSaid.get(chat.chatId))
    }
  }
}

/**
 * For chats whose last question is agent mail, who sent it and its subject. `orca bot chats` folds
 * line breaks and cuts at 200 characters (often before the subject), so the mail is read whole with
 * `orca agent read`; only the parsed sender, type and subject are kept.
 */
async function describeMail(
  run: RunCli,
  chats: ChatRow[],
  bots: readonly { name: string; id: string | null }[]
): Promise<void> {
  const names = new Map<string, string>()
  for (const chat of chats) names.set(chat.chatId, chat.bot)
  for (const bot of bots) if (bot.id) names.set(bot.id, bot.name)
  await Promise.all(
    chats
      .filter((chat) => isMail(chat.lastAsked))
      .map(async (chat) => {
        let text: string | null = null
        try {
          const read = (await run(['agent', 'read', `orca_session_id:${chat.chatId}`, '--limit', '100'])) as {
            entries?: { kind?: unknown; role?: unknown; text?: unknown }[]
          } | null
          const asked = (read?.entries ?? []).filter((e) => e.kind === 'message' && e.role === 'user')
          const last = asked[asked.length - 1]?.text
          if (typeof last === 'string' && isMail(last)) text = last
        } catch {
          // Fall back to the folded preview below.
        }
        chat.mail = parseMail(text ?? chat.lastAsked ?? '', names)
      })
  )
}

/** Bot name -> picture, from each bot home folder Orca lists (`worktree ps`, `botHome: true`). */
export function avatarLoader(): (run: RunCli) => Promise<Map<string, BotAvatar>> {
  return async (run) => {
    const ps = (await run(['worktree', 'ps'])) as {
      worktrees?: { bot?: unknown; botHome?: unknown; path?: unknown }[]
    } | null
    const result = new Map<string, BotAvatar>()
    for (const row of ps?.worktrees ?? []) {
      if (row.botHome !== true || typeof row.bot !== 'string' || typeof row.path !== 'string') continue
      result.set(row.bot, parseAvatar(readBotAvatarValue(row.path)))
    }
    return result
  }
}

/**
 * The text of a chat's last answer: its newest assistant message, when that comes after the newest
 * question in the read window. Null when there is none (the summary then falls back to `lastSaid`).
 */
export async function lastAnswerText(run: RunCli, chatId: unknown): Promise<string | null> {
  if (typeof chatId !== 'string' || !BOT_ID.test(chatId)) {
    throw Object.assign(new Error('bad chat id'), { code: 'invalid_input' })
  }
  const read = (await run(['agent', 'read', `orca_session_id:${chatId}`, '--limit', '40'])) as {
    entries?: { kind?: unknown; role?: unknown; text?: unknown }[]
  } | null
  let lastUser = -1
  let lastAnswer = -1
  const entries = read?.entries ?? []
  entries.forEach((entry, index) => {
    if (entry.kind !== 'message') return
    if (entry.role === 'user') lastUser = index
    if (entry.role === 'assistant' && typeof entry.text === 'string' && entry.text.trim() !== '') lastAnswer = index
  })
  return lastAnswer > lastUser ? (entries[lastAnswer].text as string) : null
}

const ANSWER_READS_AT_ONCE = 6

/**
 * Reads each answered chat's last answer with `orca agent read` (about half a second each, six at
 * a time), and remembers it until the chat changes (new activity or a new `lastSaid`), so the
 * 1-minute refresh reads only chats that moved. A read that fails is remembered too and tried again
 * when the chat changes.
 */
export function answerTextReader(read: typeof lastAnswerText = lastAnswerText): AnswerTexts {
  const cache = new Map<string, { stamp: string; text: string | null }>()
  return async (run, chats) => {
    const result = new Map<string, string | null>()
    const todo: AnswerRequest[] = []
    for (const chat of chats) {
      const stamp = `${chat.lastActivityAt}|${chat.lastSaid}`
      const known = cache.get(chat.chatId)
      if (known && known.stamp === stamp) result.set(chat.chatId, known.text)
      else todo.push(chat)
    }
    let next = 0
    const lane = async () => {
      while (next < todo.length) {
        const chat = todo[next++]
        let text: string | null = null
        try {
          text = await read(run, chat.chatId)
        } catch {
          text = null
        }
        cache.set(chat.chatId, { stamp: `${chat.lastActivityAt}|${chat.lastSaid}`, text })
        result.set(chat.chatId, text)
      }
    }
    await Promise.all(Array.from({ length: Math.min(ANSWER_READS_AT_ONCE, todo.length) }, lane))
    const wanted = new Set(chats.map((chat) => chat.chatId))
    for (const id of cache.keys()) if (!wanted.has(id)) cache.delete(id)
    return result
  }
}

/** Orca's `resources` folder, from the CLI's path (`<resources>/bin/orca`). */
export function resourcesDirFor(cli: string | null, exists: (p: string) => boolean = existsSync): string | null {
  if (cli && path.isAbsolute(cli)) {
    const dir = path.dirname(path.dirname(cli))
    if (exists(path.join(dir, 'app.asar.unpacked'))) return dir
  }
  const resourcesPath = (process as { resourcesPath?: string }).resourcesPath
  return resourcesPath && exists(resourcesPath) ? resourcesPath : null
}

/** `timeoutMs`: how long the launcher may take to hand the link over before it is stopped. */
export type OpenUrl = (url: string, options?: { timeoutMs?: number }) => Promise<void>

/**
 * Orca starts plugin workers as plain Node (ELECTRON_RUN_AS_NODE=1). A child that inherits that
 * variable starts Orca.exe as plain Node too: it treats the link as a script path, fails with
 * "Cannot find module" and exits 1, and the window never hears of the link. So the link's child
 * gets the worker's environment without the variables that change how Electron starts.
 */
const ELECTRON_START_VARS = ['ELECTRON_RUN_AS_NODE', 'ELECTRON_NO_ATTACH_CONSOLE', 'NODE_OPTIONS', 'NODE_CHANNEL_FD']

export function linkLaunchEnv(env: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(env)) {
    if (!ELECTRON_START_VARS.includes(key.toUpperCase())) out[key] = value
  }
  // Orca's own startup trace: one "[bootstrap]"/"[startup]" line per step on stderr. Orca's code says
  // it never changes startup; it tells how far a launcher got when it does not hand the link over.
  out.ORCA_STARTUP_DIAGNOSTICS = '1'
  return out
}

/** Exit codes of a launch that handed its link over: 3 = another Orca already runs and took it. */
const LINK_HANDED_OVER = new Set([0, 3])
const LINK_TIMEOUT_MS = 15_000

type ExecFileLike = (
  file: string,
  args: string[],
  options: { timeout: number; windowsHide: boolean; env: Record<string, string | undefined> },
  done: (error: (Error & { code?: unknown; killed?: boolean }) | null, stdout: string, stderr: string) => void
) => unknown

/** The launcher's last few startup-trace lines, shortened for the log. */
export function lastStartupSteps(stderr: string, count = 3): string {
  const steps = String(stderr || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('['))
  return steps.length === 0 ? 'none' : steps.slice(-count).map((line) => line.slice(0, 160)).join(' | ')
}

/** Hands an orca:// link to the running Orca: its own executable on Windows, the OS opener elsewhere. */
export function urlOpener(
  resourcesDir: string | null,
  run: ExecFileLike = execFile as unknown as ExecFileLike,
  exists: (p: string) => boolean = existsSync,
  now: () => number = Date.now
): OpenUrl {
  return (url, options) =>
    new Promise((resolve, reject) => {
      let file = process.platform === 'darwin' ? 'open' : 'xdg-open'
      if (process.platform === 'win32') {
        file = resourcesDir ? path.join(path.dirname(resourcesDir), 'Orca.exe') : ''
        if (!file || !exists(file)) {
          reject(Object.assign(new Error('Orca 실행 파일을 찾지 못했어요'), { code: 'not_found' }))
          return
        }
      }
      const timeout = options?.timeoutMs ?? LINK_TIMEOUT_MS
      const env = linkLaunchEnv()
      const stripped = ELECTRON_START_VARS.filter((key) => process.env[key] !== undefined)
      console.log(`[link] ${url} via ${file}${stripped.length ? ` (left out ${stripped.join(', ')})` : ''}, limit ${timeout}ms`)
      const started = now()
      // On timeout Node stops the launcher (TerminateProcess on Windows), so the caller can start a
      // fresh launcher for the same link right away.
      run(file, [url], { timeout, windowsHide: true, env }, (error, _stdout, stderr) => {
        const ms = now() - started
        if (error?.killed) {
          console.log(`[link] launcher stopped after ${ms}ms without handing the link over; last startup steps: ${lastStartupSteps(stderr)}`)
          reject(Object.assign(new Error('Orca가 봇 링크를 제때 받지 못했어요.'), { code: 'link_timeout' }))
          return
        }
        const code = error ? error.code : 0
        console.log(`[link] launcher exited code=${String(code)} after ${ms}ms`)
        if (typeof code === 'number' && LINK_HANDED_OVER.has(code)) return resolve()
        console.log(`[link] last startup steps: ${lastStartupSteps(stderr)}`)
        const why = String(stderr || '').split(/\r?\n/).find((line) => line.includes('Error')) ?? String(code)
        reject(Object.assign(new Error(`Orca가 봇 링크를 받지 못했어요 (${why}).`), { code: 'link_failed' }))
      })
    })
}

export default function activate(orca: OrcaWorkerApi): void {
  const cli = resolveOrcaCli()
  const run = cliRunner(cli)
  const resourcesDir = resourcesDirFor(cli)
  const userData = orcaUserDataDir()
  const deps: ListDeps = {
    sessions: sessionDbReader(userData ? path.join(userData, 'agent-session-domain.db') : null),
    avatars: avatarLoader(),
    runChats: runChatFinder((line) => console.log(line)),
    runChatPrefix: async () => cleanPrefix(await orca.settings.get(RUN_PREFIX_SETTING)),
    answers: answerTextReader()
  }
  const open = urlOpener(resourcesDir)
  const pins = filePinStore(pinsFilePath())
  // Two panels (or a refresh during auto-refresh) share one round of CLI calls.
  let inFlight: Promise<ChatsAnswer> | null = null
  orca.panels.handle('chats.list', () => {
    const startedAt = Date.now()
    inFlight ??= listAllChats(run, startedAt, deps)
      .then((answer) => withPins(answer, pins, startedAt))
      .finally(() => {
        inFlight = null
      })
    return inFlight
  })
  orca.panels.handle('chat.pin', (input) => setPin(pins, input))
  let runtimeCall: Promise<RuntimeCall | null> | null = null
  // Only the newest press may move the screen; an older one still running stops at its next step.
  let latestPress = 0
  orca.panels.handle('chat.open', async (input) => {
    const press = ++latestPress
    runtimeCall ??= loadRuntimeCall(resourcesDir)
    return openChat(
      { call: await runtimeCall, open, log: (line) => console.log(line), isCurrent: () => press === latestPress },
      input
    )
  })
}
