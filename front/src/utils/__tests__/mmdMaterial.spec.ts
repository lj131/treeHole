import { describe, it, expect } from 'vitest'
import {
  mmdMaterialProfile,
  normalizeMaterialName,
  roughnessFromShininess,
} from '../mmdMaterial'

describe('normalizeMaterialName', () => {
  it('去空格并转小写', () => {
    expect(normalizeMaterialName('  前 髪 ')).toBe('前髪')
    expect(normalizeMaterialName('Hair')).toBe('hair')
  })

  it('空值返回空串', () => {
    expect(normalizeMaterialName(null)).toBe('')
    expect(normalizeMaterialName(undefined)).toBe('')
  })
})

describe('mmdMaterialProfile — 按材质名分类', () => {
  it('眼睛走最低粗糙度 + 最强环境反射', () => {
    for (const name of ['目', '左目', '瞳', 'eye', 'iris']) {
      const p = mmdMaterialProfile(name)
      expect(p.roughness).toBeLessThan(0.2)
      expect(p.envMapIntensity).toBeGreaterThan(2)
      expect(p.metalness).toBe(0)
    }
  })

  it('金属饰件有金属度', () => {
    for (const name of ['金具', '金属', 'gold', 'silver']) {
      const p = mmdMaterialProfile(name)
      expect(p.metalness).toBeGreaterThan(0.5)
      expect(p.roughness).toBeLessThan(0.35)
    }
  })

  it('头发粗糙度介于眼睛和布料之间', () => {
    const hair = mmdMaterialProfile('前髪')
    const eye = mmdMaterialProfile('目')
    const cloth = mmdMaterialProfile('服')
    expect(hair.roughness).toBeGreaterThan(eye.roughness)
    expect(hair.roughness).toBeLessThan(cloth.roughness)
  })

  it('布料是哑光的，不参与金属反射', () => {
    for (const name of ['服', '帶', '褲', '袖', 'cloth']) {
      const p = mmdMaterialProfile(name)
      expect(p.roughness).toBeGreaterThan(0.75)
      expect(p.metalness).toBe(0)
    }
  })

  it('皮肤比布料光滑、比头发粗糙', () => {
    const skin = mmdMaterialProfile('肌')
    expect(skin.roughness).toBeLessThan(mmdMaterialProfile('服').roughness)
    expect(skin.roughness).toBeGreaterThan(mmdMaterialProfile('髪').roughness)
  })

  it('金属优先级高于头发（「金」不会被当成发饰）', () => {
    expect(mmdMaterialProfile('金髪').metalness).toBeGreaterThan(0.5)
  })
})

describe('mmdMaterialProfile — 兜底', () => {
  it('认不出的名字走默认值，不抛异常', () => {
    const p = mmdMaterialProfile('新規')
    expect(p.metalness).toBe(0)
    expect(p.roughness).toBeGreaterThan(0.4)
    expect(p.roughness).toBeLessThan(0.9)
  })

  it('无名材质也能给出结果', () => {
    expect(() => mmdMaterialProfile('')).not.toThrow()
    expect(mmdMaterialProfile('').metalness).toBe(0)
  })

  it('返回新对象，调用方改动不污染规则表', () => {
    const a = mmdMaterialProfile('目')
    a.roughness = 0.99
    expect(mmdMaterialProfile('目').roughness).toBeLessThan(0.2)
  })
})

describe('roughnessFromShininess', () => {
  it('shininess 越大粗糙度越低', () => {
    expect(roughnessFromShininess(100)).toBeLessThan(roughnessFromShininess(5))
  })

  it('夹在合理区间内', () => {
    expect(roughnessFromShininess(0)).toBe(0.68) // 非法值走默认
    expect(roughnessFromShininess(100000)).toBeGreaterThanOrEqual(0.42)
    expect(roughnessFromShininess(0.0001)).toBeLessThanOrEqual(0.86)
  })

  it('非数值走默认值', () => {
    expect(roughnessFromShininess(null)).toBe(0.68)
    expect(roughnessFromShininess(Number.NaN)).toBe(0.68)
  })
})

describe('mmdMaterialProfile — 面部细节', () => {
  it('牙齿比皮肤亮（釉质光泽）', () => {
    const teeth = mmdMaterialProfile('齒')
    const skin = mmdMaterialProfile('肌')
    expect(teeth.roughness).toBeLessThan(skin.roughness)
    expect(teeth.clearcoat ?? 0).toBeGreaterThan(0.3)
  })

  it('睫毛/眉毛不被布料规则抢走（不是 0.84 的砂纸感）', () => {
    for (const name of ['睫', '二重', '眉', 'まつげ']) {
      const p = mmdMaterialProfile(name)
      expect(p.roughness).toBeLessThan(0.7)
    }
  })
})

describe('roughnessFromShininess — MMD 的 shininess 普遍很小', () => {
  it('shininess=5（这个模型的常见值）走默认粗糙度，不是砂纸', () => {
    expect(roughnessFromShininess(5)).toBe(0.68)
  })

  it('30 以下都是哑光默认值', () => {
    expect(roughnessFromShininess(1)).toBe(0.68)
    expect(roughnessFromShininess(30)).toBe(0.68)
  })

  it('明显更高的 shininess 才降低粗糙度', () => {
    expect(roughnessFromShininess(120)).toBeLessThan(0.68)
    expect(roughnessFromShininess(200)).toBeCloseTo(0.42, 5)
  })
})

describe('mmdMaterialProfile — 人像质感增强', () => {
  it('皮肤带暖色次表面散射 sheen，但幅度保守', () => {
    const skin = mmdMaterialProfile('肌')
    expect(skin.sssSheen).toBeGreaterThan(0)
    expect(skin.sssSheen).toBeLessThan(0.12)
    expect(skin.sssColor).toBeTruthy()
  })

  it('眼睛有更强的镜面高光（湿润感）', () => {
    const eye = mmdMaterialProfile('目')
    expect(eye.specularIntensity).toBeGreaterThan(1)
    expect(eye.clearcoat).toBe(1)
  })

  it('布料/头发不带 sssSheen（否则暖色会盖掉冷白绒光）', () => {
    expect(mmdMaterialProfile('服').sssSheen).toBeUndefined()
    expect(mmdMaterialProfile('髪').sssSheen).toBeUndefined()
  })
})
