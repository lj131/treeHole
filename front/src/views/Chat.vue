<template>
  <div class="chat-page">
    <!-- 背景装饰 -->
    <div class="bg-orbs">
      <div class="orb orb-1"></div>
      <div class="orb orb-2"></div>
      <div class="orb orb-3"></div>
    </div>

    <div class="chat-layout">
      <!-- 左侧：角色卡 -->
      <aside class="panel left-panel">
        <div class="glass-card character-card">
          <CharacterPortrait3D
            ref="desktopPortrait"
            v-if="isDesktop"
            class="portrait-3d-slot"
            :character-id="store.currentCharacterId || 'default'"
            :character-name="store.characterName"
            :avatar="store.character?.avatar"
            :model-config="store.character?.model3d"
            :favorability="store.favorability"
            :mood="store.mood"
            :enable-call-lip-sync="true"
            :enable-gaze-control="true"
            :input-state="inputState"
            :thinking="store.loading"
            :speaking="speakPhase === 'playing'"
            :pop-out="true"
            :width="140"
            :height="180"
          />
          <div
            v-else
            class="portrait"
            :style="{ background: characterAvatar ? 'transparent' : characterGradient }"
          >
            <img
              v-if="characterAvatar"
              :src="characterAvatar"
              class="portrait-img"
              alt="角色头像"
            />
            <span v-else class="portrait-initial">{{ characterInitial }}</span>
            <div class="portrait-glow"></div>
          </div>

          <div class="char-info">
            <h2 class="char-name">{{ store.characterName }}</h2>
            <p class="char-personality">
              <span class="personality-badge">{{ store.character?.personality || '神秘' }}</span>
            </p>
            <p class="char-desc">{{ store.character?.description || '等待与你相遇...' }}</p>
          </div>

          <!-- 角色状态 -->
          <div class="status-grid">
            <div class="status-item">
              <span class="status-label">心情</span>
              <span class="status-value">
                {{ getMoodEmoji(store.mood) }} {{ store.mood }}
              </span>
            </div>
            <div class="status-item">
              <span class="status-label">精力</span>
              <div class="energy-bar">
                <div
                  class="energy-fill"
                  :style="{
                    width: store.energy + '%',
                    background: getEnergyColor(store.energy),
                  }"
                ></div>
              </div>
              <span class="energy-num">{{ store.energy }}%</span>
            </div>
            <div v-if="currentEventText" class="status-item full">
              <span class="status-label">当前事件</span>
              <span class="status-value event">{{ currentEventText }}</span>
            </div>
          </div>
        </div>

        <!-- 角色切换 -->
        <div class="glass-card switch-card">
          <h3 class="section-title">
            <span class="title-icon">🎭</span> 切换角色
          </h3>
          <div class="char-list">
            <button
              v-for="char in store.availableCharacters"
              :key="char.id"
              class="char-btn"
              :class="{ active: store.currentCharacterId === char.id }"
              :disabled="store.switching"
              @click="handleSwitch(char.id)"
            >
              <span
                class="char-avatar-mini"
                :style="{ background: char.avatar ? 'transparent' : getCharacterGradient(char.id) }"
              >
                <img v-if="char.avatar" :src="getCharacterAvatarUrl(char.avatar)" class="avatar-img" alt="" />
                <span v-else>{{ getCharacterInitial(char.name) }}</span>
              </span>
              <div class="char-btn-info">
                <span class="char-btn-name">{{ char.name }}</span>
                <span class="char-btn-desc">{{ char.description }}</span>
              </div>
            </button>
          </div>
          <div v-if="store.switching" class="switching-hint">切换中...</div>
        </div>

        <router-link to="/about" class="settings-link glass-card">
          <span>⚙️</span> 高级设置
        </router-link>
      </aside>

      <!-- 中间：聊天区 -->
      <main class="panel chat-panel">
        <header class="chat-header glass-card">
          <div class="header-left">
            <span
              class="header-avatar"
              :style="{ background: characterAvatar ? 'transparent' : characterGradient }"
            >
              <img v-if="characterAvatar" :src="characterAvatar" class="avatar-img" alt="" />
              <span v-else>{{ characterInitial }}</span>
            </span>
            <div class="header-identity">
              <div class="header-name-row">
                <h1>{{ store.characterName }}</h1>
                <span class="online-pulse" title="在线"></span>
              </div>
              <p class="header-sub">
                {{ headerSub }}
              </p>
            </div>
          </div>

          <!-- 工具栏：一组功能开关 + 独立的语音主操作 -->
          <div class="header-right">
            <div class="header-tools" role="group" aria-label="聊天功能">
              <button
                class="tool-btn"
                :class="{ active: readAloudOn }"
                :title="readAloudOn ? '关闭自动朗读' : '开启自动朗读：新回复会读出来'"
                @click="toggleReadAloud"
              >
                <span class="ra-icon">{{ readAloudOn ? '🔊' : '🔈' }}</span>
                <span class="ra-label">朗读</span>
              </button>
              <!-- E8 群聊模式：开的时候其他人可能插嘴。默认关。 -->
              <button
                class="tool-btn"
                :class="{ active: store.groupMode }"
                :title="store.groupMode ? '关闭群聊：只和Ta一个人说' : '开启群聊：其他人可能插话'"
                @click="store.groupMode = !store.groupMode"
              >
                <span class="ra-icon">{{ store.groupMode ? '👥' : '👤' }}</span>
                <span class="ra-label">{{ store.groupMode ? '群聊' : '单聊' }}</span>
              </button>
              <!-- E11 活动邀请：开的时候她可能顺势约你出去。默认关。 -->
              <button
                class="tool-btn"
                :class="{ active: store.activityMode }"
                :title="store.activityMode ? '关闭活动邀请' : '开启活动邀请：她可能会约你出去'"
                @click="store.activityMode = !store.activityMode"
              >
                <span class="ra-icon">{{ store.activityMode ? '📅' : '🗓️' }}</span>
                <span class="ra-label">{{ store.activityMode ? '约会中' : '约会' }}</span>
              </button>
              <!-- E9 日记本：点开"偷看"她今天写了什么（懒生成，首次要等 1-3 秒） -->
              <button
                class="tool-btn"
                :class="{ active: diaryOpen }"
                title="她的日记：偷看一眼她今天写了什么"
                @click="diaryOpen = !diaryOpen"
              >
                <span class="ra-icon">📔</span>
                <span class="ra-label">日记</span>
              </button>
            </div>
            <span class="header-divider" aria-hidden="true"></span>
            <div class="header-voice">
              <VoiceCallButton />
            </div>
          </div>
        </header>

        <p v-if="readAloudError" class="read-aloud-error">
          <span>朗读失败：{{ readAloudError }}</span>
          <button class="ra-error-close" @click="readAloudError = ''">×</button>
        </p>

        <section class="message-area" :class="{ 'mobile-hidden': mobileTab !== 'chat' }" ref="messageAreaRef">
          <div v-if="store.error" class="chat-error-bar">
            <span class="error-text">{{ store.error }}</span>
            <button
              v-if="store.lastFailedMessage"
              class="error-retry"
              :disabled="store.loading"
              @click="store.retry()"
            >重试</button>
            <button class="error-close" @click="store.clearError()">×</button>
          </div>

          <div v-if="store.displayMessages.length === 0" class="empty-chat">
            <div class="empty-icon">💬</div>
            <p>开始与 {{ store.characterName }} 对话吧</p>
            <p class="empty-hint">她会记住你说的每一句话</p>
          </div>

          <div
            v-for="(msg, i) in store.displayMessages"
            :key="i"
            v-show="msg.role === 'user' || msg.content || !store.loading"
            class="msg-row"
            :class="[msg.role, {
              'is-continuation': msg.continuation,
              'is-burst-end': isBurstEnd(i),
            }]"
          >
            <!-- 头像落在**这一轮的最后一条**：普通消息本来就是这个位置（气泡下方、名字旁边），
                 分段后如果放第一条，头像会卡在两条气泡中间，看起来像换了个人说话。 -->
            <span
              v-if="msg.role === 'assistant' && isBurstEnd(i)"
              class="msg-avatar"
              :style="{ background: avatarOf(msg) ? 'transparent' : characterGradient }"
            >
              <img v-if="avatarOf(msg)" :src="avatarOf(msg)!" class="avatar-img" alt="" />
              <span v-else>{{ initialOf(msg) }}</span>
            </span>

            <div class="bubble-wrap">
              <div class="bubble" :class="{ 'bubble-failed': msg.failed }">{{ msg.content }}</div>
              <!-- 名字只在"这一轮的最后一条"出现：
                   分段时一轮是好几条气泡，名字挂在中间会把整段读断。 -->
              <span v-if="isBurstEnd(i)" class="bubble-time">
                {{ msg.role === 'user' ? '你' : (nameOf(msg) || store.characterName) }}
              </span>
              <button
                v-if="msg.role === 'assistant' && msg.content && !msg.failed"
                class="speak-btn"
                :class="{ speaking: speakingIndex === burstStartIndex(store.displayMessages, i) }"
                :title="speakingIndex === burstStartIndex(store.displayMessages, i) ? '停止朗读' : '朗读这一整轮'"
                @click="speak(i)"
              >
                {{ burstStartIndex(store.displayMessages, i) !== speakingIndex ? '▶' : speakPhase === 'loading' ? '⋯' : '■' }}
              </button>
              <button
                v-if="msg.failed"
                class="retry-btn"
                :disabled="store.loading"
                @click="store.retry()"
              >
                ⚠ 发送失败 · 点击重试
              </button>

              <!-- 记忆回响（E3）：这轮回复参考了哪些记忆。
                   默认收起 —— 别抢回复本身的注意力。 -->
              <div
                v-if="msg.role === 'assistant' && echoLabels[i]"
                class="memory-echo"
                @click="toggleEcho(i)"
              >
                <span class="echo-chip">
                  💭 {{ echoLabels[i] }}
                  <span class="echo-caret">{{ echoOpen.has(i) ? '▾' : '▸' }}</span>
                </span>
                <div v-if="echoOpen.has(i)" class="echo-panel">
                  <div v-for="g in echoGroups[i]" :key="g.collection" class="echo-group">
                    <div class="echo-group-title">{{ g.label }}</div>
                    <ul class="echo-items">
                      <li v-for="(t, j) in g.items" :key="j" class="echo-item">{{ t }}</li>
                    </ul>
                  </div>
                </div>
              </div>
            </div>

            <span
              v-if="msg.role === 'user'"
              class="msg-avatar user-avatar"
            >我</span>
          </div>

          <div v-if="store.loading && !store.streaming" class="msg-row assistant">
            <span
              class="msg-avatar"
              :style="{ background: characterAvatar ? 'transparent' : characterGradient }"
            >
              <img v-if="characterAvatar" :src="characterAvatar" class="avatar-img" alt="" />
              <span v-else>{{ characterInitial }}</span>
            </span>
            <div class="bubble typing-bubble">
              <span class="dot"></span>
              <span class="dot"></span>
              <span class="dot"></span>
            </div>
          </div>

          <div ref="scrollAnchor" class="scroll-anchor"></div>
        </section>

        <!-- 移动端抽屉面板（角色 / 好感 / 记忆） -->
        <section v-if="mobileTab === 'character'" class="mobile-drawer">
          <div class="mobile-drawer-inner">
            <CharacterPortrait3D
              ref="mobilePortrait"
              v-if="!isDesktop"
              class="mobile-char-portrait"
              :character-id="store.currentCharacterId || 'default'"
              :character-name="store.characterName"
              :avatar="store.character?.avatar"
              :model-config="store.character?.model3d"
              :favorability="store.favorability"
              :mood="store.mood"
              :enable-call-lip-sync="true"
              :thinking="store.loading"
              :speaking="speakPhase === 'playing'"
              :pop-out="false"
              :width="100"
              :height="130"
            />
            <div
              v-else
              class="mobile-char-portrait"
              :style="{ background: characterAvatar ? 'transparent' : characterGradient }"
            >
              <img v-if="characterAvatar" :src="characterAvatar" class="portrait-img" alt="" />
              <span v-else class="portrait-initial">{{ characterInitial }}</span>
            </div>
            <h3 class="mobile-char-name">{{ store.characterName }}</h3>
            <p class="mobile-char-desc">{{ store.character?.description || '' }}</p>
            <div class="mobile-char-list">
              <button
                v-for="char in store.availableCharacters"
                :key="char.id"
                class="char-btn"
                :class="{ active: store.currentCharacterId === char.id }"
                :disabled="store.switching"
                @click="handleSwitch(char.id)"
              >
                <span class="char-avatar-mini"
                  :style="{ background: char.avatar ? 'transparent' : getCharacterGradient(char.id) }">
                  <img v-if="char.avatar" :src="getCharacterAvatarUrl(char.avatar)" class="avatar-img" alt="" />
                  <span v-else>{{ getCharacterInitial(char.name) }}</span>
                </span>
                <div class="char-btn-info">
                  <span class="char-btn-name">{{ char.name }}</span>
                  <span class="char-btn-desc">{{ char.description }}</span>
                </div>
              </button>
            </div>
          </div>
        </section>

        <section v-if="mobileTab === 'favor'" class="mobile-drawer">
          <div class="mobile-drawer-inner mobile-favor">
            <div class="favor-ring-wrap">
              <svg class="favor-ring" viewBox="0 0 120 120">
                <circle cx="60" cy="60" r="52" class="ring-bg" />
                <circle cx="60" cy="60" r="52" class="ring-fill"
                  :style="{ strokeDashoffset: ringOffset }" />
              </svg>
              <div class="favor-center">
                <span class="favor-num">{{ store.favorability }}</span>
                <span class="favor-unit">/ 100</span>
              </div>
            </div>
            <div class="favor-level">{{ store.favorLevel }}</div>
            <div class="rel-info">
              <span class="rel-label">关系</span>
              <span class="rel-value">{{ store.relationship.level || '未知' }}</span>
            </div>
            <p v-if="store.relationship.last_reason" class="rel-reason">
              {{ store.relationship.last_reason }}
            </p>
          </div>
        </section>

        <section v-if="mobileTab === 'memory'" class="mobile-drawer">
          <div class="mobile-drawer-inner">
            <h3 class="mobile-section-title">🧠 她记得你</h3>
            <div class="mobile-memory-list">
              <div v-for="(item, idx) in store.longMemory" :key="idx" class="memory-item">
                <span class="memory-dot"></span>{{ item }}
              </div>
              <div v-if="store.longMemory.length === 0" class="memory-empty">
                还没有形成长期记忆
              </div>
            </div>
            <h3 class="mobile-section-title" style="margin-top:20px">📅 近期事件</h3>
            <div class="mobile-memory-list">
              <div v-for="(evt, idx) in recentEvents" :key="idx" class="event-item">
                <span class="event-time">{{ evt.time }}</span>
                <span class="event-text">{{ evt.event }}</span>
              </div>
              <div v-if="recentEvents.length === 0" class="memory-empty">
                暂无事件记录
              </div>
            </div>
          </div>
        </section>

        <footer class="input-area glass-card" :class="{ 'mobile-hidden': mobileTab !== 'chat' }">
          <template v-if="auth.isPending">
            <p class="pending-notice">⏳ 您的账号正在等待管理员审批，审批通过后即可对话</p>
          </template>
          <template v-else>
            <textarea
              ref="textareaRef"
              v-model="input"
              placeholder="输入消息... (Enter 发送, Shift+Enter 换行)"
              rows="1"
              :disabled="store.loading"
              @keydown="onKeydown"
              @focus="inputState.focused = true"
              @blur="inputState.focused = false"
            />
            <button
              class="send-btn"
              :disabled="!input.trim() || store.loading"
              @click="send"
            >
              <span v-if="store.loading" class="send-loading"></span>
              <span v-else>发送</span>
            </button>
          </template>
        </footer>

        <!-- 移动端底部 Tab 栏 -->
        <nav class="mobile-tab-bar">
          <button
            v-for="tab in mobileTabs"
            :key="tab.key"
            class="mobile-tab"
            :class="{ active: mobileTab === tab.key }"
            @click="mobileTab = tab.key"
          >
            <span class="tab-icon">{{ tab.icon }}</span>
            <span class="tab-label">{{ tab.label }}</span>
          </button>
        </nav>
      </main>

      <!-- 右侧：记忆与好感度 -->
      <aside class="panel right-panel">
        <!-- 好感度 -->
        <div class="glass-card favor-card">
          <h3 class="section-title">
            <span class="title-icon">💖</span> 好感度
          </h3>
          <div class="favor-ring-wrap">
            <svg class="favor-ring" viewBox="0 0 120 120">
              <circle cx="60" cy="60" r="52" class="ring-bg" />
              <circle
                cx="60"
                cy="60"
                r="52"
                class="ring-fill"
                :style="{ strokeDashoffset: ringOffset }"
              />
            </svg>
            <div class="favor-center">
              <span class="favor-num">{{ store.favorability }}</span>
              <span class="favor-unit">/ 100</span>
            </div>
          </div>
          <div class="favor-level">{{ store.favorLevel }}</div>
          <div class="rel-info">
            <span class="rel-label">关系</span>
            <span class="rel-value">{{ store.relationship.level || '未知' }}</span>
          </div>
          <p v-if="store.relationship.last_reason" class="rel-reason">
            {{ store.relationship.last_reason }}
          </p>
        </div>

        <!-- 长期记忆 -->
        <div class="glass-card memory-card">
          <h3 class="section-title">
            <span class="title-icon">🧠</span> 她记得你
            <router-link to="/memory" class="view-all-link">查看全部 →</router-link>
          </h3>
          <div class="memory-list">
            <div
              v-for="(item, idx) in store.longMemory"
              :key="idx"
              class="memory-item"
            >
              <span class="memory-dot"></span>
              {{ item }}
            </div>
            <div v-if="store.longMemory.length === 0" class="memory-empty">
              还没有形成长期记忆
            </div>
          </div>
        </div>

        <!-- 近期事件 -->
        <div class="glass-card events-card">
          <h3 class="section-title">
            <span class="title-icon">📅</span> 近期事件
            <router-link to="/memory" class="view-all-link">查看全部 →</router-link>
          </h3>
          <div class="events-list">
            <div
              v-for="(evt, idx) in recentEvents"
              :key="idx"
              class="event-item"
            >
              <span class="event-time">{{ evt.time }}</span>
              <span class="event-text">{{ evt.event }}</span>
            </div>
            <div v-if="recentEvents.length === 0" class="memory-empty">
              暂无事件记录
            </div>
          </div>
        </div>
      </aside>
    </div>

    <!-- 主动来电（E7）：她打过来。放在最外层，position:fixed 不依赖父级布局 -->
    <IncomingCallModal />

    <!-- 活动邀请（E11）：她约你出去。卡片跟在最后一条消息后面 -->
    <ActivityInviteCard
      v-if="store.activityInvitation"
      :invitation="store.activityInvitation"
      @answered="onInvitationAnswered"
    />

    <!-- 日记本（E9）：偷看她的日记 -->
    <DiaryModal :open="diaryOpen" @close="diaryOpen = false" />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch, nextTick } from 'vue'
