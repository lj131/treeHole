import { describe, expect, it } from 'vitest'
import {
  breathMouthWeight,
  breathOptions,
  createBreathState,
  stepBreath,
  triggerDeepBreath,
  type BreathState,
} from '../mmdBreath'

const TAU = Math.PI * 2
const neverDeep = () => 0
const fixedState = (): BreathState => ({
  ...createBreathState(() => 0),
  phase: 0,
  cycle: 0,
  depth: 1,
  deepCyclesLeft: 0,
  nextDeepAt: 999999,
})

describe('breathOptions — 呼吸按情绪换挡', () => {
  it('吸气比呼气短（吸得快、呼得慢）', () => {
    expect(breathOptions('neutral').inhaleRatio).toBeLessThan(0.5)
    expect(breathOptions('relaxed').inhaleRatio).toBeLessThan(0.5)
  })

  it('惊讶倒吸一口气的间隔明显更短', () => {
    expect(breathOptions('surprised').deepEvery[0]).toBeLessThan(
      breathOptions('relaxed').deepEvery[0],
    )
    expect(breathOptions('surprised').inhaleRatio).toBeLessThan(
      breathOptions('relaxed').inhaleRatio,
    )
  })

  it('生气快浅、放松慢深', () => {
    const angry = breathOptions('angry')
    const relaxed = breathOptions('relaxed')
    expect(angry.speed).toBeGreaterThan(relaxed.speed)
    expect(angry.deepBoost).toBeLessThan(relaxed.deepBoost)
  })

  it('幅度沿用 breathProfile 的安全区间', () => {
    for (const e of ['neutral', 'happy', 'sad', 'angry', 'relaxed', 'surprised'] as const) {
      expect(breathOptions(e).amplitude).toBeLessThan(0.04)
    }
  })
})

describe('breathMouthWeight — 深呼吸时嘴微张', () => {
  it('普通呼吸不张嘴，深呼吸才微微张开', () => {
    expect(breathMouthWeight(1)).toBe(0)
    expect(breathMouthWeight(1.45)).toBeGreaterThan(0.05)
    expect(breathMouthWeight(1.45)).toBeLessThanOrEqual(0.12)
  })

  it('说话时让位给元音口型', () => {
    expect(breathMouthWeight(1.45, 0.2)).toBe(0)
  })
})

describe('stepBreath — 呼吸节律', () => {
  it('一个周期里吸气占用的时间与 inhaleRatio 一致', () => {
    const options = { ...breathOptions('neutral'), speed: TAU }
    let state = fixedState()
    let inhaleTime = 0
    for (let i = 0; i < 1000; i++) {
      if (state.inhaling) inhaleTime += 0.001
      state = stepBreath(state, 0.001, options, neverDeep)
    }
    expect(inhaleTime).toBeCloseTo(options.inhaleRatio, 1)
  })

  it('折返点速度接近零，不会硬拐', () => {
    const options = { ...breathOptions('neutral'), speed: TAU }
    const atStart = stepBreath(fixedState(), 0.01, options, neverDeep)
    const nearStart = stepBreath({ ...fixedState(), phase: 0.01 }, 0.01, options, neverDeep)
    expect(Math.abs(atStart.raw - -1)).toBeLessThan(0.01)
    expect(Math.abs(nearStart.raw - atStart.raw)).toBeLessThan(0.01)
  })

  it('到点触发深呼吸，深度平滑抬升后回落', () => {
    const options = {
      ...breathOptions('neutral'),
      speed: TAU,
      depthHalfLife: 0.02,
    }
    let state: BreathState = { ...fixedState(), nextDeepAt: 2 }
    let peak = 1
    for (let i = 0; i < 5000; i++) {
      state = stepBreath(state, 0.001, options, neverDeep)
      peak = Math.max(peak, state.depth)
    }
    expect(peak).toBeGreaterThan(1.3)
    expect(state.cycle).toBeGreaterThan(4)
    expect(state.depth).toBeLessThan(1.05)
  })

  it('深呼吸只持续配置的周期数，不会一直喘', () => {
    const options = { ...breathOptions('neutral'), speed: TAU, depthHalfLife: 0.05 }
    let state: BreathState = { ...fixedState(), nextDeepAt: 1 }
    let deepCyclesSeen = 0
    for (let i = 0; i < 5000; i++) {
      state = stepBreath(state, 0.001, options, neverDeep)
      if (state.deepCyclesLeft > 0) deepCyclesSeen += 0.001
    }
    expect(deepCyclesSeen).toBeGreaterThan(0)
    expect(deepCyclesSeen).toBeLessThan(3.5)
    expect(state.deepCyclesLeft).toBe(0)
  })

  it('cue 可以立刻带出深呼吸', () => {
    const options = { ...breathOptions('neutral'), speed: TAU, depthHalfLife: 0.02 }
    let state = triggerDeepBreath(fixedState(), 1)
    expect(state.deepCyclesLeft).toBe(1)
    for (let i = 0; i < 50; i++) {
      state = stepBreath(state, 0.01, options, neverDeep)
    }
    expect(state.depth).toBeGreaterThan(1.3)
  })

  it('一大步和多个小步结果一致（帧率无关）', () => {
    const options = { ...breathOptions('neutral'), speed: 3 }
    const big = stepBreath(fixedState(), 0.5, options, neverDeep)
    let small = fixedState()
    for (let i = 0; i < 10; i++) {
      small = stepBreath(small, 0.05, options, neverDeep)
    }
    expect(big.phase).toBeCloseTo(small.phase, 10)
    expect(big.value).toBeCloseTo(small.value, 10)
    expect(big.cycle).toBe(small.cycle)
  })

  it('超长 delta 被夹住，切回标签页不会喘一大气', () => {
    const options = breathOptions('neutral')
    const state = stepBreath(fixedState(), 10, options, neverDeep)
    expect(state.cycle).toBeLessThan(1)
  })

  it('信号有界：深呼吸也不超过配置的放大倍数', () => {
    for (const e of ['neutral', 'happy', 'sad', 'angry', 'relaxed', 'surprised'] as const) {
      const options = { ...breathOptions(e), speed: TAU * 1.5 }
      let state = fixedState()
      for (let i = 0; i < 3000; i++) {
        state = stepBreath(state, 0.01, options, () => 0.2)
        expect(Math.abs(state.value)).toBeLessThanOrEqual(options.deepBoost + 1e-6)
      }
    }
  })
})
