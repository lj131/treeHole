# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with this repository.

## Project Overview

Vue 3 + TypeScript frontend for an AI character chat interface. Connects to a Python FastAPI backend at `http://127.0.0.1:8000` (dev) or `/api` (Docker) for AI-powered conversations, and `ws://<host>/voice/call` for real-time voice calls via WebRTC.

## Development Commands

```bash
npm install          # Install dependencies
npm run dev          # Start dev server (hot reload)
npm run build        # Build for production (type-check + build)
npm run build-only   # Build without type-check (for CI)
npm run preview      # Preview production build
npm run type-check   # Type check with vue-tsc

# Linting & formatting
npm run lint         # Run all linters (oxlint + eslint)
npm run format       # Format code with Prettier

# Testing
npm run test:unit    # Run unit tests with Vitest
npm run test:e2e     # Run E2E tests with Playwright
npm run test:e2e -- --project=chromium  # Single browser
npm run test:e2e -- tests/example.spec.ts  # Single test file
npm run test:e2e -- --debug  # Debug mode

# Electron 桌面挂件 (D3)
npm run electron:dev    # 启动 Vite + Electron 开发
npm run electron:build  # 构建前端 + Electron 主进程
npm run electron:pack   # electron-builder 打包 Windows 安装包
```

## Architecture

### App Structure

```
src/
├── App.vue                    # Root component with nav
├── main.ts                    # Entry point (creates app, pinia, router)
├── router/index.ts            # Vue Router (hash mode: /, /chat, /characters, /memory, /settings, /widget, /admin)
├── stores/
│   ├── authStore.ts           # 认证状态
│   ├── chatStore.ts           # Chat state: messages, favorability, character, events
│   ├── widgetStore.ts         # Electron 挂件状态
│   └── counter.ts             # Example store (unused in production)
├── views/
│   ├── Chat.vue               # Main chat interface (3-column: character, chat, memory)
│   ├── CharactersView.vue     # Character management page (card grid + create-character modal)
│   ├── MemoryView.vue         # Memory center: stats + semantic search + overview + tabbed CRUD
│   ├── StoryView.vue           # 剧情可视化页（/story 路由）
│   ├── SettingsView.vue       # Settings page
│   ├── DesktopWidget.vue      # Electron 桌面挂件 (compact/expanded 模式)
│   ├── AdminView.vue          # Admin management panel
│   ├── HomeView.vue           # Landing page
│   └── AboutView.vue          # "世界与设置" page (world switch, avatar, NPC relations)
├── api/
│   ├── request.ts             # Centralized fetch wrapper (base URL, error handling)
│   ├── chat.ts                # POST /chat/stream (SSE)
│   ├── character.ts           # Character CRUD, avatar upload
│   ├── profile.ts             # User profile endpoints
│   ├── memory.ts              # Memory management endpoints
│   ├── story.ts                # GET /story、POST /story/advance
│   ├── world.ts               # World endpoints (list, switch, interactions)
│   ├── voice.ts               # 语音包（管理员）：包 CRUD、参考音频上传、试听、角色绑定
│   └── index.ts               # Re-exports all API modules
├── services/
│   ├── chatService.ts         # Chat initialization (parallel-fetches state on mount)
│   └── webrtcService.ts       # WebRTC service (peer connection, WebSocket signaling)
├── types/api.ts               # All TypeScript interfaces (Character, World, Story, etc.)
├── utils/character.ts         # Character gradient/avatar helpers
├── utils/notification.ts      # 桌面通知
├── utils/
│   ├── character.ts           # 渐变/头像 URL/首字/心情 emoji/current_event 归一化
│   ├── avatar3d.ts            # WebGL 检测、VRM URL、好感度→表情、取景/浮出尺寸（纯函数）
│   └── notification.ts        # 桌面通知
└── components/
    ├── AuthModal.vue          # 登录/注册模态框
    ├── VoiceCallButton.vue    # Floating voice call button
    ├── VoiceCallModal.vue     # Voice call modal with controls（含 3D 头像 + lip-sync）
    ├── StoryTree.vue          # 单剧情树状图组件（主线脊柱+分支侧枝）
    ├── 3d/                    # LIVE3D：ThreeScene / VRMAvatar / MmdAvatar / CharacterPortrait3D / LipSyncEngine
    └── icons/                 # SVG 图标
electron/
├── main.ts                    # Electron 主进程
└── preload.ts                 # 暴露 widgetApi 到 renderer
dist-electron/                 # 构建后的 Electron 代码
```

### Key Architecture Patterns

**路由守卫必须 async 并补一次 `fetchMe`**（`router/index.ts`）：`/admin` 的 `adminOnly` 守卫原本是**同步**判断 `auth.isAdmin`，而用户信息是 `App.vue` 的 `onMounted` 里异步拉的 —— 守卫跑在它**之前**，于是**管理员刷新 / 直接打开 `/#/admin` 会被弹回首页**。现在守卫在有 token 但 `auth.user` 为空时先 `await auth.fetchMe()` 再判断。E2E 有回归用例钉住这条。

**API layer** (`src/api/request.ts`): All HTTP calls go through a single `request<T>()` function that prepends `import.meta.env.VITE_API_BASE`, sets JSON headers, and handles errors centrally. Each API module returns typed promises using interfaces from `types/api.ts`.`authStore` 自动注入 `Authorization: Bearer {token}`。

**例外：`src/api/voice.ts` 不走 `request()`** —— 它要传 `FormData`（参考音频上传，`Content-Type` 必须留给浏览器带 multipart boundary）和收 `Blob`（试听返回音频字节），而 `request()` 强制 `application/json` 且只认 JSON 响应。它自己实现了一个薄封装，顺带把后端的 `detail` 提取成可读错误信息。

**系统配置界面在 `/admin`**（仅管理员）：按后端 schema **动态渲染**（加字段只需改后端 `system_config.FIELDS`），
分组展示、`restart_required` 打「需重启」标记、改动项打「未保存」并可单项「恢复默认」。
**只提交真正改过的项** —— 提交全量会把没动过的值也写成覆盖，以后改代码默认值就失效了。
保存失败时**保留本地改动**（后端是「全批校验、有非法值就整批不写」），让用户改完再存。

**语音包界面在 `/settings`，且 `v-if="auth.isAdmin"`**：语音包是全局资源，后端所有 `/voice/*` 接口都是 `require_admin`；前端再藏一层，免得普通用户看到一堆点了就 403 的按钮。试听用 `new Audio(URL.createObjectURL(blob))`，切换/卸载时必须 `revokeObjectURL` 并停掉上一段（否则会叠着响）。新建/编辑共用同一个表单（`editingPackId` 为 null 即新建），**保存失败时不关表单**，否则用户刚填的内容白填。

**主题变量：别用 `var(--color-text)`**。`assets/base.css` 是 Vite 模板自带的，原先跟着 `prefers-color-scheme` 切换语义色；而本项目默认就是深色（`App.vue` 的 `:root` 深色、`[data-theme="light"]` 才是浅色）。两套机制独立 → **系统偏好浅色的浏览器里 `--color-text` 是深灰，深底上的字几乎看不见**（输入框、按钮、说明文字全中招）。已把 `base.css` 改成跟 `App.vue` 同一套开关（默认深色）。**新组件用 `var(--text-primary)`**（App.vue 定义，主题感知且满对比度），别硬编码白色。

**两个 linter 并行跑，偶发会互相误报**：`npm run lint:ci` 同时跑 oxlint + eslint，
偶尔会报一批错（实测报过 7 个），**单文件重跑或整轮重跑就 0 错**。
看到"突然一片红"先复跑一次再查，别照着偶发抖动改代码。
（相关：`lint:ci` 是**不带 `--fix`** 的 —— `npm run lint` 那个带 `--fix`，
会把问题就地改掉然后退出 0，等于门是空的。）

**前端测试写 `vi.fn()` 必须写显式类型参数**（oxlint 的 `require-mock-type-parameters`），
且**链式换行写法它不认**：`vi.fn<T>().mockResolvedValueOnce(v)`
要写在一行里才过。多元素断言**用 `findAll`** 而不是 `find` ——
`find` 要求元素唯一，页面出现两个 `.empty-hint` 就炸。

**State management**: Pinia stores with Options API style (`chatStore`, `authStore`) and Composition API style (`widgetStore`)。`chatStore` 是主 store：messages, character info, favorability, relationship, character state, events, long memory, available characters。`authStore` 管理登录状态、用户信息、pending 状态。`widgetStore` 管理挂件模式、主动冒泡开关、置顶偏好（localStorage）。

**分段回复（2026-12-01）**：后端在句末推 `{"break": true}`，`chatStore.send()` 收到后
**另起一个气泡**并标 `continuation: true`。要点：