import { useAuthStore } from '@/stores/authStore'
import { useChatStore } from '@/stores/chatStore'
import {
  initChatService,
  startProactivePolling,
  stopProactivePolling,
} from '@/services/chatService'
import {
  getCharacterGradient,
  getCharacterInitial,
  getCharacterAvatarUrl,
  getMoodEmoji,
  getEnergyColor,
  formatCurrentEvent,
} from '@/utils/character'
import VoiceCallButton from '@/components/VoiceCallButton.vue'
import IncomingCallModal from '@/components/IncomingCallModal.vue'
import ActivityInviteCard from '@/components/ActivityInviteCard.vue'
import DiaryModal from '@/components/DiaryModal.vue'
import CharacterPortrait3D from '@/components/3d/CharacterPortrait3D.vue'
import { synthesizeSpeech } from '@/api/chat'
import { echoText } from '@/utils/memoryEcho'
import { burstStartIndex, burstText } from '@/utils/chatBurst'
import { scheduleAvatarCues, type AvatarCueHandle } from '@/utils/avatarCuePlayer'
import {
  playTtsBlob,
  stopTtsAudio,
  subscribeTtsPlayState,
} from '@/services/webrtcService'
import {
  cleanTextForSpeech,
  truncateForSpeech,
  isReadAloudEnabled,
  setReadAloudEnabled,
} from '@/utils/readAloud'

