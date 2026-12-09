// Worker side: shows one bot chat in Orca's window, only when the owner presses "대화 열기".
//
// No CLI command or plugin host method opens a chat, so this uses Orca's own CLI runtime client
// (the same local-CLI identity every `orca` command uses, loaded from the installed app) for
// runtime methods the CLI does not expose as commands, plus the public bot link:
//   1. `agentSession.reveal {sessionId}`: reopens the chat's tab in its bot's workspace if it was
//      closed (Orca's own sidebar does the same) and says which workspace holds it.
//   2. `orca://bot/<bot id>`: brings that bot's workspace on screen, when it is not already. Bot
//      workspaces are folder workspaces, which `worktree.activate` refuses, so the link is the only
//      way. Orca handles it late (a second Orca.exe passes it on, then the window asks the runtime
//      for the bot's Home chat) and ends by showing that Home chat, so the chat tab is chosen only
//      after the workspace is on screen AND the link has finished choosing its tab.
//   3. `session.tabs.activate {worktree, tabId, navigation: 'host'}`: asks the window to show the tab.
//      The window drops that request without a word when the workspace is not the one on screen,
//      and the method answers success either way.
//   4. Read-back: the window saves which workspace and tab it shows (`worktree.ps` isActive,
//      `session.tabs.list` activeTabId) about 150 ms after it changes. The press counts as done only
//      when both show this chat, and still do a moment later. Otherwise the panel says it failed.
// These are internal methods and may change with Orca updates; every failure is reported to the
// panel, which then tells the owner to open the bot from Orca's sidebar.
import path from 'node:path'
import type { OpenUrl } from './worker'

export type RuntimeCall = (method: string, params: Record<string, unknown>) => Promise<unknown>
export type OpenLog = (line: string) => void

const ID = /^[A-Za-z0-9_-]{1,128}$/
/** After the link is handed over, the window took up to ~0.5 s to show the workspace in tests. */
const WAIT_FOR_WORKSPACE_MS = 15_000
const WAIT_FOR_TAB_MS = 3_000
/** After the workspace shows, the link's own Home-chat choice must stay put this long. */
const SETTLE_MS = 700
const SETTLE_MAX_MS = 4_000
const CONFIRM_MS = 3_000
/** A confirmed tab must still be the one shown after this, so a late switch is caught. */
const HOLD_MS = 800
const POLL_MS = 200
const ACTIVATE_ATTEMPTS = 2
/**
 * How long each bot-link launcher may take to hand the link over. Launches that worked took
 * 0.9-5.7 s; the first launch after an Orca restart once never handed over, and a launcher started
 * while it hung went through 0.3 s after it was stopped. So a slow launcher is stopped and the
 * link sent once more. Worst case for a whole press stays under the panel's 60 s wait.
 */
const LINK_LIMITS_MS = [8_000, 12_000]

type Sleep = (ms: number) => Promise<void>
const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Loads Orca's own CLI runtime client from the installed app; null when this Orca has none. */
export async function loadRuntimeCall(resourcesDir: string | null): Promise<RuntimeCall | null> {
  if (!resourcesDir) return null
  const file = path.join(resourcesDir, 'app.asar.unpacked', 'out', 'cli', 'runtime', 'client.js')
  try {
    const url = new URL(`file:///${file.replace(/\\/g, '/').replace(/^\/+/, '')}`).href
    const mod = (await import(url)) as {
      RuntimeClient?: RuntimeClientClass
      default?: { RuntimeClient?: RuntimeClientClass }
    }
    const Client = mod.RuntimeClient ?? mod.default?.RuntimeClient
    if (typeof Client !== 'function') return null
    // This machine's own Orca, never a paired server: no pairing code, no environment.
    const client = new Client(undefined, 20_000, null, null)
    return async (method, params) => ((await client.call(method, params)) as { result?: unknown })?.result
  } catch {
    return null
  }
}

type RuntimeClientClass = new (
  userDataPath: undefined,
  timeoutMs: number,
  pairingCode: null,
  environment: null
) => { call(method: string, params: Record<string, unknown>): Promise<unknown> }

