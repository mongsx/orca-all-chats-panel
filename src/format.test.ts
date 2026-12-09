import { assert, test } from 'orca/testing'
import { chatTitleKo, questionPreview, relativeKo } from './format'

test('relative time in Korean', () => {
  const now = new Date(2026, 11, 2, 15, 0, 0).getTime()
  assert.equal(relativeKo(now - 10_000, now), '방금')
  assert.equal(relativeKo(now - 3 * 60_000, now), '3분 전')
  assert.equal(relativeKo(now - 2 * 3_600_000, now), '2시간 전')
  assert.equal(relativeKo(new Date(2026, 11, 1, 9, 0).getTime(), now), '어제')
  assert.equal(relativeKo(new Date(2026, 10, 28, 9, 0).getTime(), now), '4일 전')
  assert.equal(relativeKo(new Date(2026, 10, 3, 9, 0).getTime(), now), '11월 3일')
  assert.equal(relativeKo(new Date(2025, 10, 3, 9, 0).getTime(), now), '2025. 11. 3.')
})

test('titles and question previews', () => {
  assert.equal(chatTitleKo('Home', true), '홈')
  assert.equal(chatTitleKo('질문', false), '질문')
  assert.equal(questionPreview('[Bot: 도우미](bot:abc) 의  답\n봐줘'), '@도우미 의 답 봐줘')
  assert.equal(questionPreview(null), '(아직 질문이 없어요)')
  assert.equal(Array.from(questionPreview('가'.repeat(200), 10)).length, 10)
})
