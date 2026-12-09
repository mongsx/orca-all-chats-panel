import { assert, test } from 'orca/testing'
import { loadRuntimeCall, openChat, type RuntimeCall } from './open-chat'
import { resolveOrcaCli, resourcesDirFor } from './worker'

const W1 = 'folder:w1'
const TAB = 'agent-session:c1'

/**
 * A fake Orca window. `shown` is the workspace on screen and `active` each workspace's active
 * tab, as `worktree.ps` and `session.tabs.list` report them. Like the real window, a tab focus
 * request for a workspace that is not on screen is dropped, and still answered with success.
 */
function fakes(opts: {
  shown?: string
  /** What the bot link does: show the workspace (with its Home tab) after this many polls, or never. */
  linkShowsAfter?: number | null
  /** The link's Home chat replaces the shown tab this many polls after the workspace appears. */
  homeLandsAfter?: number
  /** The first activate requests are dropped even on screen (the window has not got the tab yet). */
  dropActivates?: number
  listsTabAfter?: number
  /** The first this many launchers never hand the link over: they use up their limit and are stopped. */
  hungLaunches?: number
  /** A hung launcher's link still reaches the window (it hung after handing it over). */
  hungLinkLands?: boolean
}) {
  const calls: string[] = []
  const state = { shown: opts.shown ?? 'folder:other', active: { [W1]: 'agent-session:home' } as Record<string, string> }
  let linkCountdown: number | null = null
  let homeCountdown: number | null = null
  let dropped = opts.dropActivates ?? 0
  let listsTabIn = opts.listsTabAfter ?? 0
  const tick = () => {
    if (linkCountdown !== null && linkCountdown-- <= 0) {
      linkCountdown = null
      state.shown = W1
      homeCountdown = opts.homeLandsAfter ?? 0
    }
    if (homeCountdown !== null && homeCountdown-- <= 0) {
      homeCountdown = null
      state.active[W1] = 'agent-session:home'
    }
  }
  const call: RuntimeCall = async (method, params) => {
    if (method !== 'worktree.ps' && method !== 'session.tabs.list') calls.push(`${method} ${JSON.stringify(params)}`)
    if (method === 'agentSession.reveal') return { ok: true, workspaceId: W1, sessionId: params.sessionId }
    if (method === 'worktree.ps') {
      tick()
      return { worktrees: [{ worktreeId: W1, isActive: state.shown === W1 }, { worktreeId: 'folder:other', isActive: state.shown === 'folder:other' }] }
    }
    if (method === 'session.tabs.list') {
      const listed = listsTabIn-- <= 0
      return {
        activeTabId: state.active[params.worktree as string] ?? null,
        tabs: [
          { id: 'agent-session:home', type: 'agent-session', sessionId: 'home' },
          ...(listed ? [{ id: TAB, type: 'agent-session', sessionId: 'c1' }] : [])
        ]
      }
    }
    if (method === 'session.tabs.activate') {
      if (state.shown === params.worktree && dropped-- <= 0) state.active[params.worktree as string] = params.tabId as string
      return { tabs: [] }
    }
    return {}
  }
  let clock = 0
  let hung = opts.hungLaunches ?? 0
  const limits: (number | undefined)[] = []
  const open = async (url: string, options?: { timeoutMs?: number }) => {
    calls.push(`open ${url}`)
    limits.push(options?.timeoutMs)
    if (hung-- > 0) {
      clock += options?.timeoutMs ?? 15_000
      if (opts.hungLinkLands) linkCountdown = 0
      throw Object.assign(new Error('Orca가 봇 링크를 제때 받지 못했어요.'), { code: 'link_timeout' })
    }
    linkCountdown = opts.linkShowsAfter === null ? null : (opts.linkShowsAfter ?? 0)
  }
  const sleep = async (ms: number) => {
    clock += ms
  }
  const lines: string[] = []
  return { calls, call, open, sleep, now: () => clock, log: (l: string) => lines.push(l), lines, state, limits }
}

const ACTIVATE = `session.tabs.activate {"worktree":"${W1}","tabId":"${TAB}","navigation":"host"}`

test('another bot: link, wait for its workspace and Home chat, then show the tab and confirm it', async () => {
  const f = fakes({ linkShowsAfter: 6, homeLandsAfter: 2 })
  const result = await openChat(f, { chatId: 'c1', botId: 'b1', title: '질문' })
  assert.equal(result.opened, true)
  assert.deepEqual(f.calls, ['agentSession.reveal {"sessionId":"c1"}', 'open orca://bot/b1', ACTIVATE])
  assert.equal(f.state.active[W1], TAB)
  assert.ok(f.lines.some((l) => l.includes('confirmed')))
  assert.ok(f.lines[0].includes('title="질문"'))
})

test('the bot on screen: no link, straight to the tab', async () => {
  const f = fakes({ shown: W1 })
  await openChat(f, { chatId: 'c1', botId: 'b1' })
  assert.deepEqual(f.calls, ['agentSession.reveal {"sessionId":"c1"}', ACTIVATE])
})

test('waits longer than the old 6 seconds for a slow bot link', async () => {
  const f = fakes({ linkShowsAfter: 50 }) // 50 polls of 200 ms = 10 s
  const result = await openChat(f, { chatId: 'c1', botId: 'b1' })
  assert.equal(result.opened, true)
})

