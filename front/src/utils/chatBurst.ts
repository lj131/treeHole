/**
 * 分段回复的"整轮"工具（2026-12-01）。
 *
 * 后端把长回复切成几条气泡，但**朗读是整轮的事** ——
 * 不能只念最后一段（"说完了。这回够详细了吧？"），也不该让用户点三次。
 *
 * 这里全是纯函数，只认 `continuation` 标记，不依赖 store / DOM。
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
