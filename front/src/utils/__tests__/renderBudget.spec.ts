import { describe, it, expect } from 'vitest'
import {
  computeRenderBudget,
  LOW_FPS_PATIENCE_SECONDS,
  MIN_PIXEL_RATIO,
  stepAdaptiveQuality,
  type AdaptiveState,
} from '../renderBudget'

describe('computeRenderBudget', () => {
  it('桌面端上限 2', () => {
    const b = computeRenderBudget({ cores: 8, memoryGb: 16, devicePixelRatio: 3 })
    expect(b.pixelRatio).toBe(2)
    expect(b.reason).toBe('desktop')
  })

  it('低像素比设备不会被抬高', () => {
    const b = computeRenderBudget({ cores: 8, memoryGb: 16, devicePixelRatio: 1 })
    expect(b.pixelRatio).toBe(1)
  })

  it('移动端降到 1.5', () => {
    const b = computeRenderBudget({ isMobile: true, devicePixelRatio: 3 })
    expect(b.pixelRatio).toBe(1.5)
    expect(b.reason).toBe('mobile')
  })

  it('核心数少降级', () => {
    const b = computeRenderBudget({ cores: 4, memoryGb: 16, devicePixelRatio: 2 })
    expect(b.pixelRatio).toBe(1.5)
    expect(b.reason).toBe('few-cores')
  })

  it('内存少降级', () => {
    const b = computeRenderBudget({ cores: 8, memoryGb: 4, devicePixelRatio: 2 })
    expect(b.pixelRatio).toBe(1.5)
    expect(b.reason).toBe('low-memory')
  })

  it('参数全缺省时不炸', () => {
    expect(() => computeRenderBudget()).not.toThrow()
    expect(computeRenderBudget().pixelRatio).toBeGreaterThan(0)
  })

  it('移动端优先级高于核心数（手机也可能报 8 核）', () => {
    const b = computeRenderBudget({ isMobile: true, cores: 8, memoryGb: 8, devicePixelRatio: 3 })
    expect(b.reason).toBe('mobile')
  })
})

describe('stepAdaptiveQuality', () => {
  const start: AdaptiveState = { pixelRatio: 2, lowFpsSeconds: 0 }

  it('帧率正常不降档', () => {
    const r = stepAdaptiveQuality(start, 1 / 60, 0.1)
    expect(r.changed).toBe(false)
    expect(r.state.pixelRatio).toBe(2)
    expect(r.state.lowFpsSeconds).toBe(0)
  })

  it('偶发掉帧不降档（要有耐心）', () => {
    let state = start
    // 只掉 0.5 秒
    for (let i = 0; i < 5; i++) {
      const r = stepAdaptiveQuality(state, 1 / 20, 0.1)
      state = r.state
      expect(r.changed).toBe(false)
    }
    expect(state.pixelRatio).toBe(2)
  })

  it('持续低帧率才降档', () => {
    let state = start
    let changed = false
    for (let t = 0; t < LOW_FPS_PATIENCE_SECONDS + 0.5; t += 0.1) {
      const r = stepAdaptiveQuality(state, 1 / 20, 0.1)
      state = r.state
      if (r.changed) changed = true
    }
    expect(changed).toBe(true)
    expect(state.pixelRatio).toBeLessThan(2)
  })

  it('降档后耐心计时清零，不会一路降到底', () => {
    let state = start
    let drops = 0
    for (let t = 0; t < 1.0; t += 0.1) {
      const r = stepAdaptiveQuality(state, 1 / 20, 0.1)
      state = r.state
      if (r.changed) drops++
    }
    // 1 秒内最多降一次（耐心值 2.5s）
    expect(drops).toBeLessThanOrEqual(1)
  })

  it('不会降到 1 以下', () => {
    let state: AdaptiveState = { pixelRatio: 1, lowFpsSeconds: 0 }
    for (let i = 0; i < 200; i++) {
      const r = stepAdaptiveQuality(state, 1 / 15, 0.2)
      state = r.state
      expect(state.pixelRatio).toBeGreaterThanOrEqual(MIN_PIXEL_RATIO)
    }
  })

  it('异常帧耗时被忽略（切后台、断点不该触发降档）', () => {
    for (const bad of [0, -1, Number.NaN, 2]) {
      const r = stepAdaptiveQuality(start, bad, 0.1)
      expect(r.changed).toBe(false)
      expect(r.state.pixelRatio).toBe(2)
    }
  })

  it('恢复流畅后耐心计时归零', () => {
    let state: AdaptiveState = { pixelRatio: 2, lowFpsSeconds: 2.0 }
    const r = stepAdaptiveQuality(state, 1 / 60, 0.1)
    state = r.state
    expect(state.lowFpsSeconds).toBe(0)
  })
})