- `msgIndex` 是 `let`（会指向新气泡），`memoriesIndex` 是常量 —— 记忆回响**永远挂第一条**。
- `onDone` 先跑 `_dropEmptyTrailingBubbles()`：断点正好落在最后一句时，会先建一个空泡再没有 token。
- `onError` 要清掉**本轮所有**分段气泡（按 id 往后切），不是只删第一条。
- `regenerate()` 切到 `lastUserIdx`（不是 `lastUserIdx + 1`）—— `send()` 自己会 push 用户消息，
  保留原消息会导致界面上出现两条一样的提问（老 bug，一并修掉）。
- 刷新还原：`refreshAll()` 用 `utils/chatBurst.ts` 的 `expandBreaks()` 把历史里的
  "完整文本 + `breaks` 偏移"拆回多条气泡。非法/越界偏移忽略，展开后清掉 `breaks`
  避免二次展开；老历史没有 `breaks`，保持单气泡。

`Chat.vue` 的视觉规则：头像和名字**落在这一轮的最后一条**（`isBurstEnd(i)`），
其余分段气泡 `padding-left: 46px` 让出头像宽度；记忆回响也挪到最后一条
（挂在第一条会卡在两条气泡中间，实测很割裂）。

⚠️ 别把头像放在第一条再 `align-items: flex-start` —— 本应用其它消息的头像都在气泡**下方**
（和名字同一行），单独给分段消息换位置会前后不一致。

**「你终于来了」（2026-12-01）**：`Chat.vue` 的 `onMounted` 在 `initChatService()`
之后调 `store.fetchGreeting()`（`GET /chat/greeting`）。服务端负责判定 + 生成 + 落历史，
前端只把返回的那一句 push 进 `messages` 并滚到底。

- **一次离开只给一次**（服务端按 `last_chat_time` 幂等），所以重复挂载/刷新不会重复出现。
- `message=null` 是常态（刚聊完、已问候过、功能关着），静默处理。
- 失败**静默**：问候是点缀，不能拦住进聊天页。

**分段后朗读要念整轮**：`Chat.vue` 的 `speak()` 用 `utils/chatBurst.ts`
（`burstStartIndex` / `burstText`）把连续 continuation 气泡拼回全文再合成。
踩过：分段后自动朗读只读了最后一段（"说完了。这回够详细了吧？"），手动还得点三次。
段间**不加分隔符** —— 后端只在句末标点断，直接拼回去就是原文；加空格/换行会让 TTS
念出奇怪停顿。`speakingIndex` 记的是**整轮第一条**的下标，不是被点的那条。

**括号动作 → 3D 表演（A1，2026-12-01）**：LLM 已经在写「（别过头）」这类舞台提示，
以前只是文字、TTS 还会念出来。现在：
- `utils/avatarCue.ts` 用**封闭词表**解析中文全角括号，词表外的括号原样保留；
- `utils/avatarCuePlayer.ts` 把多个动作按顺序错开排期，返回取消函数；
- `VRMAvatar.playCue()` 临时覆盖表情 / 视线 / 头颈 1.1s，sin 包络淡入淡出，
  **和 idle 互斥**；优先级是点击反应 > 动作提示 > 基础表情；
- `Chat.vue` 在 `loading` 下降沿和归来问候时触发，`VoiceCallModal` 在 `response` 时触发；
- `cleanTextForSpeech()` 剥掉已识别动作词，TTS 不再念「抬了下眼」。
降级成静态头像时 `playCue()` 是 safe no-op，别让 3D 不可用影响聊天。

**3D 渲染预算（`utils/renderBudget.ts`，纯函数 + 单测）**：物理材质 + 2048 阴影
在弱设备上很吃填充率，卡顿比画质损失更伤体验。
- `computeRenderBudget()`：桌面 2 / 移动端 1.5 / 4 核以下或 4G 内存以下 1.5。
- `stepAdaptiveQuality()`：连续 **2.5 秒**低于 38fps 才降一档（0.25），
  降档后清零耐心计时（不会一路降到底），最低 1.0。
- **只降不升** —— 反复升降会让画面闪烁，比一直低一档更难受。
- 单帧耗时 > 0.5s 视为异常（切后台/断点）直接忽略，避免误降。
- 接入点在 `ThreeScene`：初始化设 pixelRatio，render loop 每帧喂 delta，
  降档时 `setPixelRatio` + `setSize`（composer 一起）。**别在 `updateSize()` 里
  重设 pixelRatio** —— 它应该保持自适应后的值。

**MMD 完整兼容（2026-12-01）**：`CharacterPortrait3D` 按 `model3d.format` 在
`VRMAvatar`（VRM/glTF）与 `MmdAvatar`（`.pmx`/`.pmd`）之间切换，对上层暴露同一组方法
（`playCue` / `updateMouthMorph` / `updateGazePosition` 等），Chat 与 VoiceCallModal 不用改。
- `src/vendor/mmd/` 是从 three 0.169 原样搬来的 `MMDLoader` + `mmdparser` + `MMDToonShader`：
  **three 0.185 已移除内置 MMDLoader**，别改成 `three/examples/jsm/...` 的 import。
  vendor 目录在 `.oxlintrc.json` 的 `ignorePatterns` 里（第三方源码不过 lint）。
- **资源 URL 必须过 `toModelUrl()`**：`/models/{token}/...` 是后端地址，直接交给 MMDLoader
  会打到 Vite dev server 的 5173 端口，VMD 会拿到 HTML 而不是二进制。
- **材质要替换**：MMDToonMaterial 在 three 0.185 下不产出可见像素（几何正常），
  `upgradeMmdMaterials()` 按需转成 **`MeshPhysicalMaterial` / `MeshStandardMaterial`**
  （2026-12-02 从 Lambert 升级），统一 `DoubleSide`（MMD 面序与 glTF 不同，
  单面剔除会让整块模型消失）。
  - **按需分流**：只有用得到 `sheen`/`clearcoat`/`anisotropy` 的材质才上 Physical，
    其余走 Standard（shader 轻一截）。实测这个模型 20 个 Physical / 6 个 Standard。
  - **别用 MMD 的 `ambient` 当 `emissive`**：它是纯灰 `(0.6,0.6,0.6)`，在 toon shader 里
    是乘贴图用的；直接当自发光会均匀加一层灰 —— 实测就是脸上洗不掉的灰斑。
    固定 `0x0d0d0d` 只留一丝底光。
  - **按材质名分质感**走 `utils/mmdMaterial.ts`（纯函数 + 19 条单测）：
    眼睛 rough 0.14 + clearcoat 1.0（泪膜）、牙齿 0.28 + clearcoat 0.45、
    金属 metalness 0.7、头发 0.52 + anisotropy 0.3 + sheen 0.12、
    皮肤 0.58 + clearcoat 0.1、布料 0.84 + sheen 0.34（绒感）、睫毛/眉毛 0.5。
    - **anisotropy 别超过 0.5**：0.85 时头顶会糊成一大片白斑（MMD 头发 UV 走向
      不统一，方向对不上高光就被拉成大片）。
    - **日文/繁体/简体三种写法都要覆盖**：实测神里绫华的材质名是繁体「帶」「齒」，
      只写日文「帯」「歯」会漏掉，那块就退回默认质感。
    - **MMD 的 `shininess` 普遍是 5**：`roughnessFromShininess` 必须分段处理
      （30 以下直接给默认 0.68），否则 `1-sqrt(x/200)` 会把它算成 0.84，
      睫毛/眉毛/牙齿/作者没改名的「新規」全被压成砂纸。
  - **不要指望球面贴图**：很多 MMD 模型的 `envTextureIndex` 全是 -1（没有 matcap），
    头发高光只能靠低 roughness + 轮廓光。
  - 头顶那条白带**不是渲染 bug**：是 `tex/发.png` 里画好的发丝高光被直射光放大，
    MMD 原生渲染也是这样。别去调 anisotropy/sheen 追它（追过，白追）。
- **光照强度不能全局翻倍**：PBR 的 BRDF 除以 π，比 Lambert/MToon 暗一档多，
  MMD 需要约 3 倍；但 VRM 走 MToon，**全局加倍会直接过曝成一片白**。
  所以 `ThreeScene` 有 `lightScale` prop（默认 1 = 原始强度），只有 `MmdAvatar` 传 2.7。
  `toneMappingExposure` 保持 1.0 —— 它是全局的，会连背景一起提亮。
- **环境贴图用程序化摄影棚**（`components/3d/studioEnvironment.ts`），
  四块发光面板 + `PMREMGenerator.fromScene()`。外链 HDRI 已删：本机常 404、
  每次首屏等一次网络超时，生产还可能被墙，而且写实天空照偏冷偏蓝不适合人像。
