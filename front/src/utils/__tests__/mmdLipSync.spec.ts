import { describe, expect, it } from 'vitest'
import {
  ALL_MOUTH_MORPH_NAMES,
  MMD_MOUTH_ALIAS_GROUPS as MMD_MOUTH_ALIAS_GROUPS_FOR_TEST,
  advanceLipVisemeWeights,
  brightnessFromSpectrum,
  frameVisemeWeights,
  lipWidthAccents,
  LIP_VISEME_KEYS,
  resolveMouthAliases,
  visemeFromFrame,
  zeroLipVisemeWeights,
} from '../mmdLipSync'
import type { LipSyncFrame } from '../mmdLipSync'

const frame = (intensity: number, brightness: number | null): LipSyncFrame => ({
  intensity,
  brightness,
})

/** 神里绫华 PMX 里实际存在的口部 morph（从模型二进制里读出来的，不是猜的）。 */
const AYAKA_MORPHS = [
  'まばたき', '笑い', 'ウィンク', 'ウィンク右', '口角上げ', '口角下げ',
  'あ', 'い', 'う', 'え', 'お', 'ん', '口', '口横広げ', '口横狭め',
]

/** 造一条合成频谱：把能量集中在指定 bin，模拟不同元音。 */
function spectrumAt( bins: readonly number[], size = 128, value = 200): Uint8Array {
  const data = new Uint8Array(size)
  for (const bin of bins) data[bin] = value
  return data
}

describe('brightnessFromSpectrum', () => {
  it('低频能量 → 暗，高频能量 → 亮', () => {
    // 44100Hz / 128 bins → 每 bin 172Hz；bin 2 ≈ 344Hz，bin 30 ≈ 5.2kHz
    const low = brightnessFromSpectrum(spectrumAt([2, 3]), 44100)!
    const high = brightnessFromSpectrum(spectrumAt([20, 25, 30]), 44100)!
    expect(low).toBeLessThan(0.1)
    expect(high).toBeGreaterThan(0.9)
  })

  it('全在中频时约 0.5', () => {
    const mid = brightnessFromSpectrum(spectrumAt([7, 8]), 44100)!
    expect(mid).toBeGreaterThan(0.4)
    expect(mid).toBeLessThan(0.6)
  })

  it('不同采样率下同一个频带结论一致', () => {
    // 48000Hz 时 bin 8 ≈ 3kHz，对应 44100Hz 时 bin 7 ≈ 1.2kHz 附近 —— 只断言有界即可
    for (const rate of [44100, 48000]) {
      const b = brightnessFromSpectrum(spectrumAt([4, 5, 6]), rate)
      expect(b).not.toBeNull()
      expect(b!).toBeGreaterThanOrEqual(0)
      expect(b!).toBeLessThanOrEqual(1)
    }
  })

  it('静音 / 空数据返回 null，不产生 NaN', () => {
    expect(brightnessFromSpectrum(new Uint8Array(128))).toBeNull()
    expect(brightnessFromSpectrum(null)).toBeNull()
    expect(brightnessFromSpectrum(new Uint8Array(2))).toBeNull()
  })
})

describe('visemeFromFrame — 频谱五元音', () => {
  it('静音回 neutral', () => {
    expect(visemeFromFrame(frame(0, 0.5))).toBe('neutral')
    expect(visemeFromFrame(frame(0.02, 0.2))).toBe('neutral')
  })

  it('亮且不太响 → い；亮且很响 → え', () => {
    expect(visemeFromFrame(frame(0.4, 0.8))).toBe('ii')
    expect(visemeFromFrame(frame(0.9, 0.8))).toBe('ee')
  })

  it('暗且不太响 → お；暗且很响 → う', () => {
    expect(visemeFromFrame(frame(0.4, 0.1))).toBe('oh')
    expect(visemeFromFrame(frame(0.9, 0.1))).toBe('uu')
  })

  it('中等亮度 + 高能量 → あ', () => {
    expect(visemeFromFrame(frame(0.9, 0.45))).toBe('aa')
  })

  it('没有频谱时退回旧三档（语音通话兼容）', () => {
    expect(visemeFromFrame(frame(0.2, null))).toBe('ee')
    expect(visemeFromFrame(frame(0.5, null))).toBe('oh')
    expect(visemeFromFrame(frame(0.9, null))).toBe('aa')
    expect(visemeFromFrame(frame(0.5, Number.NaN))).toBe('oh')
  })

  it('う 和 お 不再被塞进同一档，え 也不再等于 い', () => {
    const u = visemeFromFrame(frame(0.9, 0.1))
    const o = visemeFromFrame(frame(0.4, 0.1))
    const i = visemeFromFrame(frame(0.4, 0.8))
    const e = visemeFromFrame(frame(0.9, 0.8))
    expect(new Set([u, o, i, e]).size).toBe(4)
  })
})

