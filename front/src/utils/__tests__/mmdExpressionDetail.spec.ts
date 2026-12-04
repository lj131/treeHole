import { describe, expect, it } from 'vitest'
import { expressionDetailMorphs, ALL_DETAIL_MORPH_NAMES } from '../mmdExpressionDetail'
import { zeroExpressionWeights } from '../mmdAvatarAnimation'

const weights = (name: string, value = 1) => ({ ...zeroExpressionWeights(), [name]: value })

const realMorphs = [
  '上', '上左', '上右', '下', '下左', '下右', '前', '前左', '前右',
  '眼角上', '眼角下', '下眼上', '瞳小', 'ハイライト消', '星目',
]

describe('expressionDetailMorphs — 表情微细节', () => {
  it('中性表情不补任何细节', () => {
    expect(expressionDetailMorphs(zeroExpressionWeights())).toEqual([])
    expect(expressionDetailMorphs(weights('neutral', 1))).toEqual([])
  })

  it('开心补笑眼 + 星星眼，眉毛用左右变体', () => {
    const out = expressionDetailMorphs(weights('happy'), undefined, realMorphs)
    const names = out.map((m) => m.name)
    expect(names).toContain('眼角上')
    expect(names).toContain('星目')
    expect(names).toContain('上左')
    expect(names).toContain('上右')
  })

  it('生气压眉 + 皱眉 + 眼角下垂', () => {
    const out = expressionDetailMorphs(weights('angry'), undefined, realMorphs)
    const names = out.map((m) => m.name)
    expect(names).toContain('下左')
    expect(names).toContain('前右')
    expect(names).toContain('眼角下')
  })

  it('惊讶扬眉 + 瞳孔收缩', () => {
    const out = expressionDetailMorphs(weights('surprised'), undefined, realMorphs)
    const names = out.map((m) => m.name)
    expect(names).toContain('上左')
    expect(names).toContain('瞳小')
  })

  it('难过是眼角下垂 + 眉内侧上扬', () => {
    const out = expressionDetailMorphs(weights('sad'), undefined, realMorphs)
    const names = out.map((m) => m.name)
    expect(names).toContain('眼角下')
    expect(names).toContain('上右')
  })

  it('权重随表情强度线性缩放，细节永远压过主 morph', () => {
    const full = expressionDetailMorphs(weights('angry', 1), undefined, realMorphs)
    const half = expressionDetailMorphs(weights('angry', 0.5), undefined, realMorphs)
    expect(half.find((m) => m.name === '下左')!.weight).toBeCloseTo(
      full.find((m) => m.name === '下左')!.weight / 2,
      5,
    )
    for (const m of full) expect(m.weight).toBeLessThan(0.5)
  })

  it('不存在的 morph 自动跳过（兼容别的模型）', () => {
    // 这个模型只有「下」没有左右变体 → 退回共用基础 morph
    const out = expressionDetailMorphs(weights('angry'), undefined, ['下', '前', '眼角下'])
    const names = out.map((m) => m.name)
    expect(names).toContain('下')
    expect(names).not.toContain('下左')
  })

  it('完全没有对应 morph 时返回空（不硬写不存在的 morph）', () => {
    expect(expressionDetailMorphs(weights('happy'), undefined, ['あ', 'い'])).toEqual([])
  })

  it('不对称相位让左右眉毛有微小差异，但都不超范围', () => {
    const out = expressionDetailMorphs(
      weights('angry'),
      { phase: Math.PI / 2, amount: 0.15 },
      realMorphs,
    )
    const left = out.find((m) => m.name === '下左')!.weight
    const right = out.find((m) => m.name === '下右')!.weight
    expect(left).not.toBeCloseTo(right, 3)
    for (const m of out) expect(m.weight).toBeGreaterThanOrEqual(0)
    for (const m of out) expect(m.weight).toBeLessThanOrEqual(1)
  })

  it('同层只取最强的表情，不叠加两张脸的细节', () => {
    const mixed = { ...zeroExpressionWeights(), angry: 0.8, happy: 0.5 }
    const out = expressionDetailMorphs(mixed, undefined, realMorphs)
    const names = out.map((m) => m.name)
    expect(names).toContain('下左')   // angry
    expect(names).not.toContain('星目') // happy 被抑制
  })
})

describe('ALL_DETAIL_MORPH_NAMES', () => {
  it('包含所有可能被写入的 morph，供 clearManagedMorphs 统一清理', () => {
    const names = new Set(ALL_DETAIL_MORPH_NAMES)
    expect(names.has('上左')).toBe(true)
    expect(names.has('下右')).toBe(true)
    expect(names.has('眼角上')).toBe(true)
    expect(names.has('瞳小')).toBe(true)
    expect(ALL_DETAIL_MORPH_NAMES.length).toBe(names.size)
  })
})
