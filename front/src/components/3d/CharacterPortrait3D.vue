<template>
  <div
    ref="portraitRef"
    class="character-portrait-3d"
    :class="{ 'is-popout': popOut && use3d }"
    :style="boxStyle"
    @mousemove="onMouseMove"
    @mouseleave="onMouseLeave"
  >
    <template v-if="use3d">
      <!-- 脚下柔光：把角色"焊"在卡片上，不然无框之后会有漂浮感 -->
      <div v-if="popOut" class="portrait-halo" aria-hidden="true" />

      <div class="portrait-stage" :class="{ 'is-popout': popOut }" :style="stageStyle">
        <VRMAvatar
          v-if="!activeIsMmd"
          ref="avatarRef"
          :model-url="activeModelUrl"
          :width="canvasWidth"
          :height="canvasHeight"
          :transparent="popOut"
          :background="popOut ? 'transparent' : '#16162a'"
          :enable-controls="enableControls"
          :expression="expression"
          :expression-weight="expressionWeight"
          :enable-gaze-control="enableGazeControl"
          :enable-body-follow="enableBodyFollow"
          :framing="framing"
          :model-scale="render.scale"
          :rotation-y="render.rotationY"
          :camera-padding="cameraPadding"
          :camera-fov="render.cameraFov"
          :auto-rotate="render.autoRotate"
          @load-error="onLoadError"
          @model-loaded="onModelLoaded"
          @avatar-click="emit('avatarClick')"
        />
        <!-- MMD 没有 VRM 的 expressionManager/humanoid，走独立组件但暴露同一组方法 -->
        <MmdAvatar
          v-else
          ref="avatarRef"
          :model-url="activeModelUrl"
          :mmd="modelConfig?.mmd ?? null"
          :width="canvasWidth"
          :height="canvasHeight"
          :transparent="popOut"
          :background="popOut ? 'transparent' : '#16162a'"
          :enable-controls="enableControls"
          :expression="expression"
          :expression-weight="expressionWeight"
          :enable-gaze-control="enableGazeControl"
          :enable-body-follow="enableBodyFollow"
          :framing="framing"
          :model-scale="render.scale"
          :rotation-y="render.rotationY"
          :camera-padding="cameraPadding"
          :camera-fov="render.cameraFov"
          :auto-rotate="render.autoRotate"
          @load-error="onLoadError"
          @model-loaded="onModelLoaded"
          @avatar-click="emit('avatarClick')"
        />
      </div>
    </template>

    <div
      v-else
      class="static-portrait"
      :style="{ background: staticAvatar ? 'transparent' : gradient }"
    >
      <img
        v-if="staticAvatar"
        :src="staticAvatar"
        class="static-img"
        alt="角色头像"
      />
      <span v-else class="static-initial">{{ initial }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import VRMAvatar from './VRMAvatar.vue'
import MmdAvatar from './MmdAvatar.vue'
import {
  isWebGLAvailable,
  resolveModelRender,
  resolveExpression,
  computePopOutStage,
  DEFAULT_VRM_URL,
  type Framing,
} from '@/utils/avatar3d'
import type { Model3DConfig } from '@/types/api'
import type { AvatarCueKind } from '@/utils/avatarCue'
import { subscribeTtsLipSync, subscribeTtsLipSyncFrame } from '@/services/webrtcService'
import type { LipSyncFrame } from '@/services/webrtcService'
import {
  getCharacterAvatarUrl,
  getCharacterGradient,
  getCharacterInitial,
} from '@/utils/character'

interface Props {
  characterId?: string
  characterName?: string
  avatar?: string
  /** @deprecated 旧字段，改用 modelConfig */
  vrmModel?: string
  /** 后端角色配置里的 3D 模型配置（model3d） */
  modelConfig?: Model3DConfig | null
  favorability?: number
  /** 角色当前心情（character_state.mood，如「开心」「生气」）；优先于好感度驱动表情 */
  mood?: string
  width?: number
  height?: number
  /** 同一时刻只应有一个订阅者 */
  enableCallLipSync?: boolean
  /** 启用智能注视（鼠标跟随 + 输入注视） */
  enableGazeControl?: boolean
  /** 启用鼠标旋转/缩放控制 */
  enableControls?: boolean
  /** 鼠标在角色区域内时上半身轻微跟随 */
  enableBodyFollow?: boolean
  /** 输入框状态 */
  inputState?: {
    focused: boolean
    hasContent: boolean
  }
  /**
   * 无框浮出：去掉深色底 / 圆角 / 裁切，把画布放大并底部锚定，
   * 让人物溢出卡片边界，看起来是"站在卡片上"而不是"被框住"。
   * 只在 3D 真正渲染时生效；降级成静态头像时仍然是有边框的头像块。
   */
  popOut?: boolean
  /** 取景方式：full = 全身；bust = 半身特写 */
  framing?: Framing
  /**
   * 角色是否在"思考"（AI 正在生成回复）。
   * 思考时视线离开用户看向斜上方，比"边想边盯着你"更像真人。
   */
  thinking?: boolean
  /**
   * 角色是否在"说话"（TTS 播放中）。
   * 说话时视线固定看着对方，不随机扫视 —— 真人说话会把注意力放回听者身上。
   */
  speaking?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  characterId: 'default',
  characterName: '',
  avatar: '',
  vrmModel: '',
  modelConfig: null,
  // 不传好感度时，表情跟随模型配置的 default_expression
  favorability: undefined,
  mood: '',
  width: 140,
  height: 180,
  enableCallLipSync: false,
  enableGazeControl: false,
  enableControls: true,
  enableBodyFollow: true,
  inputState: () => ({ focused: false, hasContent: false }),
  popOut: true,
  framing: 'full',
  thinking: false,
  speaking: false,
})

