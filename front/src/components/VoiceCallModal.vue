<template>
  <Teleport to="body">
    <div class="modal-overlay" @click.self="close">
      <div
        class="voice-modal"
        :class="{
          dragging: dragState.dragging && !immersive,
          immersive,
        }"
        :style="immersive ? undefined : { transform: 'translate(' + dragState.offsetX + 'px, ' + dragState.offsetY + 'px)' }"
      >
        <!-- 拖动条：沉浸模式铺满视口，没有"拖动"概念（仍保留标题/切换/关闭） -->
        <div
          class="drag-handle"
          :class="{ 'drag-handle--static': immersive }"
          @mousedown.prevent="!immersive && onDragStart($event)"
        >
          <span v-if="!immersive" class="drag-dots">⋮⋮</span>
          <span class="drag-title">
            <span class="drag-icon">🎙️</span> 语音通话
          </span>
          <!-- 形态切换：沉浸 ⇄ 紧凑 -->
          <button
            class="view-toggle"
            :title="immersive ? '切回小窗（可边走边聊）' : '全屏沉浸（3D 角色铺满页面）'"
            @click="immersive = !immersive"
          >
            {{ immersive ? '⊡ 小窗' : '⛶ 全屏' }}
          </button>
          <button class="close-btn" @click="close" title="挂断并关闭">✕</button>
        </div>

        <!-- 通话主角：浮出式大立绘（无深色框，头顶贴着拖动条下沿） -->
        <div class="modal-header-compact">
          <CharacterPortrait3D
            ref="callPortrait"
            class="portrait-stage-3d"
            :character-id="character?.id || store.currentCharacterId || 'default'"
            :character-name="character?.name || store.characterName"
            :avatar="character?.avatar || store.character?.avatar"
            :model-config="character?.model3d || store.character?.model3d"
            :favorability="store.favorability"
            :mood="store.mood"
            :enable-call-lip-sync="true"
            :enable-gaze-control="true"
            :thinking="callPhase === 'thinking'"
            :speaking="callPhase === 'speaking'"
            :pop-out="true"
            :width="portraitSize.width"
            :height="portraitSize.height"
          />
          <div class="char-meta">
            <span class="char-name">{{ character?.name || 'AI角色' }}</span>
            <span class="status-dot" :class="{ active: isConnected }"></span>
            <span class="status-text-sm" :class="phaseClass">{{ getConnectionText() }}</span>
            <span class="call-duration-sm">{{ formatDuration(callDuration) }}</span>
          </div>
        </div>

        <!-- 音频可视化（紧凑） -->
        <div class="audio-viz-compact">
          <div
            v-for="(level, index) in (isConnected ? audioLevels : Array(6).fill(5))"
            :key="index"
            class="audio-bar-sm"
            :style="{ height: `${Math.max(4, isConnected ? level : 5)}%` }"
          ></div>
        </div>

        <!-- 对话记录（紧凑） -->
        <div class="transcript-area-sm" ref="transcriptEl">
          <div v-if="transcript.length === 0 && !isAiThinking && !interimText" class="transcript-empty">
            说话即可开始对话...
          </div>
          <div v-for="(item, idx) in transcript" :key="idx" class="ts-line" :class="`ts-${item.role}`">
            <template v-if="item.role === 'status'">
              <span class="ts-status">{{ item.text }}</span>
            </template>
            <template v-else>
              <span class="ts-text">{{ item.text }}</span>
            </template>
          </div>
          <div v-if="isAiThinking" class="ts-line ts-assistant">
            <span class="ts-text thinking">思考中...</span>
          </div>
          <div v-if="interimText" class="ts-line ts-user interim">
            <span class="ts-text">{{ interimText }}</span>
          </div>
        </div>

        <!-- 错误提示 -->
        <div v-if="error" class="error-bar">
          <span class="error-msg" @click="clearError">{{ error }}</span>
        </div>

        <!-- 通话控制（紧凑） -->
        <div class="controls-bar">
          <button
            class="ctrl-btn"
            :class="{ active: isMuted }"
            :title="isMuted ? '取消静音' : '静音'"
            @click="toggleMute"
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" />
              <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
              <line x1="12" y1="19" x2="12" y2="22" />
              <!-- 静音时才划掉，给出明确状态反馈 -->
              <line v-if="isMuted" x1="3" y1="3" x2="21" y2="21" />
            </svg>
          </button>

          <button class="ctrl-btn end-btn-sm" @click="toggleVoiceCall" title="挂断">
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <!-- 话筒图标旋转 135° = 经典的「挂断」姿态 -->
              <g transform="rotate(135 12 12)">
                <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z" />
              </g>
            </svg>
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch, nextTick, reactive } from 'vue'
import { useChatStore } from '@/stores/chatStore'
import { useVoiceCallStore } from '@/stores/voiceCallStore'
import {
  webrtcService,
  playTtsAudio,
  type VoiceServerMessage,
} from '@/services/webrtcService'
import type { Character } from '@/types/api'
import CharacterPortrait3D from '@/components/3d/CharacterPortrait3D.vue'
import { scheduleAvatarCues, type AvatarCueHandle } from '@/utils/avatarCuePlayer'

