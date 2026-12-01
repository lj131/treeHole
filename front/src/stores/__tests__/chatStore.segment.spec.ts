/**
 * chatStore 分段回复（2026-12-01）。
 *
 * 后端在句末推 `{"break": true}`，前端要：
 *   ① 另起一个气泡（标 `continuation`，UI 不重复头像）
 *   ② 记忆回响只挂在**第一条**上
 *   ③ 流结束时清掉尾部空气泡
 *   ④ 重新生成时删掉**整轮**的所有气泡（不是只删最后一条）
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import type { StreamCallbacks } from '@/api/chat'

const sendChatStream = vi.fn<(msg: string, cb: StreamCallbacks, opts?: unknown) => { abort: () => void }>()

vi.mock('@/api', () => ({
  sendChatStream: (msg: string, cb: StreamCallbacks, opts?: unknown) => sendChatStream(msg, cb, opts),
  switchCharacter: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  getHistory: vi.fn<() => Promise<{ messages: never[] }>>().mockResolvedValue({ messages: [] }),
  getCurrentCharacter: vi.fn<() => Promise<unknown>>().mockResolvedValue({
    character: { id: 'linwan', name: '林婉' },
  }),
  getCharacterState: vi.fn<() => Promise<unknown>>().mockResolvedValue({ state: {} }),
  getRelationship: vi.fn<() => Promise<unknown>>().mockResolvedValue({
    relationship: { level: '朋友', last_reason: '' },
    favorability: 60,
  }),
  getCharacters: vi.fn<() => Promise<unknown>>().mockResolvedValue({ characters: [] }),
  getLongMemory: vi.fn<() => Promise<unknown>>().mockResolvedValue({ long_memory: [] }),
  getEvents: vi.fn<() => Promise<unknown>>().mockResolvedValue({ events: [] }),
  getProactive: vi.fn<() => Promise<unknown>>().mockResolvedValue({ message: null }),
  getGreeting: vi.fn<() => Promise<unknown>>().mockResolvedValue({ message: null, level: 0, hours: 0 }),
}))

vi.mock('@/utils/notification', () => ({
  sendNotification: vi.fn<(title: string, body: string) => void>(),
}))

import { useChatStore } from '@/stores/chatStore'
import { sendNotification } from '@/utils/notification'

/** 每次 send 都会注册一组回调，这里捕获最近一次，用来手动驱动事件流 */
let captured: StreamCallbacks | null = null

function armStream(): void {
  captured = null
  sendChatStream.mockImplementation((_msg: string, cb: StreamCallbacks) => {
    captured = cb
    return { abort: () => {} }
  })
}

function cb(): StreamCallbacks {
  if (!captured) throw new Error('sendChatStream 没有被调用')
  return captured
}

describe('chatStore - 分段回复', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    sendChatStream.mockReset()
    vi.mocked(sendNotification).mockClear()
  })

  it('break 之后另起一个气泡，标 continuation', async () => {
    const store = useChatStore()
    armStream()

    await store.send('你好')
    const c = cb()
    c.onToken?.('第一句话。')
    c.onBreak?.()
    c.onToken?.('第二句话。')
    c.onDone?.(60)

    const assistants = store.messages.filter((m) => m.role === 'assistant')
    expect(assistants).toHaveLength(2)
    expect(assistants[0]?.content).toBe('第一句话。')
    expect(assistants[0]?.continuation).toBeFalsy()
    expect(assistants[1]?.content).toBe('第二句话。')
    expect(assistants[1]?.continuation).toBe(true)
  })

  it('桌面通知念整轮，不只最后一段', async () => {
    const store = useChatStore()
    armStream()

    await store.send('你好')
    const c = cb()
    c.onToken?.('第一段。')
    c.onBreak?.()
    c.onToken?.('第二段。')
    c.onDone?.(60)

    expect(sendNotification).toHaveBeenCalledTimes(1)
    expect(sendNotification).toHaveBeenCalledWith('林婉', '第一段。第二段。')
  })

  it('记忆回响只挂在第一条气泡上', async () => {
    const store = useChatStore()
    armStream()

    await store.send('你好')
    const c = cb()
    c.onMemories?.([{ text: '你喜欢美式', collection: 'long_memory' }])
    c.onToken?.('第一句。')
    c.onBreak?.()
    c.onToken?.('第二句。')
    c.onDone?.(60)

    const assistants = store.messages.filter((m) => m.role === 'assistant')
    expect(assistants[0]?.memories).toHaveLength(1)
    expect(assistants[1]?.memories).toBeUndefined()
  })

  it('上一段为空时不新建气泡（避免空气泡）', async () => {
    const store = useChatStore()
    armStream()

    await store.send('你好')
    const c = cb()
    c.onBreak?.() // 一个 token 都还没来
    c.onToken?.('只有一句。')
    c.onDone?.(60)

    const assistants = store.messages.filter((m) => m.role === 'assistant')
    expect(assistants).toHaveLength(1)
    expect(assistants[0]?.content).toBe('只有一句。')
  })

  it('流结束时清掉尾部空气泡（断点正好落在最后一句）', async () => {
    const store = useChatStore()
    armStream()

    await store.send('你好')
    const c = cb()
    c.onToken?.('完整的一句话。')
    c.onBreak?.() // 后端在最后一句断开，后面没有 token 了
    c.onDone?.(60)

    const assistants = store.messages.filter((m) => m.role === 'assistant')
    expect(assistants).toHaveLength(1)
    expect(assistants[0]?.content).toBe('完整的一句话。')
  })

  it('没有 break 时仍是一条消息（不分段的行为不变）', async () => {
    const store = useChatStore()
    armStream()

    await store.send('你好')
    const c = cb()
    c.onToken?.('嗯。')
    c.onToken?.('我在。')
    c.onDone?.(60)

    const assistants = store.messages.filter((m) => m.role === 'assistant')
    expect(assistants).toHaveLength(1)
    expect(assistants[0]?.content).toBe('嗯。我在。')
  })

  it('出错时清掉本轮所有分段气泡', async () => {
    const store = useChatStore()
    armStream()

    await store.send('你好')
    const c = cb()
    c.onToken?.('第一句。')
    c.onBreak?.()
    c.onToken?.('第二句')
    c.onError?.('网络炸了')

    const assistants = store.messages.filter((m) => m.role === 'assistant')
    expect(assistants).toHaveLength(0)
    expect(store.messages.some((m) => m.role === 'user' && m.failed)).toBe(true)
  })

  it('重新生成时删掉整轮的所有气泡', async () => {
    const store = useChatStore()
    armStream()

    await store.send('原问题')
    const c = cb()
    c.onToken?.('第一句。')
    c.onBreak?.()
    c.onToken?.('第二句。')
    c.onDone?.(60)

    expect(store.messages.filter((m) => m.role === 'assistant')).toHaveLength(2)

    armStream()
    await store.regenerate()
    const c2 = cb()
    c2.onToken('新的回复。')
    c2.onDone(60)

    // 旧的两条被清掉，只剩新的这一条（加上原来那条 user）
    const assistants = store.messages.filter((m) => m.role === 'assistant')
    expect(assistants).toHaveLength(1)
    expect(assistants[0]?.content).toBe('新的回复。')
    expect(store.messages.filter((m) => m.role === 'user')).toHaveLength(1)
  })
})