const emit = defineEmits<{
  /** 角色被点击 */
  avatarClick: []
}>()

/** 两个 Avatar 组件对外暴露同一组方法；只声明真正用到的部分。 */
interface AvatarHandle {
  updateMouthMorph: (intensity: number) => void
  /** 只有 MMD 分支消费；VRM 走纯响度，不需要频谱。 */
  updateLipFrame?: (frame: LipSyncFrame) => void
  playCue?: (kind: AvatarCueKind) => void
  updateGazePosition?: (x: number, y: number) => void
  clearGazeMouse?: () => void
  updateInputState?: (focused: boolean, hasContent: boolean) => void
  setThinking?: (thinking: boolean) => void
  setSpeaking?: (speaking: boolean) => void
  getAnimationState?: () => {
    motion: string
    hasMotion: boolean
    idleWeight: number
    viseme: string
    cue: string | null
  }
}

const avatarRef = ref<AvatarHandle | null>(null)
const webglOk = ref(false)
const useStatic = ref(false)
const activeModelUrl = ref(DEFAULT_VRM_URL)
/** 实际在渲染的组件类型；MMD 加载失败回退 demo 时必须切回 VRMAvatar。 */
const activeIsMmd = ref(false)

const boxStyle = computed(() => ({
  width: `${props.width}px`,
  height: `${props.height}px`,
}))

/** 浮出画布的尺寸 / 溢出量（纯函数，见 utils/avatar3d.computePopOutStage） */
const stage = computed(() =>
  computePopOutStage({ width: props.width, height: props.height, popOut: props.popOut }),
)

const canvasWidth = computed(() => stage.value.canvasWidth)
const canvasHeight = computed(() => stage.value.canvasHeight)

/** 浮出时取景留白要乘一个系数，让角色在放大后的画布里填得更满 */
const cameraPadding = computed(() => render.value.cameraPadding * stage.value.framingScale)

/** 浮出时把画布从文档流里拿出来，底部锚定 + 水平居中，才能溢出槽位 */
const stageStyle = computed(() => {
  if (!stage.value.popOut) return undefined
  return {
    width: `${stage.value.canvasWidth}px`,
    height: `${stage.value.canvasHeight}px`,
    bottom: `${-stage.value.bottomOffset}px`,
  }
})

