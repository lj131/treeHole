<template>
  <div
    class="vrm-avatar-container mmd-avatar-container"
    :class="{ 'is-clickable': enableClickReaction }"
    @pointerdown="onPointerDown"
  >
    <ThreeScene
      ref="sceneRef"
      :width="width"
      :height="height"
      :transparent="transparent"
      :background="background"
      :enable-controls="enableControls"
      :framing="framing"
      :light-scale="MMD_LIGHT_SCALE"
      :enable-shadow-map="false"
      :portrait-quality="true"
      :camera-fov="cameraFov"
      @scene-ready="onSceneReady"
      @frame="onFrame"
    />

    <div v-if="loading" class="loading-overlay">
      <div class="loading-spinner" />
      <span class="loading-text">{{ loadingText }}</span>
      <div class="loading-track">
        <div class="loading-fill" :style="{ width: `${loadProgress}%` }" />
      </div>
    </div>

    <div v-if="error" class="error-overlay">
      <span class="error-text">{{ error }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * MMD（PMX / PMD）角色渲染。
 *
 * three 0.185 已移除内置 MMDLoader，这里使用 src/vendor/mmd 下保留的原版实现。
 * 设计目标：对外暴露与 VRMAvatar 相同的一组方法，让 CharacterPortrait3D
 * 只按 format 切换组件，上层 Chat / VoiceCallModal 的 cue 与朗读链路不用改。
 *
 * MMD 没有 VRM 的 expressionManager / humanoid：
 * - 表情、眨眼、嘴型走 morph target（日文名优先，英文别名兜底）；
 * - 头/颈/上半身/眼睛走骨骼名匹配（MMD 标准骨骼名是日文）；
 * - VMD 用 AnimationMixer 播放，且每帧在我们的 morph 之前更新，表情不会被动画吞掉。
 */
import { ref, computed, onBeforeUnmount, watch } from 'vue'
import * as THREE from 'three'
import ThreeScene from './ThreeScene.vue'
import { MMDLoader } from '@/vendor/mmd/MMDLoader.js'
import { toModelUrl, type Framing } from '@/utils/avatar3d'
import { mmdMaterialProfile } from '@/utils/mmdMaterial'
import type { AvatarCueKind } from '@/utils/avatarCue'
import type { MmdAssets } from '@/types/api'
import {
  advanceMmdIdlePose,
  advanceMotionTransition,
  ACCENT_MORPH_NAMES,
  blendMmdExpressions,
  blinkEnvelope,
  clamp01,
  createMotionTransition,
  measureLoopSeam,
  motionTransitionWeights,
  EXPRESSION_MORPHS,
  expressionAccents,
  IDLE_WEIGHT_WITH_MOTION,
  NEUTRAL_MMD_POSE,
  nextBlinkDelay,
  normalizeMorphName,
  pickMmdIdlePose,
  smoothTowards,
  BLINK_LEFT_MORPHS,
  BLINK_MORPHS,
  BLINK_RIGHT_MORPHS,
  zeroExpressionWeights,
  type ExpressionWeights,
  type LoopSeamReport,
  type MmdExpression,
  type MmdIdlePose,
  type MotionTransition,
} from '@/utils/mmdAvatarAnimation'
import {
  ALL_MOUTH_MORPH_NAMES,
  advanceLipVisemeWeights,
  frameVisemeWeights,
  LIP_VISEME_KEYS,
  lipWidthAccents,
  resolveMouthAliases,
  visemeFromFrame,
  zeroLipVisemeWeights,
  type LipSyncFrame,
  type LipVisemeKey,
  type LipVisemeWeights,
  type MmdLipViseme,
} from '@/utils/mmdLipSync'
import {
  blinkEyePitchOffset,
  createGazeState,
  createHeadFollowState,
  nextBlinkDelayWithGaze,
  setGazeTarget,
  stepGaze,
  stepHeadFollow,
  type GazeState,
  type HeadFollowState,
} from '@/utils/mmdGaze'
import {
  breathMouthWeight,
  breathOptions,
  createBreathState,
  stepBreath,
  triggerDeepBreath,
  type BreathState,
} from '@/utils/mmdBreath'
import {
  calibrateSwayChains,
  createSwayInertiaState,
  DEFAULT_CLEARANCE,
  isSwayChain,
  parseMmdBoneChainFull,
  shortestAngleDelta,
  stepSwayInertia,
  swayClearanceScale,
  swayInertiaAxes,
  swayInertiaOffset,
  swayRotation,
  type MmdChainSample,
  type MmdSwayCalibration,
  type SwayInertiaState,
  type SwayObstacle,
} from '@/utils/mmdSway'
import {
  ALL_DETAIL_MORPH_NAMES,
  expressionDetailMorphs,
  type DetailAsymmetry,
} from '@/utils/mmdExpressionDetail'
import { lipSyncEngine } from './LipSyncEngine'

type AvatarExpression = MmdExpression

/**
 * MMD 的光照倍率。
 *
 * MMD 材质是 `MeshStandardMaterial`（物理光照，BRDF 里除以 π），
 * 同样的 intensity 比 VRM 的 MToon 暗一档多。实测要让脸/衣服亮度
 * 追平原来 Lambert 的水平，需要约 2.7–3 倍（2026-12-02）。
 * VRM 那边保持默认 1，千万别共用这个值 —— 会直接过曝成一片白。
 */
const MMD_LIGHT_SCALE = 2.7

interface Props {
  modelUrl: string
  /** MMD 附属资源：资源目录 + VMD 动作 */
  mmd?: MmdAssets | null
  width?: number
  height?: number
  transparent?: boolean
  background?: string
  enableControls?: boolean
  expression?: AvatarExpression
  expressionWeight?: number
  enableGazeControl?: boolean
  modelScale?: number
  rotationY?: number
  cameraPadding?: number
  /** 相机垂直 FOV（度），来自角色 model3d.camera_fov */
  cameraFov?: number
  autoRotate?: boolean
  framing?: Framing
  enableBodyFollow?: boolean
  enableClickReaction?: boolean
  lipSyncAudio?: HTMLAudioElement | null
}

const props = withDefaults(defineProps<Props>(), {
  mmd: null,
  width: 400,
  height: 560,
  transparent: false,
  background: '#1a1a2e',
  enableControls: true,
  expression: 'neutral',
  expressionWeight: 0.7,
  enableGazeControl: false,
  modelScale: 1,
  rotationY: 0,
  cameraPadding: 1.35,
  cameraFov: 35,
  autoRotate: false,
  framing: 'full',
  enableBodyFollow: true,
  enableClickReaction: true,
  lipSyncAudio: null,
})

const emit = defineEmits<{
  modelLoaded: [root: THREE.Object3D | null]
  loadError: [error: string]
  avatarClick: []
}>()

const sceneRef = ref<InstanceType<typeof ThreeScene>>()
const loading = ref(false)
const error = ref<string | null>(null)
/**
 * 加载进度 0–100。
 *
 * 只反映**主模型文件**的下载（MMDLoader 的 onProgress 只覆盖它）；
 * 贴图是 MMDLoader 内部用 TextureLoader 异步加载的，不上报进度。
 * 所以主文件到 100% 后，进度条停在 92% 左右等贴图解码完，再跳到 100% ——
 * 比一直转圈、然后"啪"一下出模型要好。
 */
const loadProgress = ref(0)
const loadingText = computed(() => {
  const p = loadProgress.value
  if (p < 30) return '加载模型中…'
  if (p < 92) return '读取贴图…'
  return '准备渲染…'
})
/** 主文件下载完后，把进度从 92 缓慢爬到 98 的定时器（贴图阶段没有真实进度） */
let progressTrickle: number | null = null

let scene: THREE.Scene | null = null
let currentRoot: THREE.Group | null = null
let currentModelUrl = ''
let mixer: THREE.AnimationMixer | null = null
/** 当前实际在淡入/播放的动作；和 activeMotionUrl 一起构成完整的动作状态。 */
let activeAction: THREE.AnimationAction | null = null
/** 正在淡出的上一个动作；过渡结束后 stop 并置空（帧驱动，不用定时器）。 */
let previousAction: THREE.AnimationAction | null = null
let activeMotionUrl = ''
/** 帧驱动的过渡进度；progress=1 表示没有过渡在进行。 */
let motionTransition: MotionTransition = createMotionTransition()
/** 同一个 clip / action 按 URL 缓存，切动作时不用重新下载 VMD。 */
const motionClips = new Map<string, THREE.AnimationClip>()
const motionActions = new Map<string, THREE.AnimationAction>()
/** 每个 VMD 的循环接缝报告（加载时算一次，供验收/排查）。 */
const motionSeams = new Map<string, LoopSeamReport>()
/** 每个 VMD 实际动画到的骨骼名（归一化），用于"没动的骨骼保留 A-pose"。 */
const motionBones = new Map<string, Set<string>>()
/** 淡出中的上一个动作 URL；过渡期判断骨骼是否被动画时要一起看。 */
let previousMotionUrl = ''
/** 切模型 / 卸载期间回来的旧 VMD 直接丢弃，避免往新模型上套旧骨骼动画。 */
let motionLoadToken = 0
let clockElapsed = 0
let spinAngle = 0
/** 呼吸节律：吸快呼慢 + 偶发深呼吸；与 clockElapsed 解耦，掉帧也不会跳相位。 */
let breathState: BreathState = createBreathState()

interface MorphRef {
  mesh: THREE.Mesh
  index: number
}
const morphs = new Map<string, MorphRef[]>()
const bones = new Map<string, THREE.Bone>()
/** 上一帧叠加到骨骼上的旋转；下一帧 mixer 更新前必须撤销，否则不参与动画的骨骼会一直漂移。 */
const lastBoneOffset = new Map<THREE.Bone, { x: number; y: number; z: number }>()

/** 当前音频帧；brightness=null 表示旧链路只给了响度（语音通话兼容）。 */
let lipFrame: LipSyncFrame = { intensity: 0, brightness: null }
let viseme: MmdLipViseme = 'neutral'
let visemeWeightState: LipVisemeWeights = zeroLipVisemeWeights()
/** 按当前模型真实 morph 列表解析的别名，加载模型时重建。 */
let mouthAliases: Record<LipVisemeKey, readonly string[]> = resolveMouthAliases([])
let blinkProgress = -1
let nextBlinkAt = 2.5

let activeExpression: AvatarExpression = 'neutral'
let activeExpressionWeight = 0.7
/** 三层表情：基础（mood/好感度）→ cue → 点击；各自平滑后再混合。 */
const baseExpressionWeights: ExpressionWeights = zeroExpressionWeights()
const cueExpressionWeights: ExpressionWeights = zeroExpressionWeights()
const reactionExpressionWeights: ExpressionWeights = zeroExpressionWeights()
let cueTargetName: AvatarExpression | null = null
let cueTargetWeight = 0
let reactionTargetName: AvatarExpression | null = null
let reactionTargetWeight = 0
let reactionTimer = 0

let activeCue: { kind: AvatarCueKind; startedAt: number } | null = null
/** 鼠标只写目标；实际视线是限速平滑后的 gazeState（眼先到、头后到）。 */
let gazeState: GazeState = createGazeState()
let headFollow: HeadFollowState = createHeadFollowState()
let inputFocused = false
let inputHasContent = false
/**
 * 是否在"思考"（AI 正在生成回复）。
 * 思考时视线看向斜上方并压过鼠标输入 —— 真人想事情时不会直勾勾盯着对方。
 * 位置和 VRM 的 GazeController.calcThinkingTarget 保持一致（右上）。
 */
let thinking = false
const THINKING_GAZE_X = 0.55
const THINKING_GAZE_Y = 0.32
/** 是否正在说话（TTS 播放）。说话时视线回到对方身上，不飘走。 */
let speaking = false

/** MMD 专用 idle：姿势池 + 缓动；有 VMD 时降权叠加，没 VMD 时接管全身。 */
const idlePoseTarget: MmdIdlePose = { ...NEUTRAL_MMD_POSE }
const idlePoseCurrent: MmdIdlePose = { ...NEUTRAL_MMD_POSE }
let idleTimer = 2.5 + Math.random() * 3

/**
 * MMD 模型多以前 Tiara / T-pose 导入，不压手臂会一直平举。
 * 这几组是「无 VMD 时的基准姿态」；有 VMD 时完全不叠，避免和动作打架。
 * 轴向按 MMD 标准骨骼实测：左腕 -Z / 右腕 +Z 下沉，左右手肘对称内收。
 */
const MMD_ARM_REST_Z = { left: -1.15, right: 1.15 }
const MMD_ELBOW_REST_Z = { left: -0.16, right: 0.16 }

const CUE_DURATION_MS = 1100
const CUE_SPECS: Record<AvatarCueKind, {
  expression?: AvatarExpression
  weight?: number
  yaw: number
  pitch: number
  gazeX: number
  gazeY: number
}> = {
  'gaze-up': { yaw: 0, pitch: -0.08, gazeX: 0, gazeY: 0.16 },
  'gaze-away': { yaw: 0.22, pitch: 0, gazeX: 0.32, gazeY: 0 },
  'gaze-down': { yaw: 0, pitch: 0.11, gazeX: 0, gazeY: -0.18 },
  smile: { expression: 'happy', weight: 0.8, yaw: 0, pitch: 0, gazeX: 0, gazeY: 0 },
  sigh: { expression: 'relaxed', weight: 0.45, yaw: -0.06, pitch: 0.04, gazeX: -0.08, gazeY: -0.05 },
  nod: { yaw: 0, pitch: 0.13, gazeX: 0, gazeY: 0 },
  // 被叫名字：头颈回正、视线锁定对方、轻点头 —— 是"听见了"的即时反馈。
  attend: { yaw: 0, pitch: 0.06, gazeX: 0, gazeY: 0 },
}

/**
 * 头发 / 裙摆 / 丝带的骨骼链，按链名分组、按深度排序。
 *
 * MMDLoader 不解析物理，这些骨骼默认完全静止 —— 头发像块板子。
 * 这里把 `xxx_N_M` 形式的链收集起来，每帧做程序化摆动（见 applySecondaryMotion）。
 */
interface SwayChainEntry {
  bones: THREE.Bone[]
  /** 骨骼名里的真实节号，波的位置用它，不用数组下标 */
  depths: number[]
  calibration: MmdSwayCalibration
}
const swayChains = new Map<string, SwayChainEntry>()

/**
 * 头部转动 → 头发/裙摆滞后。头部世界朝向每帧算一次横摆角速度，
 * 弹簧-阻尼积分成滞后角，沿链向末梢放大。
 */
let swayInertia: SwayInertiaState = createSwayInertiaState()
let headYawPrev: number | null = null
/** 每帧复用，避免在渲染循环里分配对象。 */
const _headQuat = new THREE.Quaternion()
const _headForward = new THREE.Vector3()
/** 防穿模取世界坐标用的复用向量 */
const _swayVec = new THREE.Vector3()
/** 本帧头发链的最小净空缩放（1 = 没被压制），供 headless 验收 */
let minSwayClearance = 1
/**
 * 模型尺度：相对"1.7 身高"的倍数。MMD 模型常见 20 单位高，
 * 碰撞半径/安全距离都乘这个系数，否则在 20 单位模型上永远触发不了。
 */
let modelUnit = 1
/** 防穿模诊断快照（headless 验收用）：头发链数 / 障碍数 / 链根到最近障碍距离 */
let swayDebug: {
  /** 参与防穿模检测的头发链数 */
  hairChains: number
  /** 本帧有效障碍数（只有抬起来的手臂才算） */
  obstacleCount: number
  /** 头发末梢到最近障碍的距离，-1 = 没有障碍 */
  minTipDistance: number
  arms: Array<{ upperY: number; elbowY: number; raised: boolean }>
} = { hairChains: 0, obstacleCount: 0, minTipDistance: -1, arms: [] }

/** 这条链是不是头发（防穿模只对头发生效，裙摆自然贴身不检测） */
function isHairFamily(family: string): boolean {
  return /髮|髪|发|hair/i.test(family)
}

/**
 * 摆动碰撞体：手臂/前臂。头发、裙摆最容易穿的就是抬起来的手臂。
 * 半径按 MMD 常见手臂粗细估（模型单位约 1.7 身高）。
 */
/**
 * 手臂：上臂根（MMD 的 `左腕` 是**上臂**，不是手腕）→ 肘（`左ひじ`）。
 * 用两点连线的方向判断"抬没抬"，不能用高度 —— A-pose 下 `左腕` 就在肩部，
 * 手腕高度永远约等于肩高（实测踩过）。
 */
const SWAY_ARM_PAIRS: ReadonlyArray<
  readonly [readonly string[], readonly string[], number]
> = [
  [['左腕', 'leftarm'], ['左ひじ', 'leftelbow'], 0.07],
  [['右腕', 'rightarm'], ['右ひじ', 'rightelbow'], 0.07],
]

function indexBones(root: THREE.Object3D): void {
  bones.clear()
  lastBoneOffset.clear()
  swayChains.clear()

  // 同一链名的不同变体是**不同的物理链**（神里绫华裙摆有 12 条 `裙_N_0..11`）。
  // 旧代码只按链名分组，把 108 根骨骼当 1 条链，taper/相位全错。
  const byKey = new Map<string, { bones: THREE.Bone[]; sample: MmdChainSample }>()
  const world = new THREE.Vector3()
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Bone)) return
    const key = normalizeMorphName(obj.name)
    if (key) bones.set(key, obj)

    const ref = parseMmdBoneChainFull(obj.name)
    if (!ref || !isSwayChain(ref.chain)) return
    const chainKey = `${ref.chain}|${ref.variant}`
    let entry = byKey.get(chainKey)
    if (!entry) {
      entry = {
        bones: [],
        sample: { family: ref.chain, variant: ref.variant, bones: [] },
      }
      byKey.set(chainKey, entry)
    }
    obj.getWorldPosition(world)
    entry.bones.push(obj)
    entry.sample.bones.push({
      name: obj.name,
      depth: ref.depth,
      position: { x: world.x, y: world.y, z: world.z },
    })
  })

  const calibrations = calibrateSwayChains([...byKey.values()].map((e) => e.sample))
  for (const [key, entry] of byKey) {
    const calibration = calibrations.get(key)
    if (!calibration) continue
    // 骨骼与采样必须按同一个节号排序，否则校准的波会套到错的骨骼上。
    const order = entry.sample.bones
      .map((b, i) => ({ depth: b.depth, index: i }))
      .sort((a, b) => a.depth - b.depth)
    swayChains.set(key, {
      bones: order.map((o) => entry.bones[o.index]!).filter((b): b is THREE.Bone => !!b),
      depths: order.map((o) => o.depth),
      calibration,
    })
  }
}