- **接触阴影是椭圆渐变，不是真实投影**：`ShadowMaterial` 在卡片上会拖出很远的长影子、
  边缘一条硬线，而且它不支持 `alphaMap` 没法柔化。现在用径向渐变贴图 +
  `MeshBasicMaterial`，尺寸按角色实际宽度给。浓度 0.7 —— 深色卡片上 0.4 几乎看不见。
- **镜头呼吸**（`enableCameraBreath`，默认开）：极缓慢的视点漂移，幅度 =
  相机距离 × 0.0012（约 3px）。必须在 `controls.update()` **之后**叠加一帧偏移 ——
  OrbitControls 每帧用球坐标重算 `camera.position`，偏移不会累积；没有 controls 时
  要从 `cameraBasePosition` 重算，否则会一直往一个方向飘。
- **头发/裙摆/丝带摆动**：`parseMmdBoneChain` 自动识别 `xxx_N_M` 形式的物理骨骼链，
  `swayAngle` 按"根部几乎不动、末梢最大、相位沿链延迟"算摆角。MMDLoader **不解析物理**，
  不自己做的话这些骨骼永远静止、头发像块板子。有 VMD 时权重降到 0.35。
  只认髮/帶/裙/袖/リボン 等关键词，避免误伤手指支撑骨。
- **加载进度**：`loader.load()` 的 onProgress 只覆盖主文件（0–92%），贴图是 MMDLoader
  内部异步加载的、不上报 —— 所以主文件到顶后用 trickle 缓慢爬到 98% 再跳 100%，
  别让进度条卡住不动。卸载/失败时一定要停掉 trickle 定时器。
- 表情/眨眼/嘴型走 morph target（日文名优先、英文别名兜底）；VMD 用 `AnimationMixer`
  循环播放，且每帧先撤销上一帧叠加的骨骼偏移再更新 mixer，避免无动画轨道的骨骼漂移。
- **动作层（2026-12-02）**：VMD 按 URL 缓存 clip/action，切 `active_motion` 用
  `switchMmdMotion()` 做 0.35s crossfade（旧 action 淡出后延时 stop）；异步加载加 token，
  切模型期间的旧 clip 直接丢弃。无 VMD 时 idle 权重 1，有 VMD 降到 0.25。
- **摆动按模型几何自适应（2026-12-03，`utils/mmdSway.ts`）**：物理链按 `链名|变体号` 分组 —— **变体号不能丢**，神里绫华 `裙_0_0…裙_8_11` 是 12 条独立 9 节裙摆，旧代码合并成 108 节链导致 taper 和相位全错。校准输入是每根骨骼的世界坐标：链长定摆幅（√映射，0.6–1.7）/速度（反向），波的位置用骨骼名里的**真实节号**不是数组下标，总相位延迟 ~2.2 弧度按节数分摊；并行链按变体铺满 2π，左右配对同幅同速 + 镜像差 0.7；根→梢方向决定摆轴（竖直 X 主导 / 横向 Z 主导）。`MmdAvatar.indexBones()` 在加载时一次校准，`applySecondaryMotion()` 每帧用 `swayRotation()`；有 VMD 仍线性降权到 0.35。旧的 `parseMmdBoneChain` / `swayAngle` / `swayOptionsForChain` 仅兼容重导出，新代码别用。
- **摆动惯性（2026-12-04）**：`mmdSway.ts` 的 `stepSwayInertia()` 把头部横摆角速度变成滞后角，**必须用临界阻尼弹簧解析解**（显式欧拉在 `ω·dt` 大时会偏离，掉帧时一大步/两小步差 35%）。`MmdAvatar.applySecondaryMotion(weight, delta)` 每帧读头部 `getWorldQuaternion()` 的前向量 yaw，与上一帧 `shortestAngleDelta()` 求差；头部偏移已在 `applyAnimations` 里加过，所以取到的是真实朝向。滞后沿链 `t^1.2` 放大、夹 ±0.07 rad；惯性轴取摆动轴的"另一半"（`swayInertiaAxes`）。模型加载/卸载要重置 `swayInertia` 和 `headYawPrev`。
- **视线与眨眼（2026-12-04，`utils/mmdGaze.ts`）**：鼠标只写 `gazeState.targetX/Y`，
  实际视线走 `stepGaze()`（halfLife 0.075s + `maxSpeed 4.5/s` 限速）。**只做指数逼近不够**：
  目标从最左跳到最右第一帧仍会走一大截，必须再截断单帧位移。头/身体用
  `stepHeadFollow()`（0.32s）滞后跟随，眼先到头后到。眨眼：`nextBlinkDelayWithGaze()`
  按视线速度缩短间隔（最多 45%），`blinkEyePitchOffset()` 在闭眼时给眼球 +0.045 rad 上翻。
  `getAnimationState().gaze` 给 headless 验收用。
- **VMD 过渡与循环（2026-12-04）**：`MmdAvatar` 用 `activeAction` + `previousAction`
  + `motionTransition` 做帧驱动过渡，每帧在 `mixer.update()` **前**写权重；
  **不要用 setTimeout 停旧动作**（A→B→A 会误停刚激活的动作）。循环接缝用
  `measureLoopSeam()`：`trimTo` 是「末尾连续等于首帧的后缀起点」，只裁真正的
  尾部停顿；末帧仍在动就放弃裁剪。加载 clip 时把 `trimTo` 写进 `clip.duration`。
- **A-pose 修正按骨骼判断**：`motionBones` 记录每份 VMD 动画到的骨骼（track 名
  取第一个 `.` 之前），`motionAnimates(['左腕'])` 为 false 才压 A-pose。
  只动 `センター` 的 VMD 不能让角色平举成 T-pose（真机截图抓到过）。
- **呼吸节律（2026-12-04，`utils/mmdBreath.ts`）**：`stepBreath()` 用相位状态机 —— 吸气短（0.42 周期）、呼气长，两端 `smootherStep` 速度归零；深呼吸按情绪随机间隔触发，深度平滑升降；`triggerDeepBreath()` 给 `sigh` cue 用；`breathMouthWeight()` 在深呼吸时微张嘴、说话时让位。内部按 0.05s 固定子步积分保证帧率无关，超 1s 的 delta 夹住。**别用 `clockElapsed` 直接算 sin**。`MmdAvatar` 加载时重置呼吸状态，`getAnimationState().breath` 供 headless 验收。注意 `MmdAvatar` 的 `modelUrl` 入参必须是完整 URL（组件只把 `resource_path`/VMD URL 过 `toModelUrl()`）。
- **人像画质档位（2026-12-04，`utils/mmdVisualQuality.ts`）**：`antialias:true` 走 composer 时无效（离屏 buffer 默认 `multisampling:0`），要显式给 `EffectComposer` 传 `multisampling`。按 WebGL2/设备/画布大小选 high/medium/low/minimal；高档加 `NormalPass` + SSAO（半径 0.045、强度 0.4、中性冷灰，暖褐会脏脸），透明模式 minimal。`ThreeScene` 的 `portraitQuality` 仅 MMD 开（VRM MToon 挂 SSAO 会脏）。`getQualityInfo()` 供 headless 验收。**脸部特写别改 camera.position** —— 镜头呼吸每帧从 `cameraBasePosition` 重算会覆盖，要从截图裁剪。
- **表情微细节（`utils/mmdExpressionDetail.ts`）**：主表情 morph 大多只改眼睛，真实差别在眉毛/眼角。按主导表情补细节（`expressionDetailMorphs(weights, asym, availableMorphs)`）：有 `上左/上右` 就分别写、没有退回共用，完全没有就跳过。`ALL_DETAIL_MORPH_NAMES` 必须并入 `MANAGED_MORPH_KEYS` 否则 VMD 抢通道。左右眉用 `phase: clockElapsed*0.27, amount: 0.14` 做缓慢不对称。**验收设表情后等 1.5s**（smoothTowards + 软渲染低帧率，500ms 会读到上一帧快照）。
- **相机 FOV / 暂停 / 思考注视（2026-12-10）**：`ThreeScene.cameraFov` 必须由 `CharacterPortrait3D` 传 `render.cameraFov`，否则后台配置无效（之前就是死配置）。`pauseRender`/`resumeRender` 配套 `visibilitychange`；恢复时先 `clock.getDelta()` 丢弃隐藏期间的累积时间。`GazeController.setThinking()` 以前只赋值不读，现在有 `GazeMode.Thinking`；**退出思考要显式切回 Camera**，否则卡在 Thinking。headless 软渲染约 7fps，验视线回正要等 2.5s 并读 `getAnimationState().frameCount`。
- **摆动防穿模（`utils/mmdSway.ts` `swayClearanceScale`）**：只对头发、用末梢、只在抬臂时检测；`左腕` 是**上臂**（A-pose 下腕高≈肩高，别用高度判抬臂）；半径/安全距离乘 `modelUnit`（神里绫华 20 单位身高）。诊断字段 `getAnimationState().swayClearance` / `swayDebug`。
- **语义化注意力**：`setSpeaking`（说话固定看相机）/ `attend` cue + `triggerAttention`（被叫名字先看过来）。Chat 传 `speakPhase==='playing'`，消息含角色名触发 attend。
- **手臂基准姿态**：真实 MMD 模型多为 T-pose 导入，`MMD_ARM_REST_Z` / `MMD_ELBOW_REST_Z`
  只在无 VMD 时把双臂压成 A-pose；有 VMD 时手臂完全交给动作，别叠加基准角。
