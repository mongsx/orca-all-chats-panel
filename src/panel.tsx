// "전체 봇 대화": every bot's chats in one list, newest first. The worker reads them from the
// `orca` CLI and Orca's own records; this file only draws them. No build step: Orca compiles the
// JSX when it loads.
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  EmptyState,
  Heading,
  IconButton,
  Image,
  Link,
  plugin,
  read,
  Row,
  Select,
  set,
  Skeleton,
  Spinner,
  Stack,
  Switch,
  Tab,
  Tabs,
  Text,
  update,
  type OrcaNode,
  type PanelContext
} from 'orca'
import { chatTitleKo, questionPreview, relativeKo } from './format'
import { botMark, mailLabel, mascotImage, runLabel } from './labels'
import type { BotInfo, ChatRow, ChatsAnswer } from './protocol'
import { STATUS_LABELS, STATUS_TONES } from './status'
import {
  ALL_BOTS,
  botNames,
  botOptions,
  filterByBot,
  groupByBot,
  isSortMode,
  isStatusFilter,
  isViewTab,
  onlyPinned,
  onlyStatus,
  SORT_OPTIONS,
  sortChats,
  withoutRunChats,
  type SortMode,
  type StatusFilter,
  type ViewTab
} from './sort'

/** How often an open, visible panel asks again. One round is one `orca` CLI call per bot. */
const AUTO_REFRESH_MS = 60_000
/** How often the "3분 전" labels move on, without asking the worker. */
const CLOCK_MS = 30_000

const data = atom<ChatsAnswer | null>(null)
const loading = atom(false)
const failure = atom<string | null>(null)
const now = atom(Date.now())
/** Remembered across panel reloads and restarts, in the panel's own state (no capability). */
const sortMode = atom<SortMode>('sortMode', 'newest', { persist: 'plugin' })
const botFilter = atom<string>('botFilter', ALL_BOTS, { persist: 'plugin' })
const openFailure = atom<string | null>(null)
/** The chat being opened (its key), and the last open the worker confirmed on screen. */
const opening = atom<string | null>(null)
const openDone = atom<string | null>(null)
/** "전체" or "고정", remembered like the sort. */
const viewTab = atom<ViewTab>('viewTab', 'all', { persist: 'plugin' })
/** Pinned chat ids as the worker keeps them (null until known, or when they cannot be read). */
const pinnedIds = atom<string[] | null>(null)
const pinFailure = atom<string | null>(null)
/** "자동화 실행 채팅도 보기": off by default, remembered like the sort. */
const showRunChats = atom<boolean>('showRunChats', false, { persist: 'plugin' })
/**
 * The pressed chip, "작업 중 N" (`working`) or "답변 대기 N" (`waiting`), or 'none'. One at a time:
 * pressing one lets go of the other. Remembered like the bot choice; the chip stays visibly pressed
 * and the list says what it leaves out, so a reopened panel never looks short for no reason.
 * (A new key: the old `waitingOnly` meant "not answered yet", now 작업 중, so it is not carried over.)
 */
const statusFilter = atom<string>('statusFilter', 'none', { persist: 'plugin' })

let pending: Promise<void> | null = null
/** Counts pin presses, so an answer that started before one does not undo it on screen. */
let pinPresses = 0

export function refresh(): Promise<void> {
  pending ??= (async () => {
    set(loading, true)
    const presses = pinPresses
    try {
      const answer = await plugin.request('chats.list', undefined, { timeoutMs: 60_000 })
      set(data, answer)
      if (answer.pinned && presses === pinPresses) set(pinnedIds, answer.pinned)
      set(failure, null)
    } catch (error) {
      set(failure, error instanceof Error ? error.message : String(error))
    } finally {
      set(now, Date.now())
      set(loading, false)
      pending = null
    }
  })()
  return pending
}

export function setup(ctx: PanelContext): void {
  pending = null
  void refresh()
  const clock = setInterval(() => {
    if (read(ctx.visible)) set(now, Date.now())
  }, CLOCK_MS)
  const auto = setInterval(() => {
    if (read(ctx.visible)) void refresh()
  }, AUTO_REFRESH_MS)
  ctx.signal.addEventListener('abort', () => {
    clearInterval(clock)
    clearInterval(auto)
  })
}

