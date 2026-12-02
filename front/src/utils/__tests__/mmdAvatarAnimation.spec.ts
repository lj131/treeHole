import { describe, expect, it, vi } from 'vitest'
import {
  advanceMmdIdlePose,
  blendMmdExpressions,
  blinkEnvelope,
  clamp01,
  MOTION_FADE_SECONDS,
  NEUTRAL_MMD_POSE,
  nextBlinkDelay,
  pickMmdIdlePose,
  smoothTowards,
  switchMmdMotion,
  visemeFromIntensity,
  visemeWeights,
  zeroExpressionWeights,
} from '../mmdAvatarAnimation'
import type { ExpressionWeights } from '../mmdAvatarAnimation'

function weights(partial: Partial<ExpressionWeights>): ExpressionWeights {
  return { ...zeroExpressionWeights(), ...partial }
}

describe('MMD 表情混合', () => {
  it('没有覆盖层时原样保留基础表情', () => {
    const result = blendMmdExpressions(
      weights({ happy: 0.8 }),
      zeroExpressionWeights(),
      zeroExpressionWeights(),
    )
    expect(result.happy).toBeCloseTo(0.8)
    expect(result.sad).toBe(0)
  })

  it('cue 抑制基础表情但不抹掉，结束后可平滑恢复', () => {
    const result = blendMmdExpressions(
      weights({ happy: 0.8 }),
      zeroExpressionWeights(),
      weights({ sad: 0.6 }),
    )
    expect(result.happy).toBeLessThan(0.4)
    expect(result.happy).toBeGreaterThan(0)
    expect(result.sad).toBeCloseTo(0.6)
  })

  it('点击反应优先级高于 cue，且两者不会叠成两张脸', () => {
    const result = blendMmdExpressions(
      weights({ happy: 0.7 }),
      weights({ surprised: 0.75 }),
      weights({ sad: 0.8 }),
    )
    expect(result.surprised).toBeCloseTo(0.75)
    expect(result.sad).toBeLessThan(0.3)
    expect(result.happy).toBeLessThan(0.1)
  })

  it('平滑逼近与帧率无关，并夹在 0–1', () => {
    const oneBig = smoothTowards(0, 1, 0.5, 0.25)
    const twoSmall = smoothTowards(smoothTowards(0, 1, 0.25, 0.25), 1, 0.25, 0.25)
    expect(oneBig).toBeCloseTo(twoSmall, 5)
    expect(smoothTowards(0.8, 1, 10, 0.1)).toBeLessThanOrEqual(1)
    expect(smoothTowards(0.2, 0, 10, 0.1)).toBeGreaterThanOrEqual(0)
  })

  it('clamp01 把 NaN 当作 0', () => {
    expect(clamp01(Number.NaN)).toBe(0)
    expect(clamp01(2)).toBe(1)
  })
})

describe('MMD 嘴型与眨眼', () => {
  it('响度分三档，静音回 neutral', () => {
    expect(visemeFromIntensity(0)).toBe('neutral')
    expect(visemeFromIntensity(0.2)).toBe('ee')
    expect(visemeFromIntensity(0.5)).toBe('oh')
    expect(visemeFromIntensity(0.9)).toBe('aa')
  })

  it('主档吃满，副档只给过渡权重', () => {
    const aa = visemeWeights(0.8, 'aa')
    expect(aa.aa).toBeCloseTo(0.8)
    expect(aa.oh).toBeLessThan(0.2)
    expect(aa.ee).toBe(0)
    expect(visemeWeights(0.5, 'neutral')).toEqual({ aa: 0, oh: 0, ee: 0 })
  })

  it('眨眼包络首尾严格为 0，中点达到 1', () => {
    expect(blinkEnvelope(0)).toBe(0)
    expect(blinkEnvelope(1)).toBe(0)
    expect(blinkEnvelope(0.5)).toBe(1)
    expect(blinkEnvelope(0.25)).toBeCloseTo(0.5)
  })

  it('连眨比普通眨眼短得多', () => {
    const rng = () => 0.5
    const pair = nextBlinkDelay(rng, true)
    const normal = nextBlinkDelay(rng)
    expect(pair).toBeGreaterThanOrEqual(0.16)
    expect(pair).toBeLessThan(0.3)
    expect(normal).toBeGreaterThan(pair * 5)
  })
})

describe('MMD idle 姿势', () => {
  it('确定性 rng 能挑到姿势池里的项', () => {
    expect(pickMmdIdlePose(() => 0)).toEqual(NEUTRAL_MMD_POSE)
    expect(pickMmdIdlePose(() => 0.999999)).not.toBe(NEUTRAL_MMD_POSE)
  })

  it('缓动逐步逼近目标，不会过冲', () => {
    const target = { ...NEUTRAL_MMD_POSE, headYaw: 0.2 }
    const first = advanceMmdIdlePose(NEUTRAL_MMD_POSE, target, 1)
    expect(first.headYaw).toBeGreaterThan(0)
    expect(first.headYaw).toBeLessThan(0.2)
    const second = advanceMmdIdlePose(first, target, 1)
    expect(second.headYaw).toBeGreaterThan(first.headYaw)
  })
})

describe('VMD 动作切换', () => {
  function fakeAction(name: string) {
    return {
      name,
      calls: [] as string[],
      reset() { this.calls.push('reset'); return this },
      play() { this.calls.push('play'); return this },
      fadeIn(duration: number) { this.calls.push(`fadeIn:${duration}`); return this },
      fadeOut(duration: number) { this.calls.push(`fadeOut:${duration}`); return this },
      stop() { this.calls.push('stop'); return this },
    }
  }

  it('旧动作淡出，新动作 reset + play + 淡入', () => {
    const old = fakeAction('old')
    const next = fakeAction('next')
    const faded = switchMmdMotion(old, next, MOTION_FADE_SECONDS)
    expect(faded).toBe(old)
    expect(old.calls).toEqual([`fadeOut:${MOTION_FADE_SECONDS}`])
    expect(next.calls).toEqual([
      'reset',
      'play',
      `fadeIn:${MOTION_FADE_SECONDS}`,
    ])
  })

  it('重复切同一个 action 不做任何事，避免播到一半被 reset', () => {
    const action = fakeAction('same')
    const spy = vi.spyOn(action, 'reset')
    expect(switchMmdMotion(action, action)).toBeNull()
    expect(spy).not.toHaveBeenCalled()
  })

  it('停止动作时只淡出，不误播新动作', () => {
    const action = fakeAction('stop')
    const faded = switchMmdMotion(action, null, 0.4)
    expect(faded).toBe(action)
    expect(action.calls).toEqual(['fadeOut:0.4'])
  })
})
