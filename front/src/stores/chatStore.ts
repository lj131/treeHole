import { defineStore } from 'pinia'
import {
  sendChatStream,
  switchCharacter,
  getHistory,
  getCurrentCharacter,
  getCharacterState,
  getRelationship,
  getCharacters,
  getLongMemory,
  getEvents,
  getProactive,
  getGreeting,
} from '@/api'
import type {
  Character,
  CharacterBrief,
  CharacterState,
  Relationship,
  ChatMessage,
  EventItem,
  MemoryEcho,
} from '@/types/api'
import type { ActivityInvitation } from '@/api/activity'
import type { Interjection, Invitation } from '@/api/chat'
import { sendNotification } from '@/utils/notification'
import { burstText, expandBreaks } from '@/utils/chatBurst'

export const useChatStore = defineStore('chat', {
  state: () => ({
    messages: [] as ChatMessage[],
    longMemory: [] as string[],
    events: [] as EventItem[],
    favorability: 50,
    relationship: { level: '陌生', last_reason: '' } as Relationship,
    loading: false,
    streaming: false,
    /** E8 群聊模式：开的时候其他人可能插嘴。**默认关**。 */
    groupMode: false,
    /** E11：开的时候她可能顺势约你出去。**默认关**。 */
    activityMode: false,
    /** 当前这一会话收到的活动邀请（一次一个） */
    activityInvitation: null as ActivityInvitation | null,
    switching: false,
    character: null as Character | null,
    characterState: { mood: '平静', energy: 80, current_event: '' } as CharacterState,
    availableCharacters: [] as CharacterBrief[],
    currentCharacterId: '',
    error: null as string | null,
    lastFailedMessage: null as string | null,
    _msgSeq: 0,
    _abortFn: null as (() => void) | null,
    _editingIndex: -1,       // 正在编辑的消息 index（-1 = 未编辑）
    _editingText: '',        // 编辑中的文本
  }),

  getters: {
    characterName: (state) => state.character?.name ?? '林婉',
    mood: (state) => state.characterState.mood ?? '平静',
    energy: (state) => state.characterState.energy ?? 80,
    displayMessages: (state) =>
      state.messages.filter((m) => m.role === 'user' || m.role === 'assistant'),
    favorLevel: (state) => {
      const f = state.favorability
      if (f >= 80) return '挚爱'
      if (f >= 60) return '亲密'
      if (f >= 40) return '朋友'
      if (f >= 20) return '熟悉'
      return '陌生'
    },
    /** 最后一条 AI 消息的 index（用于重新生成按钮） */
    lastAssistantIndex: (state) => {
      for (let i = state.messages.length - 1; i >= 0; i--) {
        const m = state.messages[i]
        if (m && m.role === 'assistant' && m.content) return i
      }
      return -1
    },
  },

  actions: {
    async refreshAll() {
      const [characterRes, stateRes, relRes, historyRes, longMemRes, eventsRes, charsRes] =
        await Promise.all([
          getCurrentCharacter(),
          getCharacterState(),
          getRelationship(),
          getHistory(),
          getLongMemory(),
          getEvents(),
          getCharacters(),
        ])

      this.character = characterRes.character
      this.currentCharacterId = characterRes.character.id
      this.characterState = stateRes.state ?? {}
      this.relationship = relRes.relationship ?? {}
      this.favorability = relRes.favorability ?? 50
      // 历史里分段回复存的是"完整文本 + breaks 偏移"，还原成多条气泡，
      // 否则刷新后"她连发的三条"会合并成一条（2026-12-01 修）。
      this.messages = expandBreaks(historyRes.messages ?? [])
      this.longMemory = longMemRes.long_memory ?? []
      this.events = eventsRes.events ?? []
      this.availableCharacters = charsRes.characters ?? []
    },

    /** 发送消息（核心） */
    async send(message: string) {
      this.loading = true
      this.streaming = false
      this.error = null

      const userMsg: ChatMessage = {
        role: 'user',
        content: message,
        id: ++this._msgSeq,
        failed: false,
      }
      this.messages.push(userMsg)

      const assistantMsg: ChatMessage = {
        role: 'assistant',
        content: '',
        id: ++this._msgSeq,
        failed: false,
      }
      this.messages.push(assistantMsg)
      // 当前正在流式写入的气泡。分段（break）之后会指向**新**气泡，
      // 所以不能是 const —— 但 `memories` 永远挂在**第一条**上。
      let msgIndex = this.messages.length - 1
      const memoriesIndex = msgIndex

      const { abort } = sendChatStream(message, {
        // 记忆回响（E3）：后端在首个 token 之前发这个事件。
        // 用 spread 保留 content —— onMemories 先于 onToken 到达，
        // 这里不能把已累积的内容覆盖掉。
        onMemories: (memories: MemoryEcho[]) => {
          const msgs = [...this.messages]
          const current = msgs[memoriesIndex]
          if (!current) return
          msgs[memoriesIndex] = { ...current, memories }
          this.messages = msgs
        },
        // 分段（2026-12-01）：后端在句末断开，这里另起一个气泡。
        // 标 `continuation` 让 UI 不再重复头像/名字（见 Chat.vue）。
        onBreak: () => {
          const msgs = [...this.messages]
          const prev = msgs[msgIndex]
          // 上一段是空的（比如断点正好落在流末尾）→ 不新建，避免空气泡
          if (prev && !prev.content) return
          msgs.push({
            role: 'assistant',
            content: '',
            id: ++this._msgSeq,
            failed: false,
            continuation: true,
          })
          this.messages = msgs
          msgIndex = msgs.length - 1
        },
        // E8 群聊插嘴：作为**一条新消息**入列（带说话者）。
        // 主答还在流式时它不会来（后端在 done 之后才发），所以不会打乱顺序。
        onInterjection: (interjection: Interjection) => {
          const msgs = [...this.messages]
          msgs.push({
            role: 'assistant',
            content: interjection.text,
            id: ++this._msgSeq,
            failed: false,
            speaker: interjection.speaker,
            speakerName: interjection.name,
          })
          this.messages = msgs
        },
        onInvitation: (invitation: Invitation) => {
          // 直接替换（一次只有一个 pending 邀请）
          this.activityInvitation = { ...invitation, status: 'pending' }
        },
        onToken: (token: string, speaker?: string, speakerName?: string) => {
          if (!this.streaming) this.streaming = true
          const msgs = [...this.messages]
          const current = msgs[msgIndex]
          if (!current) return
          msgs[msgIndex] = {
            ...current,
            content: current.content + token,
            // 只在第一次带 speaker 时记（后续 token 都一样，省得每次重建对象）
            speaker: speaker ?? current.speaker,
            speakerName: speakerName ?? current.speakerName,
          }
          this.messages = msgs
        },
        onDone: (favorability: number) => {
          this._dropEmptyTrailingBubbles()
          this._finishStream(favorability, assistantMsg)
        },
        onError: (errorMsg: string) => {
          // 分段后可能已经建了多个气泡，全部清掉（按本轮起始 id 往后切）
          this.messages = this.messages.filter(
            (m) => m.id !== assistantMsg.id && !(typeof m.id === 'number' && m.id > (assistantMsg.id as number)),
          )
          this._markFailed(userMsg.id!, message, errorMsg)
          this.loading = false
          this.streaming = false
          this._abortFn = null
        },
      }, { group: this.groupMode, activityInvite: this.activityMode })
      this._abortFn = abort
    },

    /**
     * 清掉尾部**空**的 assistant 气泡。
     *
     * 后端在句末断句，如果断点正好落在回复的最后一句上（流已经结束），
     * 前端会收到 break 并新建一个气泡，但后面再没有 token 了 ——
     * 于是留下一个空泡。这里在 done 时兜底收掉。
     */
    _dropEmptyTrailingBubbles() {
      const msgs = [...this.messages]
      while (msgs.length) {
        const last = msgs[msgs.length - 1]
        if (last && last.role === 'assistant' && !last.content) msgs.pop()
        else break
      }
      this.messages = msgs
    },

    /**
     * 「你终于来了」—— 隔了一段时间回来时她的第一句话（2026-12-01）。
     *
     * 服务端负责判定 + 生成 + 落历史，这里只把结果补进当前视图。
     * 返回是否真的加了一条（调用方据此决定要不要滚到底）。
     */
    async fetchGreeting(): Promise<boolean> {
      if (this.loading) return false
      try {
        const res = await getGreeting()
        if (!res.message) return false
        this.messages.push({
          role: 'assistant',
          content: res.message,
          id: ++this._msgSeq,
          failed: false,
        })
        return true
      } catch {
        // 问候是点缀：网络失败就算了，不能拦住进聊天页
        return false
      }
    },

    /** 内部：流式完成后处理 */
    _finishStream(favorability: number, _assistantMsg: ChatMessage) {
      this.favorability = favorability
      this.lastFailedMessage = null
      this.loading = false
      this.streaming = false
      this._abortFn = null

      // 分段后最后一条 assistant 只是「这一轮的尾巴」（比如"这回够详细了吧？"）。
      // 桌面通知要念整轮，和 Chat.vue 的 speak() 用同一套拼接逻辑（2026-12-01 修）。
      const lastAiIdx = this.messages.reduce(
        (found, m, i) => (m.role === 'assistant' ? i : found),
        -1,
      )
      if (lastAiIdx >= 0) {
        const whole = burstText(this.messages, lastAiIdx)
        if (whole) sendNotification(this.characterName, whole)
      }

      Promise.all([getCharacterState(), getRelationship(), getLongMemory(), getEvents()])
        .then(([stateRes, relRes, longMemRes, eventsRes]) => {
          this.characterState = stateRes.state ?? this.characterState
          this.relationship = relRes.relationship ?? this.relationship
          this.longMemory = longMemRes.long_memory ?? this.longMemory
          this.events = eventsRes.events ?? this.events
        })
        .catch(() => {})
    },

    /** 中止流式输出 */
    abortStream() {
      if (this._abortFn) {
        this._abortFn()
        this._abortFn = null
      }
    },

    /** 重新生成最后一条 AI 回复 */
    async regenerate() {
      if (this.loading) return
      // 找到最后一条 user 消息和 assistant 消息
      const msgs = [...this.messages]
      let lastUserIdx = -1
      let lastAssistantIdx = -1
      for (let i = msgs.length - 1; i >= 0; i--) {
        const m = msgs[i]
        if (!m) continue
        if (lastAssistantIdx === -1 && m.role === 'assistant' && m.content) {
          lastAssistantIdx = i
        }
        if (lastUserIdx === -1 && m.role === 'user') {
          lastUserIdx = i
        }
        if (lastUserIdx !== -1 && lastAssistantIdx !== -1) break
      }
      if (lastUserIdx === -1) return
      const userMsg = msgs[lastUserIdx]
      if (!userMsg) return
      // 删掉这条 user 消息**及其后所有气泡**，再重新发一次。
      // ⚠️ 两个坑都在这里：
      //   ① 分段后一轮回复是**多个**气泡，只删最后一条会留下半截；
      //   ② `send()` 自己会 push 一条 user 消息 —— 如果这里保留原 user 消息，
      //      界面上就会出现两条一模一样的提问（老 bug，2026-12-01 一并修掉）。
      this.messages = msgs.slice(0, lastUserIdx)
      await this.send(userMsg.content)
    },

    /** 编辑用户消息并重新发送 */
    startEdit(msgIndex: number) {
      const msg = this.displayMessages[msgIndex]
      if (!msg || msg.role !== 'user') return
      // 找到在 this.messages 中的真实 index
      const realIdx = this._realIndex(msgIndex)
      this._editingIndex = realIdx
      this._editingText = msg.content
    },

    cancelEdit() {
      this._editingIndex = -1
      this._editingText = ''
    },

    async confirmEdit(newText: string) {
      if (this._editingIndex < 0 || !newText.trim()) return
      const editIdx = this._editingIndex
      // 删除该 user 消息之后的所有消息（包括对应的 assistant 回复）
      this.messages = this.messages.slice(0, editIdx)
      this._editingIndex = -1
      this._editingText = ''
      await this.send(newText.trim())
    },

    /** displayMessages index → real messages index 转换 */
    _realIndex(displayIdx: number): number {
      let count = -1
      for (let i = 0; i < this.messages.length; i++) {
        const m = this.messages[i]
        if (m && (m.role === 'user' || m.role === 'assistant')) {
          count++
          if (count === displayIdx) return i
        }
      }
      return -1
    },

    _markFailed(msgId: string | number, message: string, errorMsg: string) {
      const msg = this.messages.find((m) => m.id === msgId)
      if (msg) msg.failed = true
      this.lastFailedMessage = message
      this.error = errorMsg
    },

    async retry() {
      if (!this.lastFailedMessage || this.loading) return
      const msg = this.lastFailedMessage
      this.messages = this.messages.filter((m) => !m.failed)
      await this.send(msg)
    },

    clearError() {
      this.error = null
    },

    async switchCharacter(characterId: string) {
      if (characterId === this.currentCharacterId) return
      this.switching = true
      try {
        await switchCharacter(characterId)
        await this.refreshAll()
      } finally {
        this.switching = false
      }
    },

    async checkProactive() {
      if (this.loading || this.switching) return
      try {
        const res = await getProactive()
        const message = res.message?.trim()
        if (!message) return
        const last = this.messages[this.messages.length - 1]
        if (last?.role === 'assistant' && last.content === message) return
        this.messages.push({ role: 'assistant', content: message })
      } catch {}
    },
  },
})
