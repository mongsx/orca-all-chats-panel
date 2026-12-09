import { assert, test } from 'orca/testing'
import { cleanPrefix, looksLikeRunChat, runChatFinder } from './run-chats'

const NOW = 1_800_000_000_000
const bots = [
  { name: '도우미', id: 'bot-1' },
  { name: '다른 봇', id: 'bot-2' }
]
/** The owner's setting: hide the run chats of automations whose prompt starts with this. */
const PREFIX = '[알림]'
const prompt = `${PREFIX} 아래 줄을 그대로 답하세요.`

function chat(bot: string, chatId: string, title: string, lastAsked: string | null) {
  return { bot, chatId, title, lastAsked }
}

// Run chats as Orca titles them ("<automation name> run <N>"), plus an ordinary chat that ends in "run 2".
const runs = [
  chat('도우미', 'r1', '빌드 알림 run 1', prompt),
  chat('도우미', 'r2', '빌드 알림 run 2', prompt)
]
const ordinaryRun2 = chat('도우미', 'o1', 'CI 실패 원인 run 2', 'CI가 왜 실패했는지 봐 줘')
// A run chat of another automation, whose prompt does not start with the prefix.
const otherAutomation = chat('도우미', 'm1', '아침 요약 run 3', '매일 아침 요약')
const home = chat('도우미', 'h', 'Home', '안녕')

function fakeCli(
  options: {
    automations?: unknown[]
    runs?: Record<string, unknown[]>
    failRuns?: boolean
  } = {}
) {
  const calls: string[] = []
  const run = async (args: string[]) => {
    calls.push(args.join(' '))
    if (args[1] === 'list') {
      return {
        automations: options.automations ?? [
          { id: 'auto-1', prompt: `${prompt} ...`, bot: { botId: 'bot-1' } },
          { id: 'other', prompt: '매일 아침 요약', bot: { botId: 'bot-1' } }
        ]
      }
    }
    if (args[1] === 'runs') {
      if (options.failRuns) throw new Error('runtime unavailable')
      return { runs: options.runs?.[args[3]] ?? [] }
    }
    throw new Error(`unexpected ${args.join(' ')}`)
  }
  return { run, calls }
}

const history = {
  'auto-1': [
    { status: 'completed', chatSessionId: 'r2', createdAt: NOW - 60_000 },
    { status: 'completed', chatSessionId: 'r1', createdAt: NOW - 120_000 }
  ],
  other: [{ status: 'completed', chatSessionId: 'm1', createdAt: NOW - 60_000 }]
}

test('with no prefix set (the default) nothing is hidden and the CLI is not asked', async () => {
  const cli = fakeCli({ runs: history })
  const find = runChatFinder(() => {}, () => NOW)
  assert.equal((await find(cli.run, [home, ...runs, ordinaryRun2], bots, null)).size, 0)
  assert.deepEqual(cli.calls, [])
  assert.equal(cleanPrefix(''), null)
  assert.equal(cleanPrefix('   '), null)
  assert.equal(cleanPrefix(undefined), null)
  assert.equal(cleanPrefix(' [알림] '), '[알림]')
})

test('hides only the chats the matching automation ran; an ordinary chat ending in "run 2" stays', async () => {
  const cli = fakeCli({ runs: history })
  const find = runChatFinder(() => {}, () => NOW)
  const found = await find(cli.run, [home, ...runs, ordinaryRun2, otherAutomation], bots, PREFIX)
  assert.deepEqual([...found].sort(), ['r1', 'r2'])
  // Only the bot's matching automation is read, never another of its automations.
  assert.deepEqual(cli.calls, ['automations list', 'automations runs --id auto-1'])
})

