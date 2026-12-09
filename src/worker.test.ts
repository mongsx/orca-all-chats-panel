import { assert, mountWorker, test } from 'orca/testing'
import { parseAvatar, readBotAvatarValue } from './avatar'
import * as main from './worker'
import path from 'node:path'
import { filePinStore, type PinFs } from './pins'
import {
  answerTextReader,
  CLI_NOT_FOUND_MESSAGE,
  cliRunner,
  lastAnswerText,
  lastStartupSteps,
  linkLaunchEnv,
  listAllChats,
  resolveOrcaCli,
  setPin,
  urlOpener,
  withPins,
  type RunCli
} from './worker'

const fakeCli: RunCli = async (args) => {
  if (args[0] === 'agent' && args[1] === 'list') {
    return { agents: [{ orcaSessionId: '3', agent: 'codex', state: 'done' }] }
  }
  if (args[1] === 'item') return { items: [] }
  if (args[1] === 'list') return { bots: [{ name: 'A', id: 'bot-a' }, { name: 'B', id: 'bad id!' }, { name: 'Broken' }] }
  const bot = args[3]
  if (bot === 'Broken') throw new Error('unreachable')
  if (bot === 'A') {
    return {
      chats: [
        { id: '1', title: 'Home', home: true, lastActivityAt: 100, lastAsked: 'q1', lastSaid: 's', closed: false },
        { id: '2', title: 'old', home: false, lastActivityAt: 900, lastAsked: 'x', lastSaid: 's', closed: true }
      ]
    }
  }
  return {
    chats: [{ id: '3', title: 't', home: false, lastActivityAt: 300, lastAsked: 'q3', lastSaid: null, closed: false }]
  }
}

test('merges every bot, newest first, skipping closed chats, with model info and pictures', async () => {
  const answer = await listAllChats(fakeCli, 42, {
    sessions: async (ids) => {
      assert.deepEqual([...ids].sort(), ['1', '3'])
      return new Map([['1', { agent: 'claude', model: 'claude-fable-5-2', effort: 'max' }]])
    },
    avatars: async () => new Map([['A', { kind: 'emoji' as const, emoji: '🤖' }]])
  })
  assert.deepEqual(
    answer.chats.map((c) => [c.bot, c.chatId, c.answered, c.agent, c.model, c.effort]),
    [
      ['B', '3', false, 'codex', null, null],
      ['A', '1', true, 'claude', 'claude-fable-5-2', 'max']
    ]
  )
  assert.deepEqual(answer.bots, [
    { name: 'A', id: 'bot-a', avatar: { kind: 'emoji', emoji: '🤖' } },
    { name: 'B', id: null, avatar: { kind: 'none' } },
    { name: 'Broken', id: null, avatar: { kind: 'none' } }
  ])
  assert.equal(answer.botCount, 3)
  assert.deepEqual(answer.failedBots, [{ bot: 'Broken', message: 'unreachable' }])
  assert.equal(answer.fetchedAt, 42)
  assert.deepEqual(answer.statusIssues, [])
})

/** Chats A:1..A:5 with Orca's states and one "Needs you" item, as the CLI answers them. */
function statusCli(options: { agentsFail?: boolean; itemsFail?: boolean } = {}) {
  const calls: string[][] = []
  const run: RunCli = async (args) => {
    calls.push(args)
    if (args[0] === 'agent' && args[1] === 'list') {
      if (options.agentsFail) throw new Error('no runtime')
      return {
        agents: [
          { orcaSessionId: '1', agent: 'claude', state: 'working' },
          { orcaSessionId: '2', agent: 'claude', state: 'blocked' },
          { orcaSessionId: '3', agent: 'claude', state: 'done' },
          { orcaSessionId: '4', agent: 'claude', state: 'working' }
        ]
      }
    }
    if (args[1] === 'item') {
      if (options.itemsFail) throw new Error('items down')
      assert.deepEqual(args.slice(2), ['list', '--bot', 'A', '--status', 'needs_you', '--limit', '100'])
      return {
        items: [
          { status: 'needs_you', chat: { id: '3', kind: 'chat' } },
          { status: 'needs_you', chat: { id: '4', kind: 'chat' } },
          { status: 'needs_you', chat: null }
        ]
      }
    }
    if (args[1] === 'list') return { bots: [{ name: 'A', id: 'bot-a' }] }
    return {
      chats: [
        { id: '1', title: 'working', lastActivityAt: 5, lastAsked: 'q', lastSaid: '' },
        { id: '2', title: 'permission', lastActivityAt: 4, lastAsked: 'q', lastSaid: '중간 보고' },
        { id: '3', title: 'item', lastActivityAt: 3, lastAsked: 'q', lastSaid: '**결정이 필요해요.** 둘 중 하나를 골라 주세요.' },
        { id: '4', title: 'item but working', lastActivityAt: 2, lastAsked: 'q', lastSaid: '이전 답' },
        { id: '5', title: 'not loaded, unanswered', lastActivityAt: 1, lastAsked: 'q', lastSaid: '' }
      ]
    }
  }
  return { run, calls }
}

