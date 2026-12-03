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
/**
 * 单眼闭（左右分开）。
 *
 * 「ウィンク」是 MMD 里最常见的单眼闭 morph。实测神里绫华模型只有
 * `ウィンク` / `ウィンク右`，**没有** `左まばたき` —— 别名里不写它，
 * 左右眼差异眨眼就永远回落到双眼的 `まばたき`，白做。
 * （`ウィンク２` 是另一种眼型，不确定左右归属，不放进来自动匹配。）
 */
export const BLINK_LEFT_MORPHS: readonly string[] = [
  '左まばたき', '左瞬き', '左目閉じ', 'ウィンク', 'blink_l', 'blinkleft', 'lefteyeblink',
]
export const BLINK_RIGHT_MORPHS: readonly string[] = [
  '右まばたき', '右瞬き', '右目閉じ', 'ウィンク右', 'blink_r', 'blinkright', 'righteyeblink',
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

/**
 * 表情的**辅助 morph**：主 morph 之外再补一层局部细节。
 *
 * 为什么需要：`笑い` / `悲しみ` 这类整体 morph 主要改眼部，嘴角常常只有一点点。
 * 补一层 `口角上げ` / `口角下げ` 能让"笑"真的往上翘、"难过"真的往下垂 ——
 * 这是"表情到位"和"只是换了张脸"的区别。
 *
 * 权重乘一个小于 1 的系数：辅助层只负责补细节，压过主 morph 会变成歪嘴。
 * 写入时同一 mesh+index 会去重取最大，所以和主 morph 撞了也不会叠加。
 */
interface AccentRule {
  from: Exclude<MmdExpression, 'neutral'>
  morphs: readonly string[]
  scale: number
}

const ACCENT_RULES: readonly AccentRule[] = [
  { from: 'happy', morphs: ['口角上げ', '口角上', 'mouthsmile'], scale: 0.45 },
  { from: 'sad', morphs: ['口角下げ', '口角下', 'mouthfrown'], scale: 0.4 },
  { from: 'angry', morphs: ['口角下げ', '口角下'], scale: 0.28 },
]

/** 所有辅助 morph 名，供 `clearManagedMorphs()` 一并管理（否则 VMD 会抢） */
export const ACCENT_MORPH_NAMES: readonly string[] = ACCENT_RULES.flatMap((r) => r.morphs)

export interface MmdExpressionAccent {
  morphs: readonly string[]
  weight: number
}

/** 把混合后的表情权重展开成需要额外写入的辅助 morph 列表 */
export function expressionAccents(weights: ExpressionWeights): MmdExpressionAccent[] {
  const out: MmdExpressionAccent[] = []
  for (const rule of ACCENT_RULES) {
    const base = clamp01(weights[rule.from] ?? 0)
    if (base <= 0.001) continue
    out.push({ morphs: rule.morphs, weight: clamp01(base * rule.scale) })
  }
  return out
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
/**
 * 每种情绪下的眨眼间隔区间（秒）。
 *
 * 真人不是固定频率眨眼：笑的时候会眯眼、眨得更勤；惊讶时瞪大眼、几乎不眨；
 * 低落时眨眼慢而重。固定 2–6 秒会让角色看起来像定时器驱动的机器。
 */
const BLINK_INTERVAL_BY_EXPRESSION: Record<MmdExpression, readonly [number, number]> = {
  neutral: [2.0, 5.0],
  happy: [1.4, 3.2],
  relaxed: [2.5, 6.0],
  sad: [2.8, 6.5],
  angry: [2.2, 5.0],
  surprised: [4.0, 8.0],
}

export function nextBlinkDelay(
  rng: () => number = Math.random,
  isPair = false,
  expression: MmdExpression = 'neutral',
): number {
  // 连眨只间隔 0.16–0.28 秒，和情绪无关
  if (isPair) return 0.16 + rng() * 0.12
  const [min, max] = BLINK_INTERVAL_BY_EXPRESSION[expression] ?? BLINK_INTERVAL_BY_EXPRESSION.neutral
  return min + rng() * (max - min)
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

// ============================================================
// 头发 / 裙摆 / 丝带的程序化摆动
// ============================================================

/**
 * MMD 的物理骨骼链命名规律：`鏈名_節號_變體`。
 *
 * 实测神里绫华模型：`髮_0_1` → `髮_9_1`（中央头发 10 节）、
 * `左髮_0_1` / `右髮_0_1`（左右各 6 节）、`左帶1_0_1`（裙摆）、
 * `左髮帶1_0_1`（丝带）。MMDLoader **不解析物理**，所以这些骨骼
 * 默认完全静止 —— 头发像块板子，这是"假"的最大来源之一。
 */
const CHAIN_PATTERN = /^(.+?)_(\d+)_(\d+)$/

export interface MmdBoneChainRef {
  /** 链名，如 `髮` / `左髮` / `左帶1` */
  chain: string
  /** 在链里的深度，0 = 最靠近根部 */
  depth: number
}

/** 解析 `xxx_N_M` 形式的物理骨骼名；不符合就返回 null（普通骨骼不参与摆动）。 */
export function parseMmdBoneChain(name: string | null | undefined): MmdBoneChainRef | null {
  const match = CHAIN_PATTERN.exec((name || '').trim())
  if (!match) return null
  const depth = Number(match[2])
  if (!Number.isFinite(depth) || depth < 0) return null
  return { chain: match[1]!, depth }
}

/**
 * 只有这些链才做摆动。
 *
 * 不能"凡 `xxx_N_M` 都摆"——不同作者的物理链命名五花八门，误伤到
 * 手指/衣摆的支撑骨会让人物抖起来。这里只认确定是"垂挂物"的链名。
 */
const SWAY_CHAIN_KEYWORDS = [
  '髮', '髪', '发', 'hair',
  '帶', '帯', '带',
  '裾', 'skirt', '裙',
  '袖', 'sleeve',
  'リボン', 'ribbon',
  '尻尾', 'tail',
  'マフラー', 'scarf',
]

/** 这条链是否该做程序化摆动 */
export function isSwayChain(chain: string): boolean {
  const key = (chain || '').toLowerCase()
  if (!key) return false
  return SWAY_CHAIN_KEYWORDS.some((word) => key.includes(word))
}

export interface SwayOptions {
  /** 链末梢的最大摆角（弧度） */
  amplitude: number
  /** 相位差：每深一节延迟多少弧度（形成"波"从根部传到末梢） */
  phaseStep: number
  /** 摆动角速度 */
  speed: number
  /** 这条链的相位偏移，让不同链错开，不会整齐划一地一起摆 */
  phase: number
}

/**
 * 链上第 `depth` 节在 `time` 时刻的摆角。
 *
 * 两个设计点：
 * 1. **根部几乎不动、末梢摆得最大**（`pow(t, 1.5)`）—— 头发是从头皮长出来的，
 *    根节点跟着头走，越靠发梢惯性越大。全链同角度会像一根硬棍在转。
 * 2. **相位沿链延迟**（`-depth * phaseStep`）—— 这是"波"的传播，少了它就
 *    变成整条链同时摆动，像被风吹的塑料条。
 */
export function swayAngle(
  depth: number,
  total: number,
  time: number,
  options: SwayOptions,
): number {
  const nodes = Math.max(1, total)
  const t = Math.min(1, Math.max(0, depth / Math.max(1, nodes - 1)))
  const taper = Math.pow(t, 1.5)
  const phase = options.phase - depth * options.phaseStep
  return Math.sin(time * options.speed + phase) * options.amplitude * taper
}

/** 每条链的摆动参数：幅度、速度、相位都错开，避免整齐划一 */
export function swayOptionsForChain(chain: string): SwayOptions {
  const key = (chain || '').toLowerCase()
  // 用链名做一个稳定的散列，让不同链天然错开相位/速度
  let hash = 0
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) % 997
  const jitter = (hash % 100) / 100 // 0..1

  if (key.includes('髮') || key.includes('髪') || key.includes('hair')) {
    // 头发：慢一点、幅度大一点，像呼吸时的自然晃动
    return {
      amplitude: 0.026 + jitter * 0.01,
      phaseStep: 0.42,
      speed: 0.9 + jitter * 0.25,
      phase: jitter * Math.PI * 2,
    }
  }
  // 裙摆/丝带：比头发快一点、幅度小一点
  return {
    amplitude: 0.018 + jitter * 0.008,
    phaseStep: 0.36,
    speed: 1.05 + jitter * 0.3,
    phase: jitter * Math.PI * 2,
  }
}

/**
 * 呼吸曲线参数：随情绪变化。
 *
 * 固定频率的呼吸是"机械感"最明显的来源之一 —— 真人激动时呼吸又快又浅、
 * 放松时又慢又深、被吓到会先短促吸一口气。
 *
 * `speed` 是角速度（越大越快），`amplitude` 是胸腔起伏的旋转量（弧度）。
 * 数值刻意保守：MMD 骨骼轴向因模型而异，幅度大了容易穿模。
 */
export interface BreathProfile {
  speed: number
  amplitude: number
}

const BREATH_BY_EXPRESSION: Record<MmdExpression, BreathProfile> = {
  neutral: { speed: 1.1, amplitude: 0.018 },
  relaxed: { speed: 0.9, amplitude: 0.024 },
  happy: { speed: 1.25, amplitude: 0.022 },
  sad: { speed: 0.85, amplitude: 0.02 },
  angry: { speed: 1.6, amplitude: 0.026 },
  // 惊讶：快而浅，像倒吸一口气
  surprised: { speed: 1.9, amplitude: 0.012 },
}

export function breathProfile(expression: MmdExpression = 'neutral'): BreathProfile {
  return BREATH_BY_EXPRESSION[expression] ?? BREATH_BY_EXPRESSION.neutral
}
