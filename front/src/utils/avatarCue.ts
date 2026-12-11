/**
 * 括号动作 → 3D 表演指令（2026-12-01）。
 *
 * LLM 已经在用「（抬了下眼）」「（别过头）」写舞台提示，但以前它们只是文字，
 * TTS 还会把动作词念出来。这里用**封闭词表**把已识别的动作摘出来：
 * 词表外的括号原样保留，不瞎演、不误删。
 */
export type AvatarCueKind =
  | 'gaze-up'
  | 'gaze-away'
  | 'gaze-down'
  | 'smile'
  | 'sigh'
  | 'nod'
  /**
   * 被叫到名字时的"注意"反应：视线快速回到对方、轻微点头。
   * 不是括号动作词，由聊天页在消息包含角色名时主动触发。
   */
  | 'attend'

export interface AvatarCue {
  kind: AvatarCueKind
  /** 原文里的整个括号，便于调试与测试 */
  raw: string
}

export interface ParsedAvatarCues {
  /** 去掉**已识别**动作提示后的文本（未识别括号保留） */
  text: string
  cues: AvatarCue[]
}

/** 长词在前，避免「笑」先把「微微一笑」吃掉 */
const CUE_WORDS: ReadonlyArray<readonly [string, AvatarCueKind]> = [
  ['抬了下眼', 'gaze-up'],
  ['抬起眼', 'gaze-up'],
  ['抬起头', 'gaze-up'],
  ['抬眼', 'gaze-up'],
  ['别过头', 'gaze-away'],
  ['偏过头', 'gaze-away'],
  ['转过头', 'gaze-away'],
  ['移开视线', 'gaze-away'],
  ['移开目光', 'gaze-away'],
  ['低下头', 'gaze-down'],
  ['垂下眼', 'gaze-down'],
  ['垂眸', 'gaze-down'],
  ['低头', 'gaze-down'],
  ['微微一笑', 'smile'],
  ['笑了一下', 'smile'],
  ['轻笑', 'smile'],
  ['笑了', 'smile'],
  ['笑', 'smile'],
  ['叹了口气', 'sigh'],
  ['叹气', 'sigh'],
  ['顿了顿', 'sigh'],
  ['停了一下', 'sigh'],
  ['沉默', 'sigh'],
  ['点了点头', 'nod'],
  ['点头', 'nod'],
]

const BRACKET_RE = /（([^）]{1,16})）/g

function cueFor(inner: string): AvatarCueKind | null {
  for (const [word, kind] of CUE_WORDS) {
    if (inner.includes(word)) return kind
  }
  return null
}

/**
 * 解析中文全角括号里的动作提示。
 *
 * 只认词表内的动作；一个括号里出现多个词时取最长匹配那一个。
 * 词表外的括号（如日期说明、普通引用）原样留在文本里。
 */
export function parseAvatarCues(raw: string): ParsedAvatarCues {
  if (!raw) return { text: raw, cues: [] }

  const cues: AvatarCue[] = []
  const text = raw.replace(BRACKET_RE, (full, inner: string) => {
    const kind = cueFor(inner.trim())
    if (!kind) return full
    cues.push({ kind, raw: full })
    return ''
  })
  return { text, cues }
}

/** 给 TTS 用：剥掉能演出来的动作词，别念「抬了下眼」 */
export function stripAvatarCues(raw: string): string {
  return parseAvatarCues(raw).text
}
