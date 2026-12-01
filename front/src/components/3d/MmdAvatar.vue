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
      @scene-ready="onSceneReady"
      @frame="onFrame"
    />

    <div v-if="loading" class="loading-overlay">
      <div class="loading-spinner" />
      <span class="loading-text">加载 MMD 模型中...</span>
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
import { ref, onBeforeUnmount, watch } from 'vue'
import * as THREE from 'three'
import ThreeScene from './ThreeScene.vue'
import { MMDLoader } from '@/vendor/mmd/MMDLoader.js'
import { toModelUrl, type Framing } from '@/utils/avatar3d'
import type { AvatarCueKind } from '@/utils/avatarCue'
import type { MmdAssets } from '@/types/api'
import { lipSyncEngine } from './LipSyncEngine'

type AvatarExpression =
  | 'neutral'
  | 'happy'
  | 'angry'
  | 'sad'
  | 'surprised'
  | 'relaxed'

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

let scene: THREE.Scene | null = null
let currentRoot: THREE.Group | null = null
let currentModelUrl = ''
let mixer: THREE.AnimationMixer | null = null
let clockElapsed = 0
let spinAngle = 0

interface MorphRef {
  mesh: THREE.Mesh
  index: number
}
const morphs = new Map<string, MorphRef[]>()
const bones = new Map<string, THREE.Bone>()
/** 上一帧叠加到骨骼上的角度；下一帧 mixer 更新前必须撤销，否则不参与动画的骨骼会一直漂移 */
const lastBoneOffset = new Map<THREE.Bone, { yaw: number; pitch: number }>()

let mouthIntensity = 0
let blinkProgress = -1
let nextBlinkAt = 2.5
let activeExpression: AvatarExpression = 'neutral'
let activeExpressionWeight = 0.7
const expressionWeights: Record<AvatarExpression, number> = {
  neutral: 0,
  happy: 0,
  angry: 0,
  sad: 0,
  surprised: 0,
  relaxed: 0,
}

let cueExpression: AvatarExpression | null = null
let reactionExpression: AvatarExpression | null = null
let reactionTimer = 0
let activeCue: { kind: AvatarCueKind; startedAt: number } | null = null
let gazeX = 0
let gazeY = 0
let inputFocused = false
let inputHasContent = false

const CUE_DURATION_MS = 1100
const CUE_SPECS: Record<AvatarCueKind, {
  expression?: AvatarExpression
  yaw: number
  pitch: number
}> = {
  'gaze-up': { yaw: 0, pitch: -0.1 },
  'gaze-away': { yaw: 0.24, pitch: 0 },
  'gaze-down': { yaw: 0, pitch: 0.12 },
  smile: { expression: 'happy', yaw: 0, pitch: 0 },
  sigh: { expression: 'relaxed', yaw: -0.06, pitch: 0.04 },
  nod: { yaw: 0, pitch: 0.16 },
}

/** MMD 标准表情（日文）优先；英文别名照顾改造过的模型 */
const EXPRESSION_MORPHS: Record<Exclude<AvatarExpression, 'neutral'>, string[]> = {
  happy: ['笑い', '笑', 'smile', 'happy', 'joy'],
  angry: ['怒り', '怒', 'angry'],
  sad: ['悲しみ', '悲', 'sad'],
  surprised: ['びっくり', '驚き', 'surprised', 'surprise'],
  relaxed: ['にこり', 'にっこり', 'relaxed', 'calm'],
}
const BLINK_MORPHS = ['まばたき', '瞬き', 'blink', 'eyeblink']
const MOUTH_MORPHS = ['あ', 'a', 'mouthopen', 'aa', 'jawopen']

function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, '')
}

function indexBones(root: THREE.Object3D): void {
  bones.clear()
  lastBoneOffset.clear()
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Bone)) return
    const key = normalizeName(obj.name)
    if (key) bones.set(key, obj)
  })
}

function revertBoneOffsets(): void {
  for (const [bone, offset] of lastBoneOffset) {
    bone.rotation.y -= offset.yaw
    bone.rotation.x -= offset.pitch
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
      const key = normalizeName(name)
      if (!key || typeof index !== 'number') continue
      const list = morphs.get(key) ?? []
      list.push({ mesh: obj, index })
      morphs.set(key, list)
    }
  })
}

/** 找到任一别名对应的 morph 并写入；返回是否有命中。 */
function setMorph(names: string[], value: number): boolean {
  let hit = false
  for (const name of names) {
    const refs = morphs.get(normalizeName(name))
    if (!refs) continue
    for (const ref of refs) {
      const influences = ref.mesh.morphTargetInfluences
      if (!influences || ref.index < 0 || ref.index >= influences.length) continue
      influences[ref.index] = value
      hit = true
    }
  }
  return hit
}

