import { request } from './request'
import type { ChatMessage, MemoryEcho } from '@/types/api'

export interface ChatResponse {
  reply?: string
  favorability?: number
  error?: string
}

export const sendChat = (message: string) => {
  return request<ChatResponse>('/chat', {
    method: 'POST',
    body: JSON.stringify({ message }),
  })
}

// SSE 流式回调
/** E8 群聊插嘴：别人接的一句话（独立于主答的一条消息） */
export interface Interjection {
  speaker: string
  name: string
  text: string
}

/** E11 活动邀请：她约你出去 */
export interface Invitation {
  activity: string
  message: string
  by?: string
  status?: string
}

export interface StreamCallbacks {
  onToken: (token: string, speaker?: string, speakerName?: string) => void
  onDone: (favorability: number) => void
  onError: (error: string) => void
  /** 记忆回响（E3）：这轮参考了哪些记忆。**在首个 token 之前**回调一次。 */
  onMemories?: (memories: MemoryEcho[]) => void
  /** 群聊插嘴（E8）：主答完成后，别人接的一句话（约 25% 概率）。 */
  onInterjection?: (interjection: Interjection) => void
  /** 活动邀请（E11）：她约你出去（主答完成后，需满足好感度/时段等门槛）。 */
  onInvitation?: (invitation: Invitation) => void
  /**
   * 分段（2026-12-01）：主答在这里断一句，**后面还有 token**。
   * 收到后应当另起一个气泡 —— 真人发消息也是分几条发的。
   * 后端只在句末标点处断，且段数有上限（`chat.segment_max`）。
   */
  onBreak?: () => void
}

/**
 * 流式发送聊天消息（SSE），逐 token 回调。
 * 返回 abort 函数用于取消请求。
 * 不支持 ReadableStream 的环境将降级为普通 sendChat。
 */
export const sendChatStream = (
  message: string,
  callbacks: StreamCallbacks,
  options?: { group?: boolean; activityInvite?: boolean },
): { abort: () => void } => {
  const API_BASE_URL = import.meta.env.VITE_API_BASE || 'http://127.0.0.1:8000'
  const controller = new AbortController()

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  }
  try {
    const token = localStorage.getItem('auth_token')
    if (token) headers['Authorization'] = `Bearer ${token}`
  } catch {
    /* ignore */
  }

  fetch(`${API_BASE_URL}/chat/stream`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      message,
      group: options?.group ?? false,
      activity_invite: options?.activityInvite ?? false,
    }),
    signal: controller.signal,
  })
    .then(async (res) => {
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        callbacks.onError(`API Error ${res.status}: ${text}`)
        return
      }

      const reader = res.body?.getReader()
      if (!reader) {
        callbacks.onError('浏览器不支持流式读取')
        return
      }

      const decoder = new TextDecoder()
      let buffer = ''

      while (true) {
        const { done, value } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() || ''

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            try {
              const data = JSON.parse(line.slice(6))
              // 用 Array.isArray 而不是 `if (data.memories)` —— 空数组在 JS 里是
              // truthy，但**空数组是有意义的**（"这轮没参考记忆"），
              // 不能被 token/done 分支抢走。
              if (Array.isArray(data.memories)) {
                callbacks.onMemories?.(data.memories as MemoryEcho[])
              } else if (data.break) {
                // 分段：**必须在 token 分支之前判断**，否则会被当成空 token 吞掉。
                callbacks.onBreak?.()
              } else if (data.interjection) {
                // E8 插嘴是独立消息（不是主答的 token）
                callbacks.onInterjection?.(data.interjection as Interjection)
              } else if (data.invitation) {
                // E11 邀请也是 done 之后的独立事件
                callbacks.onInvitation?.(data.invitation as Invitation)
              } else if (data.token) {
                callbacks.onToken(data.token, data.speaker, data.speaker_name)
              } else if (data.done) {
                callbacks.onDone(data.favorability ?? 50)
              } else if (data.error) {
                callbacks.onError(data.error)
              }
            } catch {
              /* 解析失败跳过该行 */
            }
          }
        }
      }
    })
    .catch((err) => {
      if (err.name !== 'AbortError') {
        callbacks.onError(err.message || '发送失败')
      }
    })

  return { abort: () => controller.abort() }
}

export const getHistory = () => {
  return request<{ messages: ChatMessage[] }>('/history')
}

/**
 * 「你终于来了」—— 隔了一段时间回来时她的第一句话（2026-12-01）。
 *
 * 服务端判定 + 生成 + **落历史**，所以刷新页面不会丢。
 * `message` 为 `null` 是常态：刚聊完 / 这次离开已经问候过 / 功能关着。
 * 判定纯函数在 `funcation/absence_greeting.py`。
 */
export const getGreeting = () => {
  return request<{ message: string | null; level: number; hours: number }>('/chat/greeting')
}

export const getChatSummary = () => {
  return request<{ chat_summary: string[] }>('/chat-summary')
}

export const getProactiveMessage = () => {
  return request<{ message: string | null }>('/proactive-message')
}

export const getProactive = () => {
  return request<{ message: string | null }>('/proactive')
}

export const getCaringMessage = () => {
  return request<{ message: string | null }>('/caring-message')
}

/**
 * 把一段文本合成为当前角色音色的语音，返回音频 Blob。
 *
 * **不走 `request()`**：它只认 JSON 响应，而这里要收音频字节。
 * 失败时把后端的 `detail` 提出来 —— 引擎不可用的原因（如上游 403）必须让用户看见，
 * 不能塌缩成一句"播放失败"。
 */
export const synthesizeSpeech = async (text: string, characterId?: string): Promise<Blob> => {
  const base = import.meta.env.VITE_API_BASE || 'http://127.0.0.1:8000'
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  try {
    const token = localStorage.getItem('auth_token')
    if (token) headers['Authorization'] = `Bearer ${token}`
  } catch {
    // localStorage 不可用，忽略
  }

  const res = await fetch(`${base}/chat/tts`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ text, character_id: characterId }),
  })
  if (!res.ok) {
    let detail = ''
    try {
      detail = ((await res.json()) as { detail?: string })?.detail || ''
    } catch {
      // 响应不是 JSON（网关错误页之类），忽略
    }
    throw new Error(detail || `朗读失败（HTTP ${res.status}）`)
  }
  return res.blob()
}