- **表情层**：`utils/mmdAvatarAnimation.ts` 是纯计算层，`MmdAvatar.vue` 每帧先
  `clearManagedMorphs()` 再写；基础（mood/好感度）→ cue → 点击反应三层平滑混合，
  后两层抑制前层而不是替换。眨眼分左右眼（4% 差异 + 18% 连眨）。
  日文别名补了 `喜び` / `困る` / `なごみ` 这类真实模型常见名。
- **嘴型（2026-12-03 起，替代旧的 aa/oh/ee 三档）**：纯计算在 `utils/mmdLipSync.ts`。
  `brightnessFromSpectrum()` 按 Hz 划频带算亮度 → `visemeFromFrame()` 分五元音
  （亮→い/え、暗→う/お、中亮+高能量→あ）；`brightness === null` 时退回旧三档，
  语音通话只给数值时不至于变样。张嘴 halfLife 0.035s / 闭嘴 0.085s（非对称）。
  **别名必须按模型实际 morph 列表选**：`resolveMouthAliases()` 每组只取第一个命中的
  （假名优先），神里绫华实测 `あ/い/う/え/お` 齐全；旧表把 `う` 当 `oh`、`え` 当 `ee`
  是错的。`口横広げ`/`口横狭め` 走 `lipWidthAccents()` 独立辅助层。缺某元音时回落 `あ`，
  只有 `口` 的极简模型也能开合。
- **两条音频链路都要带帧**：`LipSyncEngine.startElementAnalysis(audio, cb, frameCb)`
  的第三参、`webrtcService.subscribeTtsLipSyncFrame()`；`playTtsAudio` 与 `playTtsBlob`
  共用后者。**旧数值回调不能删**（VRM 与旧调用方都依赖），没帧订阅者时别做频谱计算。
  `MmdAvatar.updateLipFrame()` 是 MMD 专用入口，`updateMouthMorph()` 保留兼容；
  `CharacterPortrait3D` 两个都订阅，VRM 分支没有 `updateLipFrame` 就跳过。
- **所有嘴型 morph 都要进 `MANAGED_MORPH_KEYS`**（`ALL_MOUTH_MORPH_NAMES`），否则 VMD
  会抢通道留下半张嘴。验证左右/真假名归属用 PMX 里的 morph 名 + headless 灌帧读
  `getAnimationState().viseme`，别只看截图猜。
- MMD 加载失败时 `CharacterPortrait3D.onLoadError()` 会切回 VRMAvatar + 内置 demo，不会白屏。
- 角色页配置弹窗**优先让用户传 zip**（`uploadMmdArchive`，字段名 `archive`）：zip 里保持
  PMX 与贴图的相对目录，后端自动识别模型/贴图/动作并优选 idle 动作；手动选择
  模型/贴图/动作收在 `<details>` 里作为备用入口，`active_motion` 可切换。
- 上传接口统一走 `postModelForm()`（裸 fetch + FormData，不能手动设 JSON Content-Type）；
  `ignored_files` / `warning` 用提示样式展示，不要当错误红字。

同一轮里的**桌面通知**也用 `burstText()` 拼整轮再发（`chatStore._finishStream()`）——
只取最后一条 assistant 会变成"这回够详细了吧？"这种尾巴通知。
按钮的 `▶ / ⋯ / ■` 和 `title` **全部**按 `burstStartIndex()` 判断，
否则点第 2/3 条朗读时一轮里会同时出现 ▶ 和 ■（2026-12-01 修）。

**E2E 定位聊天页控件别写死 class**：工具栏整体重排过，`.read-aloud-toggle` 这类
旧选择器早就不存在了，测试会一直红但代码没问题。朗读开关用
`button[title*="自动朗读"]` 定位（标题会随开关状态变，别用完整标题字符串）。

**Initialization flow** (`Chat.vue` onMounted → `chatService.initChatService()`):
1. 并发拉取：history, memory, favorability, character name, character list
2. 并发拉取：current character detail, character state, relationship, long memory, events
3. 填充 `chatStore` 所有状态
4. 发送消息后：并发拉取 character state, relationship, long memory, events。**失败处理**：用户消息保留带 `failed` 标志，显示"点击重试"按钮；`store.error` 驱动全局错误栏；`store.retry()` 重发 `lastFailedMessage`。后端返回 `{error}` (HTTP 200) 时，`send()` 视为失败（不推 assistant 回复）。

**Voice call system**: 两组件架构 — `VoiceCallButton.vue` (悬浮触发器) 和 `VoiceCallModal.vue` (通话面板 + 控制器)。使用 `webrtcService.ts` 封装 `RTCPeerConnection` + WebSocket 连接后端 `/voice/call`。信令协议用 JSON：`offer`, `answer`, `ice_candidate`, `start_conversation`, `audio_data`, `text_message`, `end_call`, `ping`, `interrupt`，入站还有 `tts_audio`（后端 base64 WAV，前端 decode + `playTtsAudio()`）。浏览器语音识别（`webkitSpeechRecognition`, zh-CN）转录麦克风并发送为 `text_message`；后端跑完整 `/chat` agent 流并返回回复 + 语音合成。`voiceCallStore.toggleMute()` / `toggleSpeaker()` 完全接入：mute 切换 `localStream` audio-track `enabled`；speaker 控制 `playTtsAudio` 是否播放（播放开始时检查）。`networkQuality` 从 `connectionState` + `audioLevel` 估算（非随机）。

**通话时 3D 沉浸模式（2026-11-18）**：通话一发起，3D 角色**铺满整页**（不是挤在 280px 小窗里）。
- `VoiceCallModal.vue` 的 `immersive` ref（**默认 true**）—— 本组件的外观偏好，不进 store。
  顶部「⊡ 小窗 / ⛶ 全屏」按钮切换；紧凑模式保留原有 280px 可拖动小窗。
- 3D 尺寸 `portraitSize` computed：沉浸时按视口算（宽 `min(660, max(360, vw*0.46))`、
  高 `min(820, max(480, vh*0.78))`），`window.resize` 响应式；紧凑时 120×150。
  `popOut` 两种模式都开 —— 画布 ×1.34、底部锚定、头顶探出（见 `avatar3d.ts` 的 `POP_OUT_*`）。
- 沉浸 CSS：`.voice-modal.immersive` 覆盖紧凑态的 fixed 定位/宽度/负边距/overflow，
  改 flex 列布局；拖动条透明化（`@mousedown.prevent="!immersive && onDragStart($event)"`），
  对话区+控制条做成底部半透明浮层。**紧凑模式样式一行未改**。
- ⚠️ 全屏 3D 必须截图验收（`webgl-3d-e2e-verify` skill）：假设备参数
  `--use-fake-ui-for-media-stream` 等，不用真连 WebSocket 界面也渲染；等 VRM 6s；
  断言 `.static-portrait` 数为 0（没降级）+ canvas 尺寸。实测 1440×900 下
  canvas 884×941、全身居中、头顶贴顶、脚下阴影正常。
- **状态胶囊位置（2026-11-18 用户要求挪走）**：原来 `absolute; bottom:8px` 浮在角色脚踝上，
  现在沉浸态移到**左上角**（`top:58px; left:24px`，标题下方、角色头部左侧空白）。
  前提：`.immersive .modal-header-compact` 要设 `position:static`，否则 capsule 的 absolute
  会相对它而非 `.voice-modal` 定位，top 值就不对了。窄屏 768px 下调成 `top:48px; left:14px`。
  紧凑态不改定位，只给 `.char-meta` 加 `margin-top:10px` —— popOut 画布底部会溢出一点，
  留出间距别让状态文字贴着角色的脚。截图实测胶囊 x=24/y=68，两种形态都不压角色。