const store = useChatStore()
const auth = useAuthStore()
const input = ref('')
const messageAreaRef = ref<HTMLElement | null>(null)
const scrollAnchor = ref<HTMLElement | null>(null)

/** ≥900px 与 CSS 断点一致；桌面挂左侧 3D，移动端仅角色 Tab 挂载，避免双 WebGL */
const isDesktop = ref(
  typeof window !== 'undefined' ? window.matchMedia('(min-width: 900px)').matches : true,
)
let desktopMq: MediaQueryList | null = null
const onDesktopMq = (e: MediaQueryListEvent) => {
  isDesktop.value = e.matches
}

// 括号动作 → 3D 表演：桌面/移动端各有一个立绘，同一时刻只有一个挂载
const desktopPortrait = ref<AvatarCueHandle | null>(null)
const mobilePortrait = ref<AvatarCueHandle | null>(null)
let cancelCues: (() => void) | null = null

function playCuesForText(text: string): void {
  cancelCues?.()
  cancelCues = scheduleAvatarCues(text, () =>
    isDesktop.value ? desktopPortrait.value : mobilePortrait.value,
  )
}

// 输入框状态追踪
const textareaRef = ref<HTMLTextAreaElement | null>(null)
const inputState = ref({
  focused: false,
  hasContent: false,
})

