# MMD 动作 / 表情全方位优化（2026-12-02）

> 用户原话：「现在开始继续优化MMD得3D 模型的动作优化以后后续的表情等全方位细节优化」。
> 前一笔 `38ec05b` 已完成 MMD zip 整包上传。本轮不再动上传链路，专注**她演得像不像**。

## 一、现状核对（读代码，不凭印象）

| 能力 | 当前状态 | 缺口 |
|---|---|---|
| VMD 播放 | 单个 `AnimationMixer` + 单个 action 循环 | 切 `active_motion` 直接 `stopAllAction()`，硬切；无 crossfade |
| 无 VMD 时 | 只有头/颈/上半身轻微呼吸跟随，身体基本僵住 | 没有姿势池、重心转移、肩臂微动 |
| 表情 | 5 种基础表情 + cue/点击硬覆盖 | 没有平滑覆盖层；日文别名太少；cue 切换会「啪」一下 |
| 眨眼 | 单组 morph，150ms smoothstep | 无左右眼差异、无连眨；与基础表情不分层 |
| 嘴型 | 所有 open 别名写同一个强度 | 没有 aa/oh/ee 三档；多别名可能叠加过开 |
| 骨骼偏移 | 每帧撤销 yaw/pitch | 只覆盖头和颈，姿势池/手臂新增骨骼要一起撤销 |
| cue | gaze / 表情 / 头颈已有 | MMD 分支没有 cue 视线偏移，表情也不平滑 |

## 二、设计原则

1. **纯函数先行**：表情混合、viseme 分档、姿势缓动、动作切换全部拆到
   `front/src/utils/mmdAvatarAnimation.ts`，单测钉住；`MmdAvatar.vue` 只负责把结果写进 three 对象。
2. **绝对不让 VMD 把脸抢走**：每帧 `mixer.update()` 之后先清被我们管理的 morph 通道，
   再按层级重算；表情永远不会残留半张脸。
3. **骨骼叠加只能写增量**：所有程序化姿态在帧末记账、下一帧 mixer 之前撤销。
   有 VMD 时 idle 降权到 25%，没 VMD 时权重 100%。
4. **MMD 与 VRM 上层接口一致**：`CharacterPortrait3D` / Chat / VoiceCallModal 一行不改。

## 三、批次 M1：动作层

- `loadMotion()` 改成按 URL 缓存 `AnimationClip` / `AnimationAction`；
  同一 mixer 里切换 action，`fadeOut` 旧动作 + `fadeIn` 新动作（0.35s），过期 action 延时 `stop()`。
- 切模型时清 action 缓存 + mixer；`active_motion` 变更不再把整个 mixer 干掉。
- 异步 VMD 加载加 token，切模型/卸载期间回来的旧 clip 直接丢弃。
- 新增 MMD 专用 idle 姿势池（重心 / 躯干 / 头 / 肩臂），无 VMD 时 100% 生效，
  有 VMD 时降为 25% 叠加，避免和动作打架。

## 四、批次 M2：表情层

- `EXPRESSION_MORPHS` 扩充常见日文 / 英文别名（笑い、にこり、怒り、悲しみ、驚き、
  困り、照れ、びっくり 等）。
- 三层混合：基础 mood 表情 → cue 临时表情 → 点击反应；后一层平滑淡入，前一层被抑制而不是消失。
- morph 写入改为「先清后加」：同一帧内按 mesh+index 去重，避免多个别名同时命中同一通道导致过开。
- cue 支持视线偏移（gazeX/gazeY），MMD 的左右眼骨骼也跟随。

## 五、批次 M3：眨眼 / 嘴型细节

- 眨眼支持左右眼 morph（`左まばたき` / `右まばたき` / `blink_l` / `blink_r`），
  强度差 4%；18% 概率 0.16–0.28s 后连眨一次。
- 嘴型按响度分 aa / oh / ee 三档并平滑过渡；模型缺 oh/ee morph 时把权重回落到 aa。
- `clearManagedMorphs()` 覆盖表情 / 眨眼 / 嘴型全部别名，VMD 里的脸部动画不会和我们抢通道。

## 六、验收

1. 前端 `type-check`、`lint:ci`、`vitest`、`build` 四项全绿；新纯函数单测覆盖混合、
   viseme、姿势缓动、动作 crossfade。
2. 后端全量双环境绿（本轮不碰后端，但仍按项目约定回归）。
3. 真浏览器：用 `D:/mmmy/3d-verify/mmd-fixture` 的 PMD + VMD 验证：
   - 切换 `active_motion` 时画面连续、无白屏；
   - 无 VMD 时静置 2 秒仍有可见的呼吸/头部微动；
   - cue（如「（别过头）」）触发视线与表情，1.1s 后恢复；
   - 截图与像素差写入 `D:/mmmy/3d-verify/`。
4. 同步三份 `CLAUDE.md`、更新本文件状态与工作日志；测试通过后直接提交推送。

## 七、状态

- [x] 现状核对 + 方案
- [x] M1 动作层 —— `mmdAvatarAnimation.switchMmdMotion()` + 按 URL 缓存 action
      + 0.35s crossfade；无法加载 VMD 时 idle 接管。
- [x] M2 表情层 —— 表情别名扩充 + 基础/cue/点击三层平滑混合 + `clearManagedMorphs()`
      先清后加；cue 视线偏移落地。
- [x] M3 眨眼 / 嘴型 —— 左右眼差异 + 18% 连眨；aa/oh/ee 三档 + 缺 morph 回落 aa。
- [x] 测试 + 真浏览器验收 —— 新增 14 条纯函数单测；真浏览器验证动作切换、
      cue 生命周期、嘴型分档、无 VMD idle；像素差与状态报告见
      `D:/mmmy/3d-verify/mmd-motion-report.json`。
