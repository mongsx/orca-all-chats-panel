import { assert, test } from 'orca/testing'
import type { ChatRow, ChatStatus } from './protocol'
import { ALL_BOTS, botNames, filterByBot, groupByBot, isSortMode, isStatusFilter, onlyStatus, sortChats } from './sort'

function chat(bot: string, id: string, at: number, status: ChatStatus = 'done'): ChatRow {
  return { key: `${bot}:${id}`, bot, chatId: id, title: id, home: false, lastActivityAt: at, lastAsked: null, answered: true, status, summary: null, agent: null, model: null, effort: null, mail: null, runChat: false }
}

// '2' works, '3' waits on the owner.
const rows = [chat('나', '1', 100), chat('가', '2', 400, 'working'), chat('나', '3', 300, 'waiting'), chat('가', '4', 200)]
const ids = (list: readonly ChatRow[]) => list.map((c) => c.chatId)

test('sort orders', () => {
  assert.deepEqual(ids(sortChats(rows, 'newest')), ['2', '3', '4', '1'])
  assert.deepEqual(ids(sortChats(rows, 'oldest')), ['1', '4', '3', '2'])
  // "답변 대기 먼저": only 답변 대기 comes first; 작업 중 is not waiting on the owner and keeps its place.
  assert.deepEqual(ids(sortChats(rows, 'waiting')), ['3', '2', '4', '1'])
  assert.deepEqual(ids(sortChats([chat('a', 'x', 900, 'waiting'), ...rows], 'waiting')), ['x', '3', '2', '4', '1'])
  assert.deepEqual(ids(sortChats(rows, 'bot')), ['2', '4', '3', '1'])
  assert.deepEqual(ids(rows), ['1', '2', '3', '4'])
})

test('groups, bot names and the bot filter', () => {
  const groups = groupByBot(sortChats(rows, 'bot'))
  assert.deepEqual(
    groups.map((g) => [g.bot, ids(g.chats)]),
    [
      ['가', ['2', '4']],
      ['나', ['3', '1']]
    ]
  )
  assert.deepEqual(botNames(rows), ['가', '나'])
  assert.deepEqual(ids(filterByBot(rows, '나')), ['1', '3'])
  assert.equal(filterByBot(rows, ALL_BOTS).length, 4)
  assert.equal(filterByBot(rows, '없는 봇').length, 4)
  assert.ok(isSortMode('bot'))
  assert.ok(!isSortMode('random'))
})

test('bot marks keep a trailing number and a fixed colour', async () => {
  const { botMark } = await import('./labels')
  assert.equal(botMark('도우미', undefined).glyph, '도')
  assert.equal(botMark('도우미 2', undefined).glyph, '도2')
  assert.equal(botMark('봇', { kind: 'emoji', emoji: '🦊' }).glyph, '🦊')
  assert.deepEqual(botMark('도우미 2', undefined), botMark('도우미 2', { kind: 'mascot', id: 'L2' }))
})

test('mascot avatars map to the bundled pictures, others to the letter mark', async () => {
  const { mascotImage, MASCOT_IDS } = await import('./labels')
  const { existsSync } = await import('node:fs')
  assert.equal(mascotImage({ kind: 'mascot', id: 'J1' }), 'assets/mascots/J1.png')
  assert.equal(mascotImage({ kind: 'mascot', id: 'Z9' }), null)
  assert.equal(mascotImage({ kind: 'upload' }), null)
  assert.equal(mascotImage({ kind: 'emoji', emoji: '🦊' }), null)
  for (const id of MASCOT_IDS) assert.ok(existsSync(`assets/mascots/${id}.png`), id)
})

test('the chips pick chats by status, in the order given', () => {
  const more = [...rows, chat('나', '5', 50, 'working')]
  assert.deepEqual(ids(onlyStatus(more, 'working')), ['2', '5'])
  assert.deepEqual(ids(onlyStatus(more, 'waiting')), ['3'])
  assert.deepEqual(ids(onlyStatus([], 'waiting')), [])
  assert.ok(isStatusFilter('working') && isStatusFilter('waiting'))
  assert.ok(!isStatusFilter('done') && !isStatusFilter('none') && !isStatusFilter(true))
})