test('statuses come from Orca\'s agent states and the bots\' "Needs you" items, never from the text', async () => {
  const { run } = statusCli()
  const answer = await listAllChats(run, 1)
  assert.deepEqual(
    answer.chats.map((c) => [c.chatId, c.status]),
    [
      ['1', 'working'],
      ['2', 'waiting'],
      ['3', 'waiting'],
      ['4', 'working'],
      ['5', 'done']
    ]
  )
  assert.deepEqual(answer.statusIssues, [])
  // Without transcripts the summary comes from `lastSaid`; none before the first reply.
  // "결정이 필요해요." is short, so the next sentence comes along.
  assert.equal(answer.chats[2].summary, '결정이 필요해요. 둘 중 하나를 골라 주세요.')
  assert.equal(answer.chats[0].summary, null)
})

test('statuses that cannot be checked say so, and never become 답변 대기 by guess', async () => {
  const noAgents = await listAllChats(statusCli({ agentsFail: true }).run, 1)
  // Unanswered chats count as working only as a stand-in; the item still makes 3 and 4 답변 대기.
  assert.deepEqual(
    noAgents.chats.map((c) => [c.chatId, c.status]),
    [
      ['1', 'working'],
      ['2', 'done'],
      ['3', 'waiting'],
      ['4', 'waiting'],
      ['5', 'working']
    ]
  )
  assert.equal(noAgents.statusIssues?.length, 1)
  assert.match(noAgents.statusIssues![0], /대화 상태를 읽지 못해서/)
  const noItems = await listAllChats(statusCli({ itemsFail: true }).run, 1)
  assert.deepEqual(noItems.chats.map((c) => c.status), ['working', 'waiting', 'done', 'working', 'done'])
  assert.deepEqual(noItems.statusIssues, ['이 봇의 "Needs you" 항목을 읽지 못했어요: A.'])
  assert.equal(noItems.failedBots.length, 0)
})

test('summaries come from the last answer\'s full text, read once per change of the chat', async () => {
  const reads: string[] = []
  const texts = answerTextReader(async (_run, chatId) => {
    reads.push(String(chatId))
    if (chatId === '4') throw new Error('agent_unknown')
    if (chatId === '3') return 'NO_REPLY'
    return `### 결과\n${chatId}번 답의 첫 문장이에요. 둘째 문장.`
  })
  const { run } = statusCli()
  const first = await listAllChats(run, 1, { answers: texts })
  assert.deepEqual(reads.sort(), ['2', '3', '4'])
  assert.equal(first.chats.find((c) => c.chatId === '2')?.summary, '2번 답의 첫 문장이에요.')
  // Answered by mail: said so, with what came in, never the "NO_REPLY" mark.
  assert.equal(first.chats.find((c) => c.chatId === '3')?.summary, '채팅에는 답하지 않았어요 · 받은 것: q')
  // A transcript that cannot be read falls back to `lastSaid`.
  assert.equal(first.chats.find((c) => c.chatId === '4')?.summary, '이전 답')
  // Nothing changed: no new reads, failures included.
  await listAllChats(run, 2, { answers: texts })
  assert.deepEqual(reads.length, 3)
})