// 监听输入框状态
watch(input, (newValue) => {
  inputState.value.hasContent = newValue.trim().length > 0
})

// 注：inputState 是直接作为 prop 传给 CharacterPortrait3D 的（角色据此看向输入框），
// 这里原先还有一个 deep watch 但回调是空的 —— 每次按键都白跑一遍，已删。

// 移动端 Tab 切换
const mobileTab = ref<'chat' | 'character' | 'favor' | 'memory'>('chat')
const mobileTabs = [
  { key: 'chat' as const, icon: '💬', label: '聊天' },
  { key: 'character' as const, icon: '🎭', label: '角色' },
  { key: 'favor' as const, icon: '💖', label: '好感' },
  { key: 'memory' as const, icon: '🧠', label: '记忆' },
]

// ── 记忆回响（E3）──
// ⚠️ 必须基于 **displayMessages**（模板 v-for 遍历的那个），不是 `messages` ——
// `displayMessages` 过滤掉了 system 消息，两者的 index 不相同。
// 用错数组会让"第 N 条的记忆"显示到"第 M 条"上面（E2E 实测踩过）。
// 用 computed 而不是在模板里直接调 echoText：函数调用每次渲染都会重算。
//
// 分段（2026-12-01）：一轮回复可能是好几个气泡，但「参考了哪些记忆」是**整轮**的属性。
// 挂在第一个气泡上会让它卡在两条气泡中间（实测截图里就是这样，很割裂），
// 所以挪到这一轮的**最后一条**气泡下面 —— 整段说完再显示"她参考了什么"。
const echoData = computed(() => {
  const msgs = store.displayMessages
  const out = msgs.map(() => echoText(undefined))
  msgs.forEach((m, i) => {
    if (m.role !== 'assistant') return
    const val = echoText(m.memories)
    if (!val.label) return
    let last = i
    while (msgs[last + 1]?.continuation) last++
    out[last] = val
  })
  return out
})
const echoLabels = computed(() => echoData.value.map((d) => (d ? d.label : '')))
const echoGroups = computed(() => echoData.value.map((d) => (d ? d.groups : [])))
const echoOpen = ref<Set<number>>(new Set())

/** 这条是"一轮的最后一条"（后面没有 continuation）→ 头像和名字都挂在这里 */
function isBurstEnd(index: number): boolean {
  return !store.displayMessages[index + 1]?.continuation
}

function toggleEcho(index: number) {
  const next = new Set(echoOpen.value)
  if (next.has(index)) next.delete(index)
  else next.add(index)
  echoOpen.value = next
}

const characterGradient = computed(() =>
  getCharacterGradient(store.currentCharacterId || 'default'),
)
const characterInitial = computed(() =>
  getCharacterInitial(store.characterName),
)
const characterAvatar = computed(() =>
  getCharacterAvatarUrl(store.character?.avatar),
)

/**
 * E8 群聊：按说话者取头像/名字/首字母。
 *
 * **只有开群聊且 speaker 是别人时**才切换，否则一律用当前角色 ——
 * 单聊模式下视觉与之前完全一致（不回归）。
 */
function speakerOf(msg: { speaker?: string }) {
  if (!store.groupMode || !msg.speaker) return null
  if (msg.speaker === store.currentCharacterId) return null
  return store.availableCharacters.find((c) => c.id === msg.speaker) || null
}

function avatarOf(msg: { speaker?: string }): string {
  const c = speakerOf(msg)
  return c ? getCharacterAvatarUrl(c.avatar) : characterAvatar.value
}

function nameOf(msg: { speakerName?: string; speaker?: string }): string {
  if (!store.groupMode) return store.characterName
  if (msg.speakerName) return msg.speakerName
  return speakerOf(msg)?.name || store.characterName
}

function initialOf(msg: { speakerName?: string; speaker?: string }): string {
  return (nameOf(msg) || '她').charAt(0)
}

/** E11：用户接受/拒绝后，本地把卡片标成已答（后端已落库，触发 3 天冷却） */
const diaryOpen = ref(false)

function onInvitationAnswered(action: 'accepted' | 'declined') {
  if (!store.activityInvitation) return
  store.activityInvitation = { ...store.activityInvitation, status: action }
}

/**
 * 当前事件文案。
 * `current_event` 可能是字符串也可能是对象，直接插值会把对象渲染成原始 JSON。
 */
const currentEventText = computed(() => {
  const { title, description } = formatCurrentEvent(store.characterState.current_event)
  return title || description
})
const ringOffset = computed(() => {
  const circumference = 2 * Math.PI * 52
  return circumference - (store.favorability / 100) * circumference
})
const recentEvents = computed(() => store.events.slice(-5).reverse())

const headerSub = computed(() => {
  if (store.streaming) return '正在输入...'
  if (store.loading) return '思考中...'
  return '在线 · ' + (store.relationship.level || '陌生')
})

const scrollToBottom = async () => {
  await nextTick()
  scrollAnchor.value?.scrollIntoView({ behavior: 'smooth', block: 'end' })
}

watch(
  () => [store.displayMessages.length, store.loading],
  () => scrollToBottom(),
)

// ============================================================
// 朗读（TTS）
//
// 语音通话之外的第二条链路：让**文本聊天**也能听到角色的声音。
// 走角色绑定的语音包（后端按 character_id 解析），所以这里不传任何音色参数。
// ============================================================

