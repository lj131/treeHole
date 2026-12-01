/**
 * 分段回复的朗读范围：点任意一条气泡都要念**整轮**。
 *
 * 回归背景：分段后自动朗读只念了最后一段（"说完了。这回够详细了吧？"），
 * 手动朗读也要点三次 —— 这是分段改动带进来的真实 UX 退化。
 */
import { describe, it, expect } from 'vitest'
import { burstStartIndex, burstEndIndex, burstText, expandBreaks } from '@/utils/chatBurst'
import type { ChatMessage } from '@/types/api'

type Msg = { continuation?: boolean; content: string }

const burst: Msg[] = [
  { content: '用户的问题' },
  { content: '第一段。' },
  { content: '第二段。', continuation: true },
  { content: '第三段。', continuation: true },
  { content: '另一轮回复。' },
]

describe('chatBurst', () => {
  it('点任意一段都定位到整轮的第一条', () => {
    expect(burstStartIndex(burst, 1)).toBe(1)
    expect(burstStartIndex(burst, 2)).toBe(1)
    expect(burstStartIndex(burst, 3)).toBe(1)
  })

  it('整轮的最后一条不包含下一轮', () => {
    expect(burstEndIndex(burst, 1)).toBe(3)
    expect(burstEndIndex(burst, 3)).toBe(3)
  })

  it('点任意一段朗读的都是整轮全文', () => {
    const expected = '第一段。第二段。第三段。'
    expect(burstText(burst, 1)).toBe(expected)
    expect(burstText(burst, 2)).toBe(expected)
    expect(burstText(burst, 3)).toBe(expected)
  })

  it('不分段时行为等同"朗读这条"', () => {
    const single = [{ content: '用户' }, { content: '就一句话。' }]
    expect(burstText(single, 1)).toBe('就一句话。')
    expect(burstStartIndex(single, 1)).toBe(1)
  })

  it('段间不加分隔符（后端只在句末标点断，拼回去就是原文）', () => {
    const msgs = [{ content: '你好。' }, { content: '我在这儿。', continuation: true }]
    expect(burstText(msgs, 1)).toBe('你好。我在这儿。')
  })

  it('越界下标不崩', () => {
    expect(burstStartIndex([], 5)).toBe(0)
    expect(burstEndIndex([], 5)).toBe(0)
    expect(burstText([], 5)).toBe('')
  })

  it('历史消息里的 undefined content 被当成空串', () => {
    const msgs = [{ content: '第一段。', continuation: undefined }, { content: undefined as unknown as string, continuation: true }]
    expect(burstText(msgs, 0)).toBe('第一段。')
  })
})

describe('expandBreaks（刷新后还原气泡）', () => {
  const full = '第一段内容。第二段内容。第三段内容。'
  // 断点在「。」之后：第 6 和第 12 个字符
  const stored: ChatMessage[] = [
    { role: 'user', content: '问题' },
    { role: 'assistant', content: full, breaks: [6, 12] },
  ]

  it('一条带 breaks 的历史消息还原成三条气泡', () => {
    const out = expandBreaks(stored)
    expect(out).toHaveLength(4)
    expect(out[1]?.content).toBe('第一段内容。')
    expect(out[2]?.content).toBe('第二段内容。')
    expect(out[3]?.content).toBe('第三段内容。')
    expect(out[1]?.continuation).toBeFalsy()
    expect(out[2]?.continuation).toBe(true)
    expect(out[3]?.continuation).toBe(true)
  })

  it('拼回去等于原文，一个字不差', () => {
    const out = expandBreaks(stored).slice(1)
    expect(out.map((m) => m.content).join('')).toBe(full)
  })

  it('还原后不再带 breaks，避免二次展开', () => {
    const out = expandBreaks(stored)
    expect(out.every((m) => !m.breaks)).toBe(true)
    expect(expandBreaks(out)).toEqual(out)
  })

  it('没有 breaks 的消息原样返回（同一个对象）', () => {
    const plain: ChatMessage[] = [{ role: 'assistant', content: '就一句。' }]
    expect(expandBreaks(plain)[0]).toBe(plain[0])
  })

  it('越界/非法偏移被忽略，不切出空气泡', () => {
    const bad: ChatMessage[] = [
      { role: 'assistant', content: '短。', breaks: [0, 2, 99, Number.NaN] },
    ]
    expect(expandBreaks(bad)).toEqual(bad)
  })

  it('乱序偏移按大小排好再切', () => {
    const out = expandBreaks([{ role: 'assistant', content: full, breaks: [12, 6] }])
    expect(out.map((m) => m.content).join('')).toBe(full)
    expect(out[0]?.content).toBe('第一段内容。')
  })
})