**聊天页朗读（TTS 的第二条链路）**：语音通话之外，文本聊天也能听到角色说话。头部「朗读」开关（`utils/readAloud.ts` 持久化）+ 每条助手消息的朗读按钮。
- 后端 `POST /chat/tts` **按角色解析语音包**（不传音色参数）—— 这是语音包在文本聊天生效的地方。
- 播放复用 `playTtsBlob()`，它与 `playTtsAudio()` 共用内部 `playTtsBuffer()`：**嘴型是在这条路径里通过 AnalyserNode 驱动的**，另起一条播放路径会导致聊天页角色不动嘴。
- 按钮是三态 `▶ / ⋯(合成中) / ■(播放中)`，**同一轮的所有按钮状态一致**（按整轮首条算）。**`playTtsBlob` 内部会先 `stopTtsAudio()`，那会发一次 `playing=false`** —— 播放状态回调必须只在 `playing` 阶段认这条通知，否则刚点亮的按钮会被立刻熄掉。
- 播放状态订阅用 `subscribeTtsPlayState()`（**多订阅**）；`setOnTtsPlayStateChange()` 是单订阅且已被 `voiceCallStore` 占用，而通话弹窗是浮在聊天页上的，两者会互相顶掉。
- 合成前用 `cleanTextForSpeech()` 清洗 Markdown（否则会念出"星号""井号"、把 URL 念一长串）。

**聊天页头部工具栏重排（2026-11-18）**：朗读/单聊/约会/日记 + 语音通话。
- ⚠️ 根因是 **`tool-btn` / `ra-label` / `header-right` 三个 class 在 template 里用了
  却从没定义 CSS**（只有 `.read-aloud-toggle` 有），所以那三个按钮是浏览器默认样式裸奔：
  白底黑字、忽宽忽窄、语音按钮掉到第二行。不是"设计偏挤"，是样式漏写。
- 现在结构：`.header-left`(头像 + 名字行[含在线绿点] + 副标题) |
  `.header-right`(`.header-tools` 四开关共用一个药丸容器 + 细分隔线 + `.header-voice` 语音主操作)。
- 四个开关统一 `.tool-btn`（图标 + 文字、min-width 68px、激活态紫色渐变）；
  **朗读按钮也改用 `.tool-btn`**，旧的 `.read-aloud-toggle` 已删。
- 在线绿点从按钮堆里移到**名字旁**（它是"她在线"状态，不是工具按钮）。
- 约会按钮文字：`约会 / 约会中`（靠激活态表达开关，不再用会撑宽的"约会开/关"）。
- **窄屏 ≤1100px**：`.tool-btn` 收成 34px 纯图标（`.ra-label` 隐藏），语音仍独立最右。
  已验证 1024px 无溢出。改这里务必同时看 1440px + 1024px 两档。

**Barge-in (自动打断)**: `webrtcService` 分析 **localStream** (用户麦克风) 独立于远程流，通过 `setupMicLevelAnalysis` → `onMicLevelChange`。`voiceCallStore.checkInterrupt` 在 `isAiSpeaking` 为 true 且麦克风音量超过阈值 (30) 持续 >300ms 时触发 `webrtcService.interrupt()` — 停止本地播放 (`stopTtsAudio()`) 并向后端发送 `interrupt`。`playTtsAudio` 可中断：追踪当前 `AudioBufferSourceNode`，在新音频或 interrupt 时 stop/replace。`callPhase` getter (`idle/listening/thinking/speaking`) 驱动状态指示器和音频可视化器（listening 跟随 micLevel，speaking 跟随 audioLevel）。

### Electron 桌面挂件 (D3)

**路由**：`/widget` 是挂件专用路由（fullscreen，无导航栏），由 `DesktopWidget.vue` 渲染。

**UI 模式**：
- `compact` — 紧凑气泡模式（头像 + 点击展开）
- `expanded` — 迷你聊天窗（收发消息）

**数据复用**：
- 复用 `authStore`、`chatStore`
- 复用 `/chat/stream` SSE 流
- 复用 `/proactive` 主动问候

**Electron 壳**：
- `electron/main.ts`：透明、无边框、置顶窗口；dev 模式加载 `http://127.0.0.1:5173/#/widget`，prod 模式加载 `dist/index.html#/widget`。源码是 `.ts`，靠 esbuild 打成 `dist-electron/main.cjs`
- `electron/preload.ts`：通过 `contextBridge` 暴露 `window.widgetApi`

**⚠️ `window.widgetApi` 的类型在 `src/types/api.ts`**（`WidgetApi` interface + `declare global`）。
不要新建 `.d.ts` 放全局声明——没人 import 的 `.d.ts`，tsc 不求值其中的 `declare global`，
会报 "Property 'widgetApi' does not exist on type 'Window'" 且只在真正用到该字段的文件里报错（2026-10-15 踩过，`type-check` 曾因此有 22 个错）。

**已实现（2026-10-15 D3 增强）**：
- **系统托盘**：`Tray` + 菜单（显示/隐藏、置顶勾选态、退出），左键点击切换显隐
- **点窗口 × 不退出**，只是隐藏（`quitting` 标志 + `close` 事件 `preventDefault`）——否则"托盘"没意义
- **开机自启**：`app.setLoginItemSettings({ openAtLogin })`（**不引 `auto-launch` 包**）。
  IPC resolve 的是**系统里的实际结果**（被组策略否决时上层能看到事实）；
  `widgetStore.syncAutoLaunch()` 以系统状态为权威，localStorage 只是"上次的期望"
- **3D 立绘与聊天页同源**：两边都用 `character?.model3d`。以前挂件额外判 `hasCustomModel()`，
  导致用内置 demo 模型时**聊天页是 3D、挂件里是静态头像**。省资源靠低配渲染
  （`enableControls:false` + `enableBodyFollow:false`），不是"不渲染"

**WidgetApi 方法**：`setSize` / `toggleAlwaysOnTop` / `hide` / `show` / `toggleVisibility` /
`getAutoLaunch` / `setAutoLaunch` / `dragStart` / `dragMove` / `dragEnd`。
宿主机（Electron）里这些都是**可选**的，所以调用一律 `window.widgetApi?.xxx` 并判返回值。

**持久化**：`widgetStore` 写入 localStorage（mode, proactiveEnabled, alwaysOnTop, autoLaunch）。
其中 `autoLaunch` 启动时用 `getAutoLaunch()` 校准——**系统设置才是权威**。

**构建**：
- `npm run electron:dev` — Vite dev + Electron 同时启动
- `npm run electron:build` — 构建前端 + esbuild 编译 Electron 主进程
- `npm run electron:pack` — electron-builder 打包 Windows 安装包

### 世界日报 (E1)

把世界演化聚合成一条时间线（9 类条目），**纯聚合零 LLM**。见根 `CLAUDE.md` 与
`backend/funcation/digest.py`。

- `views/DigestView.vue` + 路由 `/digest` + 导航「📰 世界日报」
- `utils/digest.ts`（**纯函数，13 条单测**）：`groupByDate` / `dateLabel` /
  `yesterdayOf` / `timeOf` / `localToday` / `kindMeta`
- `api/world.ts:getWorldDigest(days = 7)`

**三个容易踩的点**：
1. **分组用后端给的 `entry.date`**，前端别自己解析 `at` —— 否则"分组错位"这类 bug
   会同时存在于前后端两处
2. **`localToday()` 不能用 `toISOString()`** —— 那是 UTC，晚上会差一天
   （单测里专门钉了 `23:30` 这个 case）
3. **`kindMeta()` 对未知 kind 有兜底** —— 后端加新类别时前端不该崩或留白

### 关系可视化 (E2/E4)

- **E2**：`components/RelationGraph.vue` 插在 `/npc` 页顶部（图看全局，下面卡片看数值）
- **E4**：`components/RelationshipTimeline.vue` 插在 MemoryView，
  **独立 section 不是 Tab** —— tabs 是「可增删集合」（带 `tabCount`/`add-row`），
  关系是只读视图，塞进去会破坏那套逻辑
- `utils/forceGraph.ts`（9 单测）+ `utils/relationship.ts`（12 单测）

**三个坑**（详见根 `CLAUDE.md`）：关系有向且不对称 → 必须无向去重；
力导向必须确定性（不用随机）；`peak_fav_date` 可能为空串。

### NPC 群聊旁观 (D4)

旁观 NPC 之间的群聊。**后端 100% 已有**，前端只补出口：
- `views/NpcGroupChatView.vue` + 路由 `/npc` + 底部导航「👥 群聊旁观」
- 数据源 `GET /world/interactions`（`getWorldInteractions()`），触发 `POST /world/interaction/simulate`
- UI：一场互动 = 一张会话卡（时间 / 摘要 / **对话气泡** / 对世界的影响）；
  另有角色关系三条数值条（好感/信任/亲密）与八卦传播
- 气泡头像用**同名字恒同色**（`charCodeAt` 朴素 hash → hsl），不依赖角色配置
- 后端 `action === "skipped"`（今天已模拟过）时显示 `reason` 且**不是错误样式**——
  别把冷却提示渲染成故障
- 社交数据已从 `AboutView` 搬走（它是"系统设置"页），只留入口卡片；
  `AboutView` 里对应的 script 代码已清干净，迁移时**记得删 script 死代码**
  （`lint` 的 `no-unused-vars` 会帮你抓）