const readAloudOn = ref(isReadAloudEnabled())
/** 正在朗读的消息下标；-1 = 没在朗读 */
const speakingIndex = ref(-1)
/**
 * 朗读阶段。必须区分「合成中」和「播放中」：
 * `playTtsBlob` 内部会先 `stopTtsAudio()`（中断上一条），那会发一次 `playing=false`，
 * 若此时已经算作"播放中"，这条通知会把刚点亮的按钮又熄掉 —— 用户点了却看不到任何反馈。
 */
const speakPhase = ref<'idle' | 'loading' | 'playing'>('idle')
/** 朗读失败的原因。**单独放**，不去占用 store.error —— 那个是发送失败，带"重试"语义 */
const readAloudError = ref('')
let unsubPlayState: (() => void) | null = null

function stopSpeaking() {
  stopTtsAudio()
  speakingIndex.value = -1
  speakPhase.value = 'idle'
}

function toggleReadAloud() {
  readAloudOn.value = !readAloudOn.value
  setReadAloudEnabled(readAloudOn.value)
  if (!readAloudOn.value) stopSpeaking()
}

/** 朗读这一**轮**（分段后可能是好几条气泡，不能只念最后一段） */
async function speak(index: number) {
  const msgs = store.displayMessages
  const start = burstStartIndex(msgs, index)
  const whole = burstText(msgs, index)
  if (speakingIndex.value === start) {
    stopSpeaking()
    return
  }
  // 清洗 Markdown（否则会念出"星号""井号"），再按上限截断
  const text = truncateForSpeech(cleanTextForSpeech(whole))
  if (!text) return

  speakingIndex.value = start
  speakPhase.value = 'loading'
  readAloudError.value = ''
  try {
    const blob = await synthesizeSpeech(text, store.currentCharacterId || undefined)
    // playTtsBlob 在「开始播放」时就 resolve；播完由 play-state 回调复位
    await playTtsBlob(blob)
    if (speakingIndex.value === start) speakPhase.value = 'playing'
  } catch (e) {
    // 明确报错，绝不静默失败 —— 引擎不可用（如上游 403）时用户必须知道原因
    readAloudError.value = e instanceof Error ? e.message : '朗读失败'
    speakingIndex.value = -1
    speakPhase.value = 'idle'
  }
}

/** 自动朗读：只在「本轮回复结束」那一刻触发一次 */
watch(
  () => store.loading,
  (loading, wasLoading) => {
    if (!wasLoading || loading) return // 只认 true → false 的下降沿
    const msgs = store.displayMessages
    const last = msgs[msgs.length - 1]
    if (!last || last.role !== 'assistant' || !last.content || last.failed) return

    // 文字里的括号动作交给 3D 演，和朗读开关无关（2026-12-01）
    playCuesForText(burstText(msgs, msgs.length - 1))

    if (!readAloudOn.value) return
    // speak 内部会按 continuation 找到整轮的第一条并拼全文（分段后别只念最后一段）
    speak(msgs.length - 1)
},
)

onMounted(async () => {
  desktopMq = window.matchMedia('(min-width: 900px)')
  isDesktop.value = desktopMq.matches
  desktopMq.addEventListener('change', onDesktopMq)
  // 播完（或被中断）时把按钮从「■」复位成「▶」。
  // 只在 phase==='playing' 时认这条通知：开始播放前那次内部 stop 的 false 要忽略。
  unsubPlayState = subscribeTtsPlayState((playing) => {
    if (playing || speakPhase.value !== 'playing') return
    speakingIndex.value = -1
    speakPhase.value = 'idle'
  })
  await initChatService()
  // 「你终于来了」：离开一段时间回来时她主动说的第一句。
  // **放在 initChatService 之后** —— 它要先 load 完历史，否则可能和刷新抢顺序。
  // 服务端一次离开只给一次，所以重复挂载不会重复出现。
  void store.fetchGreeting().then((added) => {
    if (!added) return
    const msgs = store.displayMessages
    const last = msgs[msgs.length - 1]
    if (last?.role === 'assistant') playCuesForText(last.content)
    scrollToBottom()
  })
  startProactivePolling()
  scrollToBottom()
})

onUnmounted(() => {
  desktopMq?.removeEventListener('change', onDesktopMq)
  desktopMq = null
  stopProactivePolling()
  cancelCues?.()
  cancelCues = null
  unsubPlayState?.()
  unsubPlayState = null
  stopTtsAudio()
})

const send = async () => {
  const msg = input.value.trim()
  if (!msg || store.loading) return
  // 被叫到名字：先看过来再回应。角色名出现在句子里就触发一次"注意"反应。
  const name = store.characterName?.trim()
  if (name && msg.includes(name)) {
    const portrait = isDesktop.value ? desktopPortrait.value : mobilePortrait.value
    portrait?.playCue?.('attend')
  }
  input.value = ''
  await store.send(msg)
}

const handleSwitch = async (id: string) => {
  await store.switchCharacter(id)
}

const onKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    send()
  }
}
</script>

<style scoped>
.chat-page {
  position: relative;
  height: 100vh;
  overflow: hidden;
  background: #0a0a14;
  color: #e8e8f0;
  font-family: 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;
}

.bg-orbs {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
  z-index: 0;
}

.orb {
  position: absolute;
  border-radius: 50%;
  filter: blur(80px);
  opacity: 0.35;
}

.orb-1 {
  width: 400px;
  height: 400px;
  background: #7b5cff;
  top: -100px;
  left: -100px;
  animation: float 12s ease-in-out infinite;
}

.orb-2 {
  width: 350px;
  height: 350px;
  background: #ff6b9d;
  bottom: -80px;
  right: 20%;
  animation: float 15s ease-in-out infinite reverse;
}

.orb-3 {
  width: 300px;
  height: 300px;
  background: #4facfe;
  top: 40%;
  right: -80px;
  animation: float 10s ease-in-out infinite;
}

@keyframes float {
  0%, 100% { transform: translate(0, 0); }
  50% { transform: translate(20px, -20px); }
}

.chat-layout {
  position: relative;
  z-index: 1;
  display: grid;
  grid-template-columns: minmax(240px, 300px) minmax(360px, 1fr) minmax(240px, 320px);
  width: 100%;
  height: 100vh;
  gap: 0;
}

.panel {
  height: 100vh;
  overflow: hidden;
}

/* 玻璃卡片 */
.glass-card {
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: var(--radius-xl);
  backdrop-filter: blur(24px);
  -webkit-backdrop-filter: blur(24px);
}

/* ========== 左栏 ========== */
.left-panel {
  padding: 20px 16px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  border-right: 1px solid rgba(255, 255, 255, 0.06);
  overflow-y: auto;
}

.character-card {
  padding: 24px 20px;
  text-align: center;
}

.portrait-3d-slot {
  margin: 0 auto 20px;
}

.portrait {
  position: relative;
  width: 140px;
  height: 180px;
  margin: 0 auto 20px;
  border-radius: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  box-shadow: 0 8px 32px rgba(123, 92, 255, 0.3);
}