test('the answer reader re-reads a chat that moved and forgets chats that left', async () => {
  const reads: string[] = []
  const texts = answerTextReader(async (_run, chatId) => {
    reads.push(String(chatId))
    return `답 ${reads.length}`
  })
  const run: RunCli = async () => null
  const a = { chatId: 'a', lastActivityAt: 1, lastSaid: 'x' }
  const b = { chatId: 'b', lastActivityAt: 1, lastSaid: 'y' }
  assert.deepEqual([...(await texts(run, [a, b])).entries()], [['a', '답 1'], ['b', '답 2']])
  assert.deepEqual([...(await texts(run, [{ ...a, lastActivityAt: 2 }, b])).entries()].sort(), [['a', '답 3'], ['b', '답 2']])
  await texts(run, [a])
  await texts(run, [a, b])
  // a's stamp changed back, and b left and came back: both are read again.
  assert.deepEqual(reads, ['a', 'b', 'a', 'a', 'b'])
})

function memoryPins(): PinFs {
  const files = new Map<string, string>()
  return {
    async readFile(file) {
      const text = files.get(file)
      if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return text
    },
    async writeFile(file, text) {
      files.set(file, text)
    },
    async rename(from, to) {
      files.set(to, files.get(from)!)
      files.delete(from)
    },
    async mkdir() {
      return undefined
    }
  }
}

test('the list carries the pins, dropping closed chats but keeping pins of a bot that failed to read', async () => {
  const store = filePinStore('pins.json', memoryPins())
  assert.deepEqual(await setPin(store, { bot: 'A', chatId: '1', pinned: true }), { pinned: ['1'] })
  await setPin(store, { bot: 'A', chatId: '2', pinned: true })
  await setPin(store, { bot: 'Broken', chatId: '9', pinned: true })
  await setPin(store, { bot: 'B', chatId: '3', pinned: true })
  const startedAt = Date.now() + 1
  const answer = await withPins(await listAllChats(fakeCli, startedAt), store, startedAt)
  // '2' is closed, so it leaves; Broken failed to read, so its pin stays.
  assert.deepEqual(answer.pinned, ['1', '9', '3'])
  assert.deepEqual(await setPin(store, { bot: 'B', chatId: '3', pinned: false }), { pinned: ['1', '9'] })
  await assert.rejects(setPin(store, { bot: 'A', chatId: '1' }))
})

test('a pins file that cannot be read leaves the list alone and says why', async () => {
  const broken = {
    list: async () => [],
    set: async () => [],
    prune: async () => {
      throw new Error('EPERM')
    }
  }
  const answer = await withPins(await listAllChats(fakeCli, 1), broken, 1)
  assert.equal(answer.pinned, null)
  assert.equal(answer.pinsError, 'EPERM')
  assert.equal(answer.chats.length, 2)
})

test('finds the orca executable in the known install locations, never a bare "orca" from PATH', () => {
  const found = resolveOrcaCli({ ORCA_CLI_COMMAND: 'orca', LOCALAPPDATA: 'X:\\L' }, (p) =>
    p.includes('Programs')
  )
  assert.ok(found?.includes('Programs'))
  const asked: string[] = []
  const none = (p: string) => {
    asked.push(p)
    return false
  }
  assert.equal(resolveOrcaCli({}, none), null)
  // A relative ORCA_CLI_COMMAND would be looked up on PATH: not used, not even checked.
  assert.equal(resolveOrcaCli({ ORCA_CLI_COMMAND: 'orca' }, none), null)
  assert.ok(!asked.includes('orca'))
  assert.ok(asked.every((p) => path.isAbsolute(p)))
})

test('an absolute ORCA_CLI_COMMAND still wins', () => {
  const custom = path.join(path.dirname(process.execPath), 'custom-orca', 'bin', 'orca')
  assert.equal(resolveOrcaCli({ ORCA_CLI_COMMAND: custom }, (p) => p === custom), custom)
  assert.equal(resolveOrcaCli({ ORCA_CLI_COMMAND: custom }, () => true), custom)
  // Set but missing: the other known places, then a clear "not found".
  assert.equal(resolveOrcaCli({ ORCA_CLI_COMMAND: custom }, () => false), null)
})

test('without a found orca CLI every call fails with a clear message', async () => {
  const run = cliRunner(null)
  await assert.rejects(run(['bot', 'list']), (error: unknown) => {
    assert.equal((error as { code?: unknown }).code, 'cli_not_found')
    assert.equal((error as Error).message, CLI_NOT_FOUND_MESSAGE)
    assert.ok(CLI_NOT_FOUND_MESSAGE.includes('ORCA_CLI_COMMAND'))
    return true
  })
  await assert.rejects(listAllChats(run, 1), /orca CLI/)
})

