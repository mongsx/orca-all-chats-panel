// `orca plugin check` renders the panel once per scenario. `requests` stands in for the worker,
// so check never runs the real `orca` CLI.
import { defineCheck, hostError } from 'orca/testing'
import type { ChatsAnswer } from './protocol'

const now = Date.now()
const sample: ChatsAnswer = {
  botCount: 2,
  fetchedAt: now,
  failedBots: [],
  pinned: ['3'],
  bots: [
    { name: '리서치 봇', id: 'bot-1', avatar: { kind: 'mascot', id: 'J1' } },
    { name: '코드 리뷰 봇', id: 'bot-2', avatar: { kind: 'emoji', emoji: '🦊' } }
  ],
  chats: [
    {
      key: 'a:1',
      bot: '리서치 봇',
      chatId: '1',
      title: 'Home',
      home: true,
      lastActivityAt: now - 20_000,
      lastAsked: '회의록 정리해 줘',
      answered: true,
      status: 'done',
      summary: '이번 주 회의록 세 건을 한 페이지로 정리해 두었어요.',
      agent: 'claude',
      model: 'claude-fable-5-2',
      effort: 'max',
      mail: null,
      runChat: false
    },
    {
      key: 'b:2',
      bot: '코드 리뷰 봇',
      chatId: '2',
      title: '로그인 화면 PR 리뷰',
      home: false,
      lastActivityAt: now - 3 * 60_000,
      lastAsked:
        '[Bot: 코드 리뷰 봇](bot:b2) 이 PR의 변경 사항을 보고, 고칠 점이 있으면 알려 줘',
      answered: false,
      status: 'working',
      summary: null,
      agent: 'claude',
      model: 'claude-opus-5-5',
      effort: 'high',
      mail: null,
      runChat: false
    },
    {
      key: 'a:3',
      bot: '리서치 봇',
      chatId: '3',
      title: '배포 일정 확인',
      home: false,
      lastActivityAt: now - 2 * 3_600_000,
      lastAsked: '다음 배포를 금요일로 잡아도 될까?',
      answered: true,
      status: 'waiting',
      summary: '금요일도 가능해요. 다만 테스트 서버 점검이 겹쳐서 오전 배포와 오후 배포 중 하나를 골라 주세요.',
      agent: 'codex',
      model: 'gpt-6.2-astra',
      effort: 'xhigh',
      mail: null,
      runChat: false
    }
  ]
}

export default defineCheck({
  chats: { requests: { 'chats.list': () => sample } },
  byBot: { requests: { 'chats.list': () => sample }, persisted: { plugin: { sortMode: 'bot' } } },
  pinnedTab: { requests: { 'chats.list': () => sample }, persisted: { plugin: { viewTab: 'pinned' } } },
  pinnedEmpty: {
    requests: { 'chats.list': () => ({ ...sample, pinned: [] }) },
    persisted: { plugin: { viewTab: 'pinned' } }
  },
  waitingFirst: { requests: { 'chats.list': () => sample }, persisted: { plugin: { sortMode: 'waiting' } } },
  waitingOnly: { requests: { 'chats.list': () => sample }, persisted: { plugin: { statusFilter: 'waiting' } } },
  workingOnly: { requests: { 'chats.list': () => sample }, persisted: { plugin: { statusFilter: 'working' } } },
  waitingOnlyOtherBot: {
    requests: { 'chats.list': () => sample },
    persisted: { plugin: { statusFilter: 'waiting', botFilter: '코드 리뷰 봇' } }
  },
  statusIssues: {
    requests: {
      'chats.list': () => ({ ...sample, statusIssues: ['이 봇의 "Needs you" 항목을 읽지 못했어요: 코드 리뷰 봇.'] })
    }
  },
  partial: {
    requests: {
      'chats.list': () => ({ ...sample, failedBots: [{ bot: '원격 봇', message: 'unreachable' }] })
    }
  },
  empty: {
    requests: {
      'chats.list': () => ({ botCount: 2, fetchedAt: now, failedBots: [], bots: [], chats: [], pinned: [] })
    }
  },
  runChatsHidden: {
    requests: {
      'chats.list': () => ({
        ...sample,
        chats: [
          {
            ...sample.chats[0],
            key: 'a:r1',
            chatId: 'r1',
            title: '빌드 알림 run 2',
            home: false,
            lastAsked: '[알림] 아래 줄을 그대로 답하세요.',
            runChat: true
          },
          ...sample.chats
        ]
      })
    }
  },
  failed: {
    requests: {
      'chats.list': () => {
        throw hostError('cli_failed', 'Orca 실행 파일을 찾지 못했어요')
      }
    }
  }
})
