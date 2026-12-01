import { describe, it, expect, vi, afterEach } from 'vitest'
import { parseAvatarCues, stripAvatarCues } from '@/utils/avatarCue'
import { scheduleAvatarCues } from '@/utils/avatarCuePlayer'

describe('parseAvatarCues', () => {
  it('识别常见动作并从文本里摘掉', () => {
    const out = parseAvatarCues('（抬了下眼）来了？正好。')
    expect(out.cues.map((c) => c.kind)).toEqual(['gaze-up'])
    expect(out.text).toBe('来了？正好。')
  })

  it('词表外的括号原样保留，不瞎删', () => {
    const raw = '（2026-12-01）见记录。（没见过的动作）继续。'
    const out = parseAvatarCues(raw)
    expect(out.cues).toEqual([])
    expect(out.text).toBe(raw)
  })

  it('多个动作按出现顺序返回', () => {
    const out = parseAvatarCues('（别过头）哦。（笑）骗你的。')
    expect(out.cues.map((c) => c.kind)).toEqual(['gaze-away', 'smile'])
    expect(out.text).toBe('哦。骗你的。')
  })

  it('长词优先：「微微一笑」不会被拆成「笑」', () => {
    const out = parseAvatarCues('（微微一笑）好。')
    expect(out.cues[0]?.kind).toBe('smile')
    expect(out.cues).toHaveLength(1)
  })

  it('半角括号和空串都不处理', () => {
    expect(parseAvatarCues('(笑) 你好').cues).toEqual([])
    expect(parseAvatarCues('').text).toBe('')
  })
})

describe('stripAvatarCues', () => {
  it('朗读文本不含动作词', () => {
    expect(stripAvatarCues('（顿了顿）名额。（别过头）你问这个干嘛。')).toBe('名额。你问这个干嘛。')
  })
})

describe('scheduleAvatarCues', () => {
  afterEach(() => vi.useRealTimers())

  it('多个动作按顺序错开，取消后不再触发', () => {
    vi.useFakeTimers()
    const kinds: string[] = []
    const cancel = scheduleAvatarCues(
      '（别过头）哦。（笑）骗你的。（点头）走了。',
      () => ({ playCue: (kind) => kinds.push(kind) }),
      100,
    )

    vi.advanceTimersByTime(1) // 第一条 0ms 触发
    expect(kinds).toEqual(['gaze-away'])
    vi.advanceTimersByTime(99) // 第二条 100ms
    expect(kinds).toEqual(['gaze-away', 'smile'])
    cancel()
    vi.advanceTimersByTime(100) // 第三条原本 200ms，已取消
    expect(kinds).toHaveLength(2)
  })
})
