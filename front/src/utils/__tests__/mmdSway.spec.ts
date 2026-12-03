import { describe, expect, it } from 'vitest'
import {
  calibrateSwayChain,
  calibrateSwayChains,
  isSwayChain,
  parseMmdBoneChainFull,
  swayAngle,
  swayRotation,
  swayOptionsForChain,
} from '../mmdSway'
import type { MmdChainSample, Vec3Like } from '../mmdSway'
import { parseMmdBoneChain } from '../mmdAvatarAnimation'

/** 按真实模型量出来的几何造一条链：节点等距沿 direction 排开。 */
function strand(
  family: string,
  variant: number,
  nodeCount: number,
  length: number,
  direction: Vec3Like = { x: 0, y: -1, z: 0 },
  depths?: readonly number[],
): MmdChainSample {
  const bones = Array.from({ length: nodeCount }, (_, i) => {
    const t = nodeCount === 1 ? 0 : i / (nodeCount - 1)
    const d = (length * t)
    return {
      name: `${family}_${depths?.[i] ?? i}_${variant}`,
      depth: depths?.[i] ?? i,
      position: {
        x: direction.x * d,
        y: direction.y * d,
        z: direction.z * d,
      },
    }
  })
  return { family, variant, bones }
}

/** 神里绫华 PMX 真机量出的 19 条链（节数 / 世界空间累计长度）。 */
function ayakaStrands(): MmdChainSample[] {
  const out = [strand('髮', 1, 10, 8.314)]
  for (let v = 0; v < 12; v++) out.push(strand('裙', v, 9, 6.153))
  out.push(strand('左帶1', 1, 6, 4.257))
  out.push(strand('右帶1', 1, 6, 4.257))
  out.push(strand('左髮', 1, 6, 1.316))
  out.push(strand('右髮', 1, 6, 1.378))
  out.push(strand('左髮帶1', 1, 5, 1.618))
  out.push(strand('右髮帶1', 1, 5, 1.618))
  return out
}

describe('parseMmdBoneChainFull', () => {
  it('解析出变体号（旧实现把它丢掉，导致 12 条裙摆被当成一条）', () => {
    expect(parseMmdBoneChainFull('裙_8_11')).toEqual({ chain: '裙', depth: 8, variant: 11 })
    expect(parseMmdBoneChainFull('髮_0_1')).toEqual({ chain: '髮', depth: 0, variant: 1 })
  })

  it('旧接口仍只返回 chain/depth（向后兼容）', () => {
    expect(parseMmdBoneChain('裙_8_11')).toEqual({ chain: '裙', depth: 8 })
  })

  it('非法骨骼名返回 null', () => {
    for (const name of ['センター', '腕.L', '', null, undefined]) {
      expect(parseMmdBoneChainFull(name)).toBeNull()
    }
  })
})

describe('isSwayChain', () => {
  it('只认垂挂物', () => {
    for (const name of ['髮', '左髮', '裙', '裙横', 'SkirtSide', '左帶1', 'リボン']) {
      expect(isSwayChain(name)).toBe(true)
    }
    for (const name of ['センター', '腕', '足', '指先']) {
      expect(isSwayChain(name)).toBe(false)
    }
  })
})

