/**
 * 分段回复的"整轮"工具（2026-12-01）。
 *
 * 后端把长回复切成几条气泡，但**朗读是整轮的事** ——
 * 不能只念最后一段（"说完了。这回够详细了吧？"），也不该让用户点三次。
 *
 * 这里全是纯函数，只认 `continuation` / `breaks` 元数据，不依赖 store / DOM。
 */
import type { ChatMessage } from '@/types/api'

type Segment = Pick<ChatMessage, 'continuation' | 'content'>

/** 这一轮的第一条：往前走，直到遇到不是 continuation 的消息 */
export function burstStartIndex(messages: Segment[], index: number): number {
  let i = Math.max(0, Math.min(index, messages.length - 1))
  while (i > 0 && messages[i]?.continuation) i--
  return i
}

/** 这一轮的最后一条：往后走，直到下一条不是 continuation */
export function burstEndIndex(messages: Segment[], index: number): number {
  let i = Math.max(0, Math.min(index, messages.length - 1))
  while (i < messages.length - 1 && messages[i + 1]?.continuation) i++
  return i
}

/**
 * 整轮 concatenated 文本。
 *
 * 段与段之间**不加分隔符** —— 后端只在句末标点断开，
 * 直接拼回去就是原文；加空格/换行会让 TTS 念出奇怪的停顿。
 */
export function burstText(messages: Segment[], index: number): string {
  const start = burstStartIndex(messages, index)
  const end = burstEndIndex(messages, index)
  return messages.slice(start, end + 1).map((m) => m.content || '').join('')
}

/**
 * 把历史里"一条消息 + 断点偏移"还原成多条气泡。
 *
 * 后端只存完整文本 + `breaks`，所以刷新后会走这里重建；
 * 不还原的话，刚才看到的"她连发三条"会变成一条长消息。
 *
 * 非分段消息原样返回（同一个对象，不复制）。
 */
export function expandBreaks(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = []
  for (const m of messages) {
    const breaks = (m.breaks || []).filter((b) => Number.isFinite(b) && b > 0 && b < (m.content || '').length)
    if (!breaks.length) {
      out.push(m)
      continue
    }
    const sorted = [...breaks].sort((a, b) => a - b)
    let from = 0
    sorted.forEach((to, i) => {
      out.push({
        ...m,
        content: (m.content || '').slice(from, to),
        continuation: i > 0,
        breaks: undefined,
      })
      from = to
    })
    out.push({
      ...m,
      content: (m.content || '').slice(from),
      continuation: true,
      breaks: undefined,
    })
  }
  return out
}