.portrait-initial {
  font-size: 64px;
  font-weight: 800;
  color: rgba(255, 255, 255, 0.9);
  text-shadow: 0 2px 12px rgba(0, 0, 0, 0.3);
  z-index: 1;
}

.portrait-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  z-index: 1;
}

.avatar-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  border-radius: inherit;
}

.portrait-glow {
  position: absolute;
  inset: 0;
  background: linear-gradient(180deg, transparent 60%, rgba(0, 0, 0, 0.4));
}

.char-name {
  font-size: 28px;
  font-weight: 700;
  margin-bottom: 8px;
  background: linear-gradient(135deg, #fff, #c8b6ff);
  -webkit-background-clip: text;
  -webkit-text-fill-color: transparent;
  background-clip: text;
}

.personality-badge {
  display: inline-block;
  padding: 4px 14px;
  border-radius: 999px;
  background: rgba(123, 92, 255, 0.2);
  color: #c8b6ff;
  font-size: 13px;
  border: 1px solid rgba(123, 92, 255, 0.3);
}

.char-desc {
  margin-top: 12px;
  font-size: 13px;
  color: var(--text-muted);
  line-height: 1.6;
}

.status-grid {
  margin-top: 20px;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  text-align: left;
}

.status-item {
  background: rgba(255, 255, 255, 0.03);
  border-radius: var(--radius-lg);
  padding: 12px;
}

.status-item.full {
  grid-column: 1 / -1;
}

.status-label {
  display: block;
  font-size: 11px;
  color: #666680;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  margin-bottom: 6px;
}

.status-value {
  font-size: 14px;
  font-weight: 500;
}

.status-value.event {
  font-size: 13px;
  color: #aaaacc;
}

.energy-bar {
  height: 6px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  overflow: hidden;
  margin: 4px 0;
}

.energy-fill {
  height: 100%;
  border-radius: 999px;
  transition: width 0.6s ease;
}

.energy-num {
  font-size: 12px;
  color: var(--text-muted);
}

.switch-card {
  padding: 16px;
  flex-shrink: 0;
}

.section-title {
  font-size: 14px;
  font-weight: 600;
  color: #aaaacc;
  margin-bottom: 14px;
  display: flex;
  align-items: center;
  gap: 6px;
}

.view-all-link {
  margin-left: auto;
  font-size: 12px;
  font-weight: 400;
  color: #7b5cff;
  text-decoration: none;
  transition: color 0.2s ease;
}

.view-all-link:hover {
  color: #a78bfa;
}

.title-icon {
  font-size: 16px;
}

.char-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.char-btn {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  border-radius: var(--radius-lg);
  border: 1px solid transparent;
  background: rgba(255, 255, 255, 0.03);
  color: #ccc;
  cursor: pointer;
  transition: all 0.25s ease;
  text-align: left;
  width: 100%;
}

.char-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.07);
  border-color: rgba(255, 255, 255, 0.1);
}

.char-btn.active {
  background: rgba(123, 92, 255, 0.15);
  border-color: rgba(123, 92, 255, 0.4);
  color: #fff;
}

.char-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.char-avatar-mini {
  width: 36px;
  height: 36px;
  border-radius: var(--radius-lg);
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
  font-size: 14px;
  color: #fff;
  flex-shrink: 0;
}