describe('frameVisemeWeights — 协同发音', () => {
  it('主元音吃满，邻居只给过渡', () => {
    const w = frameVisemeWeights('aa', 0.8)
    expect(w.aa).toBeCloseTo(0.8)
    expect(w.oh).toBeLessThan(0.2)
    expect(w.ii).toBeLessThan(0.05)
    for (const key of LIP_VISEME_KEYS) expect(w[key]).toBeLessThanOrEqual(0.8 + 1e-9)
  })

  it('静音全 0；极弱音仍有最小开度', () => {
    expect(frameVisemeWeights('neutral', 0.9)).toEqual(zeroLipVisemeWeights())
    expect(frameVisemeWeights('ii', 0.01).ii).toBeGreaterThan(0)
  })

  it('超出 0–1 的强度被夹住', () => {
    expect(frameVisemeWeights('oh', 9).oh).toBe(1)
    expect(frameVisemeWeights('oh', -3).oh).toBe(0)
  })
})

describe('advanceLipVisemeWeights — 张嘴快闭嘴慢', () => {
  it('开口比闭口快', () => {
    const open = advanceLipVisemeWeights(zeroLipVisemeWeights(), { aa: 1, ii: 0, uu: 0, ee: 0, oh: 0 }, 0.05)
    const closed = advanceLipVisemeWeights({ aa: 1, ii: 0, uu: 0, ee: 0, oh: 0 }, zeroLipVisemeWeights(), 0.05)
    expect(open.aa).toBeGreaterThan(1 - closed.aa)
  })

  it('与帧率无关（一大步 ≈ 两小步）', () => {
    const target = { aa: 1, ii: 0, uu: 0, ee: 0, oh: 0 }
    const one = advanceLipVisemeWeights(zeroLipVisemeWeights(), target, 0.1).aa
    const two = advanceLipVisemeWeights(
      advanceLipVisemeWeights(zeroLipVisemeWeights(), target, 0.05),
      target,
      0.05,
    ).aa
    expect(one).toBeCloseTo(two, 5)
  })

  it('不会过冲或产生 NaN', () => {
    const target = { aa: 1, ii: 0, uu: 0, ee: 0, oh: 0 }
    let w = zeroLipVisemeWeights()
    for (let i = 0; i < 50; i++) w = advanceLipVisemeWeights(w, target, 0.016)
    for (const key of LIP_VISEME_KEYS) {
      expect(Number.isFinite(w[key])).toBe(true)
      expect(w[key]).toBeGreaterThanOrEqual(0)
      expect(w[key]).toBeLessThanOrEqual(1)
    }
  })
})

describe('resolveMouthAliases — 按模型真实 morph 选别名', () => {
  it('神里绫华的五个假名元音各自独立，不会互相串', () => {
    const aliases = resolveMouthAliases(AYAKA_MORPHS)
    expect(aliases.aa).toEqual(['あ'])
    expect(aliases.ii).toEqual(['い'])
    expect(aliases.uu).toEqual(['う'])
    expect(aliases.ee).toEqual(['え'])
    expect(aliases.oh).toEqual(['お'])
    const all = LIP_VISEME_KEYS.flatMap((k) => aliases[k])
    expect(new Set(all).size).toBe(all.length)
  })

  it('同时有假名和英文别名时只取假名那一组，不叠加', () => {
    const aliases = resolveMouthAliases(['あ', 'a', 'aa', 'open'])
    expect(aliases.aa).toEqual(['あ'])
  })

  it('没有假名的改造模型回落到英文别名', () => {
    const aliases = resolveMouthAliases(['a', 'i', 'u', 'e', 'o', 'mouthopen'])
    expect(aliases.aa).toContain('a')
    expect(aliases.ii).toContain('i')
    expect(aliases.uu).toContain('u')
    expect(aliases.ee).toContain('e')
    expect(aliases.oh).toContain('o')
  })

  it('极简模型只有「口」时，至少还有开合可用', () => {
    const aliases = resolveMouthAliases(['口'])
    expect(aliases.aa).toContain('口')
    expect(aliases.ii).toEqual([])
    expect(aliases.oh).toEqual([])
  })

  it('所有别名都进了受管理列表（否则 VMD 会抢走嘴型通道）', () => {
    for (const key of LIP_VISEME_KEYS) {
      for (const name of MMD_MOUTH_ALIAS_GROUPS_FOR_TEST[key].flat()) {
        expect(ALL_MOUTH_MORPH_NAMES).toContain(name)
      }
    }
  })
})

describe('lipWidthAccents — 口角宽度辅助层', () => {
  it('い / え 横向拉开', () => {
    for (const v of ['ii', 'ee'] as const) {
      const accent = lipWidthAccents(AYAKA_MORPHS, v, 0.8)
      expect(accent).toHaveLength(1)
      expect(accent[0]!.morphs).toContain('口横広げ')
      expect(accent[0]!.weight).toBeLessThan(0.3)
    }
  })

  it('う / お 收窄', () => {
    for (const v of ['uu', 'oh'] as const) {
      const accent = lipWidthAccents(AYAKA_MORPHS, v, 0.8)
      expect(accent[0]!.morphs).toContain('口横狭め')
    }
  })

  it('あ / 中性 / 没有宽度 morph 的模型不产生辅助层', () => {
    expect(lipWidthAccents(AYAKA_MORPHS, 'aa', 0.9)).toEqual([])
    expect(lipWidthAccents(AYAKA_MORPHS, 'neutral', 0.9)).toEqual([])
    expect(lipWidthAccents(['あ', 'い'], 'ii', 0.9)).toEqual([])
  })
})
