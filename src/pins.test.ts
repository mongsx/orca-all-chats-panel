import { assert, test } from 'orca/testing'
import path from 'node:path'
import { filePinStore, parsePins, pinsFilePath, prunePins, type Pin, type PinFs } from './pins'

function memoryFs(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial))
  let failReads = false
  const fs: PinFs = {
    async readFile(file) {
      if (failReads) throw Object.assign(new Error('EBUSY: locked'), { code: 'EBUSY' })
      const text = files.get(file)
      if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return text
    },
    async writeFile(file, text) {
      files.set(file, text)
    },
    async rename(from, to) {
      const text = files.get(from)
      if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      files.delete(from)
      files.set(to, text)
    },
    async mkdir() {
      return undefined
    }
  }
  return { fs, files, failReadsFromNowOn: () => (failReads = true) }
}

const FILE = 'X:\\data\\orca-all-bot-chats\\pins.json'

test('keeps pins outside Orca plugin folders, in the app data folder', () => {
  assert.equal(
    pinsFilePath({ APPDATA: 'X:\\AppData\\Roaming' }, 'win32'),
    path.join('X:\\AppData\\Roaming', 'orca-all-bot-chats', 'pins.json')
  )
  assert.equal(pinsFilePath({}, 'win32'), null)
})

test('reads only well-formed pins, one per chat', () => {
  const pins = parsePins(
    JSON.stringify({
      version: 1,
      pins: [
        { bot: 'A', chatId: 'c1', pinnedAt: 5 },
        { bot: 'A', chatId: 'c1', pinnedAt: 6 },
        { bot: '', chatId: 'c2' },
        { bot: 'B', chatId: 'bad id!' },
        { bot: 'B', chatId: 'c3' }
      ]
    })
  )
  assert.deepEqual(pins, [
    { bot: 'A', chatId: 'c1', pinnedAt: 5 },
    { bot: 'B', chatId: 'c3', pinnedAt: 0 }
  ])
})

test('prune drops gone chats of bots that were read, and keeps pins of bots that failed to read', () => {
  const pins: Pin[] = [
    { bot: 'A', chatId: 'listed', pinnedAt: 1 },
    { bot: 'A', chatId: 'deleted', pinnedAt: 1 },
    { bot: 'Broken', chatId: 'unknown', pinnedAt: 1 },
    { bot: 'Gone', chatId: 'old', pinnedAt: 1 },
    { bot: 'A', chatId: 'new', pinnedAt: 100 }
  ]
  const view = {
    startedAt: 50,
    chats: [{ bot: 'A', chatId: 'listed' }],
    readBots: ['A'],
    complete: false
  }
  // Broken failed this round, so neither its pin nor the pin of a bot that may be Broken renamed goes.
  assert.deepEqual(
    prunePins(pins, view).map((p) => p.chatId),
    ['listed', 'unknown', 'old', 'new']
  )
  // Every bot read: a bot that is gone takes its pins with it.
  assert.deepEqual(
    prunePins(pins, { ...view, readBots: ['A', 'Broken'], complete: true }).map((p) => p.chatId),
    ['listed', 'new']
  )
  // A renamed bot keeps its pinned chat.
  assert.deepEqual(prunePins([{ bot: 'Old', chatId: 'c', pinnedAt: 1 }], {
    startedAt: 50,
    chats: [{ bot: 'New', chatId: 'c' }],
    readBots: ['New'],
    complete: true
  }), [{ bot: 'New', chatId: 'c', pinnedAt: 1 }])
})

test('pin, unpin and prune go through the file, and a read failure never clears it', async () => {
  const disk = memoryFs()
  const store = filePinStore(FILE, disk.fs)
  assert.deepEqual(await store.list(), [])
  await store.set('A', 'c1', true, 10)
  await store.set('B', 'c2', true, 11)
  await store.set('A', 'c1', true, 12)
  assert.deepEqual(
    (await store.list()).map((p) => p.chatId),
    ['c1', 'c2']
  )
  // A fresh store (worker restart, Orca restart, plugin reinstall) reads the same file.
  const again = filePinStore(FILE, disk.fs)
  assert.deepEqual(
    (await again.list()).map((p) => [p.bot, p.chatId, p.pinnedAt]),
    [
      ['A', 'c1', 10],
      ['B', 'c2', 11]
    ]
  )
  await again.set('A', 'c1', false)
  assert.deepEqual(
    (await store.list()).map((p) => p.chatId),
    ['c2']
  )
  const kept = await store.prune({ startedAt: 50, chats: [], readBots: ['A'], complete: false })
  assert.deepEqual(kept.map((p) => p.chatId), ['c2'])
  const pruned = await store.prune({ startedAt: 50, chats: [], readBots: ['A', 'B'], complete: true })
  assert.deepEqual(pruned, [])
  assert.deepEqual(JSON.parse(disk.files.get(FILE)!), { version: 1, pins: [] })

  await store.set('A', 'c9', true, 60)
  disk.failReadsFromNowOn()
  await assert.rejects(() => store.prune({ startedAt: 70, chats: [], readBots: ['A'], complete: true }))
  assert.deepEqual(JSON.parse(disk.files.get(FILE)!).pins.length, 1)
})

test('a damaged file is set aside instead of blocking every pin', async () => {
  const disk = memoryFs({ [FILE]: '{not json' })
  const store = filePinStore(FILE, disk.fs)
  assert.deepEqual(await store.set('A', 'c1', true, 1), [{ bot: 'A', chatId: 'c1', pinnedAt: 1 }])
  assert.ok([...disk.files.keys()].some((name) => name.startsWith(`${FILE}.broken-`)))
})

test('rejects a bad chat id', async () => {
  const store = filePinStore(FILE, memoryFs().fs)
  await assert.rejects(() => store.set('A', '../x', true))
})