function withPin(ids: readonly string[] | null, chatId: string, pinned: boolean): string[] {
  const rest = (ids ?? []).filter((id) => id !== chatId)
  return pinned ? [...rest, chatId] : rest
}

/** "고정" / "고정 해제": shown at once, saved by the worker, undone on screen if saving fails. */
async function setPinned(chat: ChatRow, pinned: boolean): Promise<void> {
  const press = ++pinPresses
  update(pinnedIds, (ids) => withPin(ids, chat.chatId, pinned))
  set(pinFailure, null)
  try {
    const answer = await plugin.request(
      'chat.pin',
      { bot: chat.bot, chatId: chat.chatId, pinned },
      { timeoutMs: 15_000 }
    )
    if (press === pinPresses) set(pinnedIds, answer.pinned)
  } catch (error) {
    update(pinnedIds, (ids) => withPin(ids, chat.chatId, !pinned))
    const why = error instanceof Error ? error.message : String(error)
    const title = chatTitleKo(chat.title, chat.home)
    set(pinFailure, `'${title}' 대화를 ${pinned ? '고정하지' : '고정 해제하지'} 못했어요. ${why}`)
  }
}

async function openChat(chat: ChatRow, bot: BotInfo | undefined): Promise<void> {
  // A second press on the same title while it opens changes nothing.
  if (!bot?.id || read(opening) === chat.key) return
  const title = chatTitleKo(chat.title, chat.home)
  set(opening, chat.key)
  set(openFailure, null)
  set(openDone, null)
  try {
    // The worker answers only once Orca shows this chat. A cold bot switch can take ~10 s, and a
    // stuck bot link is stopped and sent again; the worker's worst case stays under this wait.
    await plugin.request('chat.open', { chatId: chat.chatId, botId: bot.id, title }, { timeoutMs: 60_000 })
    if (read(opening) === chat.key) set(openDone, `'${title}' 대화를 열었어요.`)
  } catch (error) {
    // A newer press took over; that press reports for itself.
    if ((error as { code?: unknown }).code === 'superseded' || read(opening) !== chat.key) return
    const why = error instanceof Error ? error.message : String(error)
    set(
      openFailure,
      `'${title}' 대화를 열지 못했어요. ${why} 그 봇의 화면을 띄우지 못했으니, Orca 왼쪽 사이드바에서 '${chat.bot}' 봇을 열고 대화를 골라 주세요.`
    )
  } finally {
    if (read(opening) === chat.key) set(opening, null)
  }
}

/** The bot's letter (or emoji) in a round badge whose colour is fixed per bot. */
function BotMark({ name, bot }: { name: string; bot: BotInfo | undefined }) {
  // Orca's own mascot picture when the bot has one; else its emoji or letter, as Orca does.
  const picture = mascotImage(bot?.avatar)
  if (picture) {
    // Image's smallest size is about 48px; a 22px box keeps it the size of the letter mark.
    return (
      <Box width={22} height={22} shrink={false}>
        <Image src={picture} alt={name} size="full" fit="contain" rounded />
      </Box>
    )
  }
  const mark = botMark(name, bot?.avatar)
  return (
    <Box
      minWidth={20}
      height={20}
      paddingX="xs"
      radius="full"
      border={mark.tone}
      background={mark.tone}
      align="center"
      justify="center"
      shrink={false}
    >
      <Text size="xs" weight="semibold">
        {mark.glyph}
      </Text>
    </Box>
  )
}

/** The question a card shows while there is no answer to it: agent mail by sender and subject. */
function questionText(chat: ChatRow): string {
  return chat.mail ? questionPreview(mailLabel(chat.mail), 70) : questionPreview(chat.lastAsked, 70)
}

/**
 * The card body: one line from the agent's last answer. Before the first reply to the latest
 * question, "답변 작성 중…" (while the bot works) or "아직 답변이 없어요", with that question marked
 * as the owner's.
 */
function CardBody({ chat }: { chat: ChatRow }) {
  if (chat.summary) {
    return (
      <Text size="sm" truncate>
        {chat.summary}
      </Text>
    )
  }
  let line: string
  if (chat.answered) line = '(답변에 요약할 글이 없어요)'
  else if (!chat.lastAsked) line = '아직 대화가 없어요'
  else line = `${chat.status === 'working' ? '답변 작성 중…' : '아직 답변이 없어요'} · 내 질문: ${questionText(chat)}`
  return (
    <Text size="sm" muted truncate>
      {line}
    </Text>
  )
}