describe('calibrateSwayChains — 按真实几何分组', () => {
  const calibrated = calibrateSwayChains(ayakaStrands())

  it('19 条物理链各自独立，裙摆不再被合并成 108 节', () => {
    expect(calibrated.size).toBe(19)
    const skirts = [...calibrated.keys()].filter((k) => k.startsWith('裙|'))
    expect(skirts).toHaveLength(12)
    for (const key of skirts) expect(calibrated.get(key)!.maxDepth).toBe(8)
  })

  it('长发比侧发摆得大、摆得慢（按链长自适应）', () => {
    const central = calibrated.get('髮|1')!
    const side = calibrated.get('左髮|1')!
    expect(central.length).toBeGreaterThan(side.length * 5)
    expect(central.amplitude).toBeGreaterThan(side.amplitude)
    expect(central.speed).toBeLessThan(side.speed)
  })

  it('裙摆 12 条的相位绕圈铺开，不会齐刷刷一起甩', () => {
    const phases = Array.from({ length: 12 }, (_, v) => calibrated.get(`裙|${v}`)!.phase)
    for (let i = 1; i < phases.length; i++) {
      expect(phases[i]).toBeGreaterThan(phases[i - 1]!)
      expect(phases[i]! - phases[i - 1]!).toBeCloseTo((Math.PI * 2) / 12, 5)
    }
  })

  it('左右成对链同幅同速，相位镜像差 0.7', () => {
    const left = calibrated.get('左髮|1')!
    const right = calibrated.get('右髮|1')!
    expect(left.amplitude).toBeCloseTo(right.amplitude, 6)
    expect(left.speed).toBeCloseTo(right.speed, 6)
    expect(right.phase - left.phase).toBeCloseTo(0.7, 5)
  })

  it('校准结果与采样顺序无关', () => {
    const reversed = calibrateSwayChains([...ayakaStrands()].reverse())
    for (const [key, value] of calibrated) expect(reversed.get(key)).toEqual(value)
  })

  it('根→梢方向决定摆轴：竖直链前后摆，横向链上下摆', () => {
    expect(calibrated.get('髮|1')!.axis.x).toBeGreaterThan(calibrated.get('髮|1')!.axis.z)
    const sideways = calibrateSwayChain(
      strand('袖', 0, 4, 1, { x: 1, y: 0, z: 0 }),
      { strandCount: 1, strandIndex: 0 },
    )
    expect(sideways.axis.z).toBeGreaterThan(sideways.axis.x)
  })
})

describe('swayAngle', () => {
  const opts = { amplitude: 0.03, phaseStep: 0.4, speed: 1, phase: 0 }

  it('根部不动、末梢最大', () => {
    let rootPeak = 0
    let tipPeak = 0
    for (let t = 0; t < 12; t += 0.05) {
      rootPeak = Math.max(rootPeak, Math.abs(swayAngle(0, 9, t, opts)))
      tipPeak = Math.max(tipPeak, Math.abs(swayAngle(9, 9, t, opts)))
    }
    expect(rootPeak).toBe(0)
    expect(tipPeak).toBeGreaterThan(0.029)
  })

  it('用真实节号而不是数组下标：缺节时中段幅度不被压低', () => {
    // 节号 0,1,4,5（缺 2,3），真实深度 4 应落在 4/5 = 0.8
    const real = swayAngle(4, 5, Math.PI / 2, { ...opts, phaseStep: 0 })
    const byIndex = swayAngle(2, 3, Math.PI / 2, { ...opts, phaseStep: 0 })
    expect(real).toBeGreaterThan(byIndex)
  })

  it('单节点 / 零长度链不产生 NaN', () => {
    expect(Number.isFinite(swayAngle(0, 1, 1, opts))).toBe(true)
    const degenerate = calibrateSwayChain(
      { family: '髮', variant: 0, bones: [{ name: '髮_0_0', depth: 0, position: { x: 0, y: 0, z: 0 } }] },
      { strandCount: 1, strandIndex: 0 },
    )
    expect(Number.isFinite(degenerate.amplitude)).toBe(true)
    expect(Number.isFinite(degenerate.speed)).toBe(true)
  })
})

describe('swayRotation', () => {
  it('按轴权重分配，且不超过校准幅度', () => {
    const cal = calibrateSwayChain(strand('髮', 1, 10, 8.314), { strandCount: 1, strandIndex: 0 })
    for (let t = 0; t < 10; t += 0.1) {
      const r = swayRotation(cal, cal.maxDepth, t)
      expect(Math.abs(r.x)).toBeLessThanOrEqual(cal.amplitude * cal.axis.x + 1e-9)
      expect(Math.abs(r.z)).toBeLessThanOrEqual(cal.amplitude * cal.axis.z + 1e-9)
    }
  })

  it('有 VMD 时的降权是线性缩放', () => {
    const cal = calibrateSwayChain(strand('髮', 1, 10, 8.314), { strandCount: 1, strandIndex: 0 })
    const full = swayRotation(cal, cal.maxDepth, 1.7)
    const reduced = swayRotation(cal, cal.maxDepth, 1.7, 0.35)
    expect(reduced.x).toBeCloseTo(full.x * 0.35, 9)
    expect(reduced.z).toBeCloseTo(full.z * 0.35, 9)
  })
})

describe('旧接口保留', () => {
  it('swayOptionsForChain 仍返回稳定参数', () => {
    expect(swayOptionsForChain('髮')).toEqual(swayOptionsForChain('髮'))
    expect(swayOptionsForChain('裙').amplitude).toBeGreaterThan(0)
  })
})
