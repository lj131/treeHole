export interface Character {
  id: string
  name: string
  description?: string
  personality?: string
  system_prompt?: string
  avatar?: string
  /** @deprecated 旧字段，仅作兼容；新代码读 model3d */
  vrm_model?: string
  /** 3D 模型配置（VRM / glTF / MMD），未配置时为 null */
  model3d?: Model3DConfig | null
  created_by?: number
}

/** MMD 附属资源（PMX/PMD 使用；贴图路径写在模型内部，必须按相对路径取） */
export interface MmdAssets {
  /** 资源目录，形如 /models/{token}/，传给 MMDLoader.setResourcePath */
  resource_path?: string
  /** 可用动作列表 */
  motions?: string[]
  /** 当前播放的动作；空表示不播放 VMD */
  active_motion?: string
  /** 已上传的贴图（用于界面展示 / 删除清理） */
  textures?: string[]
}

/** 3D 模型配置（后端角色 JSON 的 model3d 字段） */
export interface Model3DConfig {
  url: string
  format: 'vrm' | 'glb' | 'gltf' | 'pmx' | 'pmd' | string
  enabled?: boolean
  /** 模型缩放，0.1–5 */
  scale?: number
  /** 绕 Y 轴初始旋转（度），-180–180 */
  rotation_y?: number
  position?: { x: number; y: number; z: number }
  /** 相机距离，0.3–5（越大越远） */
  camera_distance?: number
  /** 相机高度，0–3 */
  camera_height?: number
  /** 视场角，10–90 */
  camera_fov?: number
  /** 默认表情：neutral/happy/angry/sad/relaxed/surprised */
  default_expression?: string
  auto_rotate?: boolean
  background?: string
  /** MMD 资源；非 MMD 模型通常为空对象 */
  mmd?: MmdAssets
  updated_at?: string
}

/** 角色列表里的 3D 模型摘要 */
export interface Model3DSummary {
  url: string
  format: string
  enabled: boolean
}

/** GET /character/model 响应 */
export interface CharacterModelResponse {
  character_id: string
  model3d: Model3DConfig | null
  supported_expressions: string[]
  max_size_mb: number
}

/** POST /character/model/config 请求体（局部更新） */
export interface Model3DConfigPatch {
  url?: string
  format?: string
  enabled?: boolean
  scale?: number
  rotation_y?: number
  position?: { x: number; y: number; z: number }
  camera_distance?: number
  camera_height?: number
  camera_fov?: number
  default_expression?: string
  auto_rotate?: boolean
  background?: string
  mmd?: MmdAssets
}

export interface User {
  id: number
  username: string
  role: string
  status: string
  created_at?: string
  daily_chat_limit: number
  character_limit: number
  today_chat_count?: number
  character_count?: number
}

export interface UsageByEndpoint {
  count: number
  tokens_in: number
  tokens_out: number
}

export interface UsageSummary {
  user_id: number
  days: number
  by_endpoint: Record<string, UsageByEndpoint>
}

export interface CharacterBrief {
  id: string
  name: string
  description?: string
  avatar?: string
  created_by?: number | null
  /** 3D 模型摘要（未配置为 null） */
  model3d?: Model3DSummary | null
}

export interface CharacterCreateInput {
  keyword: string
  name?: string
}

export interface CharacterState {
  mood?: string
  energy?: number
  current_event?: string | { title?: string; description?: string; event_date?: string; start_time?: string; impact?: number }
}

export interface Relationship {
  level?: string
  last_reason?: string
}

export interface StoryBranchPoint {
  stage: number
  at?: string
  reason?: string
  favorability?: number
  alt_direction?: string
}

export interface Story {
  // 新格式 (stories 数组中的项)
  id?: string
  title?: string
  description?: string
  type?: 'main' | 'side'
  status?: 'active' | 'paused' | 'completed'
  stage?: number
  max_stage?: number
  stages?: string[]
  branch_points?: StoryBranchPoint[]
  tags?: string[]
  started_at?: string
  last_advance_date?: string
  changed?: boolean
  world_event_id?: string
  // 兼容旧字段
  story_id?: string
  last_update_date?: string
}

export interface StoryHistoryItem {
  id?: string
  title?: string
  type?: 'main' | 'side'
  stages?: string[]
  branch_points?: StoryBranchPoint[]
  total_stages?: number
  completed_at?: string
}

export interface World {
  id: string
  name: string
  description?: string
  background?: string
  world_event?: {
    title?: string
    impact?: number
  }
}

export interface EventItem {
  time?: string
  event: string
}