function revertBoneOffsets(): void {
  for (const [bone, offset] of lastBoneOffset) {
    bone.rotation.x -= offset.x
    bone.rotation.y -= offset.y
    bone.rotation.z -= offset.z
  }
  lastBoneOffset.clear()
}

function indexMorphs(root: THREE.Object3D): void {
  morphs.clear()
  root.traverse((obj) => {
    if (
      !(obj instanceof THREE.Mesh)
      || !obj.morphTargetDictionary
      || !obj.morphTargetInfluences
    ) return
    for (const [name, index] of Object.entries(obj.morphTargetDictionary)) {
      const key = normalizeMorphName(name)
      if (!key || typeof index !== 'number') continue
      const list = morphs.get(key) ?? []
      list.push({ mesh: obj, index })
      morphs.set(key, list)
    }
  })
}

/** 我们每帧亲自管理的 morph 通道；mixer 更新后先清零，避免 VMD 脸部动画残留半张脸。 */
const MANAGED_MORPH_KEYS = new Set<string>(
  [
    ...Object.values(EXPRESSION_MORPHS).flat(),
    ...ACCENT_MORPH_NAMES,
    ...BLINK_MORPHS,
    ...BLINK_LEFT_MORPHS,
    ...BLINK_RIGHT_MORPHS,
    ...ALL_MOUTH_MORPH_NAMES,
    ...ALL_DETAIL_MORPH_NAMES,
  ].map(normalizeMorphName),
)

