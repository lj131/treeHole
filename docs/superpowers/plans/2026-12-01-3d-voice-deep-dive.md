# 深度优化方案（2026-12-01 · 3D 表现力 / 音色 / 一个小新功能）

> 前两份计划（沉浸三批 + 分段链路收尾）已全部交付，最近提交 `4ec43e2`。
> 本次用户授权：「可以尝试加点新的功能，或者对 3D 模型以及音色这些方面做深入优化，给出方案」。
>
> 这是一份**方案**，不是执行记录。原则仍然不变：
> **只做用户能感觉到的东西；不加面板、不加导入导出、不加计费监控；能纯前端解决就不碰服务器。**

---

## 一、现状核对（读代码，不凭印象）

### 3D：底子已经很厚，别重复造轮子

| 能力 | 状态 | 证据 |
|---|---|---|
| 表情来源与优先级 | ✅ mood → 好感度 → `default_expression`；mood 映射 9 种词 | `utils/avatar3d.ts:107-153`、`components/3d/CharacterPortrait3D.vue:184-193` |
| 表情平滑 / 点击反应 | ✅ 平滑叠加 + 点击瞬时覆盖 | `components/3d/VRMAvatar.vue:1004-1040` |
| 嘴型 | ✅ RMS 驱动 aa/oh/ee，无 expressionManager 时 morph 兜底 | `components/3d/LipSyncEngine.ts:54-110`、`VRMAvatar.vue:1057-1133` |
| idle / A-pose / 呼吸 / 手指 | ✅ 姿势池 + 缓动 + 呼吸重心 | `VRMAvatar.vue:151-286,600-734,868-913` |
| 眨眼 / 视线 | ✅ 眨眼 + 四模式 GazeController | `VRMAvatar.vue:953-990`、`GazeController.ts:11-20,516-528` |
| 取景 / popOut / 透明 / 降级 | ✅ frameObject、浮出、关后处理、WebGL→静态头像 | `ThreeScene.vue:322-375,68-69,109-124`、`avatar3d.ts:261-291,337-367` |
| 动画片段 | ⚠️ **只有纯 glTF 播第一个 clip**；VRM 分支不播 | `VRMAvatar.vue:500-528` vs `537-544` |
| viseme | ⚠️ 变量恒为 `neutral`，实际只靠响度开合 | `VRMAvatar.vue:374,1057-1067` |
| 思考注视 | ⚠️ `setThinking()` 只写字段，没有任何地方读 | `GazeController.ts:75,119-120`（全文件仅 2 处命中） |
| 配置落地 | ⚠️ `camera_fov` 解析了但渲染固定 35；`position` / `camera_height` / `background` 未进渲染 | `avatar3d.ts:183,201-211`、`ThreeScene.vue:117`、`model3d.py:55-65,151-166` |

**结论**：不缺「能不能动」，缺的是「**她有没有在演**」——文字写了「（抬了下眼）」，模型却没有任何对应动作。

### 音色：链路稳，但三处明显粗糙

| 项 | 状态 | 证据 |
|---|---|---|
| 引擎 / 回退 | 只有 `edge` / `clone`；分发处**不跨引擎降级**，失败明确报错 | `voice_service.py:136-143,186-267` |
| 音色解析 | 绑定包 → legacy 默认 → 全局默认；200 条内存缓存 | `voice_pack.py:283-344`、`voice_service.py:26-27,179-182` |
| 克隆 | 独立 sidecar，冷启 ≈30s、热连 ≈1.3s、空闲 20 分钟自退 | `voice_clone.py:119-127,192,280-308` |
| 语速/音调 | 运行时 `tts.voice_name/rate/pitch/volume` 文件 > env > 默认 | `system_config.py:82-101` |
| 首字延迟 | **无流式**：整段合成 → 下载 → 新建 `AudioContext` → 解码才出声 | `Chat.vue:784-795`、`voice_service.py:220-226`、`chat.ts:197-211`、`webrtcService.ts:455-462` |
| 情感控制 | `style` 存进包里但 `Communicate` 没接；clone 只透传 speed，pitch/volume/style 全丢 | `voice_pack.py:228,242`、`voice_service.py:206-219`、`voice_clone.py:251-256` |
| MIME | clone 返回 wav，两个接口却都标 `audio/mpeg` | `api.py:2871,2951` |

**结论**：不缺「能不能出声」，缺的是「**出声够不够快、有没有情绪、格式对不对**」。

---

## 二、方向 A（推荐先做）：让文字里的动作真的演出来