const preferredModelUrl = computed(() =>
  resolveModelRender({
    vrm_model: props.vrmModel || undefined,
    model3d: props.modelConfig ?? null,
  }).url,
)

/** 后端配置解析出的渲染参数（缩放 / 旋转 / 取景 / 自动旋转） */
const render = computed(() =>
  resolveModelRender({
    vrm_model: props.vrmModel || undefined,
    model3d: props.modelConfig ?? null,
  }),
)

/** 是否在用内置 demo 模型（MMD 加载失败回退后也算） */
const isFallbackModel = computed(() => activeModelUrl.value === DEFAULT_VRM_URL)

/** 表情解析：心情优先 → 好感度 → 模型配置的默认表情 */
const resolvedExpression = computed(() =>
  resolveExpression({
    mood: props.mood,
    favorability: typeof props.favorability === 'number' ? props.favorability : null,
    defaultExpression: render.value.defaultExpression,
  }),
)
const expression = computed(() => resolvedExpression.value.expression)
const expressionWeight = computed(() => resolvedExpression.value.weight)

const staticAvatar = computed(() => getCharacterAvatarUrl(props.avatar))
const gradient = computed(() => getCharacterGradient(props.characterId))
const initial = computed(() => getCharacterInitial(props.characterName || '?'))

const use3d = computed(() => webglOk.value && !useStatic.value)

// 鼠标位置追踪 → 驱动 GazeController
const portraitRef = ref<HTMLDivElement>()

function onMouseMove(e: MouseEvent) {
  if (!props.enableGazeControl || !use3d.value) return
  const el = portraitRef.value
  if (!el) return

  const rect = el.getBoundingClientRect()
  const x = (e.clientX - rect.left) / rect.width
  const y = (e.clientY - rect.top) / rect.height

  avatarRef.value?.updateGazePosition?.(x, y)
}

function onMouseLeave() {
  if (!props.enableGazeControl || !use3d.value) return
  avatarRef.value?.clearGazeMouse?.()
}

// 输入状态传递
watch(() => props.inputState, (state) => {
  if (!props.enableGazeControl || !use3d.value) return
  avatarRef.value?.updateInputState?.(state.focused, state.hasContent)
}, { deep: true })

// 思考注视：AI 生成回复期间视线离开用户，比"边想边盯着你"更像真人。
// 即使没开 enableGazeControl 也传下去 —— 这是"角色在思考"的表演，不是鼠标跟随。
watch(() => props.thinking, (value) => {
  if (!use3d.value) return
  avatarRef.value?.setThinking?.(value)
}, { immediate: true })

// 说话时看对方：TTS 播放期间视线固定，不随机扫视。
watch(() => props.speaking, (value) => {
  if (!use3d.value) return
  avatarRef.value?.setSpeaking?.(value)
}, { immediate: true })

function resetModelUrl() {
  const fmt = props.modelConfig?.format?.toLowerCase()
  activeIsMmd.value = render.value.isFallback === false && (fmt === 'pmx' || fmt === 'pmd')
  activeModelUrl.value = preferredModelUrl.value
  useStatic.value = false
}

function onLoadError() {
  if (activeModelUrl.value !== DEFAULT_VRM_URL) {
    activeModelUrl.value = DEFAULT_VRM_URL
    activeIsMmd.value = false
    return
  }
  useStatic.value = true
}

function onModelLoaded() {
  useStatic.value = false
  // 组件挂载时 thinking 可能已经是 true（watch immediate 早于 ref 就绪），
  // 模型加载完成后补一次，确保思考状态不丢。
  avatarRef.value?.setThinking?.(props.thinking)
  avatarRef.value?.setSpeaking?.(props.speaking)
}

let unsubLipSync: (() => void) | null = null
let unsubLipFrame: (() => void) | null = null