function clearManagedMorphs(): void {
  for (const key of MANAGED_MORPH_KEYS) {
    const refs = morphs.get(key)
    if (!refs) continue
    for (const ref of refs) {
      const influences = ref.mesh.morphTargetInfluences
      if (!influences || ref.index < 0 || ref.index >= influences.length) continue
      influences[ref.index] = 0
    }
  }
}

/**
 * 叠加 morph 权重。别名可能同时命中同一个通道（例如模型同时有 `あ` 和 `a`），
 * 同一次调用内按 mesh+index 去重，避免张嘴幅度翻倍。
 */
function addMorph(names: readonly string[], value: number): void {
  if (!Number.isFinite(value) || value <= 0) return
  const seen = new Set<string>()
  for (const name of names) {
    const refs = morphs.get(normalizeMorphName(name))
    if (!refs) continue
    for (const ref of refs) {
      const influences = ref.mesh.morphTargetInfluences
      if (!influences || ref.index < 0 || ref.index >= influences.length) continue
      const id = `${ref.mesh.uuid}:${ref.index}`
      if (seen.has(id)) continue
      seen.add(id)
      influences[ref.index] = clamp01((influences[ref.index] ?? 0) + value)
    }
  }
}

function hasMorph(names: readonly string[]): boolean {
  return names.some((name) => morphs.has(normalizeMorphName(name)))
}

function getBone(names: readonly string[]): THREE.Bone | null {
  for (const name of names) {
    const bone = bones.get(normalizeMorphName(name))
    if (bone) return bone
  }
  return null
}

function effectivePadding(): number {
  const scale = Number.isFinite(props.modelScale) && props.modelScale > 0 ? props.modelScale : 1
  return props.cameraPadding / scale
}

function applySceneRotation(): void {
  if (!currentRoot) return
  const deg = Number.isFinite(props.rotationY) ? props.rotationY : 0
  // MMD 模型正面朝 +Z，与 ThreeScene 的相机同侧，基准朝向为 0（VRM 需要额外转 180°）。
  currentRoot.rotation.y = (deg * Math.PI) / 180 + spinAngle
}

function reframe(): void {
  if (!currentRoot) return
  sceneRef.value?.frameObject?.(currentRoot, effectivePadding(), props.framing)
}

function disposeModel(): void {
  mixer?.stopAllAction()
  mixer = null
  activeAction = null
  previousAction = null
  motionTransition = createMotionTransition()
  activeMotionUrl = ''
  motionClips.clear()
  motionActions.clear()
  motionSeams.clear()
  motionBones.clear()
  previousMotionUrl = ''
  motionLoadToken += 1
  modelUnit = 1
  minSwayClearance = 1
  if (!currentRoot || !scene) return
  scene.remove(currentRoot)
  currentRoot.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return
    obj.geometry?.dispose()
    const material = obj.material as THREE.Material | THREE.Material[] | undefined
    if (Array.isArray(material)) material.forEach((m) => m.dispose())
    else material?.dispose()
  })
  currentRoot = null
  morphs.clear()
  bones.clear()
  lastBoneOffset.clear()
}

/**
 * 把 vendor 的 MMDToonMaterial 换成新版 three 能渲染的 PBR 材质。
 *
 * 为什么不是 MeshLambertMaterial：
 * Lambert 只有纯漫反射 —— 没有高光、没有粗糙度、不吃 IBL，光从哪来都一个亮度。
 * 实测效果就是"整件衣服像贴了张纸"，头发一坨死黑，脸惨白（2026-12-02）。
 *
 * 材质按需二选一（`mmdMaterialProfile` 决定）：
 * - 用得到 sheen / clearcoat / anisotropy 的（头发、布料、皮肤、眼睛）
 *   → `MeshPhysicalMaterial`，这些物理层正是"布料 vs 塑料"的分水岭；
 * - 其余 → `MeshStandardMaterial`，shader 轻一截，没必要为用不到的层付费。
 *
 * 两者都吃 `scene.environment`（摄影棚 IBL）：
 * 布料有体积、金属饰件有反射，这是纯 Lambert 给不了的。
 */