function ChatItem({
  chat,
  at,
  bot,
  busy,
  pinned
}: {
  chat: ChatRow
  at: number
  bot: BotInfo | undefined
  /** This chat is being opened. */
  busy: boolean
  pinned: boolean
}) {
  const run = runLabel(chat)
  const title = chatTitleKo(chat.title, chat.home)
  return (
    <Box border radius="md" padding="sm" gap="xs" direction="column">
      <Row justify="between" align="center" gap="sm">
        <Row gap="xs" align="center">
          <BotMark name={chat.bot} bot={bot} />
          <Text size="xs" muted truncate>
            {relativeKo(chat.lastActivityAt, at)} · {chat.bot}
          </Text>
        </Row>
        <Row gap="xs" align="center">
          <Badge tone={STATUS_TONES[chat.status]}>{STATUS_LABELS[chat.status]}</Badge>
          {/* Filled while pinned, so the state shows without hovering. */}
          <IconButton
            icon="star"
            size="xs"
            label={pinned ? '고정 해제' : '고정'}
            tooltip={pinned ? '고정됨. 누르면 "고정" 탭에서 빼요' : '이 대화를 "고정" 탭에 모아 둬요'}
            variant={pinned ? 'solid' : 'ghost'}
            tone={pinned ? 'accent' : undefined}
            onPress={() => setPinned(chat, !pinned)}
          />
        </Row>
      </Row>
      <Row gap="xs" align="center">
        {/* The title is the one way to open the chat: a Link is a real control, so Tab reaches it and Enter presses it. */}
        <Text weight="semibold" truncate>
          {bot?.id ? <Link onPress={() => openChat(chat, bot)}>{title}</Link> : title}
        </Text>
        {busy ? <Spinner label="여는 중…" labelHidden /> : null}
      </Row>
      <CardBody chat={chat} />
      {run ? (
        <Text size="xs" muted truncate>
          {run}
        </Text>
      ) : null}
    </Box>
  )
}

/** "봇 고르기": "모든 봇" plus one entry per bot. Select options are text only, so no pictures here. */
function BotPicker({ names, selected }: { names: string[]; selected: string }) {
  return (
    <Select
      label="봇 고르기"
      labelHidden
      value={selected}
      options={botOptions(names)}
      onChange={(value) => set(botFilter, value)}
    />
  )
}

/** A pressed chip: which status, and how many chats are in it across every bot. */
type ChipFilter = { status: StatusFilter; total: number }

const EMPTY_FILTERED: Record<StatusFilter, { title: string; none: string }> = {
  working: { title: '작업 중인 대화가 없어요', none: '지금 일하고 있는 봇이 없어요.' },
  waiting: { title: '답변 대기인 대화가 없어요', none: '봇이 기다리는 답이 없어요.' }
}

/**
 * With a chip pressed, the chip still counts every chat in that status while the list keeps the
 * tab and bot choice. When that leaves some out, say how many and why, with a way back.
 */
function FilterNote({
  filter,
  shown,
  notPinned,
  otherBots
}: {
  filter: ChipFilter
  shown: number
  notPinned: number
  otherBots: number
}) {
  if (shown >= filter.total) return null
  const why: string[] = []
  if (notPinned > 0) why.push(`고정하지 않은 대화 ${notPinned}개`)
  if (otherBots > 0) why.push(`다른 봇의 대화 ${otherBots}개`)
  return (
    <Callout tone="neutral" icon="filter">
      <Stack gap="xs">
        <Text size="sm">{`${STATUS_LABELS[filter.status]} ${filter.total}개 중 ${shown}개만 보여요. 안 보이는 것: ${why.join(', ')}.`}</Text>
        <Row gap="xs" wrap>
          {notPinned > 0 ? (
            <Button size="xs" variant="outline" onPress={() => set(viewTab, 'all')}>
              '전체' 탭 보기
            </Button>
          ) : null}
          {otherBots > 0 ? (
            <Button size="xs" variant="outline" onPress={() => set(botFilter, ALL_BOTS)}>
              모든 봇 보기
            </Button>
          ) : null}
        </Row>
      </Stack>
    </Callout>
  )
}