- `npm run electron:pack` — electron-builder 打包 Windows exe

### 前端移动端适配

`Chat.vue` 在 `<900px` 时隐藏左右侧栏，改为底部 Tab 栏：
- 💬 聊天 (/chat)
- 🎭 角色 (切换角色)
- 💖 好感 (好感度展示)
- 🧠 记忆 (记忆查看)

点击 Tab 展开对应抽屉面板（从底部滑入）。切换角色、查看好感度和记忆无需宽屏。

### 品牌与全局设计 token（2026-11-17 修占位符 + 导航栏挤压）

- **品牌名统一「树洞 / treeHole」**：`App.vue` 导航栏（`🌳 树洞` + 小字 `treeHole`）、
  `HomeView.vue` hero。`index.html` 的 `<html lang="zh-CN">`、title 已是 TreeHole。
  ⚠️ 历史占位符：`AI Test` / `Your Chat ... Project` / CTA 里的 `🎭 LIVE3D 测试`
  —— 前两个已清，LIVE3D 测试按钮从首页移除（PoC 入口仍在路由 `/poc-3d`）。
  改品牌时全仓搜 `AI Test|Your Chat` 别漏。
- **导航栏 8 项 + 用户区在 1440px 就会挤爆**：根因是 `nav-link` 的
  `padding:10px 20px` + `gap:2rem`，且没有 `white-space:nowrap` →
  「角色聊天」「世界日报」被压成**竖排两行**。现已收紧 padding/gap、
  加 `nowrap`+`flex-shrink:0`、`nav-links` 空间不足时横向滚动（滚动条隐藏）。
  中间断点 `≤1280 / ≤1080` 逐级缩小并隐藏 `brand-sub` / `user-badge`。
- **`user-name` 刻意 `display:none`**（头像+徽章足够表意，1440px 省空间）；
  `.user-btn` 也要 `white-space:nowrap`，否则 1024px 下「管理」会竖排成「管/理」。