function fail(message: string, code = 'open_failed'): never {
  throw Object.assign(new Error(message), { code })
}

/** What the window last saved as shown: its workspace, and that workspace's active tab. */
export type Screen = { worktree: string | null; tab: string | null }

async function shownWorktree(call: RuntimeCall): Promise<string | null> {
  const ps = (await call('worktree.ps', {})) as { worktrees?: { worktreeId?: unknown; isActive?: unknown }[] } | null
  const row = (ps?.worktrees ?? []).find((w) => w.isActive === true)
  return typeof row?.worktreeId === 'string' ? row.worktreeId : null
}

type TabList = { activeTabId?: unknown; tabs?: { id?: unknown; type?: unknown; sessionId?: unknown }[] } | null

async function listTabs(call: RuntimeCall, worktree: string): Promise<TabList> {
  return (await call('session.tabs.list', { worktree })) as TabList
}

async function readScreen(call: RuntimeCall, worktree: string): Promise<Screen> {
  const [shown, tabs] = await Promise.all([shownWorktree(call), listTabs(call, worktree)])
  return { worktree: shown, tab: typeof tabs?.activeTabId === 'string' ? tabs.activeTabId : null }
}

const short = (id: string | null) => (id ? id.replace(/^agent-session:/, '').slice(0, 8) : '-')

export type OpenDeps = {
  call: RuntimeCall | null
  open: OpenUrl
  sleep?: Sleep
  now?: () => number
  log?: OpenLog
  /** False once a newer press started; this one then stops without touching the screen again. */
  isCurrent?: () => boolean
}