test('fails, without claiming success, when the bot never comes on screen', async () => {
  const f = fakes({ linkShowsAfter: null })
  await assert.rejects(openChat(f, { chatId: 'c1', botId: 'b1' }), /봇 작업 공간이 화면에 뜨지 않았어요/)
  assert.ok(!f.calls.some((c) => c.startsWith('session.tabs.activate')))
})

test('a dropped focus request is retried once, then reported as a failure', async () => {
  const once = fakes({ shown: W1, dropActivates: 1 })
  await openChat(once, { chatId: 'c1', botId: 'b1' })
  assert.deepEqual(once.calls.filter((c) => c === ACTIVATE).length, 2)

  const always = fakes({ shown: W1, dropActivates: 99 })
  await assert.rejects(openChat(always, { chatId: 'c1', botId: 'b1' }), (error: unknown) => {
    assert.equal((error as { code?: string }).code, 'not_confirmed')
    return true
  })
})

test('a closed tab that is listed a moment after reveal still opens', async () => {
  const f = fakes({ shown: W1, listsTabAfter: 3 })
  assert.equal((await openChat(f, { chatId: 'c1', botId: 'b1' })).opened, true)
})

test('a newer press stops an older one before it touches the screen again', async () => {
  const f = fakes({ linkShowsAfter: 5 })
  let current = true
  const sleep = async (ms: number) => {
    await f.sleep(ms)
    current = false
  }
  await assert.rejects(openChat({ ...f, sleep, isCurrent: () => current }, { chatId: 'c1', botId: 'b1' }), (error: unknown) => {
    assert.equal((error as { code?: string }).code, 'superseded')
    return true
  })
  assert.ok(!f.calls.some((c) => c.startsWith('session.tabs.activate')))
})

test('a bot link whose launcher hangs is stopped and sent once more, and the chat opens', async () => {
  const f = fakes({ hungLaunches: 1, linkShowsAfter: 2 })
  const result = await openChat(f, { chatId: 'c1', botId: 'b1' })
  assert.equal(result.opened, true)
  assert.deepEqual(f.calls, ['agentSession.reveal {"sessionId":"c1"}', 'open orca://bot/b1', 'open orca://bot/b1', ACTIVATE])
  assert.deepEqual(f.limits, [8_000, 12_000])
  assert.ok(f.lines.some((l) => l.includes('not handed over within 8000ms (try 1)')))
  assert.ok(f.lines.some((l) => l.includes('sending the bot link again (try 2')))
  assert.ok(f.lines.some((l) => l.includes('bot link handed over') && l.includes('try 2')))
})

test('no second link when the stopped launcher had already brought the bot on screen', async () => {
  const f = fakes({ hungLaunches: 1, hungLinkLands: true })
  assert.equal((await openChat(f, { chatId: 'c1', botId: 'b1' })).opened, true)
  assert.equal(f.calls.filter((c) => c.startsWith('open ')).length, 1)
  assert.ok(f.lines.some((l) => l.includes('came on screen anyway')))
})

test('two hung launchers: the press fails as a failure, after a bounded wait', async () => {
  const f = fakes({ hungLaunches: 2 })
  await assert.rejects(openChat(f, { chatId: 'c1', botId: 'b1' }), (error: unknown) => {
    assert.equal((error as { code?: string }).code, 'link_timeout')
    return true
  })
  assert.ok(!f.calls.some((c) => c.startsWith('session.tabs.activate')))
  assert.ok(f.now() <= 25_000)
})

test('a newer press during the retry stops the old one before a second link', async () => {
  const f = fakes({ hungLaunches: 1 })
  let current = true
  const open = async (url: string, options?: { timeoutMs?: number }) => {
    current = false
    return f.open(url, options)
  }
  await assert.rejects(openChat({ ...f, open, isCurrent: () => current }, { chatId: 'c1', botId: 'b1' }), (error: unknown) => {
    assert.equal((error as { code?: string }).code, 'superseded')
    return true
  })
  assert.equal(f.calls.filter((c) => c.startsWith('open ')).length, 1)
})

test("the slowest possible press still answers inside the panel's 60 s wait", async () => {
  // A hung first launcher, a reopened tab listed late, the workspace showing at the last moment,
  // a Home chat that keeps moving, and two dropped focus requests.
  const f = fakes({ hungLaunches: 1, listsTabAfter: 15, linkShowsAfter: 74, dropActivates: 99 })
  await assert.rejects(openChat(f, { chatId: 'c1', botId: 'b1' }))
  console.log(`slowest press: ${f.now()} ms`)
  assert.ok(f.now() < 55_000, `took ${f.now()} ms`)
})

test('refuses bad ids and a missing runtime client', async () => {
  const f = fakes({})
  await assert.rejects(openChat(f, { chatId: '../x', botId: 'b1' }))
  await assert.rejects(openChat({ ...f, call: null }, { chatId: 'c1', botId: 'b1' }))
  assert.deepEqual(f.calls, [])
})

// Only loads Orca's client module from this machine's install; calls nothing.
test("loads Orca's own CLI runtime client from the installed app", async () => {
  const resources = resourcesDirFor(resolveOrcaCli())
  if (!resources) return
  assert.equal(typeof (await loadRuntimeCall(resources)), 'function')
})