export interface MemorySearchResult {
  text: string
  collection: string // profile/long_memory/story/events/relationship/chat_summary
  score: number // 越小越相关（向量距离）
  weighted_score?: number
  metadata?: Record<string, unknown>
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
  id?: string | number
  failed?: boolean
  /**
   * E8 群聊：这条消息的说话者（character_id）。
   * 单聊模式下等于当前角色；插嘴消息是别人的 id。
   * `undefined` = 老消息 / 无说话者信息。
   */
  speaker?: string
  /** 说话者显示名 */
  speakerName?: string
  /**
   * 记忆回响（E3）：生成这条回复时参考了哪些记忆。
   *
   * **挂在消息上而不是全局 store** —— 每条消息参考的记忆不同，
   * 用全局状态会导致翻历史时每条都显示同一个数字。
   * `undefined` = 还没收到（老消息）；`[]` = 这轮确实没参考。
   */
  memories?: MemoryEcho[]
  /**
   * 分段（2026-12-01）：这条是**同一轮回复的后半截**，不是新的一句话。
   *
   * 后端把长回复在句末切成几条发，前端渲染成独立气泡；
   * 标了 `continuation` 的气泡**不再重复头像和名字**，
   * 视觉上像"她连着发了三条"而不是"三个人在说话"。
   */
  continuation?: boolean
  /**
   * 分段断点在 `content` 里的字符偏移（2026-12-01）。
   *
   * 后端只把完整回复存进历史，断点单独存这里；加载历史时前端按偏移
   * 拆回多条气泡。否则"她连发三条"刷新后会合并成一条。
   */
  breaks?: number[]
}

/** 一条被参考的记忆（E3）。**不带 score** —— 那是 distance，给用户看只会困惑。 */
export interface MemoryEcho {
  text: string
  collection: string
}

export interface UserProfile {
  name?: string
  city?: string
  job?: string
  mood?: string
  recent_topics?: string[]
  [key: string]: unknown
}

/** 一场梦（梦境日记，D2） */
export interface DreamEntry {
  date: string
  text: string
}

/** 待投递的一场梦（proactive 通道会把它说给用户听） */
export interface PendingDream {
  text: string
  date: string
  delivered: boolean
}

export interface FullMemory {
  profile?: UserProfile
  favorability?: number
  long_memory?: string[]
  events?: EventItem[]
  chat_summary?: string[]
  relationship?: Relationship
  character_state?: CharacterState
  story?: Story // 兼容字段（取主线 active）
  stories?: Story[]
  story_history?: StoryHistoryItem[]
  last_chat_time?: string
  /** 梦境日记历史（新→旧不保证，按 date 倒序展示），最多 20 条 */
  dreams?: DreamEntry[]
  /** 待投递的一场梦（可能不存在） */
  dream?: PendingDream
  /** 角色自我意识（A4）：认识起点 / 好感轨迹 / 关系里程碑。E4 用它画关系时间线。 */
  self_awareness?: SelfAwareness
}

export interface NpcRelationship {
  favorability?: number
  trust?: number
  intimacy?: number
}

export interface NpcDialogue {
  speaker?: string
  content?: string
}

export interface NpcInteractionRecord {
  time?: string
  summary?: string
  dialogues?: NpcDialogue[]
  world_impact?: string
  event_id?: string
}

export interface NpcGossip {
  time?: string
  source?: string
  target?: string
  content?: string
}

export interface WorldImpactRecord {
  time?: string
  impact?: string
}

export interface WorldInteractionsSnapshot {
  world_id?: string
  characters?: Record<string, string>
  relationships?: Record<string, Record<string, NpcRelationship>>
  recent_interactions?: NpcInteractionRecord[]
  gossip?: NpcGossip[]
  world_impacts?: WorldImpactRecord[]
  last_interaction_date?: string
}

// ============================================================
// 语音包（Voice Pack）—— 全局库，管理员维护
// ============================================================

/** TTS 引擎：edge = 云端固定音色（立即可用）；clone = 本地音色克隆（用上传的录音）。
 *  ⚠️ 引擎**能不能用**看 `available` / `engine_available`，别从 label 文案里读 ——
 *  label 只说"这是什么"（2026-10-31：label 曾写「需部署引擎」，装好后仍显示，误导用户）。 */
export type VoiceEngine = 'edge' | 'clone'

/** 一个语音包：同时装「音色参数」和「参考音频」 */
export interface VoicePack {
  id: string
  name: string
  description: string
  engine: VoiceEngine | string
  voice_name: string
  speaking_rate: number
  pitch: number
  volume: number
  style: string
  /** 是否已上传参考音频（音色克隆用） */
  has_reference_audio: boolean
  reference_audio: string | null
  reference_text: string
  /** 该包所用引擎当前是否真的能合成（UI 据此打「引擎未部署」标记） */
  engine_available?: boolean
  created_at?: string | null
  updated_at?: string | null
}

/** 可选音色 */
export interface VoiceOption {
  short_name: string
  label: string
  gender: string
  locale: string
}

export interface VoiceEngineInfo {
  engine: string
  available: boolean
  label: string
}

export interface VoiceOptionsResponse {
  voices: VoiceOption[]
  engines: VoiceEngineInfo[]
  default_voice: string
  max_packs: number
  max_ref_size_mb: number
  allowed_audio_exts: string[]
}

