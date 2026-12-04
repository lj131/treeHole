/**
 * MMD 呼吸节律（2026-12-05）。
 *
 * 旧实现是 `sin(t * speed)`：吸和呼各占半个周期、幅度永远一样，真人感最差
 * 的一种"机械循环"。这里改成相位状态机：
 * - 吸气短、呼气长（相位占比可配），两端速度归零，不会在极值点折返得很硬；
 * - 每隔若干周期来一次深呼吸，深度平滑升降，不突然跳变；
 * - 按情绪换速度/深度/深呼吸频率（惊讶更容易倒吸一口气）。
 *
 * 纯函数、不依赖 three / DOM。`stepBreath()` 内部按固定子步长积分，
 * 所以掉帧或 120Hz 屏幕得到的呼吸相位一致。
 */

import { breathProfile, type MmdExpression } from './mmdAvatarAnimation'

const TAU = Math.PI * 2
/** 内部积分步长：超过这个长度的 delta 会被拆开，保证周期事件不错位。 */
const MAX_SUBSTEP = 0.05

export interface BreathState {
  /** 0..1，一个完整呼吸周期内的位置 */
  phase: number
  /** 已经完成的完整周期数 */
  cycle: number
  /** 当前深度倍率（深呼吸时 > 1） */
  depth: number
  /** 还剩几个周期处于深呼吸 */
  deepCyclesLeft: number
  /** 下一次深呼吸的周期序号 */
  nextDeepAt: number
  /** 带深度的最终呼吸信号，约 -1..+1（深呼吸时可超过 1） */
  value: number
  /** 不含深度的原始呼吸信号，-1..+1 */
  raw: number
  /** 当前是在吸气还是呼气 */
  inhaling: boolean
}

export interface BreathOptions {
  /** 角速度（rad/s），来自 breathProfile */
  speed: number
  /** 胸腔起伏的骨骼旋转幅度（弧度） */
  amplitude: number
  /** 吸气占整个周期的比例；小于 0.5 就是"吸得快、呼得慢" */
  inhaleRatio: number
  /** 深呼吸时深度放大到几倍 */
  deepBoost: number
  /** 深呼吸的随机间隔区间（完整周期数，含两端） */
  deepEvery: readonly [number, number]
  /** 深度变化的半衰期（秒） */
  depthHalfLife: number
}

interface BreathShape {
  inhaleRatio: number
  deepBoost: number
  deepEvery: readonly [number, number]
}

const BREATH_SHAPE: Record<MmdExpression, BreathShape> = {
  neutral: { inhaleRatio: 0.42, deepBoost: 1.45, deepEvery: [10, 20] },
  relaxed: { inhaleRatio: 0.4, deepBoost: 1.6, deepEvery: [12, 24] },
  happy: { inhaleRatio: 0.45, deepBoost: 1.35, deepEvery: [14, 26] },
  sad: { inhaleRatio: 0.38, deepBoost: 1.5, deepEvery: [10, 20] },
  // 生气本身又快又浅，深呼吸少而且不明显。
  angry: { inhaleRatio: 0.5, deepBoost: 1.25, deepEvery: [14, 26] },
  // 惊讶是"倒吸一口气"：吸气段特别短，深呼吸来得频繁。
  surprised: { inhaleRatio: 0.3, deepBoost: 1.7, deepEvery: [4, 9] },
}

export function breathOptions(expression: MmdExpression = 'neutral'): BreathOptions {
  const base = breathProfile(expression)
  const shape = BREATH_SHAPE[expression] ?? BREATH_SHAPE.neutral
  return { ...base, ...shape, depthHalfLife: 0.35 }
}

/** 起始相位带一点随机，避免每次加载模型都从"吸到最低点"同一帧开始。 */
export function createBreathState(random: () => number = Math.random): BreathState {
  const phase = Math.min(0.99, Math.max(0, random())) * 0.15
  const raw = breathWave(phase, BREATH_SHAPE.neutral.inhaleRatio)
  return {
    phase,
    cycle: 0,
    depth: 1,
    deepCyclesLeft: 0,
    nextDeepAt: 3 + Math.floor(random() * 4),
    value: raw,
    raw,
    inhaling: true,
  }
}

/** 两端速度为零的五次平滑曲线；用它保证吸→呼→吸的折返点不硬。 */
function smootherStep(t: number): number {
  const x = Math.min(1, Math.max(0, t))
  return x * x * x * (x * (x * 6 - 15) + 10)
}

function breathWave(phase: number, inhaleRatio: number): number {
  const ratio = Math.min(0.85, Math.max(0.15, inhaleRatio))
  if (phase < ratio) {
    return -1 + 2 * smootherStep(phase / ratio)
  }
  return 1 - 2 * smootherStep((phase - ratio) / (1 - ratio))
}

function advanceSubstep(
  state: BreathState,
  dt: number,
  options: BreathOptions,
  random: () => number,
): BreathState {
  let phase = state.phase + (dt * options.speed) / TAU
  let cycle = state.cycle
  let deepCyclesLeft = state.deepCyclesLeft
  let nextDeepAt = state.nextDeepAt

  // delta 再大也按子步走，这里最多跨一个周期；用 while 是为了极端长帧兜底。
  while (phase >= 1) {
    phase -= 1
    cycle += 1
    if (deepCyclesLeft > 0) deepCyclesLeft -= 1
    if (cycle >= nextDeepAt) {
      deepCyclesLeft = 2
      const [min, max] = options.deepEvery
      const span = Math.max(1, max - min + 1)
      nextDeepAt = cycle + min + Math.floor(random() * span)
    }
  }

  const targetDepth = deepCyclesLeft > 0 ? options.deepBoost : 1
  const depth =
    state.depth +
    (targetDepth - state.depth) * (1 - Math.pow(0.5, dt / options.depthHalfLife))
  const raw = breathWave(phase, options.inhaleRatio)

  return {
    phase,
    cycle,
    depth,
    deepCyclesLeft,
    nextDeepAt,
    value: raw * depth,
    raw,
    inhaling: phase < options.inhaleRatio,
  }
}

/**
 * 深呼吸时嘴微微张开（叹气感）；一旦在说话就让位给元音口型。
 * 权重刻意很小：MMD 的「あ」开合夸张，给多了像一直张着嘴发呆。
 */
export function breathMouthWeight(depth: number, speechIntensity = 0): number {
  if (!Number.isFinite(depth) || depth <= 1 || speechIntensity > 0.02) return 0
  return Math.min(0.12, ((depth - 1) / 0.7) * 0.12)
}

/** 让一次 cue（例如叹气）立刻带出深呼吸，而不是等随机计时器。 */
export function triggerDeepBreath(state: BreathState, cycles = 2): BreathState {
  return { ...state, deepCyclesLeft: Math.max(state.deepCyclesLeft, Math.max(1, cycles)) }
}

/**
 * 推进一帧。delta 单位秒；random 可注入以便单测钉住深呼吸时刻。
 * 超过 1 秒的 delta 直接夹住：标签页切回来时不要让角色"喘一大气"。
 */
export function stepBreath(
  state: BreathState,
  delta: number,
  options: BreathOptions,
  random: () => number = Math.random,
): BreathState {
  let next = state
  let remaining = Math.min(1, Math.max(0, delta))
  while (remaining > 1e-6) {
    const dt = Math.min(remaining, MAX_SUBSTEP)
    next = advanceSubstep(next, dt, options, random)
    remaining -= dt
  }
  return next
}