export async function openChat(
  deps: OpenDeps,
  input: { chatId?: unknown; botId?: unknown; title?: unknown }
): Promise<{ opened: true; ms: number }> {
  const { chatId, botId } = input
  if (typeof chatId !== 'string' || !ID.test(chatId) || typeof botId !== 'string' || !ID.test(botId)) {
    fail('bad chat or bot id', 'invalid_input')
  }
  const call = deps.call
  if (!call) fail('이 Orca에서는 대화를 바로 열 수 없어요.', 'unsupported')
  const sleep = deps.sleep ?? realSleep
  const now = deps.now ?? Date.now
  const started = now()
  const title = typeof input.title === 'string' ? input.title.slice(0, 40) : ''
  const log = (step: string) => deps.log?.(`[open ${chatId.slice(0, 8)}] +${now() - started}ms ${step}`)
  const stillCurrent = () => {
    if (deps.isCurrent && !deps.isCurrent()) {
      log('stopped: a newer press took over')
      fail('다른 대화를 여는 중이에요.', 'superseded')
    }
  }
  log(`press bot=${botId} title="${title}"`)

  try {
    const t0 = now()
    const revealed = (await call('agentSession.reveal', { sessionId: chatId })) as {
      ok?: unknown
      workspaceId?: unknown
      refusal?: { message?: unknown; reason?: unknown }
    } | null
    log(`reveal ok=${String(revealed?.ok)} workspace=${String(revealed?.workspaceId)} (${now() - t0}ms)`)
    if (revealed?.ok !== true || typeof revealed.workspaceId !== 'string') {
      const why = typeof revealed?.refusal?.message === 'string' ? revealed.refusal.message : '대화를 찾지 못했어요.'
      fail(why)
    }
    const worktree = revealed.workspaceId

    // The revealed tab can take a moment to be listed when it was closed.
    let tabId: string | null = null
    for (let waited = 0; ; waited += POLL_MS) {
      const tabs = await listTabs(call, worktree)
      const tab = (tabs?.tabs ?? []).find((t) => t.type === 'agent-session' && t.sessionId === chatId)
      if (tab && typeof tab.id === 'string') {
        tabId = tab.id
        break
      }
      if (waited >= WAIT_FOR_TAB_MS) break
      await sleep(POLL_MS)
    }
    log(`tab ${tabId ?? 'not listed'}`)
    if (!tabId) fail('대화 탭을 찾지 못했어요.')

    let screen = await readScreen(call, worktree)
    log(`screen before: workspace=${screen.worktree} tab=${short(screen.tab)}`)
    stillCurrent()

    if (screen.worktree !== worktree) {
      for (let attempt = 0; attempt < LINK_LIMITS_MS.length; attempt++) {
        const limit = LINK_LIMITS_MS[attempt]
        const t1 = now()
        try {
          await deps.open(`orca://bot/${botId}`, { timeoutMs: limit })
          log(`bot link handed over (${now() - t1}ms${attempt > 0 ? `, try ${attempt + 1}` : ''})`)
          break
        } catch (error) {
          const last = attempt === LINK_LIMITS_MS.length - 1
          if ((error as { code?: unknown }).code !== 'link_timeout' || last) throw error
          log(`bot link not handed over within ${limit}ms (try ${attempt + 1}); its launcher was stopped`)
          stillCurrent()
          screen = await readScreen(call, worktree)
          if (screen.worktree === worktree) {
            log('workspace came on screen anyway; no second link')
            break
          }
          log(`sending the bot link again (try ${attempt + 2}, limit ${LINK_LIMITS_MS[attempt + 1]}ms)`)
        }
      }
      for (let waited = 0; screen.worktree !== worktree; waited += POLL_MS) {
        if (waited >= WAIT_FOR_WORKSPACE_MS) {
          log(`workspace not on screen after ${WAIT_FOR_WORKSPACE_MS}ms (shown: ${screen.worktree})`)
          fail('봇 작업 공간이 화면에 뜨지 않았어요.')
        }
        await sleep(POLL_MS)
        stillCurrent()
        screen = await readScreen(call, worktree)
      }
      log(`workspace on screen, tab=${short(screen.tab)}`)
      // Let the link finish choosing its Home chat, so it cannot replace the chat chosen below.
      let stableSince = now()
      for (let waited = 0; waited < SETTLE_MAX_MS && now() - stableSince < SETTLE_MS; waited += POLL_MS) {
        await sleep(POLL_MS)
        const next = await readScreen(call, worktree)
        if (next.tab !== screen.tab || next.worktree !== screen.worktree) {
          log(`settling: workspace=${next.worktree === worktree ? 'same' : next.worktree} tab=${short(next.tab)}`)
          stableSince = now()
        }
        screen = next
      }
      stillCurrent()
    }

    for (let attempt = 1; attempt <= ACTIVATE_ATTEMPTS; attempt++) {
      const t2 = now()
      await call('session.tabs.activate', { worktree, tabId, navigation: 'host' })
      log(`activate #${attempt} answered (${now() - t2}ms)`)
      let confirmed = false
      for (let waited = 0; waited <= CONFIRM_MS; waited += POLL_MS) {
        screen = await readScreen(call, worktree)
        if (screen.worktree === worktree && screen.tab === tabId) {
          confirmed = true
          break
        }
        await sleep(POLL_MS)
      }
      if (confirmed) {
        await sleep(HOLD_MS)
        screen = await readScreen(call, worktree)
        if (screen.worktree === worktree && screen.tab === tabId) {
          log(`confirmed: chat is the tab on screen (total ${now() - started}ms)`)
          return { opened: true, ms: now() - started }
        }
        log(`shown, then replaced: workspace=${screen.worktree} tab=${short(screen.tab)}`)
      } else {
        log(`not shown after activate #${attempt}: workspace=${screen.worktree} tab=${short(screen.tab)}`)
      }
      stillCurrent()
      if (screen.worktree !== worktree) break
    }
    fail('Orca 화면이 그 대화로 바뀌지 않았어요.', 'not_confirmed')
  } catch (error) {
    const code = (error as { code?: unknown }).code
    if (code !== 'superseded') {
      log(`failed ${String(code ?? 'error')}: ${error instanceof Error ? error.message : String(error)}`)
    }
    throw error
  }
}