test('a bot whose name starts with "-" is reported, never passed to the CLI as --bot', async () => {
  const calls: string[][] = []
  const run: RunCli = async (args) => {
    calls.push(args)
    if (args[0] === 'agent') return { agents: [] }
    if (args[1] === 'item') return { items: [] }
    if (args[1] === 'list') return { bots: [{ name: 'A', id: 'bot-a' }, { name: '--all', id: 'bot-x' }, { name: '-h' }] }
    return { chats: [{ id: '1', title: 't', lastActivityAt: 1, lastAsked: 'q', lastSaid: 's' }] }
  }
  const answer = await listAllChats(run, 1)
  for (const args of calls) {
    const at = args.indexOf('--bot')
    if (at >= 0) assert.equal(args[at + 1], 'A')
  }
  assert.deepEqual(answer.chats.map((c) => c.bot), ['A'])
  assert.deepEqual(answer.bots.map((b) => b.name), ['A'])
  assert.equal(answer.botCount, 1)
  assert.deepEqual(answer.failedBots.map((f) => f.bot), ['--all', '-h'])
  assert.ok(answer.failedBots.every((f) => f.message.includes('"-"')))
})

test('reads bot pictures the way Orca does', () => {
  assert.deepEqual(parseAvatar('mascot:J1'), { kind: 'mascot', id: 'J1' })
  assert.deepEqual(parseAvatar('mascot:../x'), { kind: 'none' })
  assert.deepEqual(parseAvatar('upload:3'), { kind: 'upload' })
  assert.deepEqual(parseAvatar('🦊'), { kind: 'emoji', emoji: '🦊' })
  assert.deepEqual(parseAvatar(null), { kind: 'none' })
  assert.equal(readBotAvatarValue('/home/bot', () => '{"avatar":"mascot:L2"}'), 'mascot:L2')
  assert.equal(readBotAvatarValue('/home/bot', () => 'not json'), undefined)
})

test('the last answer is the newest reply, only when it comes after the newest question', async () => {
  const entries = [
    { kind: 'message', role: 'user', text: 'old' },
    { kind: 'message', role: 'assistant', text: 'old answer' },
    { kind: 'message', role: 'user', text: 'new' },
    { kind: 'tool', name: 'Bash' },
    { kind: 'message', role: 'assistant', text: 'let me check' },
    { kind: 'tool', name: 'Read' },
    { kind: 'message', role: 'assistant', text: 'final answer' },
    { kind: 'message', role: 'assistant', text: '  ' }
  ]
  const run: RunCli = async (args) => {
    assert.deepEqual(args.slice(0, 3), ['agent', 'read', 'orca_session_id:c1'])
    return { state: 'done', entries }
  }
  assert.equal(await lastAnswerText(run, 'c1'), 'final answer')
  const asking: RunCli = async () => ({ state: 'working', entries: [...entries, { kind: 'message', role: 'user', text: 'more' }] })
  assert.equal(await lastAnswerText(asking, 'c1'), null)
  await assert.rejects(lastAnswerText(run, '../x'))
})