function bindLipSync(enabled: boolean) {
  unsubLipSync?.()
  unsubLipSync = null
  unsubLipFrame?.()
  unsubLipFrame = null
  if (!enabled) return
  unsubLipSync = subscribeTtsLipSync((intensity) => {
    avatarRef.value?.updateMouthMorph(intensity)
  })
  // 数值回调先到（关闭频谱时也能张嘴），帧回调后到并覆盖亮度。
  unsubLipFrame = subscribeTtsLipSyncFrame((frame) => {
    avatarRef.value?.updateLipFrame?.(frame)
  })
}

watch(preferredModelUrl, () => resetModelUrl(), { immediate: true })

watch(
  () => [props.enableCallLipSync, use3d.value] as const,
  ([lip, ok]) => bindLipSync(!!lip && ok),
  { immediate: true },
)

onMounted(() => {
  webglOk.value = isWebGLAvailable()
})

onBeforeUnmount(() => {
  unsubLipSync?.()
  unsubLipSync = null
  unsubLipFrame?.()
  unsubLipFrame = null
})

defineExpose({
  updateMouthMorph: (intensity: number) => {
    avatarRef.value?.updateMouthMorph(intensity)
  },
  /** 括号动作 → 临时表演（上层拿到的就是这个句柄） */
  playCue: (kind: AvatarCueKind) => avatarRef.value?.playCue?.(kind),
  /** 供 UI / 测试判断是否在用内置 demo 模型 */
  isFallbackModel: () => isFallbackModel.value,
  /** 当前生效的模型 URL */
  activeModelUrl: () => activeModelUrl.value,
  /** 当前表情与来源（供 UI / 测试断言） */
  currentExpression: () => resolvedExpression.value,
  /** MMD 动作 / 表情状态（供真浏览器验收；VRM 分支没有则为空对象） */
  animationState: () => avatarRef.value?.getAnimationState?.() ?? null,
})
</script>

<style scoped>
.character-portrait-3d {
  position: relative;
  margin: 0 auto;
  border-radius: 24px;
  overflow: hidden;
  box-shadow: 0 8px 32px rgba(123, 92, 255, 0.3);
  flex-shrink: 0;
}

/*
 * 无框浮出：槽位本身不再画任何东西（无底色 / 无圆角裁切 / 无外阴影），
 * 只保留尺寸用于占位，真正的角色由 .portrait-stage 溢出渲染。
 * overflow 必须放开，否则父级一裁切，"浮出"立刻退回"框里"。
 */
.character-portrait-3d.is-popout {
  border-radius: 0;
  overflow: visible;
  box-shadow: none;
  background: transparent;
  z-index: 2;
}

.portrait-stage {
  width: 100%;
  height: 100%;
}

.portrait-stage.is-popout {
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  z-index: 2;
}

/* 脚下柔光：无框之后角色容易显得飘，用一层暖紫光晕把重心压回卡片 */
.portrait-halo {
  position: absolute;
  left: 50%;
  bottom: -10px;
  width: 150%;
  height: 55%;
  transform: translateX(-50%);
  background: radial-gradient(
    ellipse at 50% 62%,
    rgba(123, 92, 255, 0.28) 0%,
    rgba(123, 92, 255, 0.1) 45%,
    transparent 74%
  );
  filter: blur(4px);
  pointer-events: none;
  z-index: 1;
}

.character-portrait-3d :deep(.vrm-avatar-container) {
  width: 100% !important;
  height: 100% !important;
}

/* 非浮出模式仍然要把内层画布的圆角压平，避免双层圆角 */
.character-portrait-3d:not(.is-popout) :deep(.three-scene-container),
.character-portrait-3d:not(.is-popout) :deep(.three-canvas) {
  border-radius: 0;
}

.static-portrait {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.static-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.static-initial {
  font-size: 64px;
  font-weight: 800;
  color: rgba(255, 255, 255, 0.9);
  text-shadow: 0 2px 12px rgba(0, 0, 0, 0.3);
}
</style>