function upgradeMmdMaterials(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return
    const source = Array.isArray(obj.material) ? obj.material : [obj.material]
    const upgraded = source.map((material) => {
      if (material.type !== 'MMDToonMaterial') return material
      const src = material as THREE.MeshToonMaterial
      const profile = mmdMaterialProfile(src.name, (src as unknown as { shininess?: number }).shininess)

      // 只有真的用得到 sheen / clearcoat / anisotropy 的材质才上
      // MeshPhysicalMaterial。它的 shader 比 Standard 重一截（多一整套
      // 物理层分支），大部分材质（默认/皮肤/金属）用不到，没必要付这个成本。
      const needsPhysical
        = (profile.sheen ?? 0) > 0
        || (profile.clearcoat ?? 0) > 0
        || (profile.anisotropy ?? 0) > 0
        || (profile.sssSheen ?? 0) > 0
        || (profile.specularIntensity ?? 0) > 0

      const base = {
        color: src.color?.clone() ?? new THREE.Color(0xffffff),
        // MMD 的 ambient 是 (0.6,0.6,0.6) 这种**纯灰**，在 toon shader 里是
        // 乘贴图用的；直接当 emissive 会均匀加一层灰 —— 实测就是脸上那层
        // 洗不掉的灰斑（2026-12-02）。亮度交给直射光 + IBL，这里只留一丝
        // 环境底光，防止背光面死黑。
        emissive: new THREE.Color(0x0d0d0d),
        map: src.map ?? null,
        transparent: src.transparent,
        opacity: src.opacity,
        // MMD 模型的面序/法线约定和 glTF 不同，单面剔除经常让整块模型消失。
        // 头发/裙摆本来也需要双面，统一双面更稳。
        side: THREE.DoubleSide,
        depthWrite: src.depthWrite,
        alphaTest: src.alphaTest,
        // 按材质名分质感：眼睛要亮、头发有丝光、布料有绒感、金属反光。
        // 统一一个粗糙度会让眼睛变成死板贴纸、金属跟布一样不反光。
        roughness: profile.roughness,
        metalness: profile.metalness,
        envMapIntensity: profile.envMapIntensity,
      }

      const next = needsPhysical
        ? new THREE.MeshPhysicalMaterial({
            ...base,
            sheen: profile.sheen ?? 0,
            sheenColor: new THREE.Color(profile.sheenColor ?? 0xffffff),
            sheenRoughness: profile.sheenRoughness ?? 1,
            clearcoat: profile.clearcoat ?? 0,
            clearcoatRoughness: profile.clearcoatRoughness ?? 0,
            anisotropy: profile.anisotropy ?? 0,
            anisotropyRotation: profile.anisotropyRotation ?? 0,
            // 皮肤用暖色 sheen 近似次表面散射：脸颊/耳廓掠射角泛一点血色。
            // 布料/头发的 sheen 用的是上面那个冷白色，两者不能互相覆盖。
            ...((profile.sssSheen ?? 0) > 0
              ? {
                  sheen: profile.sssSheen,
                  sheenColor: new THREE.Color(profile.sssColor ?? 0xffb9a8),
                  sheenRoughness: 0.85,
                }
              : {}),
            specularIntensity: profile.specularIntensity ?? 1,
          })
        : new THREE.MeshStandardMaterial(base)
      // MMD 的半透明裙摆/头发依赖材质排序，保留原来的 polygonOffset 与渲染顺序
      next.polygonOffset = src.polygonOffset
      next.polygonOffsetFactor = src.polygonOffsetFactor
      next.polygonOffsetUnits = src.polygonOffsetUnits
      next.name = src.name
      src.dispose()
      return next
    })
    obj.material = Array.isArray(obj.material) ? upgraded : (upgraded[0] ?? obj.material)
  })
}


function onSceneReady(readyScene: THREE.Scene): void {
  scene = readyScene
  if (props.modelUrl) void loadModel(props.modelUrl)
}

/**
 * 开始一次过渡：旧动作保留在 previousAction 里淡出，新动作从 0 淡入。
 *
 * **不能用 setTimeout 停旧动作**：快速 A→B→A 时，旧定时器会把刚重新
 * 激活的 A 停掉，角色直接冻住。这里改成帧驱动，切换时旧定时器自然不存在；
 * 如果上一次淡出还没结束就再次切换，直接把更早的旧动作停掉。
 */
function beginMotionTransition(next: THREE.AnimationAction | null): void {
  if (next === activeAction) return
  if (previousAction && previousAction !== activeAction) {
    previousAction.stop()
    previousAction.setEffectiveWeight(0)
  }
  previousAction = activeAction
  previousMotionUrl = activeMotionUrl
  activeAction = next
  motionTransition = { ...motionTransition, progress: 0 }
  if (next) {
    next.reset()
    next.play()
    next.setLoop(THREE.LoopRepeat, Infinity)
    next.setEffectiveWeight(0)
  }
  if (previousAction) previousAction.setEffectiveWeight(1)
}

/** 每帧推进过渡权重；progress 到 1 后停掉旧动作。 */
function advanceMotionFade(delta: number): void {
  if (motionTransition.progress >= 1) return
  motionTransition = advanceMotionTransition(motionTransition, delta)
  const { incoming, outgoing } = motionTransitionWeights(motionTransition.progress)
  activeAction?.setEffectiveWeight(incoming)
  previousAction?.setEffectiveWeight(outgoing)
  if (motionTransition.progress >= 1) {
    previousAction?.stop()
    previousAction = null
    previousMotionUrl = ''
    activeAction?.setEffectiveWeight(1)
  }
}

/**
 * 当前（或正在淡出的）VMD 是否动画到这些骨骼之一。
 * 名字要归一化：VMD 轨道名是 `骨骼名.quaternion`，模型骨骼名可能大小写/空格不同。
 */
function motionAnimates(boneNames: readonly string[]): boolean {
  const check = (url: string): boolean => {
    const set = url ? motionBones.get(url) : undefined
    if (!set) return false
    return boneNames.some((name) => set.has(normalizeMorphName(name)))
  }
  return check(activeMotionUrl) || check(previousMotionUrl)
}

function activateMotion(url: string, action: THREE.AnimationAction): void {
  if (activeMotionUrl === url && activeAction === action) return
  beginMotionTransition(action)
  activeMotionUrl = url
}

/** 停止当前 VMD，回到程序化 idle；配置里 active_motion 清空时走这里。 */
function stopMotion(): void {
  if (!activeAction && !activeMotionUrl) return
  beginMotionTransition(null)
  activeMotionUrl = ''
}

/** VMD 加载失败只影响动作，不能让角色白屏。 */
async function loadMotion(root: THREE.Group, url: string): Promise<void> {
  if (motionActions.has(url)) {
    const cached = motionActions.get(url)
    if (cached) activateMotion(url, cached)
    return
  }

  const token = motionLoadToken
  try {
    let clip = motionClips.get(url)
    if (!clip) {
      const loader = new MMDLoader()
      if (props.mmd?.resource_path) {
        loader.setResourcePath(toModelUrl(props.mmd.resource_path))
      }
      // three 0.169 的 MMDLoader 没有 loadAnimationAsync，只有回调式 loadAnimation。
      // 旧版也存在于 vendor 中，别改成新版 API。
      clip = await new Promise<THREE.AnimationClip>((resolve, reject) => {
        loader.loadAnimation(toModelUrl(url), root, resolve, undefined, reject)
      })
      // 切模型 / 卸载期间回来的旧 clip 不能套到新骨骼上。
      if (!clip || token !== motionLoadToken || currentRoot !== root) return
      // 循环接缝：MMD 的 idle 常把末帧做成首帧副本，循环时会"顿一下"。
      // 量一次并把尾部纯停顿裁掉（只改 duration，不动关键帧）。
      const seam = measureLoopSeam(clip.tracks, clip.duration)
      if (seam.trimTo !== null) clip.duration = seam.trimTo
      motionSeams.set(url, seam)
      // 记下这份 VMD 实际动了哪些骨骼：没动的（常见是手臂）继续用 A-pose 修正，
      // 否则一个只动 `センター` 的动作会让角色一直平举成 T-pose。
      const animated = new Set<string>()
      for (const track of clip.tracks) {
        const dot = track.name.indexOf('.')
        animated.add(normalizeMorphName(dot >= 0 ? track.name.slice(0, dot) : track.name))
      }
      motionBones.set(url, animated)
      motionClips.set(url, clip)
    }
    if (!mixer) mixer = new THREE.AnimationMixer(root)
    let action = motionActions.get(url)
    if (!action) {
      action = mixer.clipAction(clip)
      action.setLoop(THREE.LoopRepeat, Infinity)
      motionActions.set(url, action)
    }
    activateMotion(url, action)
  } catch (err) {
    console.warn('[MmdAvatar] VMD 动作加载失败，保留静态模型:', err)
  }
}

/** 主文件下载完后启动：贴图阶段没有真实进度，缓慢往 98% 爬，避免进度条卡住不动 */
function startProgressTrickle(): void {
  stopProgressTrickle()
  progressTrickle = window.setInterval(() => {
    if (loadProgress.value < 98) loadProgress.value += 1
  }, 140)
}