test('remembers what it learned: a round with no new chat asks the CLI nothing', async () => {
  const cli = fakeCli({ runs: history })
  const find = runChatFinder(() => {}, () => NOW)
  await find(cli.run, [home, ...runs, ordinaryRun2], bots, PREFIX)
  cli.calls.length = 0
  const again = await find(cli.run, [home, ...runs, ordinaryRun2], bots, PREFIX)
  assert.deepEqual([...again].sort(), ['r1', 'r2'])
  assert.deepEqual(cli.calls, [])
  // A new run chat is looked up once.
  history['auto-1'].unshift({ status: 'completed', chatSessionId: 'r3', createdAt: NOW - 1_000 })
  const r3 = chat('도우미', 'r3', '빌드 알림 run 3', null)
  const third = await find(cli.run, [home, ...runs, ordinaryRun2, r3], bots, PREFIX)
  assert.ok(third.has('r3'))
  assert.equal(cli.calls.length, 2)
  history['auto-1'].shift()
})

test('a changed prefix forgets what was learned and names other automations', async () => {
  const cli = fakeCli({ runs: history })
  const find = runChatFinder(() => {}, () => NOW)
  await find(cli.run, [home, ...runs, otherAutomation], bots, PREFIX)
  cli.calls.length = 0
  const morning = await find(cli.run, [home, ...runs, otherAutomation], bots, '매일 아침')
  assert.deepEqual([...morning], ['m1'])
  assert.deepEqual(cli.calls, ['automations list', 'automations runs --id other'])
  assert.equal((await find(cli.run, [home, ...runs, otherAutomation], bots, null)).size, 0)
})

test('a bot without a matching automation reads no run history and hides nothing', async () => {
  const cli = fakeCli({ automations: [] })
  const find = runChatFinder(() => {}, () => NOW)
  const found = await find(cli.run, [home, ordinaryRun2, chat('다른 봇', 'x', 'Home', null)], bots, PREFIX)
  assert.equal(found.size, 0)
  assert.deepEqual(cli.calls, ['automations list'])
  cli.calls.length = 0
  await find(cli.run, [home, ordinaryRun2], bots, PREFIX)
  assert.deepEqual(cli.calls, [])
})

test('when the run history cannot be read, both markers together decide, and it asks again next round', async () => {
  const cli = fakeCli({ runs: history, failRuns: true })
  const lines: string[] = []
  const find = runChatFinder((line) => lines.push(line), () => NOW)
  const found = await find(cli.run, [home, ...runs, ordinaryRun2, otherAutomation], bots, PREFIX)
  assert.deepEqual([...found].sort(), ['r1', 'r2'])
  assert.ok(lines.some((line) => line.includes('runtime unavailable')))
  cli.calls.length = 0
  await find(cli.run, [home], bots, PREFIX)
  assert.deepEqual(cli.calls, ['automations list', 'automations runs --id auto-1'])
})

test('a run still waiting for its chat leaves new chats unsettled instead of calling them ordinary', async () => {
  const pending = { 'auto-1': [{ status: 'dispatched', createdAt: NOW - 2_000 }, ...history['auto-1']] }
  const cli = fakeCli({ runs: pending })
  const find = runChatFinder(() => {}, () => NOW)
  const fresh = chat('도우미', 'r4', '빌드 알림 run 4', null)
  assert.equal((await find(cli.run, [fresh], bots, PREFIX)).size, 0)
  pending['auto-1'][0] = { status: 'running', chatSessionId: 'r4', createdAt: NOW - 2_000 } as never
  cli.calls.length = 0
  assert.ok((await find(cli.run, [fresh], bots, PREFIX)).has('r4'))
  assert.equal(cli.calls.length, 2)
})

test('both markers are needed; either alone is not a run chat', () => {
  assert.ok(looksLikeRunChat({ title: '빌드 알림 run 1', lastAsked: prompt }, PREFIX))
  assert.ok(!looksLikeRunChat({ title: '빌드 알림 run 1', lastAsked: prompt }, null))
  assert.ok(!looksLikeRunChat({ title: 'CI 실패 원인 run 2', lastAsked: 'CI가 왜 실패했는지 봐 줘' }, PREFIX))
  assert.ok(!looksLikeRunChat({ title: '알림 정리', lastAsked: prompt }, PREFIX))
  assert.ok(!looksLikeRunChat({ title: 'run 2', lastAsked: prompt }, PREFIX))
  assert.ok(!looksLikeRunChat({ title: '알림 (테스트) run 1', lastAsked: '아래 한 줄을 그대로 답하고' }, PREFIX))
})
