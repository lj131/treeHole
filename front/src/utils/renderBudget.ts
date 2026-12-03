/**
 * 渲染预算：按设备能力决定像素密度上限。
 *
 * 为什么要做：3D 场景现在有 20 个 `MeshPhysicalMaterial`（sheen/clearcoat 都是
 * 额外的 shader 分支）、2048 阴影贴图、2 倍像素密度。这些在中高端桌面很轻松，
 * 但在低端笔记本 / 手机上会直接掉到 20fps —— 卡顿对"体验感"的伤害比画质大得多。
 *
 * 策略：**宁可在弱设备上少要一点分辨率，也不要卡**。像素密度从 2 降到 1.5
 * 视觉上几乎看不出（尤其是小尺寸卡片），但填充率直接降到 56%。
 *
 * 纯函数，便于单测；不直接读 navigator，由调用方传进来。
 */

export interface DeviceCapability {
  /** 逻辑核心数（`navigator.hardwareConcurrency`），拿不到按 4 算 */
  cores?: number
  /** 内存 GB（`navigator.deviceMemory`），只有 Chromium 系有 */
  memoryGb?: number
  /** 是否移动端（触屏 + 移动 UA） */
  isMobile?: boolean
  /** 屏幕像素比（`window.devicePixelRatio`） */
  devicePixelRatio?: number
}

export interface RenderBudget {
  /** 实际给 renderer 的像素密度 */
  pixelRatio: number
  /** 命中的降级原因，便于排查（也方便日志） */
  reason: string
}

/** 桌面端的像素密度上限。再高对肉眼没意义，只烧 GPU。 */
const DESKTOP_MAX_RATIO = 2
/** 弱设备上限 */
const WEAK_MAX_RATIO = 1.5
/** 移动端上限：手机屏幕小，1.5 已经很清楚 */
const MOBILE_MAX_RATIO = 1.5

export function computeRenderBudget(capability: DeviceCapability = {}): RenderBudget {
  const cores = capability.cores ?? 4
  const memoryGb = capability.memoryGb ?? 8
  const isMobile = capability.isMobile ?? false
  const dpr = capability.devicePixelRatio ?? 1

  if (isMobile) {
    return {
      pixelRatio: Math.min(dpr, MOBILE_MAX_RATIO),
      reason: 'mobile',
    }
  }

  // 4 核以下 / 4G 内存以下：多半是办公本或老机器，物理材质会吃力
  if (cores <= 4 || memoryGb <= 4) {
    return {
      pixelRatio: Math.min(dpr, WEAK_MAX_RATIO),
      reason: cores <= 4 ? 'few-cores' : 'low-memory',
    }
  }

  return {
    pixelRatio: Math.min(dpr, DESKTOP_MAX_RATIO),
    reason: 'desktop',
  }
}

/**
 * 运行时降级：连续掉帧时把像素密度往下调。
 *
 * 只降不升 —— 反复升降会让画面闪烁，比一直低一档更难受。
 * 降到 1 就停（再低画面会明显糊）。
 */
export interface AdaptiveState {
  /** 当前像素密度 */
  pixelRatio: number
  /** 已经连续低帧率的秒数 */
  lowFpsSeconds: number
}

/** 低于这个帧率算"卡" */
export const LOW_FPS_THRESHOLD = 38
/** 连续卡这么多秒才降档（偶发掉帧不算） */
export const LOW_FPS_PATIENCE_SECONDS = 2.5
/** 每次降多少 */
export const PIXEL_RATIO_STEP = 0.25
/** 最低降到多少 */
export const MIN_PIXEL_RATIO = 1

/**
 * 根据这一帧的耗时更新自适应状态。
 *
 * 返回新的状态；`changed` 为 true 时调用方需要真正去 `renderer.setPixelRatio()`。
 */
export function stepAdaptiveQuality(
  state: AdaptiveState,
  frameSeconds: number,
  delta: number,
): { state: AdaptiveState; changed: boolean } {
  // 单帧耗时异常（切后台、断点）不算数，避免误降
  if (!Number.isFinite(frameSeconds) || frameSeconds <= 0 || frameSeconds > 0.5) {
    return { state, changed: false }
  }
  const fps = 1 / frameSeconds
  const lowFpsSeconds = fps < LOW_FPS_THRESHOLD
    ? state.lowFpsSeconds + Math.max(0, delta)
    : 0

  if (lowFpsSeconds < LOW_FPS_PATIENCE_SECONDS || state.pixelRatio <= MIN_PIXEL_RATIO) {
    return { state: { ...state, lowFpsSeconds }, changed: false }
  }

  const next = Math.max(MIN_PIXEL_RATIO, state.pixelRatio - PIXEL_RATIO_STEP)
  if (next >= state.pixelRatio) {
    return { state: { ...state, lowFpsSeconds }, changed: false }
  }
  // 降档后清零耐心计时，避免连着一路降到底
  return { state: { pixelRatio: next, lowFpsSeconds: 0 }, changed: true }
}
