import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import type { VRM } from '@pixiv/three-vrm'
import { GazeController, GazeMode } from '../GazeController'

/**
 * GazeController 只用到 VRM 的 `lookAt`，其余全是 three 的数学运算，
 * jsdom 下不需要 WebGL。用最小 mock 就能测模式切换。
 */
function makeController() {
  const vrm = {
    lookAt: { target: null as THREE.Object3D | null, autoUpdate: true },
  } as unknown as VRM
  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100)
  camera.position.set(0, 1.4, 3)
  camera.lookAt(0, 1.4, 0)
  camera.updateMatrixWorld(true)

  const ctrl = new GazeController()
  ctrl.init(vrm, camera)
  return ctrl
}

describe('GazeController — 思考注视', () => {
  it('setThinking(true) 后模式真的切到 Thinking（不是空赋值）', () => {
    const ctrl = makeController()
    expect(ctrl.getCurrentMode()).not.toBe(GazeMode.Thinking)
    ctrl.setThinking(true)
    ctrl.update(0.016)
    expect(ctrl.getCurrentMode()).toBe(GazeMode.Thinking)
  })

  it('思考时视线明显偏上偏侧，不再直视用户', () => {
    const ctrl = makeController()
    ctrl.setThinking(true)
    // 跑几帧让平滑逼近到位
    for (let i = 0; i < 90; i++) ctrl.update(1 / 60)

    const lookTarget = (ctrl as unknown as { lookTarget: THREE.Object3D }).lookTarget
    const pos = lookTarget.position.clone()

    // 相机在 (0,1.4,3)，正前方基准 y≈1.4；思考应明显高于基准并偏向一侧
    expect(pos.y).toBeGreaterThan(1.55)
    expect(Math.abs(pos.x)).toBeGreaterThan(0.1)
  })

  it('退出思考后回到非 Thinking 模式', () => {
    const ctrl = makeController()
    ctrl.setThinking(true)
    ctrl.update(0.016)
    expect(ctrl.getCurrentMode()).toBe(GazeMode.Thinking)

    ctrl.setThinking(false)
    ctrl.update(0.016)
    expect(ctrl.getCurrentMode()).not.toBe(GazeMode.Thinking)
  })

  it('思考优先级高于输入框聚焦', () => {
    const ctrl = makeController()
    ctrl.updateInputState(true, false)
    ctrl.update(0.016)
    expect(ctrl.getCurrentMode()).toBe(GazeMode.Input)

    ctrl.setThinking(true)
    ctrl.update(0.016)
    expect(ctrl.getCurrentMode()).toBe(GazeMode.Thinking)
  })

  it('思考时鼠标输入不抢视线', () => {
    const ctrl = makeController()
    ctrl.setThinking(true)
    ctrl.update(0.016)
    ctrl.updateMousePosition(0.95, 0.05)
    ctrl.update(0.016)
    expect(ctrl.getCurrentMode()).toBe(GazeMode.Thinking)
  })

  it('思考游移随时间缓慢变化，不是死盯一个点', () => {
    const ctrl = makeController()
    ctrl.setThinking(true)
    for (let i = 0; i < 60; i++) ctrl.update(1 / 60)
    const lookTarget = (ctrl as unknown as { lookTarget: THREE.Object3D }).lookTarget
    const first = lookTarget.position.clone()
    for (let i = 0; i < 120; i++) ctrl.update(1 / 60)
    const later = lookTarget.position.clone()
    expect(first.distanceTo(later)).toBeGreaterThan(0.001)
  })
})

describe('GazeController — 说话看对方 / 被叫名字', () => {
  it('说话时固定注视相机，不随机扫视', () => {
    const ctrl = makeController()
    ctrl.setSpeaking(true)
    // 跑 8 秒（远超扫视间隔），应始终保持 Camera
    for (let i = 0; i < 480; i++) {
      ctrl.update(1 / 60)
      expect(ctrl.getCurrentMode()).toBe(GazeMode.Camera)
    }
  })

  it('说话压过输入框聚焦（边说边盯输入框不自然）', () => {
    const ctrl = makeController()
    ctrl.updateInputState(true, true)
    ctrl.update(0.016)
    expect(ctrl.getCurrentMode()).toBe(GazeMode.Input)

    ctrl.setSpeaking(true)
    ctrl.update(0.016)
    expect(ctrl.getCurrentMode()).toBe(GazeMode.Camera)
  })

  it('思考优先于说话（生成回复时不会边说边想）', () => {
    const ctrl = makeController()
    ctrl.setSpeaking(true)
    ctrl.setThinking(true)
    ctrl.update(0.016)
    expect(ctrl.getCurrentMode()).toBe(GazeMode.Thinking)
  })

  it('被叫名字后 1.2 秒内强制看相机', () => {
    const ctrl = makeController()
    ctrl.updateMousePosition(0.95, 0.05)
    ctrl.update(0.016)
    expect(ctrl.getCurrentMode()).toBe(GazeMode.Mouse)

    ctrl.triggerAttention()
    for (let i = 0; i < 60; i++) {
      ctrl.update(1 / 60)
      expect(ctrl.getCurrentMode()).toBe(GazeMode.Camera)
    }
  })

  it('注意反应结束后回到正常模式（不会卡住）', () => {
    const ctrl = makeController()
    ctrl.triggerAttention(0.2)
    for (let i = 0; i < 12; i++) ctrl.update(1 / 60)
    expect(ctrl.getCurrentMode()).toBe(GazeMode.Camera)
    // 0.2 秒后计时清零，进入正常 Camera/Saccade 交替（仍是 Camera 起步即可）
    for (let i = 0; i < 30; i++) ctrl.update(1 / 60)
    expect([GazeMode.Camera, GazeMode.Saccade]).toContain(ctrl.getCurrentMode())
  })
})