function stopProgressTrickle(): void {
  if (progressTrickle !== null) {
    window.clearInterval(progressTrickle)
    progressTrickle = null
  }
}

async function loadModel(url: string): Promise<void> {
  if (!url || !scene) return
  if (url === currentModelUrl && currentRoot) return

  loading.value = true
  loadProgress.value = 0
  error.value = null
  disposeModel()

  try {
    const loader = new MMDLoader()
    if (props.mmd?.resource_path) {
      loader.setResourcePath(toModelUrl(props.mmd.resource_path))
    }
    // 用 load() 而不是 loadAsync()：要拿 onProgress 做进度条。
    // 主文件 0–92%，剩下的贴图解码阶段用 trickle 缓慢推进（没有真实进度）。
    const root = await new Promise<THREE.Group>((resolve, reject) => {
      loader.load(
        url,
        (loaded) => {
          stopProgressTrickle()
          loadProgress.value = 100
          resolve(loaded as THREE.Group)
        },
        (event) => {
          const e = event as ProgressEvent
          if (!e?.lengthComputable || !e.total) return
          const ratio = e.loaded / e.total
          loadProgress.value = Math.min(92, Math.round(ratio * 92))
          if (ratio >= 1) startProgressTrickle()
        },
        (err) => reject(err),
      )
    })
    // 切组件/卸载期间 scene 可能已清空，别再往已释放的场景里塞东西。
    if (!scene) return

    upgradeMmdMaterials(root)
    root.traverse((obj) => {
      obj.frustumCulled = false
      if (obj instanceof THREE.Mesh) {
        // **两个都关**。
        // receiveShadow=false：动漫模型法线平滑、面数低，自阴影（尤其脸和脖子）
        // 会变成一块块灰斑，看着像黑眼圈（2026-12-02 实测）。
        // castShadow=false：地面已经换成不接收阴影的椭圆渐变贴图，
        // 投影没有任何接收者 —— 开着等于每帧白渲染一次全模型的阴影深度图
        // （283 根骨骼的蒙皮还要再算一遍）。VRM 那边不同，它 receiveShadow=true
        // 有自阴影，别照抄这里。
        obj.castShadow = false
        obj.receiveShadow = false
      }
    })

    currentRoot = root
    currentModelUrl = url
    // 模型尺度：MMD 常见 20 单位身高，也有 1.7 的。碰撞半径/安全距离
    // 必须按身高缩放，写死 0.4 在 20 单位模型上等于永不触发（实测踩过）。
    const bounds = new THREE.Box3().setFromObject(root)
    const height = bounds.getSize(new THREE.Vector3()).y
    modelUnit = Number.isFinite(height) && height > 0 ? height / 1.7 : 1
    indexMorphs(root)
    // 别名必须在 morph 索引之后重建：不同模型的元音命名差异很大，
    // 神里绫华是假名，改造模型可能是 a/i/u/e/o，绝不能写死一套。
    mouthAliases = resolveMouthAliases(morphs.keys())
    indexBones(root)
    spinAngle = 0
    applySceneRotation()
    scene.add(root)

    // model3d.mmd.active_motion 为空时不播动作；加载失败也不抛给上层。
    const motion = props.mmd?.active_motion || props.mmd?.motions?.[0]
    if (motion) void loadMotion(root, motion)

    clockElapsed = 0
    breathState = createBreathState()
    blinkProgress = -1
    nextBlinkAt = 1.2 + Math.random() * 2
    lipFrame = { intensity: 0, brightness: null }
    viseme = 'neutral'
    visemeWeightState = zeroLipVisemeWeights()
    swayInertia = createSwayInertiaState()
    headYawPrev = null
    Object.assign(idlePoseTarget, NEUTRAL_MMD_POSE)
    Object.assign(idlePoseCurrent, NEUTRAL_MMD_POSE)
    idleTimer = 2.5 + Math.random() * 3
    activeCue = null
    cueTargetName = null
    cueTargetWeight = 0
    reactionTargetName = null
    reactionTargetWeight = 0
    reactionTimer = 0
    Object.assign(baseExpressionWeights, zeroExpressionWeights())
    Object.assign(cueExpressionWeights, zeroExpressionWeights())
    Object.assign(reactionExpressionWeights, zeroExpressionWeights())

    root.updateMatrixWorld(true)
    requestAnimationFrame(() => {
      root.updateMatrixWorld(true)
      requestAnimationFrame(() => {
        sceneRef.value?.frameObject?.(root, effectivePadding(), props.framing)
      })
    })
    emit('modelLoaded', root)
  } catch (err) {
    if (!scene) return
    console.error('[MmdAvatar] 加载失败:', err)
    error.value = err instanceof Error ? err.message : 'MMD 模型加载失败'
    emit('loadError', error.value)
  } finally {
    stopProgressTrickle()
    loading.value = false
  }
}

function onPointerDown(): void {
  if (!props.enableClickReaction || !currentRoot) return
  reactionTargetName = 'surprised'
  reactionTargetWeight = 0.75
  reactionTimer = 0.65
  blinkProgress = 0
  emit('avatarClick')
}

function playCue(kind: AvatarCueKind): void {
  activeCue = { kind, startedAt: performance.now() }
  const spec = CUE_SPECS[kind]
  cueTargetName = spec.expression ?? null
  cueTargetWeight = spec.weight ?? 0
  // 叹气 cue 不该只是肩膀动一下：直接带出一口深呼吸。
  if (kind === 'sigh') breathState = triggerDeepBreath(breathState, 1)
  // 被叫名字：把视线从扫视/别处拉回对方（cue 包络结束后自然恢复）。
  if (kind === 'attend' && !thinking) {
    gazeState = setGazeTarget(gazeState, 0, 0)
  }
}

function clearCue(): void {
  activeCue = null
  cueTargetName = null
  cueTargetWeight = 0
}

/** 把某一层表情权重平滑到目标表情；其余通道平滑回 0。 */
function smoothExpressionLayer(
  layer: ExpressionWeights,
  targetName: AvatarExpression | null,
  targetWeight: number,
  delta: number,
): void {
  for (const key of Object.keys(layer) as AvatarExpression[]) {
    layer[key] = smoothTowards(layer[key], key === targetName ? targetWeight : 0, delta, 0.14)
  }
}

/** 左右眼 morph 都有时用 4% 差异，否则落到通用眨眼 / 单侧 morph，绝不漏掉一只眼。 */
function applyBlink(value: number): void {
  const left = hasMorph(BLINK_LEFT_MORPHS)
  const right = hasMorph(BLINK_RIGHT_MORPHS)
  const combined = hasMorph(BLINK_MORPHS)
  if (left && right) {
    addMorph(BLINK_LEFT_MORPHS, clamp01(value * 1.04))
    addMorph(BLINK_RIGHT_MORPHS, clamp01(value * 0.96))
    return
  }
  if (combined) addMorph(BLINK_MORPHS, value)
  if (left) addMorph(BLINK_LEFT_MORPHS, clamp01(value * 1.02))
  if (right) addMorph(BLINK_RIGHT_MORPHS, clamp01(value * 0.98))
}

/**
 * 五元音嘴型：亮度定前后元音、能量定开口度，缺某个元音时回落到「あ」。
 * 这样只有 `口` 的极简模型仍然能开合，不会闭着嘴说完整句话。
 */
function applyViseme(delta: number): void {
  viseme = visemeFromFrame(lipFrame)
  const target = frameVisemeWeights(viseme, lipFrame.intensity)
  visemeWeightState = advanceLipVisemeWeights(visemeWeightState, target, delta)

  for (const key of LIP_VISEME_KEYS) {
    const names = mouthAliases[key].length ? mouthAliases[key] : mouthAliases.aa
    if (names.length) addMorph(names, visemeWeightState[key])
  }
  // 口角宽度：い/え 拉开、う/お 收窄。权重小于主元音，不会歪嘴。
  for (const accent of lipWidthAccents(morphs.keys(), viseme, lipFrame.intensity)) {
    addMorph(accent.morphs, accent.weight)
  }
  // 深呼吸 / 叹气时嘴微张；说话时让位给元音，不会和台词口型打架。
  const breathMouth = breathMouthWeight(breathState.depth, lipFrame.intensity)
  if (breathMouth > 0) addMorph(mouthAliases.aa, breathMouth)
}

