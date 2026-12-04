/**
 * MMD 表情微细节（2026-12-05，纯函数）。
 *
 * 为什么需要这一层：主表情 morph（「笑い」「怒り」…）大多只改眼睛，
 * 真实表情的差别其实在**眉毛和眼角**。神里绫华 PMX 有 62 个 morph，
 * 其中一整套眉毛（上/下/前 + 左右）、眼角（眼角上/下/下眼上）、
 * 眼神（瞳小/ハイライト消/星目）在旧代码里**完全没用上** ——
 * 表情看着"换了张脸"而不是"在表达情绪"，根本原因就在这里。
 *
 * 设计原则：
 * 1. 只补细节，不抢主 morph：权重普遍 0.1–0.4，加完还会 clamp01。
 * 2. 按真实存在的 morph 名匹配，缺哪一个就跳过哪一个（不同模型命名不同）。
 * 3. 左右眉毛/眼角可以做轻微不对称 —— 完全对称的眉毛像机器人。
 *    不对称用一个缓慢相位驱动，幅度很小（±0.06），不是抖动。
 * 4. 不依赖 three / DOM，便于单测钉住每种表情该亮哪些 morph。
 */

import { clamp01, type ExpressionWeights, type MmdExpression } from './mmdAvatarAnimation'

/** 一条细节 morph 写入指令 */
export interface ExpressionDetailMorph {
  name: string
  weight: number
}

/** 眉毛/眼角的不对称配置 */
export interface DetailAsymmetry {
  /** 缓慢相位（秒），左右差随它波动 */
  phase: number
  /** 不对称幅度，0..1；0 = 完全对称 */
  amount: number
}

interface DetailRule {
  /** 基础 morph 名（可能带左右变体） */
  morphs: readonly string[]
  scale: number
  /** 是否为左右成对 morph（会加不对称） */
  paired?: boolean
}

/**
 * 每种表情的眉毛 / 眼角 / 眼神细节。
 *
 * 眉毛语义（MMD 通用，实测神里绫华）：
 * - 上 / 上左 / 上右：眉上扬（惊讶、难过内侧）
 * - 下 / 下左 / 下右：眉压低（生气）
 * - 前 / 前左 / 前右：眉向前皱（生气、认真）
 * 眼角语义：
 * - 眼角上：笑眼，眼尾上翘
 * - 眼角下：哭眼 / 委屈
 * - 下眼上：下眼睑上抬（笑到眯眼、温柔）
 * 眼神：
 * - 瞳小：瞳孔收缩（惊讶、聚焦）
 * - ハイライト消：消高光（认真、黑化）
 * - 星目：星星眼（开心）
 */
const DETAIL_RULES: Record<MmdExpression, readonly DetailRule[]> = {
  neutral: [],
  happy: [
    { morphs: ['眼角上', 'eye corner up'], scale: 0.38 },
    { morphs: ['下眼上'], scale: 0.22 },
    { morphs: ['星目', 'star eye'], scale: 0.18 },
    // 开心时眉尾轻轻上扬（左右成对，带一点不对称）
    { morphs: ['上'], scale: 0.12, paired: true },
  ],
  relaxed: [
    { morphs: ['眼角上'], scale: 0.2 },
    { morphs: ['下眼上'], scale: 0.14 },
    { morphs: ['上'], scale: 0.08, paired: true },
  ],
  surprised: [
    { morphs: ['上'], scale: 0.42, paired: true },
    { morphs: ['瞳小', 'pupil small'], scale: 0.3 },
    { morphs: ['眼角上'], scale: 0.12 },
  ],
  angry: [
    { morphs: ['下'], scale: 0.4, paired: true },
    { morphs: ['前'], scale: 0.32, paired: true },
    { morphs: ['眼角下'], scale: 0.16 },
    { morphs: ['瞳小'], scale: 0.12 },
  ],
  sad: [
    { morphs: ['眼角下'], scale: 0.42 },
    { morphs: ['下眼上'], scale: 0.14 },
    // 难过是"眉内侧上扬"，用上扬 morph 的左右变体近似
    { morphs: ['上'], scale: 0.2, paired: true },
  ],
}

/** 所有细节 morph 名，供 `clearManagedMorphs()` 统一清理（否则 VMD 会抢通道） */
export const ALL_DETAIL_MORPH_NAMES: readonly string[] = [
  ...new Set(
    Object.values(DETAIL_RULES).flatMap((rules) =>
      rules.flatMap((r) =>
        r.morphs.flatMap((name) =>
          r.paired ? [name, `${name}左`, `${name}右`] : [name],
        ),
      ),
    ),
  ),
]

/**
 * 不对称为 0 时左右共用一个系数；有不对称时左右差随 phase 缓慢波动。
 * 用 sin 而不是随机：每帧随机会抖，sin 是"这个人表情的微小习惯"。
 */
function sideWeights(paired: boolean, base: number, asym: DetailAsymmetry): [number, number] {
  if (!paired || asym.amount <= 0) return [base, base]
  const drift = Math.sin(asym.phase) * asym.amount * base
  return [clamp01(base + drift), clamp01(base - drift)]
}

/**
 * 按混合后的表情权重算出细节 morph 列表。
 *
 * 同一层里只取权重最高的表情 —— 和主表情一样，避免两张脸的细节叠一起。
 * 写 morph 时用 addMorph（累加），这里返回的权重已经压得很小。
 */
export function expressionDetailMorphs(
  weights: ExpressionWeights,
  asym: DetailAsymmetry = { phase: 0, amount: 0 },
  available?: Iterable<string>,
): ExpressionDetailMorph[] {
  // 取主导表情；neutral 或全 0 时不补细节
  let dominant: MmdExpression | null = null
  let max = 0
  for (const key of Object.keys(weights) as MmdExpression[]) {
    const value = clamp01(weights[key] ?? 0)
    if (value > max) {
      max = value
      dominant = key
    }
  }
  if (!dominant || max <= 0.001) return []

  const availableSet = available ? new Set(available) : null
  const has = (name: string) => !availableSet || availableSet.has(name)
  const out: ExpressionDetailMorph[] = []
  for (const rule of DETAIL_RULES[dominant]) {
    const base = clamp01(max * rule.scale)
    if (base <= 0.001) continue
    const [left, right] = sideWeights(!!rule.paired, base, asym)

    for (const name of rule.morphs) {
      if (rule.paired) {
        // 优先左右变体；模型没有变体时退回共用基础 morph
        const leftName = `${name}左`
        const rightName = `${name}右`
        if (has(leftName) && has(rightName)) {
          out.push({ name: leftName, weight: left })
          out.push({ name: rightName, weight: right })
        } else if (has(name)) {
          out.push({ name, weight: base })
        }
      } else if (has(name)) {
        out.push({ name, weight: base })
      }
    }
  }
  return out
}