- **设计 token 在 `App.vue` 的 `:root`（2026-11-18 已全站铺开，26 个文件引用）**：
  - 圆角 6 档 `--radius-xs/sm/md/lg/xl/pill`（6/8/10/14/20/999px），
    `--radius-card`(16px)/`--radius-btn`(10px) 是兼容别名；字阶 `--text-xs~2xl`；
    文字层级 `--text-muted`(#94a3b8)/`--text-subtle`/`--text-body`(#e2e8f0)；
    `--card-bg`/`--card-border`/`--border-subtle`。light 主题有颜色覆盖。
  - **迁移规则 + 例外清单见 `docs/superpowers/plans/2026-11-18-design-system.md`**。
    铁律：**只统一结构样式，语义色（错误红/成功绿/警告橙/品牌紫渐变）绝不合并**。
    例外：`4px`(极小 chip)/`24px`(弹窗)/`2~3px`(细节点)/`999px`(胶囊) 圆角保留硬编码；
    `0.9rem+` 字号不动（会跳变）；SVG `stroke`、inline style 不在范围。
  - 结果：`color:#8888aa` 归零；`border-radius` 硬编码 **15 种 → 5 种**（全是上述例外）。
    新增样式优先引用 token，别再写死颜色/圆角。
- **`HomeView` 的「核心特性」卡片 `opacity:0` 靠 IntersectionObserver 加 `fade-in`** ——
  截图时若没滚动到该区会看到"空板块"，不是 bug；验证要 `scrollIntoView()` 后再截。
- ⚠️ **Playwright 截首页偶发整块空白**（hero 渐变+旋转光晕不绘制），DOM/computed style 都正常。
  用**多次 `waitForTimeout` + 每次 `page.evaluate()` 读 computed style** 触发重绘即可；
  单次长等待、**`--disable-gpu` 反而加重**。验收截图务必用 PIL 采样主体区颜色数确认
  （空白=1 色、正常=几十~几百色），**别只看 ViewImage 就当渲染成功**。

### 类型定义 (`types/api.ts`)

完整的 API 类型定义：
- `Character`, `CharacterBrief`, `CharacterState`
- `Model3DConfig`, `Model3DSummary`, `Model3DConfigPatch`, `CharacterModelResponse`（3D 模型）
- `User`, `UsageSummary`
- `Story`, `StoryHistoryItem`, `StoryBranchPoint`
- `World`, `WorldInteractionsSnapshot`
- `FullMemory`, `UserProfile`, `EventItem`, `DreamEntry`, `PendingDream`（D2 梦境日记）
- `WidgetApi`（Electron 宿主，含 `declare global` 给 `window.widgetApi`）
- `ChatMessage`, `Relationship`

## Backend Integration

The app communicates with the backend through both HTTP REST and WebSocket:

**HTTP REST endpoints** (all accessed via the api/ layer):
- `POST /chat/stream` — 发送消息（SSE 流式）
- `GET /favorability` — Current favorability score
- `GET /profile` / `POST /profile` — User profile
- `GET /history` — Recent 10 messages
- `GET /memory` / `POST /clear-memory` — User message memory (legacy)
- `GET /characters` — List available characters
- `POST /character/switch` — Switch active character
- `POST /character/create` — Create character from keyword (AI-generated persona); body `{keyword, name?}`, returns `{character}` or `{error}`
- `GET /character/current` — Full character definition
- `POST /character/avatar` — Upload character avatar image
- `GET /character/state` — Character mood/energy/current event
- `GET /relationship` — Relationship level + reason
- `GET /story` — Current story arc info (多剧情)
- `GET /long-memory` — Long-term memory items
- `GET /events` / `POST /events` — Character events
- `GET /worlds` / `POST /world/switch` / `GET /world/current` — World management
- `GET /world` / `GET /world/events` — World events and state
- `GET /world/interactions` — NPC interaction records
- `POST /world/interaction/simulate` — Trigger NPC interaction
- `GET /proactive` — Proactive greeting message
- `GET /proactive-message` / `GET /caring-message` — Cached proactive/caring messages
- `GET /chat-summary` — Chat summary list
- `GET /memory/full` — Full memory data (all dynamic state)
- `GET /memory/search?query=...` — Semantic memory search (RAG)
- `POST /memory/add` / `POST /memory/update` / `POST /memory/delete` — RAG memory CRUD
- `GET /memory/stats` — RAG collection stats

**WebSocket** (`ws://<host>/voice/call`): Used for real-time voice call signaling. Message types handled: `offer`, `answer`, `ice_candidate`, `start_conversation`, `audio_data`, `text_message`, `get_status`, `conversation_status`, `end_call`, `ping`, `interrupt`。

## Configuration

- **Vite**: Vue + Vue JSX plugins, path alias `@` → `./src`, Vue DevTools
- **TypeScript**: Project references, strict mode, separate configs for app/node/vitest
- **Linting**: ESLint (Vue + TS plugins) + Oxlint (fast, used with `--fix`) + Prettier
- **Testing**: Vitest (jsdom) + Playwright (Chromium default)

### 环境变量 (构建时)

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `VITE_API_BASE` | `http://127.0.0.1:8000` | 后端 API 地址（Docker 部署设为 `/api`） |
| `VITE_WS_BASE` | - | WebSocket 地址（留空则用 `VITE_API_BASE` 替换） |

### 路由配置

```typescript
routes: [
  { path: "/", component: HomeView },
  { path: "/chat", component: Chat, meta: { fullscreen: true } },
  { path: "/characters", component: CharactersView },
  { path: "/memory", component: MemoryView },
  { path: "/story", component: StoryView, meta: { title: "剧情" } },
  { path: "/settings", component: SettingsView },
  { path: "/oauth/callback", component: OAuthCallbackView },   // 第三方登录落地页（公开）
  { path: "/widget", component: DesktopWidget, meta: { fullscreen: true } },
  { path: "/admin", component: AdminView, meta: { adminOnly: true } },
  { path: "/about", component: AboutView }
]
```

使用 **hash history** (`createWebHashHistory`)，保证 Electron file:// 打包后路由可用。

### 第三方登录（2026-11-06）
- `AuthModal.vue` 的按钮**由后端 `/auth/oauth/providers` 决定**，前端不写死渠道；
  这个接口拉不到（后端旧版本）就静默隐藏，账号密码登录必须照常可用。
- OAuth 必须**整页跳转**（`window.location.href = url`），第三方不接受 iframe / fetch。
- `OAuthCallbackView.vue` 从 `route.query` 读 `token` / `error`，立刻
  `history.replaceState` 擦掉地址栏（token 只在 `#` 之后的 fragment 里，不会发给服务器），
  再调 `authStore.applyOAuthToken(token)` 补拉 `/auth/me`，成功进 `/chat`。
- ⚠️ **QQ 规定回调域不能带 `#`**，所以后端 302 回来的地址必须是
  `{FRONTEND_BASE}/#/oauth/callback?...` 这种形式（`#` 在后端拼接），
  前端不能自己把 QQ 指到 hash 路由上。

## Known Issues

- E2E 测试仅覆盖 Chromium
- 移动端适配：Chat.vue 在窄屏时隐藏侧栏，改用底部 Tab 栏
- 桌面挂件：首次构建 Electron 可能需要手动下载依赖（electron-builder）

## LIVE3D 立体人物 PoC (D4)

**3D 虚拟头像 + Lip Sync 语音同步 + 视觉效果优化**（已完成基础 PoC + 视觉增强）

### 文件结构

```
front/src/components/3d/
  ├── ThreeScene.vue              # Three.js 场景容器
  ├── VRMAvatar.vue               # VRM 角色组件（表情平滑 + idle 优化 + 嘴型同步）
  ├── LipSyncEngine.ts            # 语音同步引擎（增强频谱分析 + viseme 检测）
  ├── GazeController.ts           # 注视混合控制器（鼠标跟随 / 输入注视 / 相机注视）
  └── CharacterPortrait3D.vue      # Chat/通话用封装（降级 + 表情 + lip-sync + 注视状态）

front/src/views/PoC3DAvatar.vue   # PoC 测试页面（/#/poc-3d）
front/src/utils/avatar3d.ts       # WebGL 检测、模型 URL、好感度→表情映射
front/src/views/Chat.vue          # 集成输入状态检测，传递给注视控制器
front/public/models/              # VRM 模型目录
  ├── rpm_demo.vrm                # Ready Player Me 模型
  ├── vroid_demo.vrm              # VRoid Hub 模型
  └── test-audio.wav              # 测试音频
```

### 技术栈

| 包 | 用途 |
|---|------|
| `three` | 3D 渲染核心 |
| `@pixiv/three-vrm` | VRM 模型加载 |

### 使用方式

#### 访问 PoC 页面
- 首页入口: 点击"🎭 LIVE3D 测试"按钮
- 直接访问: `/#/poc-3d`

#### 准备测试资源
1. 获取 VRM 模型: Ready Player Me (https://readyplayer.me/) 或 VRoid Hub (https://hub.vroid.com/)
2. 生成测试音频: TTS-Maker (https://ttsmaker.com/zh-CN) 转换为 WAV
3. 将模型/音频放置到 `public/models/` 目录

详细指南: `front/docs/LIVE3D_SETUP.md`

### 视觉效果优化（2026-07-30 更新 — 自然生动化 7 阶段）

#### 1. 👁️ 智能注视系统（GazeController.ts）
- **四种注视模式**：Camera（看镜头+微偏移）/ Saccade（自动扫视）/ Input（看输入框）/ Mouse（跟随鼠标）
- **微扫视（micro-saccade）**：300-1100ms 间隔快速眼球跳转（2-5°），模拟无意识扫视
- **生理性微颤**：35-42Hz 复合正弦高频微振（±0.012 世界单位），人眼不可能完全静止
- **特殊行为**：偶尔"偷看"用户（Peek）、思考时视线微上偏
- **平滑过渡**：指数 Lerp（speed=3.5 常规 / 6.0 Peek），无突兀跳变
- **全局单例**：`gazeController`，匹配 `lipSyncEngine` 模式
- **接入点**：`VRMAvatar` 的 `onFrame` 中调用 `gazeController.update(delta)`；`CharacterPortrait3D` 传递鼠标位置和输入状态

#### 2. 🎨 后处理特效（ThreeScene.vue + `postprocessing` 包）
- **Bloom 泛光**：`BloomEffect({ intensity: 0.15, luminanceThreshold: 0.7 })` — 皮肤高光微发光
- **Vignette 暗角**：`VignetteEffect({ darkness: 0.3 })` — 聚焦角色面部
- **EffectComposer**：替换 `renderer.render()`，可选开关 `enablePostProcessing` prop

#### 3. 😊 微表情系统（VRMAvatar.vue `updateMicroExpressions`）
- **周期性触发 + 指数衰减**（decay=0.92）：
  - 眉尖微挑/微蹙（browUp/browDown, 3-9s 间隔）
  - 嘴角微翘（microSmile, 5-15s）
  - 撇嘴（mouthPout, 5-13s）
  - 微张嘴（lipPart, 6-18s, 仅不说话时）
- **叠加层**：微表情权重叠加到基础表情上，clamp 到 [0,1]

#### 4. ✋ 手势系统（VRMAvatar.vue `updateHandGestures`）
- **手指微屈伸**：5 指独立相位 + 振幅（0.02-0.03），使用 `getNormalizedBoneNode` 安全访问
- **手腕微转**：复合正弦 y/z 旋转
- **说话增强**：mouthIntensity > 0.2 时手势幅度 ×2.5
- **降级策略**：缺手指骨骼只做手腕动画；`fingerBoneCache` 按模型缓存骨骼引用

#### 5. 💨 SpringBone 物理增强（VRMAvatar.vue `tuneSpringBones`）
- 加载后遍历 `vrm.springBoneManager` 调整：stiffness ×0.45, dragForce ×0.55, gravityPower ×1.15
- 让头发/裙摆摆动幅度更大、更持久、更自然

#### 6. ✨ 粒子环境（ParticleField.ts）
- 80 个圆形精灵粒子，球形分布（半径 2.5m, 高 3.5m），叠加混合
- 颜色暖紫 `#d4bfff`，缓慢上升 + 水平布朗运动 + 闪烁
- 生命周期：到顶重置到底部
- `enableParticles` prop 开关，集成在 ThreeScene render loop

#### 7. 🎵 音频驱动体态（VRMAvatar.vue `updateAudioBodyAnimation`）
- mouthIntensity > 0.15 时触发：
  - 头部点头（9Hz 正弦 + rotation.x 增量）
  - 脊柱微前倾
  - 眉毛随语音微扬（browUp = intensity × 0.08）
  - 肩膀微耸（8Hz 节奏）
- 叠加在 idle 动画基础上，不冲突

#### 技术栈更新

| 包 | 用途 |
|---|------|
| `three` | 3D 渲染核心 |
| `@pixiv/three-vrm` | VRM 模型加载 |
| `postprocessing` | 后处理特效（Bloom + Vignette）|

### 文件结构（更新）

```
front/src/components/3d/
  ├── ThreeScene.vue              # Three.js 场景容器（+后处理 +粒子 +取景/灯光）
  ├── sceneBackground.ts          # 程序化夜色背景贴图（渐变数学是纯函数，有单测）
  ├── VRMAvatar.vue               # VRM 角色（站姿状态机+表情+idle+微表情+手势+音频体态+springBone）
  ├── GazeController.ts           # 智能注视系统（4 种模式+微扫视+微颤）
  ├── ParticleField.ts            # 漂浮微光粒子场
  ├── LipSyncEngine.ts            # 语音同步引擎
  └── CharacterPortrait3D.vue      # 封装（降级+表情+lip-sync+注视+鼠标追踪+无框浮出）
```

### 渲染与动画要点

- `ThreeScene`：透视相机 + OrbitControls；`frameObject()` 在 `updateMatrixWorld` 后按包围盒构图（含发型余量），保证全身入画；可选后处理（Bloom+Vignette）+ 粒子环境
  - 取景数学在 `utils/avatar3d.ts:computeFraming()`（纯函数，有单测）。`framing='full'` 全身入画，`'bust'` 只取头到胸（`BUST_CROP_BOTTOM`）。
  - **透明模式自动关后处理与粒子**：Vignette 按屏幕坐标压暗，在透明底上会显出一圈方形暗影（正是要去掉的"框"）；粒子在透明底上会变成悬空噪点。地面 `ShadowMaterial` 保留，用来做接触阴影。
  - **背景**：透明模式交给页面；非透明模式用 `sceneBackground.ts` 程序化生成的柔和夜色（围绕基色做低饱和渐变 + 极淡星点 + 细噪点抖动防 banding）。**不要退回 `new THREE.Color(background)`**（纯色太"塑料"），也**不要把 HDRI 当背景**（写实天空照配二次元人物很出戏，高饱和蓝还跟暗色 UI 打架）。
  - **环境贴图（只喂 `scene.environment`）两级**：先本地 `RoomEnvironment` + `PMREMGenerator`（离线、首帧就有 PBR 反射），外链 HDRI 加载成功后再升级替换（并 `dispose` 旧的）。只挂外链 HDRI 的话，CDN 一慢/一被墙 `scene.environment` 就是 null，人物立刻发灰发平。
  - `fitShadowCamera()` 把主光阴影相机贴合包围盒；光的方向高度分量要远大于水平分量，否则投影拖成长影子，人物像站在地板上而不是卡片上。
- `VRMAvatar`：`VRMUtils.rotateVRM0` 校正朝向；每帧顺序执行：
  1. `updatePose()` —— 站姿状态机（见下）
  2. idle 动画（呼吸/重心/肩臂/头部/颈部）
  3. 手势动画（手指微屈+手腕微转）
  4. 音频驱动体态（点头/前倾/眉毛/耸肩）
  5. 眨眼 + 微表情调度
  6. 表情平滑 + 嘴型同步
  7. `vrm.update(delta)`（含 SpringBone 物理 + LookAt）
  8. GazeController 更新（在 onFrame 中，vrm.update 之后）
- 口型优先 `expressionManager.setValue('aa'|'oh'|...)`，无表情时回退 MorphTarget
- PoC 画布默认约 420×580，可拖拽旋转、滚轮缩放
- **降级策略**：所有动画函数在骨骼/表情缺失时静默跳过；SpringBone/后处理/粒子均为可选开关

#### 站姿状态机（`VRMAvatar.vue` 的 POSE_POOL / updatePose）

**为什么需要**：只给各骨骼叠正弦波，结果是"每个关节都在抖、整体重心从没挪过"，看起来像机械人。所以站姿拆成几个姿势预设（neutral / 左倾 / 右倾 / 双手收到身前 / 转头看别处 / 单手叉腰），每 3.5–9s 随机挑一个，所有参数向它缓动（约 1.5s 完成），于是重心会真的从一条腿挪到另一条腿；正弦波只负责在预设之上做微抖动。

**骨骼轴向备忘（实测确认，别凭直觉改）**：
- 归一化 humanoid 里**左臂静止方向是 -X、右臂是 +X**；
- Euler 默认 XYZ 序 = `R = Rx · Ry · Rz`，所以 **Z 最先作用、X 最后作用**；
- 上臂 `rotation.z` 控制抬/垂（左正右负 = 下垂），`rotation.x` 控制前后摆（正 = 前）；
- 小臂 `rotation.z` 是往身体内侧收；**`rotation.y` 才是往前屈肘**，左右手符号相反（左 +y 往前、右 -y 往前）。
  `rotation.x` 在小臂上是**绕骨骼自身轴的扭转** —— 上臂绕 Z 转 1.18 之后，小臂的局部 X 轴在世界上
  是 `Rz(1.18)·X ≈ (0.38, 0.93, 0)`，而骨骼方向 ≈ `(-0.38, -0.93, 0)`，两者反平行。
  写错轴的后果：扁平的手掌被拧成一片"刀片"（PoC 页一眼就能看出来）。

**交互反馈**：`enableBodyFollow`（鼠标在角色区域内时上半身跟着轻微转向，避免"只有眼珠子在动"）、`enableClickReaction`（点击 → 惊讶表情 + 身体轻颤 + 眨眼，并 emit `avatarClick` 供父级挂互动）。

### Lip Sync 原理

- 使用 Web Audio API 分析音频频谱（增强版：频率带分析）
- 计算音量 + 频率分布 → 映射到 viseme（aa/oh/neutral）→ VRM Expression
- PoC 支持真实 WAV（`/models/test-audio.wav`）与 TTS 模拟两种模式
- MediaElementSource 对同一 audio 元素只创建一次，可重复播放

### 表情系统（Phase 4）

`VRMAvatar` 支持 `expression` prop / `setExpression()`：
`neutral | happy | angry | sad | surprised | relaxed`
与眨眼、嘴型叠加。PoC 页可直接切换验证。

好感度自动映射（`utils/avatar3d.ts:expressionFromFavorability`）：
| 好感度 | 表情 |
|--------|------|
| ≥70 | happy |
| ≥45 | relaxed |
| ≥25 | neutral |
| ≥10 | sad |
| <10 | angry |

### Chat / 通话集成（已落地）

| 能力 | 实现 |
|------|------|
| 替换静态头像 | `CharacterPortrait3D.vue` 嵌入 `Chat.vue` 左侧角色卡（桌面）与移动端角色 Tab；WebGL/加载失败降级静态图 |
| 无框浮出 | 聊天页左栏角色卡开 `:pop-out="true"`：去掉深色底/圆角裁切，画布放大到槽位 1.34 倍并底部锚定，人物探出卡片顶边 + 脚下柔光 + 接触阴影。**通话弹窗**也开了（120×150 槽位 → 153px 高大立绘 + 视线跟随），但受拖动条占位限制，人物是"面板内的大立绘"而非探出面板。移动端抽屉 / 桌面挂件 / 角色页预览容器太矮会裁切，一律 `:pop-out="false"` |
| 好感度表情 | 订阅 `store.favorability` → `expressionFromFavorability` → `VRMAvatar`（平滑过渡）；未传好感度时用后端 `model3d.default_expression` |
| 通话 lip-sync | `playTtsAudio` 经 AnalyserNode 推送强度 + viseme；`subscribeTtsLipSync` 多订阅者；Chat 与 `VoiceCallModal` 均订阅 |
| 智能注视 | Chat.vue 追踪输入框焦点 + 内容状态 → 传递给 GazeController；用户打字时角色看向输入框 |
| 模型 URL | **后端角色 `model3d.url`**（优先级最高）→ 旧字段 `vrm_model` → 内置 `/models/rpm_demo.vrm` |
| 模型姿态 | 后端 `model3d` 的 `scale` / `rotation_y` / `camera_distance` / `auto_rotate` → `VRMAvatar` 的 `modelScale` / `rotationY` / `cameraPadding` / `autoRotate` |
| 桌面挂件 3D | `DesktopWidget.vue` compact 卡片：角色**自带模型**时用 3D 头像，否则保持静态头像（避免为小窗加载 17MB 内置 demo） |

关键文件：
- `components/3d/CharacterPortrait3D.vue` — Chat/通话/挂件用封装（降级 + 表情 + lip-sync + 注视状态传递 + 后端配置解析）
- `components/3d/VRMAvatar.vue` — VRM/glTF：表情平滑过渡 + idle 优化 + 嘴型同步 + 配置驱动变换（缩放/朝向/取景/自转）
- `components/3d/MmdAvatar.vue` — MMD：vendor MMDLoader + morph 表情/嘴型 + VMD 动画 + 材质升级
- `components/3d/GazeController.ts` — 注视混合控制器
- `components/3d/LipSyncEngine.ts` — 增强版语音同步引擎
- `utils/avatar3d.ts` — WebGL 检测、模型 URL 解析（`resolveModelRender`）、配置归一化、好感度→表情
- `api/character.ts` — `getCharacterModel` / `uploadCharacterModel` / `uploadMmdCharacterModel` / `updateCharacterModelConfig` / `deleteCharacterModel`
- `views/CharactersView.vue` — 卡片「3D」入口 + 模型配置弹窗（VRM/glTF 单文件、MMD 整包多文件 / 缩放 / 相机距离 / 朝向 / 自转 / 默认表情 / 播放动作 / 移除 + 实时预览）
- `services/webrtcService.ts` — `subscribeTtsLipSync` / TTS 频谱循环
- `views/Chat.vue` — 输入状态检测 + 鼠标追踪集成

### 3D 模型配置语义（与后端对齐）

后端 `funcation/model3d.py` 是唯一真源；前端 `utils/avatar3d.ts` 再做一次防御性归一化（越界夹取、非法值回退），坏数据不会把场景搞崩。

- `scale`：**前端解释为「取景远近」**（`cameraPadding / scale`）。因为 `ThreeScene.frameObject()` 会自动把模型框满画面，直接改 `mesh.scale` 会被自动取景抵消。
- `camera_distance` → `frameObject` 的 `padding`：`padding = camera_distance / 1.4 * 1.35`（默认值正好对齐 ThreeScene 原有的 1.35）。
- `rotation_y`：叠加在 `VRMUtils.rotateVRM0()` 的基准朝向上，不会把 VRM0 模型转反。
- `auto_rotate`：每帧 `spinAngle += delta * 0.35`，关闭时归零。
- `enabled: false`：前端视为「未配置」，回退 demo 模型。

### 测试

- 单测：`src/utils/__tests__/avatar3d.spec.ts`（URL 优先级 / 归一化 / 降级）、`src/api/__tests__/character-model.spec.ts`（4 个接口的请求形态 + 错误转换）、`src/components/3d/__tests__/CharacterPortrait3D.spec.ts`（jsdom 无 WebGL → 必须降级静态头像）。
- E2E：`e2e/avatar3d.spec.ts`（真实浏览器加载 VRM，断言 canvas 有实际画面且未降级；角色页 3D 弹窗读回配置）。需后端在 `127.0.0.1:8000` 且目标角色已绑定模型；环境无 WebGL 时自动 skip。

详见完整计划: `docs/LIVE3D_IMPLEMENTATION_PLAN.md`