/** 每帧在 mixer 之后叠加：VMD 动画不会盖掉表情 / 嘴型 / cue。 */
function applyAnimations(delta: number): void {
  if (!currentRoot) return

  // ① 清掉 VMD 写过的脸部 morph，再按我们的层级重算，避免半张脸残留。
  clearManagedMorphs()

  // ② 三层表情：基础 → cue → 点击反应，各自平滑后再混合。
  smoothExpressionLayer(baseExpressionWeights, activeExpression, activeExpressionWeight, delta)
  smoothExpressionLayer(cueExpressionWeights, cueTargetName, cueTargetWeight, delta)
  smoothExpressionLayer(reactionExpressionWeights, reactionTargetName, reactionTargetWeight, delta)
  const finalExpressions = blendMmdExpressions(
    baseExpressionWeights,
    reactionExpressionWeights,
    cueExpressionWeights,
  )
  for (const key of Object.keys(finalExpressions) as AvatarExpression[]) {
    if (key === 'neutral') continue
    addMorph(EXPRESSION_MORPHS[key], finalExpressions[key])
  }
  // ②b 辅助层：嘴角上扬/下垂。主 morph 管眼睛，这层补嘴型细节。
  for (const accent of expressionAccents(finalExpressions)) {
    addMorph(accent.morphs, accent.weight)
  }
  // ②c 微细节：眉毛（上/下/前）+ 眼角 + 眼神。神里绫华有整套 morph 但
  // 旧代码只用了主表情 —— 补上这层，笑才有笑眼、生气才真在皱眉。
  // 相位用 clockElapsed 缓慢变化，左右眉有微小差异（完全对称像机器人）。
  const detailAsym: DetailAsymmetry = {
    phase: clockElapsed * 0.27,
    amount: 0.14,
  }
  for (const detail of expressionDetailMorphs(finalExpressions, detailAsym, morphs.keys())) {
    addMorph([detail.name], detail.weight)
  }

  // ③ 眨眼：150ms smoothstep；18% 概率连眨，左右眼强度差 4%。
  // 扫视之后更容易眨眼：视线速度越快，下一次间隔缩得越多（最多 45%）。
  let blinkValue = 0
  if (blinkProgress < 0) {
    if (clockElapsed >= nextBlinkAt) blinkProgress = 0
  } else {
    blinkProgress += delta / 0.15
    blinkValue = blinkEnvelope(blinkProgress)
    applyBlink(blinkValue)
    if (blinkProgress >= 1) {
      blinkProgress = -1
      blinkValue = 0
      // 眨眼间隔跟当前情绪走：笑时更勤、惊讶时几乎不眨（见 nextBlinkDelay）
      nextBlinkAt = clockElapsed + nextBlinkDelayWithGaze(
        nextBlinkDelay(Math.random, Math.random() < 0.18, activeExpression),
        gazeState.speed,
      )
    }
  }

  applyViseme(delta)

  if (reactionTimer > 0) {
    reactionTimer -= delta
    if (reactionTimer <= 0) {
      reactionTargetName = null
      reactionTargetWeight = 0
    }
  }

  // ④ idle 姿势：有 VMD 时降权，没 VMD 时接管全身。
  idleTimer -= delta
  if (idleTimer <= 0) {
    Object.assign(idlePoseTarget, pickMmdIdlePose())
    idleTimer = 3.5 + Math.random() * 5.5
  }
  Object.assign(idlePoseCurrent, advanceMmdIdlePose(idlePoseCurrent, idlePoseTarget, delta))
  // 淡出中的旧动作也算"有动作"，否则 A-pose 修正和 idle 会在过渡期突然抢权重。
  const hasMotion = !!(activeAction || previousAction)
  const idleWeight = hasMotion ? IDLE_WEIGHT_WITH_MOTION : 1
  const pose = idlePoseCurrent

  // ⑤ cue 包络：头颈 + 视线都用 sin 淡入淡出。
  let cueYaw = 0
  let cuePitch = 0
  let cueGazeX = 0
  let cueGazeY = 0
  if (activeCue) {
    const elapsed = performance.now() - activeCue.startedAt
    if (elapsed >= CUE_DURATION_MS) clearCue()
    else {
      const cueEnv = Math.sin(Math.PI * (elapsed / CUE_DURATION_MS))
      const spec = CUE_SPECS[activeCue.kind]
      cueYaw = spec.yaw * cueEnv
      cuePitch = spec.pitch * cueEnv
      cueGazeX = spec.gazeX * cueEnv
      cueGazeY = spec.gazeY * cueEnv
    }
  }

  // 眼睛先到（halfLife 0.075s）、头/身体慢半拍（0.32s）——
  // 直接拿鼠标值同步转头会像"被鼠标拽着"，没有"人在看"的感觉。
  gazeState = stepGaze(gazeState, delta)
  headFollow = stepHeadFollow(headFollow, gazeState.x, gazeState.y, delta)
  const followX = props.enableBodyFollow ? headFollow.x * 0.12 : 0
  const followY = props.enableBodyFollow ? headFollow.y * 0.08 : 0
  // 呼吸随情绪走：吸快呼慢、偶发深呼吸（见 mmdBreath）。
  // 这里只推进状态并取当前信号；频率/幅度/深呼吸间隔都在纯函数层。
  const breathShape = breathOptions(activeExpression)
  breathState = stepBreath(breathState, delta, breathShape)
  const breath = breathState.value * breathShape.amplitude
  const applyBone = (bone: THREE.Bone | null, x: number, y: number, z: number) => {
    if (!bone) return
    bone.rotation.x += x
    bone.rotation.y += y
    bone.rotation.z += z
    lastBoneOffset.set(bone, { x, y, z })
  }

  applyBone(getBone(['頭', 'head']),
    (followY + cuePitch) * 0.55 + pose.headPitch * idleWeight + breath * 0.3,
    followX + cueYaw + pose.headYaw * idleWeight,
    0)
  applyBone(getBone(['首', 'neck']),
    (followY + cuePitch) * 0.3 + pose.headPitch * 0.3 * idleWeight,
    (followX + cueYaw) * 0.35 + pose.headYaw * 0.35 * idleWeight,
    0)
  applyBone(getBone(['上半身', 'upperbody']),
    breath * idleWeight,
    pose.bodyYaw * idleWeight + followX * 0.2,
    pose.bodyRoll * idleWeight)
  applyBone(getBone(['下半身', 'lowerbody']),
    breath * 0.4 * idleWeight,
    pose.bodyYaw * 0.6 * idleWeight,
    pose.weight * 0.045 * idleWeight)

  // 肩 / 手臂幅度刻意压得很小：MMD 骨骼轴向因模型而异，宁可少动也别穿模。
  const armOpen = pose.armOpen * idleWeight
  const armBend = pose.armBend * idleWeight
  const armSwing = pose.armSwing * idleWeight
  // A-pose 修正**按骨骼判断**：VMD 没动画到的手臂才压下去。
  // 之前"有动作就整条手臂交给动作"，一个只动 `センター` 的 VMD 会让角色
  // 一直平举成 T-pose —— 部分骨骼的 VMD 比想象中常见。
  const leftArmRest = motionAnimates(['左腕', 'leftarm']) ? 0 : 1
  const rightArmRest = motionAnimates(['右腕', 'rightarm']) ? 0 : 1
  const leftElbowRest = motionAnimates(['左ひじ', 'leftelbow']) ? 0 : 1
  const rightElbowRest = motionAnimates(['右ひじ', 'rightelbow']) ? 0 : 1
  applyBone(getBone(['左肩', 'leftshoulder']), 0, 0, armOpen * 0.25 + breath * 0.3)
  applyBone(getBone(['右肩', 'rightshoulder']), 0, 0, -armOpen * 0.25 - breath * 0.3)
  applyBone(getBone(['左腕', 'leftarm']),
    armSwing, 0, MMD_ARM_REST_Z.left * leftArmRest + armOpen * 0.45 + breath * 0.05)
  applyBone(getBone(['右腕', 'rightarm']),
    armSwing, 0, MMD_ARM_REST_Z.right * rightArmRest - armOpen * 0.45 - breath * 0.05)
  applyBone(getBone(['左ひじ', 'leftelbow']),
    armBend * 0.5, 0, MMD_ELBOW_REST_Z.left * leftElbowRest)
  applyBone(getBone(['右ひじ', 'rightelbow']),
    -armBend * 0.5, 0, MMD_ELBOW_REST_Z.right * rightElbowRest)

  if (props.enableGazeControl) {
    const eyeYaw = gazeState.x * 0.12 + cueGazeX
    // 闭眼瞬间眼球轻微上翻（Bell），睁开回正；眼皮漏缝时这点偏移最像真人。
    const eyePitch = gazeState.y * 0.08 + cueGazeY + blinkEyePitchOffset(blinkValue)
    applyBone(getBone(['左目', 'lefteye']), eyePitch, eyeYaw, 0)
    applyBone(getBone(['右目', 'righteye']), eyePitch, eyeYaw, 0)
  }

  // 头发/裙摆/丝带：程序化摆动。
  // 有 VMD 时降到 0.35 —— 动作本身可能已经在动这些骨骼，叠太多会抖；
  // 无 VMD 时满权重，否则头发像块板子。
  applySecondaryMotion(hasMotion ? 0.35 : 1, delta)
}