/** 某角色当前生效的音色（含来源，方便 UI 说清「这个声音是哪来的」） */
export interface CharacterVoiceBinding {
  character_id: string
  character_name: string
  avatar: string
  pack_id: string | null
  effective_source: 'pack' | 'legacy' | 'default' | string
  effective_voice: string
  effective_pack_name: string | null
}

export interface VoicePacksResponse {
  packs: VoicePack[]
  bindings: CharacterVoiceBinding[]
  max_packs: number
}

/** 新建/更新语音包（PATCH 语义：只传要改的字段） */
export interface VoicePackInput {
  name?: string
  description?: string
  engine?: string
  voice_name?: string
  speaking_rate?: number
  pitch?: number
  volume?: number
  style?: string
  reference_text?: string
}

/** 试听：传 pack_id，或传即时参数（新建时试听还没保存的配置） */
export interface VoicePreviewInput {
  pack_id?: string
  text?: string
  engine?: string
  voice_name?: string
  speaking_rate?: number
  pitch?: number
  volume?: number
}

// ============================================================
// 系统配置（仅管理员）
// ============================================================

/** 一个可配置项。前端**按 schema 渲染**，不写死表单。 */
export interface SystemConfigField {
  key: string
  label: string
  group: string
  /** 'string' | 'int' | 'float' */
  kind: string
  value: string | number
  default: string | number
  minimum: number | null
  maximum: number | null
  step: number | null
  /** 非空 = 用下拉选择 */
  choices: string[]
  /** true = 改完需要重启进程才生效 */
  restart_required: boolean
  hint: string
  /** 是否被显式改过（可恢复默认） */
  overridden: boolean
}

export interface SystemConfigResponse {
  groups: string[]
  fields: SystemConfigField[]
}

/** 局部更新；值为 null 表示删除覆盖、恢复默认 */
export interface SystemConfigPatch {
  values: Record<string, string | number | null>
}


// ============================================================
// 桌面挂件（Electron）宿主 API
// ============================================================

/**
 * `window.widgetApi`：Electron 宿主通过 preload 暴露。浏览器环境下 undefined，
 * 所以全部字段可选，使用时必须 `?.` 或判空。
 *
 * ⚠️ 这些全局声明**必须留在 api.ts**（一个确实被全项目 import 的 module）。
 * 以前放在 `types/electron.d.ts` 里，没人 import 它，tsc 就不会求值其中的
 * `declare global`，于是 `window.widgetApi` 报
 * "Property 'widgetApi' does not exist on type 'Window'"——
 * 而且只在真正用到该字段的文件里报错，很难定位。
 */
export interface WidgetApi {
  setSize: (mode: 'compact' | 'expanded') => Promise<void>
  toggleAlwaysOnTop: () => Promise<boolean>
  hide: () => Promise<void>
  show: () => Promise<void>
  toggleVisibility: () => Promise<void>
  /** 读系统里的开机自启真实状态 */
  getAutoLaunch: () => Promise<boolean>
  /** 设置开机自启，resolve 的是**系统里的实际结果**（可能被策略/权限否决） */
  setAutoLaunch: (enabled: boolean) => Promise<boolean>
  dragStart: () => void
  dragMove: () => void
  dragEnd: () => void
}


declare global {
  interface Window {
    widgetApi?: WidgetApi
  }
}


// ============================================================
// 世界日报（E1）—— 见 backend/funcation/digest.py
// ============================================================

/** 时间线条目的类别。前端按这个映射图标与配色。 */
export type DigestKind =
  | 'world_event'
  | 'npc_interaction'
  | 'gossip'
  | 'world_impact'
  | 'story'
  | 'dream'
  | 'proactive'
  | 'milestone'
  | 'memory_event'

export interface DigestEntry {
  /** ISO 分钟精度，如 "2026-10-16T09:30" */
  at: string
  /** "2026-10-16" —— 后端算好的分组键，前端别自己再解析一遍 */
  date: string
  kind: DigestKind
  title: string
  detail: string
  actors: string[]
  character_id?: string
}

export interface WorldDigest {
  generated_at: string
  range: { days: number }
  entries: DigestEntry[]
  counts: Partial<Record<DigestKind, number>>
  summary: string
  total: number
}


// ============================================================
// 角色自我意识（A4）—— 见 backend/funcation/memory_center.py
// ============================================================

export interface SelfAwarenessMilestone {
  date: string
  from: string
  to: string
}

export interface SelfAwarenessTrailPoint {
  date: string
  value: number
}

export interface SelfAwareness {
  first_chat_date?: string
  peak_favorability?: number
  /** **可能是空串**：好感从没超过初始峰值时后端不写日期 */
  peak_fav_date?: string
  min_favorability?: number
  min_fav_date?: string
  milestones?: SelfAwarenessMilestone[]
  fav_trail?: SelfAwarenessTrailPoint[]
}