test('the bot link starts Orca.exe as Orca, not as the plain Node the worker runs as', () => {
  const env = linkLaunchEnv({ ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--x', PATH: 'p', ORCA_USER_DATA_PATH: 'u' })
  assert.deepEqual(env, { PATH: 'p', ORCA_USER_DATA_PATH: 'u', ORCA_STARTUP_DIAGNOSTICS: '1' })
  assert.deepEqual(linkLaunchEnv({ electron_run_as_node: '1', Path: 'p' }), { Path: 'p', ORCA_STARTUP_DIAGNOSTICS: '1' })
})

test('the bot link counts only when Orca took it (exit 0 or 3), never a failed start', async () => {
  const launch = (code: number | null, stderr = '') => {
    const seen: { env?: Record<string, string | undefined> } = {}
    const open = urlOpener(
      'X:/Orca/resources',
      (_file, _args, options, done) => {
        seen.env = options.env
        done(code === null ? null : Object.assign(new Error('exit'), { code }), '', stderr)
      },
      () => true
    )
    return { seen, opened: open('orca://bot/b1') }
  }
  const saved = process.env.ELECTRON_RUN_AS_NODE
  process.env.ELECTRON_RUN_AS_NODE = '1'
  try {
    const taken = launch(3)
    await taken.opened
    assert.equal(taken.seen.env?.ELECTRON_RUN_AS_NODE, undefined)
    await launch(null).opened
    await assert.rejects(launch(1, "Error: Cannot find module 'orca:\bot\b1'").opened, /Cannot find module/)
  } finally {
    if (saved === undefined) delete process.env.ELECTRON_RUN_AS_NODE
    else process.env.ELECTRON_RUN_AS_NODE = saved
  }
})

test('a launcher stopped at its limit is reported as link_timeout, with how far it got', async () => {
  const seen: number[] = []
  const lines: string[] = []
  const log = console.log
  console.log = (line: string) => void lines.push(line)
  try {
    const open = urlOpener(
      'X:/Orca/resources',
      (_file, _args, options, done) => {
        seen.push(options.timeout)
        assert.equal(options.env.ORCA_STARTUP_DIAGNOSTICS, '1')
        done(
          Object.assign(new Error('killed'), { code: null, killed: true }),
          '',
          '[bootstrap] bundle-enter chunk="index.js"\nnoise\n[startup] before-single-instance-lock {"version":"1.4.285"}\n'
        )
      },
      () => true
    )
    await assert.rejects(open('orca://bot/b1', { timeoutMs: 8_000 }), (error: unknown) => {
      assert.equal((error as { code?: string }).code, 'link_timeout')
      return true
    })
  } finally {
    console.log = log
  }
  assert.deepEqual(seen, [8_000])
  assert.ok(lines.some((l) => l.includes('stopped after') && l.includes('before-single-instance-lock')))
  assert.equal(lastStartupSteps(''), 'none')
})

test('marks the chats the run-chat finder names, with the prefix setting, and only those', async () => {
  const answer = await listAllChats(fakeCli, 42, {
    runChatPrefix: async () => '[알림]',
    runChats: async (_run, _chats, _bots, prefix) => {
      assert.equal(prefix, '[알림]')
      return new Set(['3'])
    }
  })
  assert.deepEqual(
    answer.chats.map((chat) => [chat.chatId, chat.runChat]),
    [['3', true], ['1', false]]
  )
  const failing = await listAllChats(fakeCli, 42, {
    runChats: async () => {
      throw new Error('boom')
    }
  })
  assert.ok(failing.chats.every((chat) => !chat.runChat))
})

// Runs the real CLI on this machine against the Orca that is running: proves a Node worker can spawn
// `orca` and read bots. Opt-in (ORCA_LIVE_TEST=1), as it needs a running Orca with bots. It prints
// counts only, never chat titles or text.
test('the real worker answers from the orca CLI (ORCA_LIVE_TEST=1)', async () => {
  if (process.env.ORCA_LIVE_TEST !== '1') {
    console.log('skipped: set ORCA_LIVE_TEST=1 to read this computer\'s bots through the real orca CLI')
    return
  }
  const worker = await mountWorker(main)
  const answer = await worker.request('chats.list')
  for (let i = 1; i < answer.chats.length; i++) {
    assert.ok(answer.chats[i - 1].lastActivityAt >= answer.chats[i].lastActivityAt)
  }
  const withModel = answer.chats.filter((chat) => chat.model).length
  const pictures = answer.bots.filter((bot) => bot.avatar.kind !== 'none').length
  const runs = answer.chats.filter((chat) => chat.runChat)
  for (const chat of runs) assert.ok(!chat.home)
  const mail = answer.chats.filter((chat) => chat.mail)
  for (const chat of mail) assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-/i.test(JSON.stringify(chat.mail)))
  const byStatus = { working: 0, waiting: 0, done: 0 }
  for (const chat of answer.chats) byStatus[chat.status]++
  const summaries = answer.chats.filter((chat) => chat.summary)
  for (const chat of summaries) assert.ok(!/[\r\n]/.test(chat.summary!) && Array.from(chat.summary!).length <= 100)
  console.log(
    `real CLI: ${answer.botCount} bots (${pictures} pictures), ${answer.chats.length} chats ` +
      `(${withModel} with model, ${runs.length} hidden run chats, ${mail.length} mail, ` +
      `${summaries.length} summaries), statuses ${JSON.stringify(byStatus)}, failed bots: ${answer.failedBots.length}`
  )
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})