/**
 * 头发 / 裙摆 / 丝带的次级运动。
 *
 * MMDLoader 不解析物理，这些骨骼默认静止。每条**物理链**（链名+变体号）
 * 在加载时按真实几何校准：链长定摆幅/速度、节号定波的位置、并行链错开
 * 相位、根梢方向定摆轴。根部几乎不动、末梢最大，人物从"站桩的模型"
 * 变成"有惯性的活人"。
 */
function applySecondaryMotion(weight: number, delta: number): void {
  if (weight <= 0.001 || swayChains.size === 0) return
  minSwayClearance = 1
  swayDebug = { hairChains: 0, obstacleCount: 0, minTipDistance: -1, arms: [] }

  // 头部世界朝向的横摆角速度 → 惯性滞后。放在这里是因为头/颈的偏移
  // 已经在 applyAnimations 里加过了；再取世界四元数才是这一帧的真实朝向。
  const headBone = getBone(['頭', 'head'])
  if (headBone) {
    headBone.updateWorldMatrix(true, false)
    headBone.getWorldQuaternion(_headQuat)
    _headForward.set(0, 0, 1).applyQuaternion(_headQuat)
    const yaw = Math.atan2(_headForward.x, _headForward.z)
    if (headYawPrev !== null) {
      swayInertia = stepSwayInertia(swayInertia, shortestAngleDelta(headYawPrev, yaw), delta)
    }
    headYawPrev = yaw
  }

  // 防穿模：先取手臂位置当障碍。手臂抬起/贴身时，靠近它的链要收摆幅，
  // 否则头发会扫进手臂里。用链根算净空（根位置稳定、成本低）。
  // 只在**手臂抬起**时才把手臂当障碍。
  //
  // 自然下垂时侧发本来就贴着肩膀/手臂（模型就是这么建的），这时候把摆幅
  // 压下去只会让头发变僵 —— 实测能压到 35%。真正会穿模的是抬手/挥手，
  // 所以用「手腕高度接近肩部」判断手臂是否抬起，没抬就不参与检测。
  const obstacles: SwayObstacle[] = []
  for (const [upperNames, elbowNames, radius] of SWAY_ARM_PAIRS) {
    const upper = getBone([...upperNames])
    const elbow = getBone([...elbowNames])
    if (!upper || !elbow) continue
    upper.updateWorldMatrix(true, false)
    elbow.updateWorldMatrix(true, false)
    upper.getWorldPosition(_swayVec)
    const ux = _swayVec.x
    const uy = _swayVec.y
    const uz = _swayVec.z
    elbow.getWorldPosition(_swayVec)
    const ex = _swayVec.x
    const ey = _swayVec.y
    const ez = _swayVec.z

    // 上臂方向：A-pose 向下（y 分量明显为负）；抬起时接近水平或向上。
    // 阈值 -0.2 是"基本还垂着"，避免手臂刚动一点就误判成抬起。
    const armLength = Math.hypot(ex - ux, ey - uy, ez - uz)
    if (armLength < 1e-6) continue
    const raised = (ey - uy) > -0.2 * armLength
    swayDebug.arms.push({
      upperY: Number(uy.toFixed(2)),
      elbowY: Number(ey.toFixed(2)),
      raised,
    })
    if (!raised) continue

    // 障碍放在肘部（真正会扫进头发的位置），半径按模型尺度缩放。
    obstacles.push({
      position: { x: ex, y: ey, z: ez },
      radius: radius * modelUnit,
    })
  }
  // 安全距离也按模型尺度缩放：0.4 是"1.7 身高"下的经验值。
  const clearanceOptions = {
    safeDistance: DEFAULT_CLEARANCE.safeDistance * modelUnit,
    minScale: DEFAULT_CLEARANCE.minScale,
  }

  for (const entry of swayChains.values()) {
    const { bones, depths, calibration } = entry
    const inertiaAxes = swayInertiaAxes(calibration)
    // 链根到最近手臂的净空 → 摆幅缩放（0.25~1）。手臂远时恒为 1，零成本。
    //
    // 只对**头发**做：裙摆在腿两侧、手臂自然下垂时本来就挨得近，
    // 如果也检测，裙摆会被一直压在最小摆幅，反而显得僵硬。
    // 头发从头顶垂下，只有手臂抬起来时才可能穿进去 —— 这才是要防的。
    let clearance = 1
    const rootBone = bones[0]
    if (rootBone && obstacles.length > 0 && isHairFamily(calibration.family)) {
      rootBone.updateWorldMatrix(true, false)
      rootBone.getWorldPosition(_swayVec)
      // 用**末梢估算位置**判断，而不是链根：侧发的根在头部两侧、离手臂本来就近，
      // 拿根判断会把所有侧发都压死；真正会穿的是摆幅最大的发梢。
      // 末梢 ≈ 根 + 根→梢方向 × 链长（加载时算好的静态量，摆动只让它更近）。
      const dir = calibration.direction
      const len = calibration.length
      const tipPos = {
        x: _swayVec.x + dir.x * len,
        y: _swayVec.y + dir.y * len,
        z: _swayVec.z + dir.z * len,
      }
      clearance = swayClearanceScale(tipPos, obstacles, clearanceOptions)
      if (clearance < minSwayClearance) minSwayClearance = clearance
      swayDebug.hairChains += 1
      swayDebug.obstacleCount = obstacles.length
      for (const obstacle of obstacles) {
        const dx = tipPos.x - obstacle.position.x
        const dy = tipPos.y - obstacle.position.y
        const dz = tipPos.z - obstacle.position.z
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz)
        if (swayDebug.minTipDistance < 0 || d < swayDebug.minTipDistance) {
          swayDebug.minTipDistance = Number(d.toFixed(3))
        }
      }
    }
    const chainWeight = weight * clearance
    if (chainWeight <= 0.001) continue

    for (let i = 0; i < bones.length; i++) {
      const bone = bones[i]!
      const depth = depths[i] ?? 0
      // 摆动轴由链的根→梢方向定：竖直链前后摆，横向链上下摆，避免绕自身轴拧。
      const sway = swayRotation(calibration, depth, clockElapsed, chainWeight)
      // 惯性走"另一半"轴：转头时头发左右甩，和呼吸式摆动叠加。
      const inertia = swayInertiaOffset(swayInertia, depth, calibration.maxDepth) * chainWeight
      const x = sway.x + inertia * inertiaAxes.x
      const z = sway.z + inertia * inertiaAxes.z
      if (Math.abs(x) < 1e-4 && Math.abs(z) < 1e-4) continue
      bone.rotation.x += x
      bone.rotation.z += z
      lastBoneOffset.set(bone, { x, y: 0, z })
    }
  }
}

/** 帧计数：仅用于 headless 验收判断渲染循环是否真的在跑 */
let frameCount = 0

function onFrame(delta: number): void {
  if (!currentRoot) return
  frameCount += 1
  clockElapsed += delta
  revertBoneOffsets()
  // 先算好这一帧的过渡权重，再让 mixer 按新权重混合，避免慢一帧。
  advanceMotionFade(delta)
  mixer?.update(delta)
  applyAnimations(delta)
  if (props.autoRotate) {
    spinAngle += delta * 0.35
    applySceneRotation()
  }
}

/** 兼容旧调用方：只有响度，没有频谱 → 走三档回落。 */
const updateMouthMorph = (intensity: number): void => {
  lipFrame = { intensity: clamp01(intensity), brightness: null }
}

/** MMD 专用：带频谱亮度，能区分 あ / い / う / え / お。 */
const updateLipFrame = (frame: LipSyncFrame): void => {
  lipFrame = {
    intensity: clamp01(frame.intensity),
    brightness: frame.brightness === null ? null : clamp01(frame.brightness),
  }
}