这是唯一一个真正的**新功能**，但不需要新模型、不需要新服务、不需要新面板。

### 证据

- LLM 已经在输出括号动作：归来问候实测「（抬了下眼）」「（别过头）」（`absence_greeting.py:149` 明确允许「用括号写小动作」）。
- 前端只把它当普通文字显示；`cleanTextForSpeech()` 清了 Markdown / 表情，**没清括号动作**（`utils/readAloud.ts:33-65`）——TTS 会把「抬了下眼」也念出来。
- 3D 已有 GazeController / expressionManager / 骨骼缓动，只差一个「谁来指挥」。

### 批次 A1：动作提示 → 3D 表演 + 朗读剔除

**做法**
1. 新纯函数 `utils/avatarCue.ts`：从一条消息里解析封闭词表（抬眼 / 别过头 / 笑 / 顿了顿 / 沉默 / 前倾 …），输出 `{ cue, text }`。
   - 只认中文全角括号，词表固定；不在词表里的括号保持原文，不瞎演。
2. `cleanTextForSpeech()` 增加一步：剥掉已识别的括号动作，TTS 不再念舞台提示。
3. `VRMAvatar` 暴露 `playCue(cue)`：临时覆盖 gaze / expression / 头颈角度 0.8–1.5s，到期恢复原状态；**和 idle 互斥**，不抢骨骼。
4. `Chat.vue` 在整轮最后一条气泡出现时触发 cue（和记忆回响同一时机），语音通话也复用同一个 cue 入口。

**验收**
- 单测：词表内解析、词表外保留、朗读文本确实不含动作词；
- 真浏览器：发一句带「（别过头）」的 reply → 模型视线偏离 + 表情转冷淡，1s 后恢复；
- TTS 请求体不含「别过头」。

**风险**：LLM 不一定总按词表输出 → 用封闭词表 + 忽略未知词，不追着模型改；cue 和 idle 抢骨骼 → 明确互斥窗口。

### 批次 A2：注视 / 思考闭环 + 配置落地

**做法**
- 接上 `GazeController.setThinking()`：请求发出 → 思考注视；`done` → 恢复；这是把已有死代码接通，不是新功能。
- 把 `camera_fov`、`position`、`camera_height`、`background` 从 schema 透传到 `ThreeScene`/`VRMAvatar`，别让配置面板里的值只是摆设。
- 小窗 / 页面隐藏时暂停 rAF 与后处理（`DesktopWidget` 已有开关，缺可见性暂停）。

**验收**：思考时瞳孔上移/失焦、回复后回到用户；改 `camera_fov` 真的影响取景；切后台 rAF 计数停止。

**风险**：FOV 和 `frameObject` 距离双语义 → 固定一个为准，另一个标 deprecated；低。

### 批次 A3：嘴型三档 + 句末微动作

**做法**
- 用 Web Audio 三组频带能量粗分 `aa / oh / ee` 替代恒定为 `neutral` 的 viseme；保留 RMS 开关可回退。
- 在 TTS 播放的句末（`play-state` 回调 + 已有分段 break）叠加一次轻微点头 / 前倾，幅度写进常量，不引动画文件。

**验收**：发「啊——哦——」三类音，嘴型明显不同；句末点头不抖、不穿模；关掉开关后行为与现在一致。

**风险**：频带推音素天生粗糙 → 只做三档，不追求准确；需要截图/录屏校准。

---

## 三、方向 B：音色深入优化

### 批次 B1：先修 MIME + 首句先响

**做法**
1. `/voice/preview` 与 `/chat/tts` 按引擎返回正确 `media_type`（clone=wav，edge=mp3）；零风险。
2. 分句流式朗读：按句末标点切文本 → 首句先合成先播 → 播放时预取下一句 → 复用**同一个** `AudioContext`（现在每次新建，见 `webrtcService.ts:455-462`）。
3. 加 generation token：任何新朗读 / stop 都让旧句过期，避免跨轮串音；lip-sync 继续共用 `playTtsBuffer()`。

**验收**
- 长回复从「等整段」变成「首句先响」，用浏览器计时对比；
- 连续点两句、中途 stop，无串音、无残留嘴型；
- clone 预览的响应头是 `audio/wav`。

**风险**：edge 并发略增、缓存碎片化；打断逻辑是最大坑，必须先做 generation token 再上流式。

### 批次 B2：情感近似（不换引擎）