.char-btn-info {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.char-btn-name {
  font-size: 14px;
  font-weight: 600;
}

.char-btn-desc {
  font-size: 11px;
  color: #666680;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.switching-hint {
  text-align: center;
  font-size: 12px;
  color: var(--text-muted);
  margin-top: 8px;
}

.settings-link {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 12px;
  text-decoration: none;
  color: var(--text-muted);
  font-size: 13px;
  transition: all 0.2s;
  margin-top: auto;
}

.settings-link:hover {
  color: #c8b6ff;
  background: rgba(123, 92, 255, 0.08);
}

/* ========== 中栏 ========== */
.chat-panel {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.chat-header {
  margin: 16px 16px 0;
  padding: 16px 24px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
}

.header-avatar {
  width: 46px;
  height: 46px;
  border-radius: var(--radius-lg);
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
  font-size: 18px;
  color: #fff;
  flex-shrink: 0;
}

.header-identity {
  min-width: 0;
}

.header-name-row {
  display: flex;
  align-items: center;
  gap: 9px;
}

.chat-header h1 {
  font-size: 18px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.header-sub {
  font-size: 12px;
  color: var(--text-muted);
  margin-top: 3px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 在线指示：贴着名字，是"她在线"的状态，不是工具按钮 */
.online-pulse {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #57ff93;
  box-shadow: 0 0 10px rgba(87, 255, 147, 0.7);
  animation: pulse 2s ease-in-out infinite;
  flex-shrink: 0;
}

@keyframes pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.5; }
}

.message-area {
  flex: 1;
  overflow-y: auto;
  padding: 20px 24px;
  scroll-behavior: smooth;
}

.empty-chat {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  color: #555570;
}

.empty-icon {
  font-size: 48px;
  margin-bottom: 16px;
  opacity: 0.5;
}

.empty-hint {
  font-size: 13px;
  margin-top: 8px;
  color: #444460;
}

.msg-row {
  display: flex;
  align-items: flex-end;
  gap: 10px;
  margin-bottom: 20px;
}

/* 分段回复的后半截：贴紧上一条，并让出头像宽度（36 + gap 10） */
.msg-row.is-continuation {
  margin-top: -14px;
  margin-bottom: 8px;
  padding-left: 46px;
}

/* 这一轮的最后一条自己带头像，不需要再让位 */
.msg-row.is-continuation.is-burst-end {
  padding-left: 0;
}

.msg-row.is-continuation .bubble {
  animation: bubble-in 180ms ease-out;
}

@keyframes bubble-in {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.msg-row.user {
  flex-direction: row-reverse;
}

.msg-avatar {
  width: 36px;
  height: 36px;
  border-radius: var(--radius-lg);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  font-weight: 700;
  color: #fff;
  flex-shrink: 0;
}

.user-avatar {
  background: linear-gradient(135deg, #667eea, #764ba2);
  font-size: 12px;
}

.bubble-wrap {
  max-width: 65%;
  display: flex;
  flex-direction: column;
}

.msg-row.user .bubble-wrap {
  align-items: flex-end;
}

.bubble {
  padding: 14px 18px;
  border-radius: var(--radius-xl);
  line-height: 1.7;
  font-size: 15px;
  white-space: pre-wrap;
  word-break: break-word;
}

.msg-row.assistant .bubble {
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-bottom-left-radius: 6px;
}

.msg-row.user .bubble {
  background: linear-gradient(135deg, #7b5cff, #b06cff);
  border-bottom-right-radius: 6px;
  box-shadow: 0 4px 16px rgba(123, 92, 255, 0.25);
}

.bubble-time {
  font-size: 11px;
  color: #555570;
  margin-top: 4px;
  padding: 0 4px;
}

.bubble-failed {
  opacity: 0.6;
  border: 1px dashed rgba(248, 113, 113, 0.5);
}

.retry-btn {
  margin-top: 4px;
  padding: 4px 12px;
  border-radius: var(--radius-md);
  border: 1px solid rgba(248, 113, 113, 0.4);
  background: rgba(248, 113, 113, 0.12);
  color: #fca5a5;
  font-size: 12px;
  cursor: pointer;
  transition: all 0.2s ease;
}

.retry-btn:hover:not(:disabled) {
  background: rgba(248, 113, 113, 0.2);
}

.retry-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* ============ 头部工具栏（朗读/群聊/约会/日记 + 语音）============ */

/* 右侧整体：功能开关组 + 分隔 + 语音主操作，同一行不折 */
.header-right {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-shrink: 0;
}

.header-tools {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px;
  border-radius: var(--radius-pill);
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid var(--card-border);
}

/* 四个功能开关共用一套样式 —— 之前 .tool-btn 只写在 template 里没定义，
   浏览器默认样式导致白底黑字、忽宽忽窄、掉行。 */
.tool-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 68px;
  height: 32px;
  padding: 0 12px;
  border-radius: var(--radius-pill);
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: all 0.2s ease;
}

.tool-btn:hover {
  color: var(--text-body);
  background: rgba(255, 255, 255, 0.07);
}

.tool-btn.active {
  color: #fff;
  background: linear-gradient(135deg, rgba(102, 126, 234, 0.85), rgba(118, 75, 162, 0.85));
  border-color: rgba(167, 139, 250, 0.45);
  box-shadow: 0 2px 10px rgba(102, 126, 234, 0.28);
}

.ra-icon {
  font-size: 14px;
  line-height: 1;
}

.ra-label {
  line-height: 1;
}

/* 细分隔线：把"功能开关"和"语音通话"分成两组 */
.header-divider {
  width: 1px;
  height: 26px;
  background: var(--card-border);
  flex-shrink: 0;
}

.header-voice {
  display: flex;
  align-items: center;
  flex-shrink: 0;
}

/* 窄屏：只留图标，按钮收窄，语音仍独立在最右 */
@media (max-width: 1100px) {
  .header-tools {
    gap: 2px;
    padding: 3px;
  }
  .tool-btn {
    min-width: 34px;
    width: 34px;
    padding: 0;
  }
  .ra-label {
    display: none;
  }
  .header-right {
    gap: 8px;
  }
}

.read-aloud-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin: 0 0 8px;
  padding: 6px 12px;
  border-radius: var(--radius-sm);
  font-size: 12px;
  color: #fca5a5;
  background: rgba(248, 113, 113, 0.12);
  border: 1px solid rgba(248, 113, 113, 0.3);
}

.ra-error-close {
  border: none;
  background: none;
  color: #fca5a5;
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
  padding: 0 2px;
}

.speak-btn {
  align-self: flex-start;
  margin-top: 4px;
  padding: 0;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.06);
  color: #8f8fa8;
  font-size: 9px;
  line-height: 1;
  cursor: pointer;
  opacity: 0;
  transition: all 0.2s ease;
}

/* 平时隐藏，hover 气泡时才露出来，避免每行都挂个按钮显得吵 */
.msg-row:hover .speak-btn,
.speak-btn.speaking {
  opacity: 1;
}

.speak-btn:hover {
  background: rgba(255, 255, 255, 0.14);
  color: #e8e8f0;
}

.speak-btn.speaking {
  border-color: rgba(102, 126, 234, 0.7);
  background: rgba(102, 126, 234, 0.3);
  color: #fff;
}

.chat-error-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
  padding: 10px 14px;
  border-radius: var(--radius-lg);
  background: rgba(248, 113, 113, 0.12);
  border: 1px solid rgba(248, 113, 113, 0.3);
  color: #fca5a5;
  font-size: 13px;
}

.error-text {
  flex: 1;
}

.error-retry {
  padding: 3px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid rgba(252, 165, 165, 0.5);
  background: transparent;
  color: #fca5a5;
  font-size: 12px;
  cursor: pointer;
}

.error-retry:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.error-close {
  border: none;
  background: transparent;
  color: #fca5a5;
  font-size: 18px;
  cursor: pointer;
  line-height: 1;
  padding: 0 4px;
}

.typing-bubble {
  display: flex;
  gap: 5px;
  padding: 16px 20px;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: var(--radius-xl);
  border-bottom-left-radius: 6px;
}

.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #8888aa;
  animation: bounce 1.4s ease-in-out infinite;
}

.dot:nth-child(2) { animation-delay: 0.2s; }
.dot:nth-child(3) { animation-delay: 0.4s; }

@keyframes bounce {
  0%, 60%, 100% { transform: translateY(0); }
  30% { transform: translateY(-6px); }
}

.scroll-anchor {
  height: 1px;
}

.input-area {
  margin: 0 16px 16px;
  padding: 12px 12px 12px 20px;
  display: flex;
  align-items: flex-end;
  gap: 12px;
  flex-shrink: 0;
}

.input-area textarea {
  flex: 1;
  min-height: 44px;
  max-height: 120px;
  resize: none;
  border: none;
  outline: none;
  background: transparent;
  color: #e8e8f0;
  font-size: 15px;
  line-height: 1.5;
  font-family: inherit;
}

.input-area textarea::placeholder {
  color: #555570;
}

.pending-notice {
  margin: 0;
  padding: 12px 0;
  text-align: center;
  color: #fdba74;
  font-size: 0.9rem;
  width: 100%;
}

