import { assert, test } from 'orca/testing'
import { mailLabel } from './labels'
import { isMail, parseMail } from './mail'

const RULE = '─'.repeat(60)
const worker =
  '──── From: STRUCTWORKER_00000000-0000-4000-8000-000000000001 (structworker_00000000-0000-4000-8000-000000000001) (worker_done) ────\n' +
  'Subject: 정렬 기능 추가 (0.2.0)\n정렬 상자를 넣었어요…\n[Payload: {"id":"t-1"}]\n' +
  RULE

test('a worker report shows who and the subject, never the handle', () => {
  const mail = parseMail(worker)
  assert.deepEqual(mail, { from: 'worker', fromBot: null, type: 'worker_done', urgent: false, subject: '정렬 기능 추가 (0.2.0)' })
  assert.equal(mailLabel(mail!), '작업 에이전트 보고 · 정렬 기능 추가 (0.2.0)')
})

test('other senders and types', () => {
  const q = parseMail('──── From: DISPATCH:CTX_000000000001 (dispatch:ctx_000000000001) (question) ────\nSubject: Question\n…')
  assert.equal(mailLabel(q!), '작업 에이전트 질문 · Question')
  const names = new Map([['c-2', '도우미 2'], ['11111111-2222-4333-8444-555555555555', '도우미']])
  const fromChat = parseMail('──── From: ORCA_SESSION_ID:C-2 (orca_session_id:c-2) [URGENT] (handoff) ────\nSubject: 넘겨요', names)
  assert.equal(mailLabel(fromChat!), '긴급 도우미 2 봇 인계 · 넘겨요')
  const byId = parseMail('──── From: BOT:11111111-2222-4333-8444-555555555555 (bot:11111111-2222-4333-8444-555555555555) (question) ────\nSubject: 질문', names)
  assert.equal(mailLabel(byId!), '도우미 봇 질문 · 질문')
  const unknownId = parseMail('──── From: BOT:0000AAAA-1111-2222-3333-444455556666 (bot:0000aaaa-1111-2222-3333-444455556666) (status) ────\nSubject: s')
  assert.equal(mailLabel(unknownId!), '다른 봇 소식 · s')
  const remote = parseMail('──── From: 리서치봇 on 노트북 (question) ────\nSubject: 자료 요청')
  assert.equal(mailLabel(remote!), '리서치봇 봇 질문 · 자료 요청')
  assert.equal(mailLabel(parseMail('──── From: an agent on 노트북 (status) ────\nSubject: x')!), '다른 컴퓨터의 에이전트 소식 · x')
  assert.equal(mailLabel(parseMail('──── From: RUN:RUN_1 (run:run_1) (status) ────\nSubject: 진행')!), '총괄 에이전트 소식 · 진행')
  assert.equal(mailLabel(parseMail('──── From: X (x) (something_new) ────\nSubject: y')!), '다른 에이전트 메일 · y')
})

test('folded or cut previews keep the sender but drop an unreliable subject; other text is not mail', () => {
  const folded = worker.replace(/\n/g, ' ').slice(0, 200)
  assert.ok(isMail(folded))
  assert.equal(mailLabel(parseMail(folded)!), '작업 에이전트 보고')
  assert.equal(parseMail('그냥 질문이에요'), null)
  assert.equal(parseMail('──── From: 깨진 머리글'), null)
  assert.ok(!isMail('[Bot: 도우미 2](bot:x) 봐 줘'))
})
