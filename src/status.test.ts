import { assert, test } from 'orca/testing'
import { chatStatus } from './status'
import { answerSummary, oneLine, stripInline } from './summary'

test('status: Orca\'s own blocked/waiting first, then working, then a "Needs you" item, else done', () => {
  const s = (agentState: string | null | undefined, needsYou = false, fallbackWorking = false) =>
    chatStatus({ agentState, needsYou, fallbackWorking })
  // Orca says the agent needs a person (a permission request, a question card).
  assert.equal(s('blocked'), 'waiting')
  assert.equal(s('waiting'), 'waiting')
  assert.equal(s('working'), 'working')
  // The user just answered: the bot works on it although its item is still open.
  assert.equal(s('working', true), 'working')
  assert.equal(s('done', true), 'waiting')
  // Not listed by Orca (not loaded since Orca started): not running.
  assert.equal(s(null, true), 'waiting')
  assert.equal(s(null), 'done')
  assert.equal(s('done'), 'done')
  // An unanswered question alone is never 답변 대기, and counts as working only when Orca's states
  // could not be read at all.
  assert.equal(s(null, false, true), 'done')
  assert.equal(s('done', false, true), 'done')
  assert.equal(s(undefined, false, true), 'working')
  assert.equal(s(undefined, true, false), 'waiting')
  assert.equal(s(undefined), 'done')
  // A state a newer Orca might add is not guessed at.
  assert.equal(s('sleeping'), 'done')
})

test('summary: the first prose line\'s first sentence, Markdown stripped', () => {
  assert.equal(
    answerSummary('**예시 파일을 새로 만들었습니다.** `docs/example.md` 파일 속 목록은 방금 정리했습니다.\n\n### 파일에 담긴 내용\n- 하나'),
    '예시 파일을 새로 만들었습니다.'
  )
  // A heading names a part; the line under it is the answer.
  assert.equal(
    answerSummary("### 1. 사과와 배를 한 상자에 담을 수 있나\n**담을 수 있습니다. 단, 상자가 '큰 칸'으로 나뉘어 있어야 합니다.**\n\n- **근거:** …"),
    "담을 수 있습니다. 단, 상자가 '큰 칸'으로 나뉘어 있어야 합니다."
  )
  // Only headings: the first one.
  assert.equal(answerSummary('## 예시 제목\n\n### 다음'), '예시 제목')
  // Lists, links, bot mentions, inline code, quotes.
  assert.equal(answerSummary('- [예시 링크](https://example.com)를 `example.md`에 넣었어요. 나머지는 그대로예요.'), '예시 링크를 example.md에 넣었어요.')
  assert.equal(answerSummary('> [Bot: 봇A](bot:b1) 에게 물어봤어요.'), '@봇A 에게 물어봤어요.')
  // Code blocks, rules and tables are not the answer.
  assert.equal(answerSummary('```ts\nconst x = 1.\n```\n---\n| a | b |\n|---|---|\n변경은 두 줄이에요.'), '변경은 두 줄이에요.')
  // A one-word first sentence takes the next one along.
  assert.equal(answerSummary('네. 이 예제에서는 상자를 두 개까지 쌓을 수 있습니다. 세 번째 상자는 옆에 둡니다.'), '네. 이 예제에서는 상자를 두 개까지 쌓을 수 있습니다.')
  // A restated question (even numbered inside bold) takes its answer along.
  assert.equal(answerSummary('**1. 상자가 저절로 닫히나요?** 네, 저절로 닫혀요. 뚜껑이 무거워서 그렇습니다.'), '상자가 저절로 닫히나요? 네, 저절로 닫혀요.')
  // Version numbers are not sentence ends.
  assert.equal(answerSummary('예제 버전(1.2.3)은 숫자 세 개로 돼 있어요. 다음 줄로 넘어가요.'), '예제 버전(1.2.3)은 숫자 세 개로 돼 있어요.')
  // One line, cut with an ellipsis.
  const long = answerSummary('가'.repeat(300))!
  assert.equal(Array.from(long).length, 100)
  assert.ok(long.endsWith('…'))
  assert.equal(answerSummary('첫 줄\n둘째 줄'), '첫 줄')
  assert.equal(answerSummary(null), null)
  assert.equal(answerSummary('   '), null)
  assert.equal(answerSummary(' NO_REPLY\n'), null)
  assert.equal(answerSummary('```\nonly code\n```'), null)
})

test('summary: agent mail reads by sender and subject, never handles', () => {
  const mail = '──── From: STRUCTWORKER_AB (structworker_ab) (worker_done) ────\nSubject: 예시 작업 완료\n본문'
  assert.equal(answerSummary(mail), '작업 에이전트 보고 · 예시 작업 완료')
})

test('summary helpers', () => {
  assert.equal(stripInline('**굵게** 와 *기울임* 과 ~~취소~~ 와 _밑줄_ 과 ![그림](a.png)'), '굵게 와 기울임 과 취소 와 밑줄 과 그림')
  assert.equal(stripInline('a_b_c 와 2*3*4 는 그대로'), 'a_b_c 와 2*3*4 는 그대로')
  assert.equal(oneLine('  여러   칸\n줄  '), '여러 칸 줄')
  assert.equal(Array.from(oneLine('😀'.repeat(20), 5)).length, 5)
})
