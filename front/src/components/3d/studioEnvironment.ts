/**
 * 人像摄影棚环境贴图（程序化）。
 *
 * 为什么不用现成的 HDRI：
 * - 外链 polyhaven 在本机/内网经常 404，加载失败就只剩 `RoomEnvironment`；
 * - `RoomEnvironment` 是"室内白房间"，四面均匀白光，打在人物身上等于没有方向，
 *   衣服没有明暗交界、头发没有高光丝 —— 看起来就是纸片（2026-12-02 实测）。
 *
 * 摄影棚布光的核心是**方向性**：一盏强主光 + 一盏弱补光 + 一条轮廓光 + 一块地面
 * 吸收板。把这四块发光面塞进一个 Scene 交给 `PMREMGenerator.fromScene()`，
 * 就得到一张既有方向、又能给 PBR 材质提供柔和反射的环境贴图。
 *
 * 布局参数抽成 `STUDIO_PANELS`，调风格只改这一张表。
 */
import * as THREE from 'three'

export interface StudioPanel {
  /** 面板尺寸 [宽, 高] */
  size: [number, number]
  /** 位置 */
  position: [number, number, number]
  /** 朝向（欧拉角，弧度） */
  rotation: [number, number, number]
  /** 发光颜色 */
  color: number
  /** 亮度倍数（写进材质 color，PMREM 会烘进辐照度） */
  intensity: number
}

/**
 * 主光：右前上方的大柔光箱，暖白。
 * 它决定面部的明暗交界 —— 位置必须偏一侧，正上方会打出"顶光死黑眼窝"。
 */
const KEY: StudioPanel = {
  size: [5.5, 7],
  position: [4.2, 4.6, 3.4],
  rotation: [0, -Math.PI / 4, 0],
  color: 0xfff1e2,
  intensity: 7.5,
}

/** 补光：左前方，偏冷、弱很多。只负责把暗部拉起来，不能和主光抢方向。 */
const FILL: StudioPanel = {
  size: [4.5, 6],
  position: [-4.6, 2.2, 2.6],
  rotation: [0, Math.PI / 4, 0],
  color: 0xe4ecff,
  intensity: 3.4,
}

/** 轮廓光：后上方，给头发和肩线勾一圈亮边，人物才"立"得起来。 */
const RIM: StudioPanel = {
  size: [6, 3.2],
  position: [-1.4, 5.2, -4.4],
  rotation: [Math.PI / 5, 0, 0],
  color: 0xffe4cf,
  intensity: 3.6,
}

/** 顶部柔光：极弱，避免头顶死黑，同时给头发一点上方反射。 */
const TOP: StudioPanel = {
  size: [5, 5],
  position: [0, 7.2, 0.6],
  rotation: [Math.PI / 2, 0, 0],
  color: 0xffffff,
  intensity: 1.6,
}

/** 地面：深色吸收板，防止下方反射把角色"托"起来（脚底会发亮）。 */
const FLOOR: StudioPanel = {
  size: [16, 16],
  position: [0, -2.2, 0],
  rotation: [-Math.PI / 2, 0, 0],
  color: 0x2a2438,
  intensity: 0.5,
}

export const STUDIO_PANELS: readonly StudioPanel[] = [KEY, FILL, RIM, TOP, FLOOR]

/** 把一张面板表搭成可以喂给 PMREMGenerator 的 Scene。 */
export function buildStudioScene(panels: readonly StudioPanel[] = STUDIO_PANELS): THREE.Scene {
  const scene = new THREE.Scene()
  const geometry = new THREE.PlaneGeometry(1, 1)

  for (const panel of panels) {
    // 用 Basic 材质：它是"自发光的板子"，不参与光照计算，
    // PMREM 只关心它发出的颜色。
    const material = new THREE.MeshBasicMaterial({
      color: new THREE.Color(panel.color).multiplyScalar(panel.intensity),
      side: THREE.DoubleSide,
    })
    const mesh = new THREE.Mesh(geometry, material)
    mesh.scale.set(panel.size[0], panel.size[1], 1)
    mesh.position.set(...panel.position)
    mesh.rotation.set(...panel.rotation)
    scene.add(mesh)
  }

  return scene
}

/**
 * 生成摄影棚环境贴图。
 *
 * 调用方负责 dispose 返回值（PMREM 纹理吃显存）。
 * 拿不到 WebGL 上下文时返回 null，调用方退回 RoomEnvironment。
 */
export function createStudioEnvironment(
  renderer: THREE.WebGLRenderer,
): THREE.Texture | null {
  if (!renderer) return null

  const pmrem = new THREE.PMREMGenerator(renderer)
  pmrem.compileEquirectangularShader()

  const studio = buildStudioScene()
  let texture: THREE.Texture | null = null
  try {
    // 第二个参数是 blur：0.02 让面板边缘略微柔化，接近真实柔光箱；
    // 给太大会把方向性抹平，又回到"均匀白光"的老问题。
    texture = pmrem.fromScene(studio, 0.02).texture
  } catch (err) {
    console.warn('[studioEnvironment] 环境贴图生成失败，退回 RoomEnvironment:', err)
    texture = null
  } finally {
    // 面板几何/材质必须显式释放，否则每次重建场景都漏一份
    studio.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose()
        const mat = obj.material
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose())
        else mat.dispose()
      }
    })
    pmrem.dispose()
  }

  return texture
}