interface Props {
  character?: Partial<Character> | null
}

/**
 * Web Speech API 的最小接口。TS 的 DOM lib 对 `webkitSpeechRecognition` 没有声明，
 * 所以这里自己声明用到的成员 —— 比 `any` 好，至少拼错成员名会报错。
 */
interface SpeechRecognitionAlternative {
  transcript: string
}
interface SpeechRecognitionResult {
  isFinal: boolean
  [index: number]: SpeechRecognitionAlternative
}
interface SpeechRecognitionResultList {
  length: number
  [index: number]: SpeechRecognitionResult
}
interface SpeechRecognitionResultEvent {
  resultIndex: number
  results: SpeechRecognitionResultList
}
interface SpeechRecognitionErrorEvent {
  error: string
}
interface SpeechRecognitionLike {
  lang: string
  continuous: boolean
  interimResults: boolean
  maxAlternatives: number
  onresult: ((e: SpeechRecognitionResultEvent) => void) | null
  onerror: ((e: SpeechRecognitionErrorEvent) => void) | null
  onend: (() => void) | null
  start(): void
  abort(): void
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike

interface TranscriptItem {
  role: 'user' | 'assistant' | 'status'
  text: string
  time: number
}

defineProps<Props>()
const emit = defineEmits(['close'])

const store = useChatStore()
const voiceCallStore = useVoiceCallStore()

// 通话里的括号动作同样交给 3D 演（和聊天页共用排期逻辑）
const callPortrait = ref<AvatarCueHandle | null>(null)
let cancelCues: (() => void) | null = null

function playCuesForText(text: string): void {
  cancelCues?.()
  cancelCues = scheduleAvatarCues(text, () => callPortrait.value)
}

/**
 * 沉浸模式（2026-11-18）：3D 角色铺满整页通话，而不是挤在 280px 小窗里。
 * 默认开 —— 用户要的就是"弹出在整个页面和我交流"；可一键切回紧凑小窗。
 * 用 ref 而非 store：这是**本组件的外观偏好**，不该污染通话状态。
 */
const immersive = ref(true)

/** 视口尺寸（响应式，供沉浸模式算 3D 画布大小） */
const viewport = reactive({ w: window.innerWidth, h: window.innerHeight })
const onResize = () => {
  viewport.w = window.innerWidth
  viewport.h = window.innerHeight
}

/**
 * 3D 立绘尺寸。沉浸模式按视口取一个"足够大但不顶破"的尺寸：
 * - 宽度 ≈ 视口一半（最高 660px），留出右侧对话/控制的空间
 * - 高度 ≈ 视口 78%（最高 820px），底部给对话条留位置
 * popOut=true 时画布还会 ×1.34 并向上溢出，所以这里给的是**槽位**尺寸。
 */
const portraitSize = computed(() => {
  if (!immersive.value) return { width: 120, height: 150 }
  return {
    width: Math.round(Math.min(660, Math.max(360, viewport.w * 0.46))),
    height: Math.round(Math.min(820, Math.max(480, viewport.h * 0.78))),
  }
})

// 通话状态（从store获取）
const isConnected = computed(() => voiceCallStore.isConnected)
const isCalling = computed(() => voiceCallStore.isCalling)
const isMuted = computed(() => voiceCallStore.isMuted)
const callDuration = computed(() => voiceCallStore.callDuration)
const audioLevels = ref(Array(12).fill(0))
const error = computed(() => voiceCallStore.error)

// 对话记录
const transcript = ref<TranscriptItem[]>([])
const transcriptEl = ref<HTMLElement | null>(null)
// isAiThinking 统一走 store（供 callPhase 状态指示 + 打断判断使用）
const isAiThinking = computed({
  get: () => voiceCallStore.isAiThinking,
  set: (v: boolean) => { voiceCallStore.isAiThinking = v },
})
const callPhase = computed(() => voiceCallStore.callPhase)
const isAiSpeaking = computed(() => voiceCallStore.isAiSpeaking)

// 语音识别
let recognition: SpeechRecognitionLike | null = null
const isRecognizing = ref(false)
const interimText = ref('')
// 缓冲：合并短停顿的连续语音
let speechBuffer = ''
let speechFlushTimer: ReturnType<typeof setTimeout> | null = null

// ---- 语音识别 ----

function initSpeechRecognition() {
  // webkitSpeechRecognition 不在 TS 的 DOM lib 里，用显式断言拿（比 any 安全）
  const speechWindow = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor
    webkitSpeechRecognition?: SpeechRecognitionCtor
  }
  const SpeechRecognition = speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition
  if (!SpeechRecognition) {
    console.warn('[Voice Modal] 浏览器不支持语音识别')
    return
  }

