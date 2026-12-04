import { describe, expect, it, vi } from 'vitest'
import {
  ACCENT_MORPH_NAMES,
  advanceMmdIdlePose,
  advanceMotionTransition,
  createMotionTransition,
  measureLoopSeam,
  motionTransitionWeights,
  expressionAccents,
  blendMmdExpressions,
  breathProfile,
  blinkEnvelope,
  clamp01,
  BLINK_LEFT_MORPHS,
  BLINK_MORPHS,
  BLINK_RIGHT_MORPHS,
  isSwayChain,
  MOTION_FADE_SECONDS,
  NEUTRAL_MMD_POSE,
  nextBlinkDelay,
  parseMmdBoneChain,
  pickMmdIdlePose,
  smoothTowards,
  swayAngle,
  swayOptionsForChain,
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

describe('parseMmdBoneChain', () => {
  it('解析 MMD 物理骨骼链名', () => {
    expect(parseMmdBoneChain('髮_0_1')).toEqual({ chain: '髮', depth: 0 })
    expect(parseMmdBoneChain('髮_9_1')).toEqual({ chain: '髮', depth: 9 })
    expect(parseMmdBoneChain('左帶1_3_1')).toEqual({ chain: '左帶1', depth: 3 })
  })

  it('普通骨骼名返回 null', () => {
    expect(parseMmdBoneChain('センター')).toBeNull()
    expect(parseMmdBoneChain('腕.L')).toBeNull()
    expect(parseMmdBoneChain('')).toBeNull()
    expect(parseMmdBoneChain(null)).toBeNull()
  })
})

describe('isSwayChain', () => {
  it('头发/裙摆/丝带链参与摆动', () => {
    for (const chain of ['髮', '左髮', '右髮', '左帶1', '左髮帶1', 'hair', 'skirt']) {
      expect(isSwayChain(chain)).toBe(true)
    }
  })

  it('其他链不参与（避免误伤手指等支撑骨）', () => {
    for (const chain of ['センター', '腕', '足', '指先']) {
      expect(isSwayChain(chain)).toBe(false)
    }
  })
})

describe('swayAngle', () => {
  const opts = { amplitude: 0.03, phaseStep: 0.4, speed: 1, phase: 0 }

  it('根部几乎不动，末梢摆幅最大', () => {
    // 取多个时刻，比较根节点和末梢的绝对摆角峰值
    let rootPeak = 0
    let tipPeak = 0
    for (let t = 0; t < 12; t += 0.05) {
      rootPeak = Math.max(rootPeak, Math.abs(swayAngle(0, 10, t, opts)))
      tipPeak = Math.max(tipPeak, Math.abs(swayAngle(9, 10, t, opts)))
    }
    expect(rootPeak).toBeLessThan(0.001)
    expect(tipPeak).toBeGreaterThan(0.02)
  })

  it('摆角不超过设定幅度', () => {
    for (let t = 0; t < 20; t += 0.1) {
      expect(Math.abs(swayAngle(9, 10, t, opts))).toBeLessThanOrEqual(0.03 + 1e-9)
    }
  })

  it('相邻两节不同相位（是波，不是硬棍）', () => {
    const t = 1.7
    const a = swayAngle(3, 10, t, opts)
    const b = swayAngle(4, 10, t, opts)
    // 相位差 0.4 弧度，两节的角度不应完全相同
    expect(Math.abs(a - b)).toBeGreaterThan(1e-4)
  })

  it('单节点链不炸（total=1 时只有根）', () => {
    expect(Number.isFinite(swayAngle(0, 1, 1, opts))).toBe(true)
  })
})

describe('swayOptionsForChain', () => {
  it('头发和裙摆参数不同（避免整齐划一）', () => {
    const hair = swayOptionsForChain('髮')
    const skirt = swayOptionsForChain('左帶1')
    expect(hair.amplitude).not.toBeCloseTo(skirt.amplitude, 5)
  })

  it('同一条链每次调用结果稳定', () => {
    expect(swayOptionsForChain('左髮')).toEqual(swayOptionsForChain('左髮'))
  })
})

describe('眨眼 morph 别名', () => {
  it('左右眼列表包含 MMD 常见的 wink 写法', () => {
    expect(BLINK_LEFT_MORPHS).toContain('ウィンク')
    expect(BLINK_RIGHT_MORPHS).toContain('ウィンク右')
  })

  it('左右眼不共用同一个 morph（否则等于双眼眨）', () => {
    const overlap = BLINK_LEFT_MORPHS.filter((n) => BLINK_RIGHT_MORPHS.includes(n))
    expect(overlap).toEqual([])
  })

  it('双眼 blink 和单眼 wink 是两套（不能互相串）', () => {
    for (const name of BLINK_LEFT_MORPHS) {
      expect(BLINK_MORPHS).not.toContain(name)
    }
    for (const name of BLINK_RIGHT_MORPHS) {
      expect(BLINK_MORPHS).not.toContain(name)
    }
  })
})

describe('expressionAccents — 表情辅助层', () => {
  it('笑的时候补嘴角上扬', () => {
    const w = { ...zeroExpressionWeights(), happy: 1 }
    const accents = expressionAccents(w)
    expect(accents.length).toBe(1)
    expect(accents[0]!.morphs).toContain('口角上げ')
    expect(accents[0]!.weight).toBeGreaterThan(0)
    expect(accents[0]!.weight).toBeLessThan(1)
  })

  it('难过/生气补嘴角下垂', () => {
    for (const key of ['sad', 'angry'] as const) {
      const accents = expressionAccents({ ...zeroExpressionWeights(), [key]: 1 })
      expect(accents.some((a) => a.morphs.includes('口角下げ'))).toBe(true)
    }
  })

  it('中性表情不产生任何辅助 morph', () => {
    expect(expressionAccents(zeroExpressionWeights())).toEqual([])
  })

  it('辅助层权重永远小于主表情（不能压过主 morph 变成歪嘴）', () => {
    const accents = expressionAccents({ ...zeroExpressionWeights(), happy: 1 })
    expect(accents[0]!.weight).toBeLessThan(0.6)
  })

  it('辅助 morph 名都在可管理列表里（否则 VMD 会抢通道）', () => {
    const accents = expressionAccents({ ...zeroExpressionWeights(), happy: 1, sad: 1 })
    for (const a of accents) {
      for (const name of a.morphs) {
        expect(ACCENT_MORPH_NAMES).toContain(name)
      }
    }
  })
})

describe('nextBlinkDelay — 眨眼频率随情绪变化', () => {
  const mid = () => 0.5

  it('笑的时候比中性眨得更勤', () => {
    expect(nextBlinkDelay(mid, false, 'happy')).toBeLessThan(nextBlinkDelay(mid, false, 'neutral'))
  })

  it('惊讶时几乎不眨（间隔最长）', () => {
    const surprised = nextBlinkDelay(mid, false, 'surprised')
    for (const e of ['neutral', 'happy', 'sad', 'angry', 'relaxed'] as const) {
      expect(surprised).toBeGreaterThan(nextBlinkDelay(mid, false, e))
    }
  })

  it('低落时比中性慢', () => {
    expect(nextBlinkDelay(mid, false, 'sad')).toBeGreaterThan(nextBlinkDelay(mid, false, 'neutral'))
  })

  it('连眨间隔固定很短，与情绪无关', () => {
    const a = nextBlinkDelay(mid, true, 'happy')
    const b = nextBlinkDelay(mid, true, 'sad')
    expect(a).toBeCloseTo(b, 5)
    expect(a).toBeLessThan(0.35)
  })

  it('缺省参数仍返回合理值（向后兼容）', () => {
    const d = nextBlinkDelay(mid)
    expect(d).toBeGreaterThan(1)
    expect(d).toBeLessThan(9)
  })
})

describe('breathProfile — 呼吸随情绪变化', () => {
  it('生气比放松呼吸快', () => {
    expect(breathProfile('angry').speed).toBeGreaterThan(breathProfile('relaxed').speed)
  })

  it('惊讶是快而浅（速度最快、幅度最小之一）', () => {
    const surprised = breathProfile('surprised')
    const neutral = breathProfile('neutral')
    expect(surprised.speed).toBeGreaterThan(neutral.speed)
    expect(surprised.amplitude).toBeLessThan(neutral.amplitude)
  })

  it('放松比中性慢而深', () => {
    const relaxed = breathProfile('relaxed')
    const neutral = breathProfile('neutral')
    expect(relaxed.speed).toBeLessThan(neutral.speed)
    expect(relaxed.amplitude).toBeGreaterThan(neutral.amplitude)
  })

  it('幅度都在安全区间内（MMD 骨骼轴向因模型而异，大了会穿模）', () => {
    for (const e of ['neutral', 'happy', 'sad', 'angry', 'relaxed', 'surprised'] as const) {
      const p = breathProfile(e)
      expect(p.amplitude).toBeLessThan(0.04)
      expect(p.speed).toBeGreaterThan(0.5)
      expect(p.speed).toBeLessThan(2.5)
    }
  })

  it('缺省走中性', () => {
    expect(breathProfile()).toEqual(breathProfile('neutral'))
  })
})

describe('VMD 过渡权重', () => {
  it('进度按 delta 推进，到 1 后不再变', () => {
    let t = createMotionTransition(0.35)
    expect(t.progress).toBe(1)
    t = { ...t, progress: 0 }
    t = advanceMotionTransition(t, 0.175)
    expect(t.progress).toBeCloseTo(0.5)
    t = advanceMotionTransition(t, 10)
    expect(t.progress).toBe(1)
    expect(advanceMotionTransition(t, 10)).toBe(t)
  })

  it('非法 delta 不推进', () => {
    const t = advanceMotionTransition({ progress: 0, duration: 0.35 }, Number.NaN)
    expect(t.progress).toBe(0)
  })

  it('smoothstep：两端慢中间快，两权重恒和为 1', () => {
    expect(motionTransitionWeights(0)).toEqual({ incoming: 0, outgoing: 1 })
    expect(motionTransitionWeights(1)).toEqual({ incoming: 1, outgoing: 0 })
    expect(motionTransitionWeights(0.5).incoming).toBeCloseTo(0.5)
    expect(motionTransitionWeights(0.25).incoming).toBeCloseTo(0.15625)
    for (const p of [0, 0.1, 0.3, 0.5, 0.8, 1]) {
      const w = motionTransitionWeights(p)
      expect(w.incoming + w.outgoing).toBeCloseTo(1)
    }
  })
})

describe('measureLoopSeam — 循环接缝', () => {
  const quatTrack = (angles: readonly number[]) => ({
    name: 'bone.quaternion',
    times: angles.map((_, i) => i / 30),
    values: angles.flatMap((a) => [0, Math.sin(a / 2), 0, Math.cos(a / 2)]),
  })

  it('首尾相同：接缝角约 0，不裁剪', () => {
    const report = measureLoopSeam([quatTrack([0, 0.5, 1.0, 0.5, 0])], 4 / 30)
    expect(report.angle).toBeLessThan(0.01)
    expect(report.trimTo).toBeNull()
  })

  it('首尾不同：接缝角等于真实差值', () => {
    const report = measureLoopSeam([quatTrack([0, 0.5, 1.0])], 2 / 30)
    expect(report.angle).toBeCloseTo(1.0, 3)
    expect(report.trimTo).toBeNull()
  })

  it('尾部重复首帧：裁到停顿起点（不是最后一个不同值）', () => {
    // 0 → 0.5 → 0 → 0 → 0：从第 3 帧（索引 2）开始就是停顿
    const report = measureLoopSeam([quatTrack([0, 0.5, 0, 0, 0])], 4 / 30)
    expect(report.trimTo).toBeCloseTo(2 / 30, 6)
  })

  it('末帧才回到首帧：运动持续到结尾，不裁剪', () => {
    const report = measureLoopSeam([quatTrack([0, 0.5, 1, 0.5, 0])], 4 / 30)
    expect(report.trimTo).toBeNull()
  })

  it('任一轨道末帧仍在动：放弃裁剪（循环本来就会跳）', () => {
    const report = measureLoopSeam([
      quatTrack([0, 0.5, 0, 0, 0]),
      { name: 'other', times: [0, 4 / 30], values: [0, 0, 0, 0.4, 0, 0] },
    ], 4 / 30)
    expect(report.trimTo).toBeNull()
  })

  it('向量轨道用欧氏距离', () => {
    const report = measureLoopSeam([{
      name: 'morph',
      times: [0, 0.5],
      values: [0, 0, 0, 0.3, 0.4, 0],
    }], 0.5)
    expect(report.delta).toBeCloseTo(0.5)
  })

  it('空轨道 / 单帧不崩', () => {
    expect(measureLoopSeam([], 1)).toEqual({ angle: 0, delta: 0, trimTo: null })
    const one = measureLoopSeam([{ name: 'x', times: [0], values: [0, 0, 0, 1] }], 0)
    expect(one.trimTo).toBeNull()
  })
})
