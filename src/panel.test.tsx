import { afterEach, assert, hostError, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panel from './panel'
import type { ChatStatus, ChatsAnswer } from './protocol'

const now = Date.now()
const answer: ChatsAnswer = {
  botCount: 2,
  fetchedAt: now,
  failedBots: [],
  pinned: [],
  bots: [
    { name: '봇A', id: 'bot-a', avatar: { kind: 'mascot', id: 'J1' } },
    { name: '봇B', id: 'bot-b', avatar: { kind: 'emoji', emoji: '🤖' } }
  ],
  chats: [
    {
      key: 'a:1',
      bot: '봇A',
      chatId: '1',
      title: 'Home',
      home: true,
      lastActivityAt: now - 5_000,
      lastAsked: '안녕',
      answered: true,
      status: 'done',
      summary: '홈에서 묻은 것에 답했어요.',
      agent: 'claude',
      model: 'claude-fable-5-2',
      effort: 'max',
      mail: null,
      runChat: false
    },
    {
      key: 'b:2',
      bot: '봇B',
      chatId: '2',
      title: '질문 하나',
      home: false,
      lastActivityAt: now - 3 * 60_000,
      lastAsked: '──── From: STRUCTWORKER_AB (structworker_ab) (worker_done) ──── Subject: 끝',
      answered: false,
      status: 'working',
      summary: null,
      agent: 'codex',
      model: null,
      effort: null,
      mail: { from: 'worker', fromBot: null, type: 'worker_done', urgent: false, subject: '정렬 추가 완료' },
      runChat: false
    }
  ]
}

let view: TestPanel | undefined
afterEach(() => view?.unmount())

test('lists every chat with Korean labels and refreshes', async () => {
  let calls = 0
  const host = mockHost({
    requests: {
      'chats.list': () => {
        calls++
        return answer
      }
    }
  })
  view = await mount(panel, { host })
  assert.ok(view.find({ text: '홈' }))
  assert.ok(view.find({ text: '질문 하나' }))
  assert.ok(view.find({ text: /방금 · 봇A/ }))
  assert.ok(view.find({ text: /3분 전 · 봇B/ }))
  // The status label at the top right, the answer's one line as the body.
  assert.equal(view.find({ type: 'Badge', text: '작업 완료' })?.props.tone, 'neutral')
  assert.equal(view.find({ type: 'Badge', text: '작업 중' })?.props.tone, 'accent')
  assert.equal(view.find({ text: '✅' }), null)
  assert.equal(view.find({ text: '⏳' }), null)
  assert.ok(view.find({ type: 'Text', text: '홈에서 묻은 것에 답했어요.' }))
  // No reply yet while the bot works: said so, with the owner's question marked as such.
  assert.ok(view.find({ type: 'Text', text: '답변 작성 중… · 내 질문: 작업 에이전트 보고 · 정렬 추가 완료' }))
  assert.equal(view.find({ text: '안녕' }), null)
  assert.ok(view.find({ type: 'Button', text: '작업 중 1' }))
  // Nothing waits on the owner, so no "답변 대기" chip.
  assert.equal(view.find({ type: 'Button', text: /^답변 대기/ }), null)
  await view.press({ label: '새로고침' })
  assert.equal(calls, 2)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('shows an error in Korean when the worker fails', async () => {
  const host = mockHost({
    requests: {
      'chats.list': () => {
        throw hostError('cli_failed', 'boom')
      }
    }
  })
  view = await mount(panel, { host })
  assert.ok(view.summary().some((line) => line.includes('봇 대화를 불러오지 못했어요')))
})

test('sorts, groups by bot, filters, and remembers the sort', async () => {
  const host = mockHost({ requests: { 'chats.list': () => answer } })
  view = await mount(panel, { host })
  const order = () => view!.findAll({ type: 'Text', text: /· 봇[AB]$/ }).map((node) => node.text)
  assert.match(order()[0], /봇A/)
  await view.select({ label: '정렬' }, 'oldest')
  assert.match(order()[0], /봇B/)
  // Nothing waits on the owner here (봇B's chat is 작업 중), so "답변 대기 먼저" keeps newest first.
  await view.select({ label: '정렬' }, 'waiting')
  assert.match(order()[0], /봇A/)
  await view.select({ label: '정렬' }, 'bot')
  assert.ok(view.find({ text: '봇A · 1개' }))
  assert.ok(view.find({ text: '봇B · 1개' }))
  assert.equal(view.persisted.plugin.sortMode, 'bot')
  assert.equal(view.valueOf({ label: '봇 고르기' }), '*all*')
  await view.select({ label: '봇 고르기' }, '봇B')
  assert.equal(order().length, 1)
  assert.equal(view.persisted.plugin.botFilter, '봇B')
  await view.select({ label: '봇 고르기' }, '*all*')
  assert.equal(order().length, 2)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
})

test('starts with the remembered sort and bot', async () => {
  const host = mockHost({ requests: { 'chats.list': () => answer } })
  view = await mount(panel, { host, persisted: { plugin: { sortMode: 'oldest', botFilter: '봇A' } } })
  assert.equal(view.valueOf({ label: '정렬' }), 'oldest')
  assert.equal(view.valueOf({ label: '봇 고르기' }), '봇A')
  assert.ok(view.find({ text: '홈' }))
  assert.equal(view.find({ text: '질문 하나' }), null)
})

test('says when a chat did not open, and never claims it did', async () => {
  const host = mockHost({
    requests: {
      'chats.list': () => answer,
      'chat.open': () => {
        throw hostError('not_confirmed', 'Orca 화면이 그 대화로 바뀌지 않았어요.')
      }
    }
  })
  view = await mount(panel, { host })
  await view.press({ type: 'Link', text: '질문 하나' })
  assert.ok(
    view.find({
      text: "'질문 하나' 대화를 열지 못했어요. Orca 화면이 그 대화로 바뀌지 않았어요. 그 봇의 화면을 띄우지 못했으니, Orca 왼쪽 사이드바에서 '봇B' 봇을 열고 대화를 골라 주세요."
    })
  )
  assert.equal(view.find({ text: /봇 열기/ }), null)
  assert.equal(view.find({ text: /열었어요.$/ }), null)
})

test('a press that a newer press took over stays quiet', async () => {
  const host = mockHost({
    requests: {
      'chats.list': () => answer,
      'chat.open': () => {
        throw hostError('superseded', '다른 대화를 여는 중이에요.')
      }
    }
  })
  view = await mount(panel, { host })
  await view.press({ type: 'Link', text: '홈' })
  assert.equal(view.find({ text: /열지 못했어요/ }), null)
  assert.equal(view.find({ text: /열었어요/ }), null)
})

test('shows model labels and bot pictures; only the title opens the chat', async () => {
  const opened: unknown[] = []
  let release: () => void = () => {}
  const host = mockHost({
    requests: {
      'chats.list': () => answer,
      'chat.open': async (input: { chatId: string; botId: string; title?: string }) => {
        opened.push(input)
        if (input.chatId === '2') await new Promise<void>((resolve) => (release = resolve))
        return { opened: true, ms: 900 }
      }
    }
  })
  view = await mount(panel, { host })
  assert.ok(view.find({ text: 'Claude · Fable 5.2 · max' }))
  assert.ok(view.find({ text: 'Codex' }))
  assert.equal(view.find({ text: /STRUCTWORKER/ }), null)
  assert.ok(view.find({ text: '🤖' }))
  assert.equal(view.findAll({ type: 'Image' }).length, 1)
  assert.equal(view.findAll({ type: 'Image' })[0].props.src, 'assets/mascots/J1.png')
  // One way to open a chat: no "대화 열기", "봇 열기" or "마지막 답변 보기" buttons, no answer drawn in place.
  for (const gone of ['대화 열기', '봇 열기', '마지막 답변 보기', '답변 접기']) {
    assert.equal(view.find({ type: 'Button', text: gone }), null, gone)
  }
  assert.equal(view.find({ type: 'Markdown' }), null)
  assert.equal(opened.length, 0)
  await view.press({ type: 'Link', text: '홈' })
  assert.deepEqual(opened[0], { chatId: '1', botId: 'bot-a', title: '홈' })
  assert.ok(view.find({ text: "✓ '홈' 대화를 열었어요." }))

  // While a chat opens its card shows a spinner next to the title.
  const pressing = view.press({ type: 'Link', text: '질문 하나' })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.ok(view.find({ type: 'Spinner', label: '여는 중…' }))
  assert.equal(opened.length, 2)
  release()
  await pressing
  await view.settled()
  assert.deepEqual(opened[1], { chatId: '2', botId: 'bot-b', title: '질문 하나' })
  assert.equal(view.find({ type: 'Spinner', label: '여는 중…' }), null)
  assert.ok(view.find({ text: "✓ '질문 하나' 대화를 열었어요." }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('a bot without a usable id shows its titles as plain text', async () => {
  const noIds: ChatsAnswer = { ...answer, bots: answer.bots.map((bot) => ({ ...bot, id: null })) }
  view = await mount(panel, { host: mockHost({ requests: { 'chats.list': () => noIds } }) })
  assert.equal(view.findAll({ type: 'Link' }).length, 0)
  assert.ok(view.find({ type: 'Text', text: '홈' }))
})

test('the body: no question yet, an unanswered question, and an answer with nothing to summarize', async () => {
  const base = answer.chats[0]
  const bodies: ChatsAnswer = {
    ...answer,
    chats: [
      { ...base, key: 'a:n', chatId: 'n', title: '빈 대화', lastAsked: null, answered: false, summary: null, status: 'done' },
      { ...base, key: 'a:u', chatId: 'u', title: '멈춘 대화', lastAsked: '이거 봐 줘', answered: false, summary: null, status: 'done' },
      { ...base, key: 'a:c', chatId: 'c', title: '코드만', answered: true, summary: null, status: 'done' }
    ]
  }
  view = await mount(panel, { host: mockHost({ requests: { 'chats.list': () => bodies } }) })
  assert.ok(view.find({ type: 'Text', text: '아직 대화가 없어요' }))
  assert.ok(view.find({ type: 'Text', text: '아직 답변이 없어요 · 내 질문: 이거 봐 줘' }))
  assert.ok(view.find({ type: 'Text', text: '(답변에 요약할 글이 없어요)' }))
})

/** A worker stand-in whose pins live as long as the test, like the worker's pins file. */
function pinWorker(initial: string[] = []) {
  const saved = { pinned: [...initial] }
  const requests = {
    'chats.list': () => ({ ...answer, pinned: [...saved.pinned] }),
    'chat.pin': (input: { bot: string; chatId: string; pinned: boolean }) => {
      saved.pinned = saved.pinned.filter((id) => id !== input.chatId)
      if (input.pinned) saved.pinned.push(input.chatId)
      return { pinned: [...saved.pinned] }
    }
  }
  return { saved, requests }
}

const titles = (view: TestPanel) => view.findAll({ type: 'Link' }).map((node) => node.text)
const pinButtons = (view: TestPanel) => view.findAll({ type: 'IconButton', label: '고정' })
const unpinButtons = (view: TestPanel) => view.findAll({ type: 'IconButton', label: '고정 해제' })

test('pin in "전체", see it alone in "고정", unpin there and it leaves', async () => {
  const worker = pinWorker()
  view = await mount(panel, { host: mockHost({ requests: worker.requests }) })
  assert.equal(view.valueOf({ label: '보기' }), 'all')
  // "전체" keeps its order; a pin only changes the row's button and mark.
  assert.deepEqual(titles(view), ['홈', '질문 하나'])
  // The pin is a star at the card's top right: outlined (ghost) until pressed, filled once pinned.
  assert.equal(pinButtons(view).length, 2)
  assert.equal(pinButtons(view)[0].props.icon, 'star')
  assert.equal(pinButtons(view)[0].props.variant, 'ghost')
  assert.equal(view.find({ type: 'Button', text: '고정' }), null)

  await view.press(pinButtons(view)[1])
  assert.deepEqual(worker.saved.pinned, ['2'])
  assert.deepEqual(titles(view), ['홈', '질문 하나'])
  assert.equal(unpinButtons(view).length, 1)
  assert.equal(unpinButtons(view)[0].props.variant, 'solid')
  assert.equal(unpinButtons(view)[0].props.tone, 'accent')
  assert.match(String(unpinButtons(view)[0].props.tooltip), /고정됨/)

  await view.select({ label: '보기' }, 'pinned')
  assert.equal(view.persisted.plugin.viewTab, 'pinned')
  assert.deepEqual(titles(view), ['질문 하나'])
  // The same card: status label, body, model label.
  assert.ok(view.find({ type: 'Badge', text: '작업 중' }))
  assert.ok(view.find({ text: /^답변 작성 중…/ }))
  assert.ok(view.find({ text: 'Codex' }))

  await view.press(unpinButtons(view)[0])
  assert.deepEqual(worker.saved.pinned, [])
  assert.deepEqual(titles(view), [])
  const empty = view.find({ type: 'EmptyState' })
  assert.equal(empty?.props.title, '고정한 대화가 없어요')
  assert.match(String(empty?.props.description), /'전체' 탭에서 대화 오른쪽 위의 별\(고정\)을 누르면/)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
})

test('pins and the open tab come back after the panel reloads', async () => {
  const worker = pinWorker()
  view = await mount(panel, { host: mockHost({ requests: worker.requests }) })
  await view.press(pinButtons(view)[0])
  await view.select({ label: '보기' }, 'pinned')
  const remembered = view.persisted.plugin
  view.unmount()

  view = await mount(panel, { host: mockHost({ requests: worker.requests }), persisted: { plugin: remembered } })
  assert.equal(view.valueOf({ label: '보기' }), 'pinned')
  assert.deepEqual(titles(view), ['홈'])
  assert.equal(unpinButtons(view).length, 1)
})

test('the "고정" tab uses the same sort and bot choice', async () => {
  const worker = pinWorker(['1', '2'])
  view = await mount(panel, {
    host: mockHost({ requests: worker.requests }),
    persisted: { plugin: { viewTab: 'pinned' } }
  })
  assert.deepEqual(titles(view), ['홈', '질문 하나'])
  await view.select({ label: '정렬' }, 'oldest')
  assert.deepEqual(titles(view), ['질문 하나', '홈'])
  await view.select({ label: '봇 고르기' }, '봇A')
  assert.deepEqual(titles(view), ['홈'])
  await view.select({ label: '보기' }, 'all')
  assert.equal(view.valueOf({ label: '정렬' }), 'oldest')
  assert.deepEqual(titles(view), ['홈'])
})

test('a pin that cannot be saved is undone and explained', async () => {
  const host = mockHost({
    requests: {
      'chats.list': () => answer,
      'chat.pin': () => {
        throw hostError('io_failed', '디스크가 가득 찼어요')
      }
    }
  })
  view = await mount(panel, { host })
  await view.press(pinButtons(view)[0])
  assert.equal(unpinButtons(view).length, 0)
  assert.ok(view.summary().some((line) => line.includes('고정하지 못했어요')))
})

test('a refresh that started before a pin does not undo it', async () => {
  let release: () => void = () => {}
  let slow = false
  let refreshing: Promise<void> = Promise.resolve()
  const worker = pinWorker()
  const host = mockHost({
    requests: {
      'chats.list': async () => {
        const stale = { ...answer, pinned: [...worker.saved.pinned] }
        if (slow) await new Promise<void>((resolve) => (release = resolve))
        return stale
      },
      'chat.pin': (input: { bot: string; chatId: string; pinned: boolean }) => {
        // The older list (without this pin) lands while the pin is being saved.
        release()
        return worker.requests['chat.pin'](input)
      }
    }
  })
  view = await mount(panel, { host })
  slow = true
  refreshing = panel.refresh()
  await view.press(pinButtons(view)[0])
  await refreshing
  await view.settled()
  assert.equal(unpinButtons(view).length, 1)
})

// Run chats of an automation the owner hides, as the worker marks them, next to an ordinary chat whose title
// happens to end in "run 2".
const runRow = (chatId: string, title: string, status: ChatStatus): ChatsAnswer['chats'][number] => ({
  ...answer.chats[0],
  key: `a:${chatId}`,
  chatId,
  title,
  home: false,
  lastActivityAt: now - 1_000,
  lastAsked: '[알림] 아래 줄을 그대로 답하세요.',
  status,
  runChat: true
})
const withRuns: ChatsAnswer = {
  ...answer,
  chats: [
    runRow('r1', '빌드 알림 run 1', 'working'),
    runRow('r2', '빌드 알림 run 2', 'waiting'),
    { ...answer.chats[0], key: 'a:o', chatId: 'o', title: 'CI 실패 원인 run 2', home: false, lastAsked: '봐 줘' },
    ...answer.chats
  ],
  pinned: ['r1', '1']
}

test('leaves the hidden automations\' run chats out of the list, counts, pinned tab and filters until asked', async () => {
  view = await mount(panel, { host: mockHost({ requests: { 'chats.list': () => withRuns } }) })
  assert.deepEqual(titles(view), ['CI 실패 원인 run 2', '홈', '질문 하나'])
  assert.ok(view.find({ text: '대화 3개' }))
  assert.ok(view.find({ text: '작업 중 1' }))
  assert.equal(view.find({ type: 'Button', text: /^답변 대기/ }), null)
  assert.ok(view.find({ text: '고정 1' }))
  assert.ok(view.find({ text: '2개' }))
  assert.equal(view.valueOf({ label: '자동화 실행 채팅도 보기' }), false)
  for (const mode of ['oldest', 'waiting', 'bot']) {
    await view.select({ label: '정렬' }, mode)
    assert.equal(view.find({ text: /빌드 알림/ }), null)
  }
  await view.select({ label: '봇 고르기' }, '봇A')
  assert.equal(view.find({ text: /빌드 알림/ }), null)
  await view.select({ label: '보기' }, 'pinned')
  assert.deepEqual(titles(view), ['홈'])

  await view.toggle({ label: '자동화 실행 채팅도 보기' })
  assert.equal(view.persisted.plugin.showRunChats, true)
  assert.deepEqual(titles(view), ['빌드 알림 run 1', '홈'])
  await view.select({ label: '보기' }, 'all')
  await view.select({ label: '정렬' }, 'newest')
  assert.equal(titles(view).length, 4)
  assert.ok(view.find({ text: '대화 5개' }))
  assert.ok(view.find({ text: '작업 중 2' }))
  assert.ok(view.find({ text: '답변 대기 1' }))
  assert.deepEqual(view.errors, [])
})

test('the "show run chats" choice comes back after the panel reloads; no switch when there are none', async () => {
  view = await mount(panel, {
    host: mockHost({ requests: { 'chats.list': () => withRuns } }),
    persisted: { plugin: { showRunChats: true } }
  })
  assert.equal(view.valueOf({ label: '자동화 실행 채팅도 보기' }), true)
  assert.equal(titles(view).length, 5)
  view.unmount()
  view = await mount(panel, { host: mockHost({ requests: { 'chats.list': () => answer } }) })
  assert.equal(view.find({ label: '자동화 실행 채팅도 보기' }), null)
})

// Four chats: two 답변 대기 (one per bot), the rest 작업 완료.
const fourChats: ChatsAnswer = {
  ...answer,
  chats: [
    answer.chats[0],
    { ...answer.chats[1], status: 'waiting' },
    { ...answer.chats[0], key: 'a:5', chatId: '5', title: '기다리는 A', home: false, lastActivityAt: now - 60_000, status: 'waiting' },
    { ...answer.chats[1], key: 'b:6', chatId: '6', title: '답한 B', lastActivityAt: now - 10 * 60_000, answered: true, status: 'done', summary: '끝났어요.', mail: null }
  ]
}
const chip = (view: TestPanel, count: number) => view.find({ type: 'Button', text: `답변 대기 ${count}` })
const workingChip = (view: TestPanel, count: number) => view.find({ type: 'Button', text: `작업 중 ${count}` })

test('the "답변 대기" chip shows only chats waiting on the owner, looks pressed, and lets go on a second press', async () => {
  view = await mount(panel, { host: mockHost({ requests: { 'chats.list': () => fourChats } }) })
  assert.deepEqual(titles(view), ['홈', '기다리는 A', '질문 하나', '답한 B'])
  assert.equal(view.findAll({ type: 'Badge', text: '답변 대기' }).length, 2)
  assert.equal(view.find({ type: 'Badge', text: '답변 대기' })?.props.tone, 'warning')
  assert.equal(chip(view, 2)?.props.variant, 'outline')
  assert.equal(chip(view, 2)?.props.icon, undefined)
  assert.equal(workingChip(view, 0), null)

  await view.press({ type: 'Button', text: '답변 대기 2' })
  assert.deepEqual(titles(view), ['기다리는 A', '질문 하나'])
  assert.equal(view.persisted.plugin.statusFilter, 'waiting')
  assert.equal(chip(view, 2)?.props.variant, 'solid')
  assert.equal(chip(view, 2)?.props.tone, 'accent')
  assert.equal(chip(view, 2)?.props.icon, 'check')
  assert.match(String(chip(view, 2)?.props.tooltip), /답변 대기인 대화만 보는 중/)
  // The chip and the rows agree, so no note.
  assert.equal(view.find({ text: /개만 보여요/ }), null)
  // The sort still applies inside the filter.
  await view.select({ label: '정렬' }, 'oldest')
  assert.deepEqual(titles(view), ['질문 하나', '기다리는 A'])
  await view.select({ label: '정렬' }, 'newest')

  await view.press({ type: 'Button', text: '답변 대기 2' })
  assert.equal(view.persisted.plugin.statusFilter, 'none')
  assert.equal(chip(view, 2)?.props.variant, 'outline')
  assert.equal(titles(view).length, 4)
  // "답변 대기 먼저" puts both waiting chats on top.
  await view.select({ label: '정렬' }, 'waiting')
  assert.deepEqual(titles(view), ['기다리는 A', '질문 하나', '홈', '답한 B'])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
})

test('"작업 중" and "답변 대기" are two chips; pressing one lets go of the other', async () => {
  const mixed: ChatsAnswer = {
    ...fourChats,
    chats: fourChats.chats.map((chat) => (chat.chatId === '1' || chat.chatId === '6' ? { ...chat, status: 'working' as const } : chat))
  }
  view = await mount(panel, { host: mockHost({ requests: { 'chats.list': () => mixed } }) })
  assert.ok(workingChip(view, 2))
  assert.ok(chip(view, 2))
  await view.press({ type: 'Button', text: '답변 대기 2' })
  assert.deepEqual(titles(view), ['기다리는 A', '질문 하나'])

  await view.press({ type: 'Button', text: '작업 중 2' })
  assert.equal(view.persisted.plugin.statusFilter, 'working')
  assert.deepEqual(titles(view), ['홈', '답한 B'])
  assert.equal(workingChip(view, 2)?.props.variant, 'solid')
  assert.equal(workingChip(view, 2)?.props.icon, 'check')
  assert.match(String(workingChip(view, 2)?.props.tooltip), /작업 중인 대화만 보는 중/)
  assert.equal(chip(view, 2)?.props.variant, 'outline')

  // The same note as 답변 대기 when the bot choice hides some.
  await view.select({ label: '봇 고르기' }, '봇A')
  assert.deepEqual(titles(view), ['홈'])
  assert.ok(view.find({ text: '작업 중 2개 중 1개만 보여요. 안 보이는 것: 다른 봇의 대화 1개.' }))
  await view.press({ type: 'Button', text: '모든 봇 보기' })

  await view.press({ type: 'Button', text: '작업 중 2' })
  assert.equal(view.persisted.plugin.statusFilter, 'none')
  assert.equal(titles(view).length, 4)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
})

test('with a bot chosen, the pressed chip says how many waiting chats the bot choice leaves out', async () => {
  view = await mount(panel, { host: mockHost({ requests: { 'chats.list': () => fourChats } }) })
  await view.press({ type: 'Button', text: '답변 대기 2' })
  await view.select({ label: '봇 고르기' }, '봇B')
  // The dropdown keeps every bot of the tab, not only bots with waiting chats.
  assert.equal(view.valueOf({ label: '봇 고르기' }), '봇B')
  assert.deepEqual(titles(view), ['질문 하나'])
  assert.ok(chip(view, 2))
  assert.ok(view.find({ text: '답변 대기 2개 중 1개만 보여요. 안 보이는 것: 다른 봇의 대화 1개.' }))
  assert.equal(view.find({ type: 'Button', text: "'전체' 탭 보기" }), null)

  await view.press({ type: 'Button', text: '모든 봇 보기' })
  assert.equal(view.persisted.plugin.botFilter, '*all*')
  assert.deepEqual(titles(view), ['기다리는 A', '질문 하나'])
  assert.equal(view.find({ text: /개만 보여요/ }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
})

test('in the "고정" tab, the pressed chip shows waiting pinned chats and names the unpinned ones', async () => {
  const worker = pinWorker(['1', '2'])
  view = await mount(panel, {
    host: mockHost({ requests: { ...worker.requests, 'chats.list': () => ({ ...fourChats, pinned: [...worker.saved.pinned] }) } }),
    persisted: { plugin: { viewTab: 'pinned', statusFilter: 'waiting' } }
  })
  assert.equal(chip(view, 2)?.props.variant, 'solid')
  assert.deepEqual(titles(view), ['질문 하나'])
  assert.ok(view.find({ text: '답변 대기 2개 중 1개만 보여요. 안 보이는 것: 고정하지 않은 대화 1개.' }))

  // Both narrowings at once: 봇A's pinned chat is done, so nothing is left.
  await view.select({ label: '봇 고르기' }, '봇A')
  assert.deepEqual(titles(view), [])
  assert.ok(view.find({ text: '답변 대기 2개 중 0개만 보여요. 안 보이는 것: 고정하지 않은 대화 1개, 다른 봇의 대화 1개.' }))
  assert.equal(view.find({ type: 'EmptyState' })?.props.title, '답변 대기인 대화가 없어요')

  await view.press({ type: 'Button', text: "'전체' 탭 보기" })
  assert.equal(view.valueOf({ label: '보기' }), 'all')
  assert.deepEqual(titles(view), ['기다리는 A'])
  await view.press({ type: 'Button', text: '모든 봇 보기' })
  assert.deepEqual(titles(view), ['기다리는 A', '질문 하나'])
  assert.equal(view.find({ text: /개만 보여요/ }), null)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
})

test('a remembered chip with nothing in it says so and offers every chat', async () => {
  const allDone: ChatsAnswer = { ...fourChats, chats: fourChats.chats.map((chat) => ({ ...chat, status: 'done' as const })) }
  view = await mount(panel, {
    host: mockHost({ requests: { 'chats.list': () => allDone } }),
    persisted: { plugin: { statusFilter: 'waiting' } }
  })
  // Still shown while pressed, so the owner can see why the list is empty and turn it off.
  assert.equal(chip(view, 0)?.props.variant, 'solid')
  assert.deepEqual(titles(view), [])
  const empty = view.find({ type: 'EmptyState' })
  assert.equal(empty?.props.title, '답변 대기인 대화가 없어요')
  assert.equal(empty?.props.description, '봇이 기다리는 답이 없어요.')
  assert.equal(view.find({ text: /개만 보여요/ }), null)

  await view.press({ type: 'Button', text: '모든 대화 보기' })
  assert.equal(view.persisted.plugin.statusFilter, 'none')
  assert.equal(titles(view).length, 4)
  // Off and nothing in either status: no chips, as before.
  assert.equal(chip(view, 0), null)
  assert.equal(workingChip(view, 0), null)
  view.unmount()

  view = await mount(panel, {
    host: mockHost({ requests: { 'chats.list': () => allDone } }),
    persisted: { plugin: { statusFilter: 'working' } }
  })
  assert.equal(workingChip(view, 0)?.props.variant, 'solid')
  assert.equal(view.find({ type: 'EmptyState' })?.props.title, '작업 중인 대화가 없어요')
  assert.equal(view.find({ type: 'EmptyState' })?.props.description, '지금 일하고 있는 봇이 없어요.')
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
})

test('the old "답변 대기" filter (which meant "not answered yet") is not carried over', async () => {
  view = await mount(panel, {
    host: mockHost({ requests: { 'chats.list': () => fourChats } }),
    persisted: { plugin: { waitingOnly: true } }
  })
  assert.equal(titles(view).length, 4)
  assert.equal(chip(view, 2)?.props.variant, 'outline')
})

test('the pressed chip leaves the hidden run chats out like the count does', async () => {
  view = await mount(panel, {
    host: mockHost({ requests: { 'chats.list': () => withRuns } }),
    persisted: { plugin: { statusFilter: 'working' } }
  })
  assert.ok(workingChip(view, 1))
  assert.deepEqual(titles(view), ['질문 하나'])
  await view.toggle({ label: '자동화 실행 채팅도 보기' })
  assert.ok(workingChip(view, 2))
  assert.deepEqual(titles(view), ['빌드 알림 run 1', '질문 하나'])
})

test('says when the statuses could not all be checked', async () => {
  view = await mount(panel, {
    host: mockHost({
      requests: { 'chats.list': () => ({ ...answer, statusIssues: ['이 봇의 "Needs you" 항목을 읽지 못했어요: 봇B.'] }) }
    })
  })
  assert.ok(view.summary().some((line) => line.includes('상태를 일부 확인하지 못했어요')))
  assert.ok(view.find({ text: '이 봇의 "Needs you" 항목을 읽지 못했어요: 봇B.' }))
})