  console.log('[Voice Modal] 初始化语音识别 (lang=zh-CN)')
  recognition = new SpeechRecognition()
  recognition.lang = 'zh-CN'
  recognition.continuous = true
  recognition.interimResults = true
  recognition.maxAlternatives = 1

  recognition.onresult = (event: SpeechRecognitionResultEvent) => {
    let finalText = ''
    let interim = ''
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i]
      const alternative = result?.[0]
      if (!result || !alternative) continue
      if (result.isFinal) {
        finalText += alternative.transcript
      } else {
        interim += alternative.transcript
      }
    }
    if (interim) {
      interimText.value = interim
    }

    if (finalText.trim()) {
      // 缓冲机制：暂停 1.5s 内继续说话则合并，否则发送
      speechBuffer += finalText.trim()
      console.log('[Voice Modal] 识别片段: "%s", 缓冲: "%s"', finalText.trim(), speechBuffer)

      // 重置发送计时器
      if (speechFlushTimer) clearTimeout(speechFlushTimer)
      speechFlushTimer = setTimeout(() => {
        const combined = speechBuffer.trim()
        if (combined) {
          console.log('[Voice Modal] 发送合并文本: "%s"', combined)
          addTranscript('user', combined)
          webrtcService.sendTextMessage(combined)
          isAiThinking.value = true
        }
        speechBuffer = ''
        speechFlushTimer = null
      }, 1500)
    }
  }

  recognition.onerror = (event: SpeechRecognitionErrorEvent) => {
    console.warn('[Voice Modal] 语音识别错误:', event.error)
    if (event.error === 'no-speech' || event.error === 'aborted') {
      if (isRecognizing.value && recognition) {
        try { recognition.start() } catch (_) { /* ignore */ }
      }
    }
  }

  recognition.onend = () => {
    console.log('[Voice Modal] 语音识别 onend, isRecognizing=%s', isRecognizing.value)
    if (isRecognizing.value) {
      setTimeout(() => {
        try { recognition?.start() } catch (_) { /* ignore */ }
      }, 200)
    }
  }
}

function startRecognition() {
  if (!recognition) initSpeechRecognition()
  if (!recognition) return
  isRecognizing.value = true
  try {
    recognition.start()
    console.log('语音识别已启动')
  } catch (_) {
    // 可能已经在运行
    isRecognizing.value = true
  }
}

