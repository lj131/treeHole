/**
 * MMD 人像画质档位（纯函数，不依赖 three / DOM）。
 *
 * 背景：开了 EffectComposer 后处理之后，WebGLRenderer 自己的 `antialias: true`
 * 对离屏 render target **完全无效** —— 场景先渲染到 composer 的 buffer，
 * 那张 buffer 默认 `multisampling: 0`，于是边缘出现锯齿，这正是"粗糙感"的
 * 最大技术来源（不是模型面数不够）。
 *
 * 这份配置按设备能力决定：
 * - MSAA 采样数（EffectComposer.multisampling，WebGL2 才有效）；
 * - 是否上 SSAO（需要一个 NormalPass，会多渲一遍场景，弱设备不值当）；
 * - 锐化 / 亮度对比微调（补回 PBR + ACES 之后丢失的通透感）。
 *
 * 所有数值都刻意保守：MMD 是二次元贴图脸，SSAO 半径一大就会在眼窝/发缝
 * 糊出脏斑；锐化一过就把贴图的线条边缘烧白。
 */

import type { DeviceCapability } from './renderBudget'

export interface VisualQuality {
  /** EffectComposer 的 MSAA 采样数；0 = 关（WebGL1 或弱设备） */
  multisampling: number
  /** 是否加 NormalPass + SSAO（需要 WebGL2 + 桌面档） */
  ssao: boolean
  /** SSAO 采样半径（相对屏幕），越小越干净 */
  ssaoRadius: number
  /** SSAO 强度，0..1 */
  ssaoIntensity: number
  /** 亮度微调，-1..1 */
  brightness: number
  /** 对比度微调，-1..1 */
  contrast: number
  /** 锐化强度；0 = 不加载额外 pass（用亮度对比代替，省一次全屏采样） */
  sharpen: number
  /** 命中的档位名，供验收/日志 */
  tier: 'high' | 'medium' | 'low' | 'minimal'
}

export interface VisualQualityOptions extends DeviceCapability {
  /** 是否 WebGL2；MSAA 与 SSAO 都要求 WebGL2 */
  webgl2?: boolean
  /** 透明模式（浮出卡片）必须关后处理，否则会出方形暗影 */
  transparent?: boolean
  /** 画布是否足够大；小卡片上 SSAO 的采样半径会吃掉细节 */
  largeCanvas?: boolean
}

interface Tier {
  multisampling: number
  ssao: boolean
  ssaoRadius: number
  ssaoIntensity: number
  brightness: number
  contrast: number
  sharpen: number
}

const TIERS: Record<VisualQuality['tier'], Tier> = {
  high: {
    multisampling: 4,
    ssao: true,
    // 半径/强度刻意压低：二次元贴图脸的"阴影"是画在贴图上的，
    // SSAO 稍强就会在脸颊糊出一层灰，反而显脏。0.4/0.045 只勾发缝/衣褶。
    ssaoRadius: 0.045,
    ssaoIntensity: 0.4,
    brightness: 0.025,
    contrast: 0.07,
    sharpen: 0.22,
  },
  medium: {
    multisampling: 2,
    ssao: false,
    ssaoRadius: 0.05,
    ssaoIntensity: 0.5,
    brightness: 0.015,
    contrast: 0.05,
    sharpen: 0.18,
  },
  low: {
    multisampling: 0,
    ssao: false,
    ssaoRadius: 0.05,
    ssaoIntensity: 0.5,
    brightness: 0.02,
    contrast: 0.04,
    sharpen: 0,
  },
  minimal: {
    multisampling: 0,
    ssao: false,
    ssaoRadius: 0.05,
    ssaoIntensity: 0.5,
    brightness: 0,
    contrast: 0,
    sharpen: 0,
  },
}

/**
 * 挑画质档位。规则优先级：透明模式 → WebGL1 → 弱设备 → 小画布 → 桌面。
 *
 * 透明模式直接 `minimal`（连亮度对比都不做）：EffectPass 在透明底上会
 * 把 alpha 一起处理，之前 Vignette 已经在卡片上显出过方形暗影。
 */
export function selectVisualQuality(options: VisualQualityOptions = {}): VisualQuality {
  const {
    // 默认按桌面常见配置（8 核）；调用方总是显式传 navigator 的真实值，
    // 这里只影响不传参的调用方（单测 / 未来别的入口）。
    cores = 8,
    memoryGb = 8,
    isMobile = false,
    webgl2 = true,
    transparent = false,
    largeCanvas = true,
  } = options

  let tier: VisualQuality['tier']
  if (transparent) {
    tier = 'minimal'
  } else if (!webgl2) {
    // WebGL1 下 MSAA/SSAO 都用不了，只留 brightness/contrast
    tier = 'low'
  } else if (isMobile || cores <= 4 || memoryGb <= 4) {
    tier = 'low'
  } else if (!largeCanvas) {
    // 180×240 的小卡片：MSAA 2x 够用，SSAO 会糊成一团
    tier = 'medium'
  } else {
    tier = 'high'
  }

  return { tier, ...TIERS[tier] }
}
