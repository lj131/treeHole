import { describe, expect, it } from 'vitest'
import {
  blinkEyePitchOffset,
  createGazeState,
  createHeadFollowState,
  DEFAULT_GAZE,
  gazeBlinkBoost,
  nextBlinkDelayWithGaze,
  setGazeTarget,
  stepGaze,
  stepHeadFollow,
} from '../mmdGaze'

const run = (state: ReturnType<typeof createGazeState>, frames: number, dt = 1 / 60) => {
  let s = state
  for (let i = 0; i < frames; i++) s = stepGaze(s, dt)
  return s
}

describe('setGazeTarget', () => {
  it('夹在 -1..1，非法值当 0', () => {
    const s = setGazeTarget(createGazeState(), 5, -9)
    expect(s.targetX).toBe(1)
    expect(s.targetY).toBe(-1)
    const bad = setGazeTarget(createGazeState(), Number.NaN, Number.POSITIVE_INFINITY)
    expect(bad.targetX).toBe(0)
    expect(bad.targetY).toBe(0)
  })
})

describe('stepGaze — 平滑与限速', () => {
  it('逐步逼近目标，不会一帧到位', () => {
    let s = setGazeTarget(createGazeState(), 1, 0)
    s = stepGaze(s, 1 / 60)
    expect(s.x).toBeGreaterThan(0)
    expect(s.x).toBeLessThan(1)
  })

  it('单帧位移不超过 maxSpeed × dt（鼠标瞬移不会甩飞眼珠）', () => {
    let s = setGazeTarget(createGazeState(), 1, 1)
    for (let i = 0; i < 20; i++) {
      const next = stepGaze(s, 1 / 60)
      const moved = Math.hypot(next.x - s.x, next.y - s.y)
      expect(moved).toBeLessThanOrEqual(DEFAULT_GAZE.maxSpeed / 60 + 1e-9)
      s = next
    }
  })

  it('最终收敛到目标', () => {
    const s = run(setGazeTarget(createGazeState(), 0.6, -0.4), 120)
    expect(s.x).toBeCloseTo(0.6, 2)
    expect(s.y).toBeCloseTo(-0.4, 2)
  })

  it('移动时 speed > 0，停下后衰减到 0', () => {
    let s = setGazeTarget(createGazeState(), 1, 0)
    for (let i = 0; i < 10; i++) s = stepGaze(s, 1 / 60)
    expect(s.speed).toBeGreaterThan(0.2)
    for (let i = 0; i < 120; i++) s = stepGaze(s, 1 / 60)
    expect(s.speed).toBeLessThan(0.01)
  })

  it('异常 dt 不产生 NaN', () => {
    for (const dt of [0, -1, 100]) {
      const s = stepGaze(setGazeTarget(createGazeState(), 1, 1), dt)
      expect(Number.isFinite(s.x)).toBe(true)
      expect(Number.isFinite(s.speed)).toBe(true)
    }
  })
})

describe('stepHeadFollow — 眼先到头后到', () => {
  it('一步之后头部还没跟上眼睛的目标', () => {
    const head = stepHeadFollow(createHeadFollowState(), 1, 0, 1 / 60)
    expect(head.x).toBeGreaterThan(0)
    expect(head.x).toBeLessThan(0.2)
  })

  it('比眼睛慢：同样步数走得更少', () => {
    let gaze = setGazeTarget(createGazeState(), 1, 0)
    let head = createHeadFollowState()
    for (let i = 0; i < 10; i++) {
      gaze = stepGaze(gaze, 1 / 60)
      head = stepHeadFollow(head, 1, 0, 1 / 60)
    }
    expect(gaze.x).toBeGreaterThan(head.x * 2)
  })

  it('最终也能到位', () => {
    let head = createHeadFollowState()
    for (let i = 0; i < 300; i++) head = stepHeadFollow(head, 0.8, -0.5, 1 / 60)
    expect(head.x).toBeCloseTo(0.8, 2)
    expect(head.y).toBeCloseTo(-0.5, 2)
  })
})

describe('眨眼联动', () => {
  it('视线越快，下一次眨眼间隔越短，但最多缩短 45%', () => {
    const base = 4
    expect(nextBlinkDelayWithGaze(base, 0)).toBeCloseTo(base)
    expect(nextBlinkDelayWithGaze(base, 1)).toBeLessThan(base)
    expect(nextBlinkDelayWithGaze(base, 999)).toBeGreaterThanOrEqual(base * 0.55)
    expect(gazeBlinkBoost(999)).toBeCloseTo(0.45)
  })

  it('不会缩短到 0.35 秒以下', () => {
    expect(nextBlinkDelayWithGaze(0.1, 999)).toBeGreaterThanOrEqual(0.35)
  })

  it('闭眼瞬间眼球上翻，睁开归零', () => {
    expect(blinkEyePitchOffset(0)).toBe(0)
    expect(blinkEyePitchOffset(0.5)).toBeCloseTo(0.0225)
    expect(blinkEyePitchOffset(1)).toBeCloseTo(0.045)
  })
})
