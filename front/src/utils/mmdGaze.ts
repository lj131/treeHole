/**
 * MMD 视线跟随与眨眼的联动（2026-12-04）。
 *
 * 旧实现把鼠标位置**直接**写进眼球骨骼：鼠标一动眼睛瞬移，
 * 头部又以同样速度跟着转 —— 眼和头同步，像被一根杆子连起来。
 *
 * 真人不是这样：
 * - 眼睛先到（saccade 很快但有上限），头部慢半拍跟上；
 * - 扫视之后更容易眨眼；
 * - 闭眼瞬间眼球会轻微上翻（Bell's phenomenon），睁开回到目标。
 *
 * 纯函数，不依赖 three / DOM。
 */

import { clamp01, smoothTowards } from './mmdAvatarAnimation'

export interface GazeState {
  /** 平滑后的当前视线（-1..1） */
  x: number
  y: number
  /** 鼠标给的原始目标（-1..1） */
  targetX: number
  targetY: number
  /** 平滑后的视线移动速度（归一化单位/秒），用于眨眼联动 */
  speed: number
}

export interface GazeOptions {
  /** 眼睛追随的 halfLife（秒）；越小越跟手 */
  halfLife: number
  /** 最大角速度（归一化单位/秒），防止鼠标瞬移把眼珠甩飞 */
  maxSpeed: number
}

export const DEFAULT_GAZE: GazeOptions = {
  halfLife: 0.075,
  maxSpeed: 4.5,
}

export function createGazeState(): GazeState {
  return { x: 0, y: 0, targetX: 0, targetY: 0, speed: 0 }
}

/** 设置目标；越界自动夹到 -1..1，非法值当 0。 */
export function setGazeTarget(state: GazeState, x: number, y: number): GazeState {
  return {
    ...state,
    targetX: Number.isFinite(x) ? Math.max(-1, Math.min(1, x)) : 0,
    targetY: Number.isFinite(y) ? Math.max(-1, Math.min(1, y)) : 0,
  }
}

/**
 * 一步平滑 + 限速。
 *
 * 先按 halfLife 指数逼近，再按 `maxSpeed × dt` 截断单帧位移 ——
 * 只做指数逼近的话，目标突然从最左跳到最右，第一帧仍会走一大截；
 * 限速让眼睛看起来是"转过去"而不是"瞬移"。
 */
export function stepGaze(
  state: GazeState,
  delta: number,
  options: GazeOptions = DEFAULT_GAZE,
): GazeState {
  const dt = Math.max(1 / 240, Math.min(1 / 15, delta))
  const nx = smoothTowards(state.x, state.targetX, dt, options.halfLife)
  const ny = smoothTowards(state.y, state.targetY, dt, options.halfLife)
  let dx = nx - state.x
  let dy = ny - state.y
  const distance = Math.hypot(dx, dy)
  const maxStep = options.maxSpeed * dt
  if (distance > maxStep && distance > 1e-9) {
    const k = maxStep / distance
    dx *= k
    dy *= k
  }
  const x = state.x + dx
  const y = state.y + dy
  const instantSpeed = Math.hypot(dx, dy) / dt
  return {
    x,
    y,
    targetX: state.targetX,
    targetY: state.targetY,
    // 速度也平滑一下：眨眼调度读它时不会因为单帧尖峰抖
    speed: smoothTowards(state.speed, instantSpeed, dt, 0.12),
  }
}

/** 头部跟随的滞后状态（比眼睛慢很多）。 */
export interface HeadFollowState {
  x: number
  y: number
}

export function createHeadFollowState(): HeadFollowState {
  return { x: 0, y: 0 }
}

/**
 * 头部/身体跟随：halfLife 0.32s，明显慢于眼睛的 0.075s。
 * 眼先到、头后到，是"人在看"而不是"头被鼠标拽着转"。
 */
export function stepHeadFollow(
  state: HeadFollowState,
  targetX: number,
  targetY: number,
  delta: number,
  halfLife = 0.32,
): HeadFollowState {
  return {
    x: smoothTowards(state.x, targetX, delta, halfLife),
    y: smoothTowards(state.y, targetY, delta, halfLife),
  }
}

/**
 * 扫视之后更容易眨眼：速度越快，下一次眨眼间隔缩得越多（最多 45%）。
 * 真人看完新目标常会眨一下，这个小细节能明显减少"死盯"感。
 */
export function gazeBlinkBoost(speed: number): number {
  return clamp01(speed / 2.5) * 0.45
}

export function nextBlinkDelayWithGaze(baseDelay: number, speed: number): number {
  const boost = gazeBlinkBoost(speed)
  return Math.max(0.35, baseDelay * (1 - boost))
}

/**
 * 闭眼瞬间的眼球上翻（Bell's phenomenon），由眨眼包络 0..1 驱动。
 * 幅度很小：眼皮基本盖住了，但漏一点缝时会明显更真。
 */
export function blinkEyePitchOffset(blinkValue: number): number {
  return clamp01(blinkValue) * 0.045
}