watch(
  () => props.modelUrl,
  (url) => {
    if (url && scene && url !== currentModelUrl) void loadModel(url)
  },
)

watch(
  () => props.mmd?.active_motion,
  (url) => {
    const root = currentRoot
    if (!root) return
    const motion = url || props.mmd?.motions?.[0]
    if (!motion) {
      stopMotion()
      return
    }
    void loadMotion(root, motion)
  },
)

watch(
  () => [props.expression, props.expressionWeight] as const,
  ([expression, weight]) => {
    activeExpression = expression
    activeExpressionWeight = Math.max(0, Math.min(1, weight))
  },
  { immediate: true },
)

watch(
  () => [props.modelScale, props.cameraPadding, props.framing] as const,
  () => reframe(),
)
watch(() => props.rotationY, () => applySceneRotation())
watch(
  () => props.autoRotate,
  (on) => {
    if (!on) {
      spinAngle = 0
      applySceneRotation()
    }
  },
)

watch(
  () => props.lipSyncAudio,
  (audio) => {
    if (audio) {
      lipSyncEngine.startElementAnalysis(
        audio,
        (intensity: number) => updateMouthMorph(intensity),
        (nextFrame: LipSyncFrame) => updateLipFrame(nextFrame),
      )
    } else {
      lipSyncEngine.stop()
      updateMouthMorph(0)
    }
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  lipSyncEngine.dispose()
  clearCue()
  stopProgressTrickle()
  disposeModel()
  scene = null
})

defineExpose({
  vrm: () => null,
  updateMouthMorph,
  updateMorph: updateMouthMorph,
  updateLipFrame,
  setExpression: (expression: AvatarExpression, weight = props.expressionWeight) => {
    activeExpression = expression
    activeExpressionWeight = Math.max(0, Math.min(1, weight))
  },
  getExpression: () => activeExpression,
  playCue,
  getActiveCue: () => activeCue?.kind ?? null,
  /** 真浏览器验收用：看动作是否真的在播、嘴型和 cue 当前落到哪一档。 */
  getAnimationState: () => ({
    frameCount,
    /** 头发链本帧最小净空缩放：1 = 没被手臂压制，越小说明手臂越近 */
    swayClearance: Number(minSwayClearance.toFixed(3)),
    swayDebug,
    motion: activeMotionUrl,
    hasMotion: !!activeAction,
    idleWeight: activeAction ? IDLE_WEIGHT_WITH_MOTION : 1,
    viseme,
    cue: activeCue?.kind ?? null,
    /** 细节 morph 的实际权重快照，供真浏览器验收眉毛/眼角是否真的动了 */
    detailMorphs: (() => {
      const snapshot: Record<string, number> = {}
      for (const name of ALL_DETAIL_MORPH_NAMES) {
        const refs = morphs.get(normalizeMorphName(name))
        const raw = refs?.[0]?.mesh.morphTargetInfluences?.[refs[0].index] ?? 0
        const value = Number(raw.toFixed(4))
        if (value > 0.001) snapshot[name] = value
      }
      return snapshot
    })(),
    /** 呼吸状态：吸快呼慢 + 偶发深呼吸，供真浏览器验收 */
    breath: {
      value: Number(breathState.value.toFixed(4)),
      phase: Number(breathState.phase.toFixed(4)),
      cycle: breathState.cycle,
      depth: Number(breathState.depth.toFixed(4)),
      inhaling: breathState.inhaling,
      deep: breathState.deepCyclesLeft > 0,
      /** 上半身骨骼实际叠加的旋转，验证呼吸真的写到了骨骼上 */
      bodyRotation: Number((getBone(['上半身'])?.rotation.x ?? 0).toFixed(5)),
    },
    /** 头部转动带出的头发滞后角，供真浏览器验收 */
    swayInertia: Number(swayInertia.value.toFixed(5)),
    /** 平滑后的视线与速度，供真浏览器验收（看是否限速、是否跟手） */
    gaze: {
      x: Number(gazeState.x.toFixed(4)),
      y: Number(gazeState.y.toFixed(4)),
      targetX: Number(gazeState.targetX.toFixed(4)),
      targetY: Number(gazeState.targetY.toFixed(4)),
      speed: Number(gazeState.speed.toFixed(3)),
    },
    /** 过渡权重：incoming + outgoing 应始终 ≈ 1 */
    motionTransition: {
      progress: Number(motionTransition.progress.toFixed(3)),
      active: Number((activeAction?.getEffectiveWeight() ?? 0).toFixed(3)),
      previous: Number((previousAction?.getEffectiveWeight() ?? 0).toFixed(3)),
    },
    /** 当前 VMD 的循环接缝（无 VMD 时为 null） */
    motionLoop: (() => {
      const seam = motionSeams.get(activeMotionUrl)
      if (!seam) return null
      return {
        angle: Number(seam.angle.toFixed(3)),
        delta: Number(seam.delta.toFixed(3)),
        trimmedTo: seam.trimTo === null ? null : Number(seam.trimTo.toFixed(3)),
      }
    })(),
  }),
  updateGazePosition: (x: number, y: number) => {
    // 思考中鼠标不抢视线：人在想事情时不会因为鼠标动就立刻看过去。
    if (thinking) return
    // 只写目标；平滑、限速、头眼分层都在 applyAnimations 里做。
    gazeState = setGazeTarget(gazeState, (x - 0.5) * 2, (0.5 - y) * 2)
  },
  clearGazeMouse: () => {
    if (thinking) return
    gazeState = setGazeTarget(gazeState, 0, 0)
  },
  updateInputState: (focused: boolean, hasContent: boolean) => {
    inputFocused = focused
    inputHasContent = hasContent
  },
  /** AI 生成回复期间：视线离开用户、看向斜上方（思考感） */
  setThinking: (value: boolean) => {
    if (thinking === value) return
    thinking = value
    // 进入思考看右上，退出回正（平滑由 stepGaze 负责）
    gazeState = setGazeTarget(gazeState, thinking ? THINKING_GAZE_X : 0, thinking ? THINKING_GAZE_Y : 0)
  },
  /** 说话期间：视线回到对方身上（覆盖残留的 gaze-away / 鼠标偏移） */
  setSpeaking: (value: boolean) => {
    speaking = value
    // 思考中不抢视线；说话时把目标拉回正前方（看对方）。
    if (value && !thinking) {
      gazeState = setGazeTarget(gazeState, 0, 0)
    }
  },
  getGazeMode: () => {
    if (thinking) return 'thinking'
    if (speaking) return 'speaking'
    if (inputFocused) return inputHasContent ? 'typing' : 'thinking'
    return gazeState.targetX || gazeState.targetY ? 'mouse' : 'idle'
  },
  dispose: () => {
    clearCue()
    disposeModel()
  },
})
</script>

<style scoped>
/* ThreeScene 的尺寸样式沿用 VRMAvatar 的 .vrm-avatar-container 约定。
   加载 / 错误遮罩在 VRMAvatar 中定义于全局 style，这里补一份本地最小样式。 */
.mmd-avatar-container {
  position: relative;
  width: 100%;
  height: 100%;
}

.is-clickable {
  cursor: pointer;
}

.loading-overlay,
.error-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}

/* 加载中：转圈 + 文案 + 细进度条，竖着排在中间 */
.loading-overlay {
  flex-direction: column;
  gap: 8px;
}

.loading-spinner {
  width: 22px;
  height: 22px;
  border: 2px solid rgba(255, 255, 255, 0.25);
  border-top-color: #fff;
  border-radius: 50%;
  animation: mmd-spin 0.9s linear infinite;
}

/* 进度条：1px 细线，低调不抢戏，但能看出"在动"而不是卡死 */
.loading-track {
  width: 96px;
  height: 2px;
  border-radius: 1px;
  background: rgba(255, 255, 255, 0.16);
  overflow: hidden;
}

.loading-fill {
  height: 100%;
  background: rgba(255, 255, 255, 0.72);
  /* 只对宽度做过渡：贴图阶段是逐格递增的，直接跳会显得一顿一顿 */
  transition: width 0.18s linear;
}

.loading-text,
.error-text {
  font-size: 12px;
  color: rgba(255, 255, 255, 0.82);
}

.error-text {
  color: #ffb4b4;
}

@keyframes mmd-spin {
  to { transform: rotate(360deg); }
}
</style>