function stopRecognition() {
  isRecognizing.value = false
  interimText.value = ''
  // 清空缓冲（不发送未完成的内容）
  speechBuffer = ''
  if (speechFlushTimer) { clearTimeout(speechFlushTimer); speechFlushTimer = null }
  if (recognition) {
    try { recognition.abort() } catch (_) { /* ignore */ }
  }
}

// ---- 对话记录 ----

function addTranscript(role: 'user' | 'assistant' | 'status', text: string) {
  transcript.value.push({ role, text, time: Date.now() })
  nextTick(() => {
    if (transcriptEl.value) {
      transcriptEl.value.scrollTop = transcriptEl.value.scrollHeight
    }
  })
}

function setupMessageHandler() {
  console.log('[Voice Modal] 设置消息回调')
  webrtcService.setOnMessage((message: VoiceServerMessage) => {
    console.log('[Voice Modal] onMessage:', message.type)
    if (message.type === 'response') {
      console.log('[Voice Modal] ← AI 回复: "%s"', message.text?.substring(0, 80))
      isAiThinking.value = false
      if (message.text) {
        addTranscript('assistant', message.text)
        playCuesForText(message.text)
        // 同步到主聊天界面
        store.refreshAll()
      }
    } else if (message.type === 'conversation_started') {
      console.log('[Voice Modal] conversation_started success=%s', message.success)
      if (message.success) {
        addTranscript('status', '对话已开始，请说话...')
        startRecognition()
      } else {
        addTranscript('status', '对话初始化失败，请重试')
      }
    } else if (message.type === 'tts_audio') {
      console.log('[Voice Modal] ← TTS 音频 (%d chars)', message.audio?.length || 0)
      if (message.audio) {
        playTtsAudio(message.audio)
      }
    } else if (message.type === 'call_ended') {
      console.log('[Voice Modal] 通话已结束')
    } else if (message.type === 'interrupted') {
      console.log('[Voice Modal] 已打断 AI 播放')
      addTranscript('status', '（已打断，请说…）')
      isAiThinking.value = false
    } else if (message.type === 'connection_state') {
      console.log('[Voice Modal] 连接状态: %s', message.state)
    } else if (message.type === 'error') {
      console.error('[Voice Modal] 服务器错误:', message.message)
      isAiThinking.value = false
      addTranscript('status', `错误: ${message.message || '未知错误'}`)
    }
  })
}

// ---- 拖动 ----

const dragState = reactive({
  dragging: false,
  startX: 0,
  startY: 0,
  offsetX: 0,
  offsetY: 0,
})

function onDragStart(e: MouseEvent) {
  dragState.dragging = true
  dragState.startX = e.clientX - dragState.offsetX
  dragState.startY = e.clientY - dragState.offsetY
  document.addEventListener('mousemove', onDragMove)
  document.addEventListener('mouseup', onDragEnd)
}

function onDragMove(e: MouseEvent) {
  if (!dragState.dragging) return
  dragState.offsetX = e.clientX - dragState.startX
  dragState.offsetY = e.clientY - dragState.startY
}

function onDragEnd() {
  dragState.dragging = false
  document.removeEventListener('mousemove', onDragMove)
  document.removeEventListener('mouseup', onDragEnd)
}

// ---- 方法 ----

const close = async () => {
  // 先刷出缓冲区中未发送的语音
  if (speechBuffer.trim() && speechFlushTimer) {
    clearTimeout(speechFlushTimer)
    addTranscript('user', speechBuffer.trim())
    webrtcService.sendTextMessage(speechBuffer.trim())
    isAiThinking.value = true
    speechBuffer = ''
    speechFlushTimer = null
  }
  stopRecognition()
  if (voiceCallStore.isCalling) {
    await voiceCallStore.endCall()
  }
  emit('close')
}

const toggleMute = () => {
  voiceCallStore.toggleMute()
}

const toggleVoiceCall = async () => {
  close()
}

const formatDuration = (seconds: number) => {
  const mins = Math.floor(seconds / 60)
  const secs = seconds % 60
  return `${mins}:${secs.toString().padStart(2, '0')}`
}