/** The sort, "봇 고르기" and rows of one tab. Both tabs share the same sort and bot choice. */
function ChatList({
  chats,
  item,
  mode,
  wanted,
  filter
}: {
  chats: readonly ChatRow[]
  item: (chat: ChatRow) => OrcaNode
  mode: SortMode
  wanted: string
  /** Set while a chip is pressed. */
  filter: ChipFilter | null
}) {
  // Bots come from the whole tab, so the dropdown does not change when a chip is pressed.
  const bots = botNames(chats)
  const bot = bots.includes(wanted) ? wanted : ALL_BOTS
  const byBot = filterByBot(chats, bot)
  const shown = sortChats(filter === null ? byBot : onlyStatus(byBot, filter.status), mode)
  const inTab = filter === null ? 0 : onlyStatus(chats, filter.status).length
  return (
    <Stack gap="sm">
      <Select
        label="정렬"
        labelHidden
        value={mode}
        options={SORT_OPTIONS}
        onChange={(value) => set(sortMode, isSortMode(value) ? value : 'newest')}
      />
      {bots.length > 1 ? <BotPicker names={bots} selected={bot} /> : null}
      {filter !== null ? (
        <FilterNote filter={filter} shown={shown.length} notPinned={filter.total - inTab} otherBots={inTab - shown.length} />
      ) : null}
      {filter !== null && shown.length === 0 ? (
        <EmptyState
          icon="check"
          title={EMPTY_FILTERED[filter.status].title}
          description={filter.total === 0 ? EMPTY_FILTERED[filter.status].none : undefined}
        >
          <Button size="sm" variant="outline" onPress={() => set(statusFilter, 'none')}>
            모든 대화 보기
          </Button>
        </EmptyState>
      ) : mode === 'bot'
        ? groupByBot(shown).map((group) => (
            <Stack key={group.bot} gap="xs">
              <Text size="sm" weight="semibold">
                {`${group.bot} · ${group.chats.length}개`}
              </Text>
              {group.chats.map(item)}
            </Stack>
          ))
        : shown.map(item)}
    </Stack>
  )
}

/**
 * A chip that filters: filled with a check while on, outlined while off. Orca draws a Button's tone
 * only as accent (filled) or danger, so "on" uses accent; the kit has no pressed attribute, so the
 * check, the fill and the tooltip carry the state. Pressing one chip lets go of the other.
 */
function StatusChip({ status, count, pressed }: { status: StatusFilter; count: number; pressed: boolean }) {
  const label = STATUS_LABELS[status]
  return (
    <Button
      size="xs"
      tone={pressed ? 'accent' : undefined}
      variant={pressed ? 'solid' : 'outline'}
      icon={pressed ? 'check' : undefined}
      tooltip={pressed ? `${label}인 대화만 보는 중이에요. 누르면 모든 대화를 봐요.` : `누르면 ${label}인 대화만 봐요.`}
      onPress={() => set(statusFilter, pressed ? 'none' : status)}
    >
      {`${label} ${count}`}
    </Button>
  )
}

