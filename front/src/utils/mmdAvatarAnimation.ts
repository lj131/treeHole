/**
 * MMD 动作 / 表情的纯计算层（2026-12-02）。
 *
 * `MmdAvatar.vue` 负责把 three 对象（AnimationAction / morph influence / Bone）接进来，
 * 这里只做「该是多少」的计算：表情混合、viseme 分档、姿势缓动、动作切换、眨眼包络。
 * 抽出来的目的一是单测能钉住表现细节，二是避免 three 的帧循环里堆满难测的三角函数。
 */

export type MmdExpression =
  | 'neutral'
  | 'happy'
  | 'angry'
  | 'sad'
  | 'surprised'
  | 'relaxed'

export type MmdViseme = 'neutral' | 'aa' | 'oh' | 'ee'

export type ExpressionWeights = Record<MmdExpression, number>
export type MouthWeights = Record<Exclude<MmdViseme, 'neutral'>, number>

/** 表情别名：日文原名优先，英文 / 常见改造名兜底。 */
export const EXPRESSION_MORPHS: Record<Exclude<MmdExpression, 'neutral'>, readonly string[]> = {
  happy: ['笑い', '笑', '微笑', 'にこにこ', '喜び', 'smile', 'happy', 'joy'],
  angry: ['怒り', '怒', '憤怒', 'angry', 'anger'],
  // 「困る」是很多日文 MMD 模型表达为难/低落的实际 morph，比「悲しみ」常见得多。
  sad: ['悲しみ', '哀しみ', 'かなしみ', '悲', '哀', '困る', '困り', 'sad', 'sorrow'],
  surprised: ['びっくり', '驚き', '驚', 'おどろき', 'surprised', 'surprise'],
  relaxed: ['にこり', 'にっこり', 'なごみ', '落ち着き', 'relaxed', 'calm', 'relax', 'soft'],
}

export const BLINK_MORPHS: readonly string[] = ['まばたき', '瞬き', 'blink', 'eyeblink']
export const BLINK_LEFT_MORPHS: readonly string[] = [
  '左まばたき', '左瞬き', '左目閉じ', 'blink_l', 'blinkleft', 'lefteyeblink',
]
export const BLINK_RIGHT_MORPHS: readonly string[] = [
  '右まばたき', '右瞬き', '右目閉じ', 'blink_r', 'blinkright', 'righteyeblink',
]

/** 三档嘴型。多别名是为了兼容不同模型的命名习惯，写入时按 mesh+index 去重。 */
export const MOUTH_VISEME_MORPHS: Record<Exclude<MmdViseme, 'neutral'>, readonly string[]> = {
  aa: ['あ', 'ア', 'a', 'aa', 'mouthopen', 'jawopen', 'open'],
  oh: ['お', 'オ', 'o', 'oh', 'mouthoh', 'う', 'u'],
  ee: ['い', 'イ', 'i', 'ee', 'mouthee', 'え', 'e'],
}

/** VMD 之间默认淡入淡出时长（秒）。太短会闪，太长会拖沓。 */
export const MOTION_FADE_SECONDS = 0.35
/** 有 VMD 时程序化 idle 的权重：保留一点呼吸感，但不跟动作打架。 */
export const IDLE_WEIGHT_WITH_MOTION = 0.25

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(1, value))
}

export function normalizeMorphName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, '')
}

/**
 * 与帧率无关的指数逼近：halfLife 秒走完剩余距离的一半。
 * 比旧版固定的 `+= (target - current) * 0.08` 稳，掉帧时不会突然变慢。
 */
export function smoothTowards(
  current: number,
  target: number,
  delta: number,
  halfLife = 0.18,
): number {
  const h = Math.max(0.001, halfLife)
  const step = Math.max(0, delta)
  const factor = 1 - Math.pow(2, -step / h)
  return current + (target - current) * factor
}

export function zeroExpressionWeights(): ExpressionWeights {
  return { neutral: 0, happy: 0, angry: 0, sad: 0, surprised: 0, relaxed: 0 }
}

function topExpression(weights: ExpressionWeights): { name: MmdExpression; weight: number } | null {
  let name: MmdExpression | null = null
  let weight = 0
  for (const key of Object.keys(weights) as MmdExpression[]) {
    const value = clamp01(weights[key] ?? 0)
    if (value > weight) {
      weight = value
      name = key
    }
  }
  if (!name || weight <= 0.001) return null
  return { name, weight }
}

/**
 * 三层表情混合：基础 mood → cue 临时表情 → 点击反应。
 *
 * 后两层以「抑制前层 + 自身淡入」的方式叠加，而不是直接替换：
 * 这样 cue 结束时会平滑回到基础表情，不会「啪」一下换脸。
 * 同层内部只取权重最高的那个表情，避免两张脸叠在一起。
 */
export function blendMmdExpressions(
  base: ExpressionWeights,
  reaction: ExpressionWeights,
  cue: ExpressionWeights,
): ExpressionWeights {
  const result = zeroExpressionWeights()
  const r = topExpression(reaction)
  const c = topExpression(cue)
  const rw = r ? clamp01(r.weight) : 0
  const cw = c ? clamp01(c.weight) : 0

  for (const key of Object.keys(result) as MmdExpression[]) {
    result[key] = clamp01((base[key] ?? 0) * (1 - rw) * (1 - cw))
  }
  if (c && c.name !== 'neutral') {
    result[c.name] = clamp01(result[c.name] + cw * (1 - rw))
  }
  if (r && r.name !== 'neutral') {
    result[r.name] = clamp01(result[r.name] + rw)
  }
  return result
}