- [x] 顺手修 E2E 过期选择器 —— `read-aloud.spec.ts` 找的是早已不存在的
      `.read-aloud-toggle`（工具栏重排后实际 class 是 `.tool-btn`），
      改用 `button[title*="自动朗读"]`；改动前就红，与本轮 MMD 无关。
- [x] 推送 —— 全量回归通过后直接 commit + push。

### 真浏览器验收结果（2026-12-02）

- 上传 `bundle2.zip`（嵌套目录：模型 + 贴图 + `idle.vmd` + `idle2.vmd`）成功，角色预览绑定 PMD。
- 默认动作 `idle.vmd`：`hasMotion=true`、`idleWeight=0.25`；两帧像素差 **18164 px**（VMD 真在动）。
- 切 `active_motion` → `idle2.vmd`：状态更新为新 URL，无异常日志；crossfade 0.35s。
- `playCue('smile')`：180ms 后读到 `cue=smile`，1.3s 后回 `null`；证明 cue 平滑过期链路通。
- `updateMouthMorph(0.92)`：`viseme=aa`；归零后回 `neutral`。
- 同时清空 `motions` 与 `active_motion`：`hasMotion=false`、`idleWeight=1`，两帧像素差 **292 px**（无 VMD 时 idle 仍在呼吸/微动）。
- 注意：后端 `_normalize_mmd()` 在 `motions` 非空时会把空 `active_motion` 回退到第一个，
  所以「无 VMD」验证必须同时清空 `motions`；这是既有语义，本轮未改。
- 验收截图：`D:/mmmy/3d-verify/mmd-motion-{frame1,frame2,switched}.png`、
  `mmd-idle-{frame1,frame2}.png`；状态报告 `mmd-motion-report.json`。
  测试 fixture 只有「まばたき」一个 morph，表情 cue 用状态读回验证，不做视觉截图断言。

### 真实模型复验（用户提供的 `神里绫华.zip`，2026-12-02）

- 包里只有一个 PMX（日文文件名）和 9 张贴图，没有 VMD；
  后端 cp437 → GBK / Shift-JIS 还原正常，配置里 `url=/models/{token}/神里绫华.pmx`，
  `resource_path` 与 9 张贴图相对路径全部正确，无上传错误。
- 真浏览器渲染：人物与贴图完整可见、无白屏 / 黑块 / 丢失贴图。
- **发现并修掉真实模型暴露的问题**：原版 MMD 多为 T-pose 导入，之前只做微幅呼吸，
  角色一直平举双臂。新增 `MMD_ARM_REST_Z` / `MMD_ELBOW_REST_Z`，
  **仅在无 VMD 时**把 T-pose 压成自然 A-pose；有 VMD 时完全不叠，避免和动作打架。
- 面部放大对比（截面部区域后 6× 放大）：
  - `cue=smile` 命中模型原生 `笑い` morph → 眼睛弯起 / 嘴角变化明显；
  - `cue=gaze-away` → 头部明显偏转；
  - `updateMouthMorph(0.9)` 命中 `あ` → 嘴巴张开，归零后复原。
- 顺手补了真实模型常见 morph 别名：`喜び`、`困る/困り`、`なごみ`。
- 证据：`D:/mmmy/3d-verify/mmd-real-{canvas,modal,idle1,idle2,cue-smile,cue-gaze,mouth}.png`
  + 面部放大 `mmd-real-*-face.png` + `mmd-real-report.json`。

### 高清复验（2026-12-02）

- 角色配置弹窗里的预览画布本身就是 **180×240** 的小图（不是模型低清）；
  无头浏览器默认 1 倍像素密度出图，PNG 自然只有 180×241。
- 按 2 倍像素密度重截：**360×482**，人物清晰 —— 银发、和服纹理、腿部丝袜、
  鞋子全部正确，无过曝、无穿模、手臂自然下垂。
- 证据：`D:/mmmy/3d-verify/mmd-real-canvas-2x.png`、`mmd-real-cue-smile-2x.png`。
- 结论：模型贴图本身清晰度足够；若要更高分辨率，直接放大弹窗画布尺寸即可
  （渲染器按 `min(devicePixelRatio, 2)` 出图，真机上是 2 倍）。

## 八、CI 排查（附带）

- `38ec05b` 和 `cdc1612` 两笔的 CI backend job 报 failure，但 **901 条测试本地全绿**
  （含 `VOICE_CLONE_VENV` 指向不存在路径的 CI 模拟环境）。
- 排查结论：**偶发环境问题，不是代码缺陷**。
  - run `46799825384`（38ec05b）：backend 跑了 **26 分钟**才失败 → 挂死而非断言失败；
  - run `46805358666`（cdc1612）：backend **2 分 23 秒**就失败 → 快速失败；
  - run `46806463643`（3c720b3，同一份代码）：backend **146 秒** success。
  - 同一份代码两种结果，指向网络 / pip 下载等外部依赖抖动。
- 顺手改进 CI：pytest 输出 `tee` 到文件，失败时把尾部 200 行写进
  `GITHUB_STEP_SUMMARY`。原来只能看到 `Process completed with exit code 1`
  （Actions job 日志要 admin 权限才能下载，仓库外的协作者读不到细节）。
- 本地也有一个假阳性要注意：跑全量 pytest 后本机会打印
  `[safe-delete][SAFE_DELETE_BULK_CONFIRM_REQUIRED] {"count":2008,...}` 并让退出码变 1 ——
  那是 **WorkBuddy 沙箱注入的 `os.remove` 拦截器**（临时目录清理时删太多文件），
  跟 pytest 无关，Linux CI 上不存在。别把它当测试失败。