const getConnectionText = () => {
  if (error.value) return '连接失败'
  if (isCalling.value && !isConnected.value) return '连接中...'
  if (isConnected.value) {
    // 细分对话阶段
    const phase = callPhase.value
    if (phase === 'speaking') return '🔊 正在说话'
    if (phase === 'thinking') return '💭 思考中'
    if (phase === 'listening') return '🎧 聆听中'
    return '正在通话中'
  }
  return '准备连接'
}

const phaseClass = computed(() => `phase-${callPhase.value}`)

// 音频可视化
let interval: ReturnType<typeof setInterval>

const updateAudioLevels = () => {
  // AI 说话时可视化跟 AI 音量；否则跟用户麦克风音量（直观反映"现在谁在说"）
  const currentLevel = isAiSpeaking.value
    ? voiceCallStore.audioLevel
    : (isMuted.value ? 0 : voiceCallStore.micLevel)
  audioLevels.value = audioLevels.value.map((_, index) => {
    const wave = Math.sin(Date.now() / 200 + index * 0.5)
    const level = currentLevel * (0.5 + wave * 0.5)
    return Math.min(100, Math.floor(level))
  })
}


const clearError = () => {
  voiceCallStore.clearError()
}

watch(error, (newError) => {
  if (newError) {
    console.error('Voice call error:', newError)
  }
})

// 监听连接成功 — 启动语音识别（仅首次）
let recognitionWasStarted = false
watch(isConnected, (connected) => {
  if (connected && !recognitionWasStarted) {
    recognitionWasStarted = true
    addTranscript('status', '对话已开始，请说话...')
    startRecognition()
  }
})

onMounted(() => {
  interval = setInterval(() => {
    updateAudioLevels()
  }, 100)

  // 立即注册消息回调（必须在 conversation_started 到达之前，否则会丢失）
  setupMessageHandler()
  window.addEventListener('resize', onResize)
})

onUnmounted(() => {
  clearInterval(interval)
  cancelCues?.()
  cancelCues = null
  stopRecognition()
  window.removeEventListener('resize', onResize)
  if (voiceCallStore.isCalling) {
    voiceCallStore.endCall()
  }
})
</script>

<style scoped>
.modal-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.4);
  z-index: 1000;
}

.voice-modal {
  position: fixed;
  top: 50%;
  left: 50%;
  width: 280px;
  background: rgba(25, 25, 45, 0.96);
  backdrop-filter: blur(12px);
  border-radius: var(--radius-xl);
  border: 1px solid rgba(255, 255, 255, 0.12);
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.5);
  overflow: hidden;
  z-index: 1001;
  margin-left: -140px;
  /* 角色立绘换大之后面板变高了（约 380–480px），居中用的负边距要跟着走 */
  margin-top: -215px;
  user-select: none;
}

.voice-modal.dragging { cursor: grabbing; }