**做法**
- 把 `voice_pack.style` + `character_state.mood` 映射成 `rate/pitch` 的小幅偏移（例如开心 +4% / 低落 -3%），仍走现有 `Communicate(rate=..., pitch=...)`。
- clone 分支**只承认 speed**，不要假装能调 pitch/style；在文档和 UI 文案里如实标注。
- 全部走 `system_config`，默认可关。

**验收**：同文本在「开心 / 低落」两档下合成参数不同；关开关后参数完全一致。

**风险**：偏移过大会让人设漂移 → 幅度限死在 ±5% / ±10Hz；中文音色部分忽略 pitch，效果有限，别夸大。

### 批次 B3（条件项，不默认做）：克隆预热 / 保活

只有**确认 sidecar 已部署且用户真的常用克隆**才做：切到克隆角色时预热一次，或把空闲 20 分钟延长到会话级。
代价是常驻显存，收益是首句从 30s 降到 1.3s。**不默认开**，也不为此改主 venv。

---

## 四、明确不做

| 项 | 为什么 |
|---|---|
| VRM 动画片段 / VRMA 播放 | 需要 `@pixiv/three-vrm-animation` 新依赖 + 带动画的模型文件；还要和程序化 idle 互斥，收益不确定 |
| 新 TTS 引擎 / 真音素对齐服务 | 增加服务器负担，用户点名「服务器暂时给不了」 |
| 克隆默认预热 | 常驻显存换 1.3s，不为少数使用者改所有人 |
| 多模型 / 换装库 | 先有内容供给才有意义，现在做就是空壳 |
| 导入导出 / 新设置面板 / 计费 / 监控 | 用户点过名，继续不做 |
| 重做表情系统 | mood → 好感度 → 默认 已经跑通，重做是浪费 |

---

## 五、ROI 与建议顺序

| 批次 | 用户可感知 | 改动量 | 新依赖 | 服务器 | 风险 |
|---|---|---|---|---|---|
| A1 动作提示 → 3D 表演 | **高** | 中 | 无 | 无 | 中（词表 / 互斥） |
| B1 MIME + 首句先响 | **高** | 中 | 无 | 略增 edge 并发 | 中（打断） |
| A2 注视闭环 + 配置落地 | 中 | 小 | 无 | 无 | 低 |
| A3 嘴型三档 + 句末微动作 | 中 | 中 | 无 | 无 | 中（需校准） |
| B2 情感近似 | 中 | 小 | 无 | 无 | 低 |
| B3 克隆预热 | 低（条件） | 小 | 无 | 显存常驻 | 中 |

**建议顺序**：`A1 → B1 → A2 → A3 → B2`，B3 等实际使用数据再定。
每批单独开执行计划，做完一批交付一批，不一次性推。

状态（2026-12-01）：
✅ **A1 动作提示 → 3D 表演** —— 已交付。封闭词表解析 + VRM `playCue()` 临时覆盖
   + TTS 剔除动作词；真浏览器实测 cue 从 `gaze-away` 1.1s 后回 `null`，TTS 请求体
   `嗯，我在。`（无动作词）；截图 `D:/mmmy/3d-verify/a1-{before,cue}.png`。
⬜ B1 MIME + 首句先响
⬜ A2 注视闭环 + 配置落地
⬜ A3 嘴型三档 + 句末微动作
⬜ B2 情感近似

## 六、每项固定动作（项目约定，不变）

1. 后端全量**双环境**跑绿（本机 + `VOICE_CLONE_VENV` 指向不存在路径模拟 CI）
2. 前端 type-check / lint:ci / vitest / build 四项清零
3. 真浏览器实测 + 3D 视觉改动必须截图验收（证据放 `D:/mmmy/3d-verify/`）
4. 数据与向量索引**还原/对齐**（E2E 会写真实开发库）
5. 同步 `CLAUDE.md`（改到哪一层同步哪一层）
6. 更新推进文档 + 写记忆日志

---

## 七、MMD 完整兼容（用户追加，2026-12-01）

用户原话：「开始实现兼容操作，我需要完整的功能MMD得」。原方案只讨论 VRM 表现力，
这里补一条独立交付线：让 `.pmx` / `.pmd` + 贴图 + `.vmd` 在本项目里跑完整链路，
而不是只能显示个壳。

**后端**
- `model3d.py`：扩展名白名单加入 `.pmx` / `.pmd`；新增 `validate_mmd_asset()`、
  `safe_asset_path()`、`_normalize_mmd()`；`model3d.mmd` 成为配置的一部分。