function getBone(names: string[]): THREE.Bone | null {
  for (const name of names) {
    const bone = bones.get(normalizeName(name))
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
 * three 0.185 已不再兼容 vendor 里的 MMDToonMaterial（实测几何正常但整块不渲染）。
 * MMDLoader 继续负责解析 .pmd/.pmx 的骨骼、morph 与贴图路径，
 * 只把材质换成新版 three 的 MeshLambertMaterial（保留颜色 / 贴图 / 光照）。
 */
function upgradeMmdMaterials(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return
    const source = Array.isArray(obj.material) ? obj.material : [obj.material]
    const upgraded = source.map((material) => {
      if (material.type !== 'MMDToonMaterial') return material
      const src = material as THREE.MeshToonMaterial
      // MMDToonMaterial 的旧着色器在 three 0.185 下不再产出可见像素，
      // MMD 的横置 toon 渐变也和新版 MeshToonMaterial 采样约定不同。
      // 用 MeshLambertMaterial 保留颜色 / 贴图 / 光照，卡通感由模型贴图承担。
      const next = new THREE.MeshLambertMaterial({
        color: src.color?.clone() ?? new THREE.Color(0xffffff),
        emissive: src.emissive?.clone() ?? new THREE.Color(0x000000),
        map: src.map ?? null,
        transparent: src.transparent,
        opacity: src.opacity,
        // MMD 模型的面序/法线约定和 glTF 不同，单面剔除经常让整块模型消失。
        // 头发/裙摆本来也需要双面，统一双面更稳。
        side: THREE.DoubleSide,
        depthWrite: src.depthWrite,
        alphaTest: src.alphaTest,
      })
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

/** VMD 加载失败只影响动作，不能让角色白屏。 */
async function loadMotion(root: THREE.Group, url: string): Promise<void> {
  try {
    const loader = new MMDLoader()
    if (props.mmd?.resource_path) {
      loader.setResourcePath(toModelUrl(props.mmd.resource_path))
    }
    // three 0.169 的 MMDLoader 没有 loadAnimationAsync，只有回调式 loadAnimation。
    // 旧版也存在于 vendor 中，别改成新版 API。
    const clip = await new Promise<THREE.AnimationClip>((resolve, reject) => {
      loader.loadAnimation(toModelUrl(url), root, resolve, undefined, reject)
    })
    if (!clip || currentRoot !== root) return
    mixer = new THREE.AnimationMixer(root)
    const action = mixer.clipAction(clip)
    action.setLoop(THREE.LoopRepeat, Infinity)
    action.reset().play()
  } catch (err) {
    console.warn('[MmdAvatar] VMD 动作加载失败，保留静态模型:', err)
  }
}

async function loadModel(url: string): Promise<void> {
  if (!url || !scene) return
  if (url === currentModelUrl && currentRoot) return

  loading.value = true
  error.value = null
  disposeModel()

  try {
    const loader = new MMDLoader()
    if (props.mmd?.resource_path) {
      loader.setResourcePath(toModelUrl(props.mmd.resource_path))
    }
    const root = await loader.loadAsync(url)
    // 切组件/卸载期间 scene 可能已清空，别再往已释放的场景里塞东西。
    if (!scene) return

    upgradeMmdMaterials(root)
    root.traverse((obj) => {
      obj.frustumCulled = false
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = true
        obj.receiveShadow = true
      }
    })

    currentRoot = root
    currentModelUrl = url
    indexMorphs(root)
    indexBones(root)
    spinAngle = 0
    applySceneRotation()
    scene.add(root)

    // model3d.mmd.active_motion 为空时不播动作；加载失败也不抛给上层。
    const motion = props.mmd?.active_motion || props.mmd?.motions?.[0]
    if (motion) void loadMotion(root, motion)

    clockElapsed = 0
    blinkProgress = -1
    nextBlinkAt = 1.2 + Math.random() * 2
    mouthIntensity = 0
    activeCue = null
    cueExpression = null
    reactionExpression = null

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
    loading.value = false
  }
}

function onPointerDown(): void {
  if (!props.enableClickReaction || !currentRoot) return
  reactionExpression = 'surprised'
  reactionTimer = 0.65
  blinkProgress = 0
  emit('avatarClick')
}

function playCue(kind: AvatarCueKind): void {
  activeCue = { kind, startedAt: performance.now() }
  cueExpression = CUE_SPECS[kind].expression ?? null
}

function clearCue(): void {
  activeCue = null
  cueExpression = null
}

/** 每帧在 mixer 之后叠加：VMD 动画不会盖掉表情 / 嘴型 / cue。 */
function applyAnimations(delta: number): void {
  if (!currentRoot) return

  // 基础表情缓动
  for (const key of Object.keys(expressionWeights) as AvatarExpression[]) {
    const target = key === activeExpression && activeExpression !== 'neutral'
      ? activeExpressionWeight
      : 0
    expressionWeights[key] += (target - expressionWeights[key]) * 0.08
  }
  const override = reactionExpression ?? cueExpression
  for (const key of Object.keys(expressionWeights) as AvatarExpression[]) {
    if (key === 'neutral') continue
    const aliases = EXPRESSION_MORPHS[key]
    const weight = key === override
      ? (key === reactionExpression ? 0.75 : 0.8)
      : expressionWeights[key] * (override ? 0.15 : 1)
    setMorph(aliases, weight)
  }

  // 眨眼：150ms smoothstep，带随机间隔
  if (blinkProgress < 0) {
    if (clockElapsed >= nextBlinkAt) blinkProgress = 0
  } else {
    blinkProgress += delta / 0.15
    const t = blinkProgress < 0.5
      ? blinkProgress * 2
      : Math.max(0, (1 - blinkProgress) * 2)
    setMorph(BLINK_MORPHS, t * t * (3 - 2 * t))
    if (blinkProgress >= 1) {
      blinkProgress = -1
      nextBlinkAt = clockElapsed + 2 + Math.random() * 4
    }
  }

  setMorph(MOUTH_MORPHS, mouthIntensity)

  if (reactionTimer > 0) {
    reactionTimer -= delta
    if (reactionTimer <= 0) reactionExpression = null
  }

  // 骨骼：有 VMD 时叠加在动画之上；没有时用基准欧拉角 + 呼吸/跟随。
  const head = getBone(['頭', 'head'])
  const neck = getBone(['首', 'neck'])
  const upper = getBone(['上半身', 'upperbody'])
  let cueYaw = 0
  let cuePitch = 0
  if (activeCue) {
    const elapsed = performance.now() - activeCue.startedAt
    if (elapsed >= CUE_DURATION_MS) clearCue()
    else {
      const cueEnv = Math.sin(Math.PI * (elapsed / CUE_DURATION_MS))
      const spec = CUE_SPECS[activeCue.kind]
      cueYaw = spec.yaw * cueEnv
      cuePitch = spec.pitch * cueEnv
    }
  }

  const followX = props.enableBodyFollow ? gazeX * 0.12 : 0
  const followY = props.enableBodyFollow ? gazeY * 0.08 : 0
  const breath = Math.sin(clockElapsed * 1.1) * 0.018

  const applyBone = (bone: THREE.Bone | null, yaw: number, pitch: number) => {
    if (!bone) return
    bone.rotation.y += yaw
    bone.rotation.x += pitch
    lastBoneOffset.set(bone, { yaw, pitch })
  }
  applyBone(head, followX + cueYaw, followY + cuePitch)
  applyBone(neck, (followX + cueYaw) * 0.35, (followY + cuePitch) * 0.3)
  applyBone(upper, followX * 0.2, breath)

  if (props.enableGazeControl) {
    const eyeYaw = gazeX * 0.12
    const eyePitch = gazeY * 0.08
    applyBone(getBone(['左目', 'lefteye']), eyeYaw, eyePitch)
    applyBone(getBone(['右目', 'righteye']), eyeYaw, eyePitch)
  }
}

function onFrame(delta: number): void {
  if (!currentRoot) return
  clockElapsed += delta
  revertBoneOffsets()
  mixer?.update(delta)
  applyAnimations(delta)
  if (props.autoRotate) {
    spinAngle += delta * 0.35
    applySceneRotation()
  }
}

const updateMouthMorph = (intensity: number): void => {
  mouthIntensity = Math.max(0, Math.min(1, intensity))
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
    if (!url || !root) return
    mixer?.stopAllAction()
    mixer = null
    void loadMotion(root, url)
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
      lipSyncEngine.startElementAnalysis(audio, (intensity: number) => {
        updateMouthMorph(intensity)
      })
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
  disposeModel()
  scene = null
})

defineExpose({
  vrm: () => null,
  updateMouthMorph,
  updateMorph: updateMouthMorph,
  setExpression: (expression: AvatarExpression, weight = props.expressionWeight) => {
    activeExpression = expression
    activeExpressionWeight = Math.max(0, Math.min(1, weight))
  },
  getExpression: () => activeExpression,
  playCue,
  getActiveCue: () => activeCue?.kind ?? null,
  updateGazePosition: (x: number, y: number) => {
    gazeX = Math.max(-1, Math.min(1, (x - 0.5) * 2))
    gazeY = Math.max(-1, Math.min(1, (0.5 - y) * 2))
  },
  clearGazeMouse: () => {
    gazeX = 0
    gazeY = 0
  },
  updateInputState: (focused: boolean, hasContent: boolean) => {
    inputFocused = focused
    inputHasContent = hasContent
  },
  getGazeMode: () => {
    if (inputFocused) return inputHasContent ? 'typing' : 'thinking'
    return gazeX || gazeY ? 'mouse' : 'idle'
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

.loading-spinner {
  width: 22px;
  height: 22px;
  border: 2px solid rgba(255, 255, 255, 0.25);
  border-top-color: #fff;
  border-radius: 50%;
  animation: mmd-spin 0.9s linear infinite;
  margin-right: 8px;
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