.drag-handle {
  display: flex;
  align-items: center;
  padding: 6px 12px;
  background: rgba(255, 255, 255, 0.05);
  cursor: grab;
  gap: 8px;
}
.drag-handle:active { cursor: grabbing; }
.drag-dots { color: #666; font-size: 14px; letter-spacing: 2px; }
.drag-title { color: #999; font-size: 12px; flex: 1; }

.close-btn {
  width: 24px; height: 24px;
  border: none; border-radius: var(--radius-xs);
  background: rgba(255, 255, 255, 0.1);
  color: #e8e8f0;
  cursor: pointer; font-size: 14px;
  display: flex; align-items: center; justify-content: center;
}
.close-btn:hover { background: rgba(255, 255, 255, 0.25); }

.modal-header-compact {
  display: flex;
  flex-direction: column;
  align-items: center;
  /* 上内边距 22px 是算出来的：拖动条 36px 高，而浮出画布会向上溢出 45px，
     其中人物头顶距画布顶边约 24px —— 22 = 36 + 24 - 45 + 7，正好让头顶落在拖动条下沿。
     改角色尺寸或 POP_OUT_SCALE 时必须重新核对。 */
  padding: 22px 14px 6px;
  gap: 8px;
}

.portrait-stage-3d {
  flex-shrink: 0;
}

.char-meta {
  display: flex; align-items: center; gap: 6px;
  width: 100%; justify-content: center; min-width: 0;
  /* popOut 画布会向下溢出一点，留出间距别让状态文字贴着角色的脚 */
  margin-top: 10px;
}

.char-name-status {
  display: flex; align-items: center; gap: 6px;
  flex: 1; min-width: 0;
}
.char-name {
  color: #e8e8f0; font-size: 14px; font-weight: 600;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.status-dot { width: 7px; height: 7px; border-radius: 50%; background: #666; flex-shrink: 0; }
.status-dot.active { background: #4ade80; box-shadow: 0 0 6px #4ade80; }
.status-text-sm { color: #888; font-size: 11px; transition: color 0.2s ease; }
.status-text-sm.phase-listening { color: #6ee7b7; }
.status-text-sm.phase-thinking { color: #fde68a; }
.status-text-sm.phase-speaking { color: #c4b5fd; }
.call-duration-sm { color: #666; font-size: 12px; font-variant-numeric: tabular-nums; flex-shrink: 0; }

.audio-viz-compact {
  height: 32px; display: flex;
  align-items: flex-end; justify-content: center;
  gap: 3px; padding: 0 14px 4px;
}
.audio-bar-sm {
  width: 5px; background: linear-gradient(to top, #7b5cff, #ff6b9d);
  border-radius: 3px; min-height: 3px; flex-shrink: 0;
}

.transcript-area-sm {
  margin: 0 10px; max-height: 140px; min-height: 40px;
  overflow-y: auto; padding: 8px;
  background: rgba(0, 0, 0, 0.2); border-radius: var(--radius-md);
  display: flex; flex-direction: column; gap: 4px;
}
.transcript-area-sm::-webkit-scrollbar { width: 3px; }
.transcript-area-sm::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.1); border-radius: 2px;
}
.transcript-empty { color: #555; font-size: 12px; text-align: center; padding: 12px 0; }

.ts-line { animation: tsIn 0.2s ease; }
.ts-user .ts-text {
  background: rgba(123, 92, 255, 0.25);
  border-radius: var(--radius-sm) 8px 0 8px; margin-left: auto;
}
.ts-assistant .ts-text {
  background: rgba(255, 255, 255, 0.06);
  border-radius: var(--radius-sm) 8px 8px 0;
}
.ts-text {
  display: inline-block; padding: 4px 10px;
  color: #e0e0e0; font-size: 12px; line-height: 1.4;
  max-width: 90%; word-break: break-word;
}
.ts-text.thinking { opacity: 0.5; font-style: italic; }
.ts-status { color: #555; font-size: 11px; text-align: center; display: block; padding: 2px 0; }
.ts-line.interim .ts-text {
  opacity: 0.5;
  background: rgba(123, 92, 255, 0.1);
}
.ts-line.interim .ts-text::after {
  content: '▍';
  animation: blink-caret 1s step-end infinite;
  color: #a78bfa;
  margin-left: 2px;
}
@keyframes blink-caret {
  50% { opacity: 0; }
}

.error-bar {
  margin: 4px 10px; padding: 4px 10px;
  background: rgba(239, 68, 68, 0.15); border-radius: var(--radius-xs);
}
.error-msg { color: #f87171; font-size: 11px; cursor: pointer; }

.controls-bar {
  display: flex; align-items: center; justify-content: center;
  gap: 16px; padding: 10px 14px;
}
.ctrl-btn {
  width: 36px; height: 36px; border: none; border-radius: var(--radius-md);
  background: rgba(255, 255, 255, 0.08); color: #e8e8f0;
  cursor: pointer; display: flex; align-items: center; justify-content: center;
}
.ctrl-btn:hover { background: rgba(255, 255, 255, 0.15); }
.ctrl-btn.active { background: rgba(255, 107, 157, 0.3); }
.end-btn-sm {
  width: 48px; height: 48px; border-radius: var(--radius-lg);
  background: linear-gradient(135deg, #ff6b9d, #ff8e8e);
}
.end-btn-sm:hover { transform: scale(1.08); }

@keyframes tsIn {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: translateY(0); }
}

/* ============================================================
   沉浸模式（2026-11-18）：3D 角色铺满整页，对话/控制浮在下方。
   紧凑模式（280px 小窗）的样式全在上方，一行不改。
   ============================================================ */
.view-toggle {
  padding: 4px 10px;
  border-radius: var(--radius-pill);
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.06);
  color: var(--text-muted);
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.2s ease;
}
.view-toggle:hover {
  color: #fff;
  background: rgba(102, 126, 234, 0.25);
  border-color: rgba(167, 139, 250, 0.45);
}
.drag-icon { font-size: 13px; }

.voice-modal.immersive {
  /* 铺满视口：覆盖紧凑模式的 fixed 定位 / 280px 宽 / 负边距 / overflow */
  top: 0;
  left: 0;
  width: 100vw;
  height: 100vh;
  margin: 0;
  border: none;
  border-radius: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background:
    radial-gradient(ellipse 70% 55% at 50% 38%, rgba(102, 126, 234, 0.18) 0%, transparent 70%),
    linear-gradient(180deg, #0f0f23 0%, #16162e 60%, #1a1a2e 100%);
}

/* 沉浸模式顶部条：透明浮在 3D 光晕上，不再是不透明拖动条 */
.immersive .drag-handle {
  background: transparent;
  padding: 14px 22px;
  gap: 12px;
  z-index: 3;
  flex-shrink: 0;
}
.immersive .drag-title {
  color: var(--text-body);
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.5px;
}
/* 紧凑模式的拖动光标不能在沉浸态出现 */
.drag-handle--static { cursor: default; }

/* 3D 舞台占满剩余空间；角色底部锚定、头顶探出（popOut 机制照旧） */
.immersive .modal-header-compact {
  flex: 1;
  min-height: 0;
  display: grid;
  place-items: end center;
  padding: 0;
  gap: 0;
  position: relative;
  z-index: 1;
}
/* 立绘容器在沉浸态要脱离文档流底部锚定，画布才能向上溢出 */
.immersive .portrait-stage-3d {
  align-self: end;
  justify-self: center;
}

/* 状态信息移到**左上角**（标题下方、角色头部左侧空白）——
   原来 absolute bottom:8px 会浮在角色脚踝上，像踩着名牌。
   modal-header-compact 在沉浸态改 static，让这里的 absolute 相对 .voice-modal 定位。 */
.immersive .modal-header-compact { position: static; }
.immersive .char-meta {
  position: absolute;
  top: 58px;
  left: 24px;
  z-index: 4;
  width: auto;
  padding: 6px 14px;
  border-radius: var(--radius-pill);
  background: rgba(10, 10, 24, 0.55);
  backdrop-filter: blur(8px);
  border: 1px solid var(--card-border);
}
.immersive .char-name { font-size: 13px; }

/* 音量条：沉浸态移到底部对话区上方，做成一条细光带 */
.immersive .audio-viz-compact {
  height: 26px;
  flex-shrink: 0;
  z-index: 3;
  opacity: 0.85;
}
.immersive .audio-bar-sm { width: 4px; }

/* 对话区 + 控制条：底部半透明浮层，不再挤在 280px 窗里 */
.immersive .transcript-area-sm {
  margin: 0 auto 10px;
  width: min(680px, calc(100vw - 48px));
  max-height: 120px;
  background: rgba(10, 10, 24, 0.55);
  backdrop-filter: blur(10px);
  border: 1px solid var(--card-border);
  z-index: 3;
  flex-shrink: 0;
}
.immersive .controls-bar {
  z-index: 3;
  flex-shrink: 0;
  padding: 12px 16px 22px;
  gap: 20px;
}
.immersive .ctrl-btn {
  width: 42px;
  height: 42px;
  background: rgba(255, 255, 255, 0.1);
}
.immersive .end-btn-sm {
  width: 54px;
  height: 54px;
}

/* 窄屏沉浸：3D 缩小、对话区更窄、顶部标题省略 */
@media (max-width: 768px) {
  .immersive .drag-handle { padding: 10px 14px; }
  .immersive .char-meta { top: 48px; left: 14px; padding: 5px 10px; }
  .immersive .transcript-area-sm { width: calc(100vw - 28px); }
  .immersive .controls-bar { gap: 14px; padding-bottom: 16px; }
}
</style>