/** 响度 → 近似 viseme。没有音素信息，三档足够让嘴型不再是单一开合。 */
export function visemeFromIntensity(intensity: number): MmdViseme {
  const i = clamp01(intensity)
  if (i < 0.03) return 'neutral'
  if (i >= 0.65) return 'aa'
  if (i >= 0.3) return 'oh'
  return 'ee'
}

/** 三档之间的权重分配：主档吃满，其它档只给一点过渡，避免嘴张得过大。 */
export function visemeWeights(intensity: number, viseme: MmdViseme): MouthWeights {
  const i = clamp01(intensity)
  if (viseme === 'neutral' || i <= 0) return { aa: 0, oh: 0, ee: 0 }
  switch (viseme) {
    case 'aa':
      return { aa: i, oh: i * 0.22, ee: 0 }
    case 'oh':
      return { aa: i * 0.35, oh: i, ee: 0 }
    case 'ee':
      return { aa: i * 0.12, oh: 0, ee: i * 0.85 }
  }
}

/** 眨眼包络：0→1→0 的 smoothstep，首尾严格为 0。 */
export function blinkEnvelope(progress: number): number {
  if (progress <= 0 || progress >= 1) return 0
  const t = progress < 0.5 ? progress * 2 : (1 - progress) * 2
  return t * t * (3 - 2 * t)
}

/** 连眨间隔明显短于普通眨眼；rng 注入便于单测。 */
export function nextBlinkDelay(rng: () => number = Math.random, isPair = false): number {
  return isPair ? 0.16 + rng() * 0.12 : 2 + rng() * 4
}

/** MMD 骨骼 idle 姿势。数值比 VRM 保守：MMD 的骨骼轴向因模型而异，幅度大了容易穿模。 */
export interface MmdIdlePose {
  weight: number
  bodyYaw: number
  bodyRoll: number
  headYaw: number
  headPitch: number
  armOpen: number
  armBend: number
  armSwing: number
}

export const NEUTRAL_MMD_POSE: MmdIdlePose = {
  weight: 0,
  bodyYaw: 0,
  bodyRoll: 0,
  headYaw: 0,
  headPitch: 0,
  armOpen: 0,
  armBend: 0,
  armSwing: 0,
}

export const MMD_IDLE_POSES: ReadonlyArray<{ pose: MmdIdlePose; weight: number }> = [
  { pose: NEUTRAL_MMD_POSE, weight: 3 },
  {
    pose: { ...NEUTRAL_MMD_POSE, weight: -0.6, bodyYaw: 0.035, headYaw: 0.05, armOpen: 0.02 },
    weight: 2,
  },
  {
    pose: { ...NEUTRAL_MMD_POSE, weight: 0.6, bodyYaw: -0.035, headYaw: -0.05, armOpen: 0.02 },
    weight: 2,
  },
  {
    pose: { ...NEUTRAL_MMD_POSE, weight: 0.15, bodyYaw: 0.015, headPitch: 0.035, armBend: 0.16 },
    weight: 1.4,
  },
  {
    pose: { ...NEUTRAL_MMD_POSE, weight: -0.3, bodyYaw: -0.05, headYaw: 0.16, headPitch: 0.015 },
    weight: 1.1,
  },
]

export function pickMmdIdlePose(rng: () => number = Math.random): MmdIdlePose {
  const total = MMD_IDLE_POSES.reduce((sum, item) => sum + item.weight, 0)
  let roll = rng() * total
  for (const item of MMD_IDLE_POSES) {
    roll -= item.weight
    if (roll <= 0) return item.pose
  }
  return NEUTRAL_MMD_POSE
}

/** 姿势之间缓慢缓动，所有字段共用同一个 halfLife。 */
export function advanceMmdIdlePose(
  current: MmdIdlePose,
  target: MmdIdlePose,
  delta: number,
  halfLife = 1.1,
): MmdIdlePose {
  const next = { ...NEUTRAL_MMD_POSE }
  for (const key of Object.keys(next) as Array<keyof MmdIdlePose>) {
    next[key] = smoothTowards(current[key], target[key], delta, halfLife)
  }
  return next
}

/** 只依赖 three AnimationAction 实际用到的几个方法，便于单测用假对象验证 crossfade。 */
export interface MotionActionLike {
  reset(): unknown
  play(): unknown
  fadeIn(duration: number): unknown
  fadeOut(duration: number): unknown
  stop(): unknown
}

/**
 * 切换 VMD：旧动作淡出（调用方负责在 fade 结束后 stop），新动作淡入。
 * 同一个 action 重复调用不做任何事，避免把正在播的动作 reset 回第一帧。
 */
export function switchMmdMotion(
  current: MotionActionLike | null,
  next: MotionActionLike | null,
  fadeSeconds = MOTION_FADE_SECONDS,
): MotionActionLike | null {
  if (current === next) return null
  const fade = Math.max(0.01, fadeSeconds)
  current?.fadeOut(fade)
  if (next) {
    next.reset()
    next.play()
    next.fadeIn(fade)
  }
  return current
}