.send-btn {
  width: 80px;
  height: 44px;
  border: none;
  border-radius: var(--radius-lg);
  background: linear-gradient(135deg, #7b5cff, #b06cff);
  color: #fff;
  font-size: 15px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.2s;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}

.send-btn:hover:not(:disabled) {
  transform: translateY(-1px);
  box-shadow: 0 4px 16px rgba(123, 92, 255, 0.4);
}

.send-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.send-loading {
  width: 18px;
  height: 18px;
  border: 2px solid rgba(255, 255, 255, 0.3);
  border-top-color: #fff;
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

/* ========== 右栏 ========== */
.right-panel {
  padding: 20px 16px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  border-left: 1px solid rgba(255, 255, 255, 0.06);
  overflow-y: auto;
}

.favor-card {
  padding: 20px;
  text-align: center;
  flex-shrink: 0;
}

.favor-ring-wrap {
  position: relative;
  width: 120px;
  height: 120px;
  margin: 0 auto 12px;
}

.favor-ring {
  width: 100%;
  height: 100%;
  transform: rotate(-90deg);
}

.ring-bg {
  fill: none;
  stroke: rgba(255, 255, 255, 0.06);
  stroke-width: 8;
}

.ring-fill {
  fill: none;
  stroke: url(#favorGrad);
  stroke-width: 8;
  stroke-linecap: round;
  stroke-dasharray: 326.73;
  transition: stroke-dashoffset 0.8s ease;
  stroke: #ff6b9d;
}

.favor-center {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}

.favor-num {
  font-size: 32px;
  font-weight: 800;
  background: linear-gradient(135deg, #ff6b9d, #c8b6ff);
  -webkit-background-clip: text;
  -webkit-text-fill-color: transparent;
  background-clip: text;
  line-height: 1;
}

.favor-unit {
  font-size: 11px;
  color: #666680;
}

.favor-level {
  font-size: 16px;
  font-weight: 600;
  color: #ff6b9d;
  margin-bottom: 12px;
}

.rel-info {
  display: flex;
  justify-content: center;
  gap: 8px;
  font-size: 13px;
  margin-bottom: 8px;
}

.rel-label {
  color: #666680;
}

.rel-value {
  color: #c8b6ff;
  font-weight: 500;
}

.rel-reason {
  font-size: 12px;
  color: #555570;
  line-height: 1.5;
  padding: 0 8px;
}

.memory-card,
.events-card {
  padding: 16px;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.memory-list,
.events-list {
  flex: 1;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.memory-item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  background: rgba(255, 255, 255, 0.03);
  border-radius: var(--radius-lg);
  font-size: 13px;
  line-height: 1.5;
  color: #aaaacc;
}

.memory-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #7b5cff;
  margin-top: 7px;
  flex-shrink: 0;
}

.memory-empty {
  text-align: center;
  color: #444460;
  font-size: 13px;
  padding: 20px 0;
}

.event-item {
  padding: 10px 12px;
  background: rgba(255, 255, 255, 0.03);
  border-radius: var(--radius-lg);
}

.event-time {
  display: block;
  font-size: 11px;
  color: #555570;
  margin-bottom: 4px;
}

.event-text {
  font-size: 13px;
  color: #aaaacc;
  line-height: 1.5;
}

/* 滚动条 */
::-webkit-scrollbar {
  width: 5px;
}

::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.1);
  border-radius: 999px;
}

::-webkit-scrollbar-thumb:hover {
  background: rgba(255, 255, 255, 0.18);
}

/* ========== 移动端 Tab 栏 + 抽屉 ========== */

.mobile-tab-bar {
  display: none;
}

.mobile-drawer {
  display: none;
}

.mobile-hidden {
  /* desktop: no-op */
}

/* 响应式：窄屏仅保留中间聊天区 */
@media (max-width: 1100px) {
  .chat-layout {
    grid-template-columns: minmax(220px, 260px) minmax(280px, 1fr) minmax(220px, 280px);
  }
}

@media (max-width: 900px) {
  .chat-layout {
    grid-template-columns: 1fr;
  }

  .left-panel,
  .right-panel {
    display: none;
  }

  /* 移动端 Tab 栏 */
  .mobile-tab-bar {
    display: flex;
    flex-shrink: 0;
    margin-top: auto;
    border-top: 1px solid rgba(255, 255, 255, 0.06);
    background: rgba(10, 10, 20, 0.95);
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    padding: 6px 8px env(safe-area-inset-bottom, 8px);
    gap: 4px;
  }

  .mobile-tab {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    padding: 8px 4px;
    border: none;
    border-radius: var(--radius-lg);
    background: transparent;
    color: #666680;
    cursor: pointer;
    transition: all 0.2s ease;
  }

  .mobile-tab.active {
    background: rgba(123, 92, 255, 0.15);
    color: #c8b6ff;
  }

  .mobile-tab:active {
    transform: scale(0.95);
  }

  .tab-icon {
    font-size: 18px;
  }

  .tab-label {
    font-size: 10px;
    font-weight: 500;
  }

  /* 移动端隐藏消息区（非聊天 tab 时） */
  .mobile-hidden {
    display: none !important;
  }

  /* 移动端隐藏输入区（非聊天 tab 时）配合 sibling 选择器不现实，
     用 v-show 绑定更可靠 —— 但当前结构输入区在 tab 栏外面。
     这里用 CSS 无法直接控制，改为：当 mobileTab !== 'chat' 时隐藏输入区。
     实际上 tab 栏在输入区之后，用 CSS ~ 选择器不行。
     所以给 input-area 也加一个 class。 */

  /* 移动端抽屉面板 */
  .mobile-drawer {
    display: flex;
    flex: 1;
    overflow-y: auto;
    padding: 16px;
  }

  .mobile-drawer-inner {
    width: 100%;
  }

  .mobile-char-portrait {
    width: 100px;
    height: 130px;
    margin: 0 auto 16px;
    border-radius: var(--radius-xl);
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    box-shadow: 0 8px 32px rgba(123, 92, 255, 0.3);
  }

  .mobile-char-portrait .portrait-img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  .mobile-char-portrait .portrait-initial {
    font-size: 48px;
    font-weight: 800;
    color: rgba(255, 255, 255, 0.9);
  }

  .mobile-char-name {
    text-align: center;
    font-size: 22px;
    font-weight: 700;
    margin-bottom: 8px;
    background: linear-gradient(135deg, #fff, #c8b6ff);
    -webkit-background-clip: text;
    -webkit-text-fill-color: transparent;
    background-clip: text;
  }

  .mobile-char-desc {
    text-align: center;
    font-size: 13px;
    color: var(--text-muted);
    margin-bottom: 20px;
    line-height: 1.6;
  }

  .mobile-char-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .mobile-favor {
    display: flex;
    flex-direction: column;
    align-items: center;
    padding-top: 24px;
  }

  .mobile-section-title {
    font-size: 15px;
    font-weight: 600;
    color: #aaaacc;
    margin-bottom: 14px;
  }

  .mobile-memory-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  /* 移动端输入区也要适配 */
  .input-area {
    margin-bottom: 8px;
  }
}
</style>

/* ── 记忆回响（E3）── */
.memory-echo {
  margin-top: 4px;
}

.echo-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.12);
  color: var(--text-secondary);
  cursor: pointer;
  user-select: none;
  transition: background 0.15s ease;
}

.echo-chip:hover {
  background: rgba(148, 163, 184, 0.2);
}

.echo-caret {
  font-size: 9px;
  opacity: 0.7;
}

.echo-panel {
  margin-top: 6px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: rgba(99, 102, 241, 0.07);
  border: 1px solid rgba(99, 102, 241, 0.18);
  max-width: 420px;
}

.echo-group + .echo-group {
  margin-top: 8px;
}

.echo-group-title {
  font-size: 11px;
  color: var(--text-secondary);
  margin-bottom: 4px;
  opacity: 0.85;
}

.echo-items {
  list-style: none;
  margin: 0;
  padding: 0;
}

.echo-item {
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-primary);
  padding-left: 10px;
  position: relative;
}

.echo-item::before {
  content: '·';
  position: absolute;
  left: 2px;
  color: var(--text-secondary);
}
