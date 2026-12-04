import { describe, expect, it } from 'vitest'
import { selectVisualQuality } from '../mmdVisualQuality'

describe('selectVisualQuality — 人像画质档位', () => {
  it('桌面 WebGL2 大画布走高档：MSAA + SSAO + 锐化', () => {
    const q = selectVisualQuality({
      cores: 8,
      memoryGb: 16,
      webgl2: true,
      largeCanvas: true,
    })
    expect(q.tier).toBe('high')
    expect(q.multisampling).toBeGreaterThan(0)
    expect(q.ssao).toBe(true)
    expect(q.sharpen).toBeGreaterThan(0)
  })

  it('透明浮出模式一律 minimal：后处理会出方形暗影', () => {
    const q = selectVisualQuality({
      cores: 16,
      memoryGb: 32,
      webgl2: true,
      transparent: true,
    })
    expect(q.tier).toBe('minimal')
    expect(q.multisampling).toBe(0)
    expect(q.ssao).toBe(false)
    expect(q.brightness).toBe(0)
    expect(q.contrast).toBe(0)
  })

  it('WebGL1 没有 MSAA 和 SSAO，但仍保留亮度对比', () => {
    const q = selectVisualQuality({ cores: 8, webgl2: false })
    expect(q.multisampling).toBe(0)
    expect(q.ssao).toBe(false)
    expect(q.contrast).toBeGreaterThan(0)
  })

  it('弱设备（移动端 / 少核 / 小内存）降档', () => {
    expect(selectVisualQuality({ isMobile: true, webgl2: true }).tier).toBe('low')
    expect(selectVisualQuality({ cores: 2, webgl2: true }).tier).toBe('low')
    expect(selectVisualQuality({ memoryGb: 4, webgl2: true }).tier).toBe('low')
  })

  it('小卡片有 MSAA 但不上 SSAO（采样半径会糊掉细节）', () => {
    const q = selectVisualQuality({ cores: 8, webgl2: true, largeCanvas: false })
    expect(q.tier).toBe('medium')
    expect(q.multisampling).toBeGreaterThan(0)
    expect(q.ssao).toBe(false)
  })

  it('默认参数走高档（桌面浏览器常见配置）', () => {
    expect(selectVisualQuality().tier).toBe('high')
  })

  it('SSAO 强度和半径在保守区间，二次元脸不会糊出脏斑', () => {
    const q = selectVisualQuality()
    expect(q.ssaoIntensity).toBeGreaterThan(0)
    expect(q.ssaoIntensity).toBeLessThanOrEqual(0.6)
    expect(q.ssaoRadius).toBeLessThanOrEqual(0.06)
  })
})