export default function Panel() {
  const answer = read(data)
  const busy = read(loading)
  const error = read(failure)
  const openError = read(openFailure)
  const doneNote = read(openDone)
  const busyKey = read(opening)
  const pinError = read(pinFailure)
  const at = read(now)
  const showRuns = read(showRunChats) === true
  const allChats = answer?.chats ?? []
  // Every count, tab, sort and filter below sees only these.
  const chats = withoutRunChats(allChats, showRuns)
  const hiddenRuns = allChats.filter((chat) => chat.runChat).length
  const counts: Record<StatusFilter, number> = {
    working: onlyStatus(chats, 'working').length,
    waiting: onlyStatus(chats, 'waiting').length
  }
  const storedFilter = read(statusFilter)
  const pressed: StatusFilter | null = isStatusFilter(storedFilter) ? storedFilter : null
  const filter: ChipFilter | null = pressed ? { status: pressed, total: counts[pressed] } : null
  const stored = read(sortMode)
  const mode: SortMode = isSortMode(stored) ? stored : 'newest'
  const wanted = read(botFilter)
  const storedTab = read(viewTab)
  const tab: ViewTab = isViewTab(storedTab) ? storedTab : 'all'
  const pinned = new Set(read(pinnedIds) ?? [])
  const pinnedChats = onlyPinned(chats, pinned)
  const botInfo = new Map((answer?.bots ?? []).map((info) => [info.name, info]))

  const item = (chat: ChatRow) => (
    <ChatItem
      key={chat.key}
      chat={chat}
      at={at}
      bot={botInfo.get(chat.bot)}
      busy={busyKey === chat.key}
      pinned={pinned.has(chat.chatId)}
    />
  )

  return (
    <Stack gap="md">
      <Row justify="between" align="center">
        <Heading>전체 봇 대화</Heading>
        <IconButton
          icon="refresh"
          label="새로고침"
          tooltip="새로고침"
          variant="ghost"
          disabled={busy}
          onPress={refresh}
        />
      </Row>

      {answer ? (
        <Row gap="xs" wrap>
          <Badge tone="neutral">{`봇 ${answer.botCount}개`}</Badge>
          <Badge tone="neutral">{`대화 ${chats.length}개`}</Badge>
          {(['working', 'waiting'] as const).map((status) =>
            counts[status] > 0 || pressed === status ? (
              <StatusChip key={status} status={status} count={counts[status]} pressed={pressed === status} />
            ) : null
          )}
          <Text size="xs" muted>
            {busy ? '불러오는 중…' : `${relativeKo(answer.fetchedAt, at)} 확인`}
          </Text>
        </Row>
      ) : null}

      {answer && (hiddenRuns > 0 || showRuns) ? (
        <Row gap="xs" align="center">
          <Switch label="자동화 실행 채팅도 보기" checked={showRuns} onChange={(checked) => set(showRunChats, checked)} />
          <Text size="xs" muted>
            {`${hiddenRuns}개`}
          </Text>
        </Row>
      ) : null}

      {error ? (
        <Callout tone="danger" title="봇 대화를 불러오지 못했어요">
          <Text size="sm">{error}</Text>
        </Callout>
      ) : null}

      {doneNote && !openError ? (
        <Text size="sm" tone="success">
          {`✓ ${doneNote}`}
        </Text>
      ) : null}

      {openError ? (
        <Callout tone="warning" title="열지 못했어요">
          <Text size="sm">{openError}</Text>
        </Callout>
      ) : null}

      {pinError ? (
        <Callout tone="warning" title="고정하지 못했어요">
          <Text size="sm">{pinError}</Text>
        </Callout>
      ) : null}

      {answer && answer.pinned === null && answer.pinsError ? (
        <Callout tone="warning" title="고정 목록을 읽지 못했어요">
          <Text size="sm">{answer.pinsError}</Text>
        </Callout>
      ) : null}

      {answer && (answer.statusIssues?.length ?? 0) > 0 ? (
        <Callout tone="neutral" title="상태를 일부 확인하지 못했어요">
          <Text size="sm">{answer.statusIssues!.join(' ')}</Text>
        </Callout>
      ) : null}

      {answer && answer.failedBots.length > 0 ? (
        <Callout tone="warning" title="일부 봇의 대화를 읽지 못했어요">
          <Text size="sm">{answer.failedBots.map((f) => f.bot).join(', ')}</Text>
        </Callout>
      ) : null}

      {!answer && !error ? <Skeleton lines={6} label="봇 대화를 불러오는 중" /> : null}

      {answer ? (
        <Tabs label="보기" value={tab} onChange={(value) => set(viewTab, isViewTab(value) ? value : 'all')}>
          <Tab value="all" label="전체">
            {tab !== 'all' ? null : chats.length === 0 ? (
              <EmptyState
                icon="bot"
                title="아직 대화가 없어요"
                description={answer.botCount === 0 ? '만든 봇이 없어요.' : '봇에게 말을 걸면 여기에 나타나요.'}
              />
            ) : (
              <ChatList chats={chats} item={item} mode={mode} wanted={wanted} filter={filter} />
            )}
          </Tab>
          <Tab value="pinned" label={pinnedChats.length > 0 ? `고정 ${pinnedChats.length}` : '고정'}>
            {tab !== 'pinned' ? null : pinnedChats.length === 0 ? (
              <EmptyState
                icon="star"
                title="고정한 대화가 없어요"
                description="'전체' 탭에서 대화 오른쪽 위의 별(고정)을 누르면 여기에 모여요."
              />
            ) : (
              <ChatList chats={pinnedChats} item={item} mode={mode} wanted={wanted} filter={filter} />
            )}
          </Tab>
        </Tabs>
      ) : null}
    </Stack>
  )
}
