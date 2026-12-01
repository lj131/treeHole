/**
 * 把一段文本里的括号动作排给 3D 角色表演。
 *
 * Chat.vue 和 VoiceCallModal.vue 都要用，统一在这里处理：
 * 多个动作按顺序错开，返回的取消函数用于卸载 / 下一轮回复时清掉旧定时器。
 */
import { parseAvatarCues, type AvatarCueKind } from './avatarCue'

export interface AvatarCueHandle {
  playCue?: (kind: AvatarCueKind) => void
}

/**
 * @returns 取消排队的函数（幂等）
 */
export function scheduleAvatarCues(
  text: string,
  getHandle: () => AvatarCueHandle | null,
  staggerMs = 1100,
  maxCues = 3,
): () => void {
  const cues = parseAvatarCues(text).cues.slice(0, maxCues)
  const timers = cues.map((cue, i) =>
    window.setTimeout(() => getHandle()?.playCue?.(cue.kind), i * staggerMs),
  )

  return () => {
    timers.forEach((t) => window.clearTimeout(t))
  }
}