- `api.py`：新增 `POST /character/model/mmd`（`model` + `textures[]` + `motions[]`）；
  整套资源落在 `data/models/{token}/` 并保留相对目录；任何一步失败清整个 bundle。
  单文件 `/character/model` 明确拒绝 MMD，避免生成没有资源路径的半成品配置。
  `_delete_managed_model_assets()` 连贴图/动作/目录一起清；配置局部更新对 `mmd` 深合并。
- 测试：纯函数 + API 两层覆盖整包落盘、路径穿越拒绝、非法资源清理、旧 bundle 清理、
  `active_motion` 切换与非法值回退。

**前端**
- three 0.185 已移除内置 MMDLoader，vendor 一份 0.169 原版实现到 `src/vendor/mmd/`
  （只改 import 路径，不动算法）；`.oxlintrc.json` 忽略该目录的第三方源码。
- `MmdAvatar.vue` 暴露与 `VRMAvatar` 相同的方法集，`CharacterPortrait3D` 按 format 切换，
  上层 Chat / VoiceCallModal / 桌面挂件的 cue、朗读、注视链路无需改动。
- morph target 承担表情 / 眨眼 / 嘴型（日文名优先，英文别名兜底）；VMD 用
  `AnimationMixer` 循环播放；骨骼偏移每帧撤销，避免非动画骨骼漂移。
- `CharactersView` 配置弹窗新增模型 / 贴图 / 动作三组文件选择和 active motion 下拉。

**踩坑（实测）**
1. `resource_path` / `active_motion` 是后端相对路径，必须过 `toModelUrl()` 补 API base；
   直接喂给 MMDLoader 会打到 Vite 的 5173，VMD 拿到 HTML 报 magic 错误。
2. three 0.169 的 MMDLoader **没有** `loadAnimationAsync`，只有回调式 `loadAnimation`。
3. MMDToonMaterial 在 three 0.185 下几何正常但整块不渲染；换成 `MeshLambertMaterial`
   并统一 `DoubleSide`（MMD 面序与 glTF 不同）后正常。
4. 验收素材最初用坏 PNG + 退化三角形，导致误判成材质问题；生成测试 fixture 时必须
   自检 PNG 可解码、索引非退化。

**验收**
- 后端全量双环境绿；前端 type-check / lint:ci / 238 vitest / build 绿；
  chromium E2E 3 passed / 9 skipped（无后端按约定跳过）。
- 真浏览器：PMD 模型 + 贴图 + VMD 在角色页与聊天页均可见无报错；
  间隔 450ms 两帧差异 17860 px（动作确实在播）。证据：
  `D:/mmmy/3d-verify/mmd-{canvas,modal,chat,frame2}.png` + `mmd-report.json`。

### 7.1 压缩包上传（2026-12-02 追加）

用户问「直接上传个压缩包里面包含所需的文件这样可以吗」——可以，而且这是 MMD 的正确入口：
贴图路径写在 PMX 内部，逐个选文件很容易把目录结构拍平。

**后端**：新增 `funcation/mmd_archive.py`，`POST /character/model/mmd` 同时接受
`archive`（zip）与原来的 `model + textures[] + motions[]`，二选一。
- 只解压 `.pmx/.pmd`、贴图（含 `.spa/.sph` 球面贴图）、`.vmd`；readme / `__MACOSX` /
  `.DS_Store` 直接跳过并计入 `ignored_files`。
- 安全：拒绝加密条目、符号链接、路径穿越、重复路径（大小写不敏感）、空文件、多模型；
  压缩包大小 / 解压总量 / 条目数三重上限，按块写入实时计数。
- 老 zip 文件名编码：cp437 → UTF-8 / Shift-JIS / GBK 自动还原。
- 模型在子目录时 `resource_path` 指向模型所在目录；`pick_active_motion()` 优先 idle/待機/loop。

**前端**：配置弹窗把 zip 放在 MMD 首选项，手动多文件收进 `<details>`；
`uploadMmdArchive()` 与手动上传共用 `postModelForm()`，避免三份重复的 token/fetch 逻辑。
上传成功但忽略了非 MMD 文件时用提示样式展示，不冒充错误。

**验收**：真浏览器上传嵌套目录 zip（`MyModel/fixture.pmd` + `body.png` + `idle.vmd`），
配置解析为 `url=/models/{token}/MyModel/fixture.pmd`、`resource_path=/models/{token}/MyModel/`，
预览正常渲染；截图 `D:/mmmy/3d-verify/mmd-zip-{canvas,modal}.png`。
