# MMD 3D 表现力：体验感 / 实物感（2026-12-02）

> 用户原话：「继续优化3D模型得体验感与实物感真人感，用的传的神里绫华这个模型，
> 你可以后台截图，别弹出页面」。
>
> 前置：`2026-12-02-mmd-motion-expression.md` 已完成动作/表情层。本轮只做**画面**。

## 一、基线诊断（先截图再动手）

用 headless Playwright 把 `MmdAvatar` 挂到 900×1200 画布（deviceScaleFactor=2），
直接跑真实组件链路，不弹窗口、不改角色配置。

基线问题（按严重程度）：

| 现象 | 根因 |
|---|---|
| 整件衣服像贴了张纸，没有体积 | 材质被降级成 `MeshLambertMaterial`：无高光、无粗糙度、不吃 IBL |
| 头发一坨死黑 | 同上；且模型**没有球面贴图**（`envTextureIndex` 全为 -1），matcap 路线不可用 |
| 脸惨白、没有鼻梁阴影 | `AmbientLight` 0.38 把所有明暗交界抹平 |
| 金色饰件不反光 | Lambert 无 specular |
| **头发和皮肤贴图 404** | zip 文件名编码 bug（见第二节） |

## 二、顺手修掉的真 bug：GBK 文件名被 Shift-JIS 抢走

`tex/发.png`、`tex/肌.png` 落盘成 `tex/ｷ｢.png`、`tex/ｼ｡.png`，PMX 内部引用对不上，
头发和皮肤贴图直接 404。

根因在 `decode_zip_name()`：原实现「UTF-8 → Shift-JIS → GBK，成功即返回」。
而 **Shift-JIS 的 0xA1–0xDF 是单字节半角片假名区**，几乎任何 GBK 双字节都能被它
"成功"解码：

- 「发」GBK = `0xB7 0xA2` → Shift-JIS 读成 `ｷ` `｢`
- 「肌」GBK = `0xBC 0xA1` → Shift-JIS 读成 `ｼ` `｡`

所以 GBK 分支永远不可达。

修法：改成**按解码结果打分**——CJK 汉字/假名 +3、半角片假名 -3、控制字符 -50，
同分保留先试的编码（UTF-8 优先）。补了 5 条回归测试，含「真正的日文名不能被带歪」。

## 三、材质：Lambert → PBR

`upgradeMmdMaterials()` 换成 `MeshStandardMaterial`：

- `map` / `color` / `alphaTest` / `side` / `polygonOffset` 全部保留；
- `emissive` **不用** MMD 的 `ambient`（那是纯灰 `0.6,0.6,0.6`，在 toon shader 里
  是乘贴图用的，直接当自发光会均匀加一层灰 —— 实测就是脸上洗不掉的灰斑），
  固定 `0x0d0d0d` 只留一丝底光；
- 按材质名分质感（`utils/mmdMaterial.ts`，纯函数 + 14 条单测）：
  眼睛 roughness 0.16 / 金属 metalness 0.8 / 头发 0.38 / 皮肤 0.58 / 布料 0.82。
  统一一个粗糙度会让眼睛变成死板贴纸、金属跟布一样不反光。

## 四、光照：程序化人像摄影棚

新增 `components/3d/studioEnvironment.ts`：四块发光面板（暖白主光箱、冷调补光、
后上方轮廓光、顶部柔光、深色地面吸收板）交给 `PMREMGenerator.fromScene()`。

- **同时删掉了外链 HDRI**（polyhaven）：本机经常 404、每次首屏等一次网络超时，
  生产环境还可能被墙；程序化摄影棚的方向性本来就更适合人像。
- `AmbientLight` 从 0.38 压到 0.2 —— 它不分方向，给多了就抹平明暗交界。
- 主光方向从 `(0.28, 1, 0.34)` 改到 `(0.34, 0.95, 0.42)`：原来 y 归一化占 0.9，
  正对镜头的脸只吃到 0.31 的入射角，脸一直是灰的；抬高正面分量后脸亮起来，
  仰角仍够高、影子收在脚边。

### 关键坑：光照强度不能全局翻倍

PBR 的 BRDF 里除以 π，同样的 intensity 比 Lambert/MToon 暗一档多。
但 VRM 走 MToon，对光照响应完全不同 —— **全局加倍会直接把 VRM 过曝成一片白**
（实测粉色卫衣变成纯白）。

所以给 `ThreeScene` 加了 `lightScale` prop（默认 1 = 原始强度），只有 MMD 传 3.0。
`toneMappingExposure` 保持 1.0（它是全局的，会连背景一起提亮）。

## 五、接触阴影

原来用 `ShadowMaterial`（真实投影）：斜光打出来是**拖很远的长影子**，在纯色卡片上
边缘一条硬线，像贴了块黑纸；而且 `ShadowMaterial` 不支持 `alphaMap`，没法柔化。

改成**椭圆接触阴影**（径向渐变贴图 + `MeshBasicMaterial`）：
尺寸按角色实际宽度给，边缘自然淡出，作用是让角色"站"在卡片上。
浓度 0.7 —— 深色卡片上背景和纯黑只差 30 级亮度，0.4 几乎看不见、人物像浮空。

## 六、验收

量化对比（脸部/衣服/腿部的平均亮度，目标是不低于原 Lambert 基线太多）：

| 版本 | 脸 | 衣服 | 腿 |
|---|---|---|---|
| Lambert 基线 | 190.7 | 135.1（饱和 53） | 207.3 |
| 初次 PBR | 124.3 | 103.4（饱和 24） | 120.6 |
| 最终 | 164.3 | 120.5（饱和 50） | 198.5 |

- 前端 `type-check` / `lint:ci` / `vitest` **269** / `build` 全绿；
- 后端 **906** 条全绿（新增 5 条 zip 编码回归）；
- chromium E2E **11 passed / 1 skipped**；
- 真浏览器（headless，不弹窗）：不透明模式、透明浮出模式（合成到卡片底色）
  分别截图验收；VRM（内置 demo）复验无过曝。

证据：`D:/mmmy/3d-verify/mmd-look-{baseline,fixed-tex,pbr*,popout*,vrm-*}.png`
+ `pbr*-head.png` 头部放大 + `compare_versions.py` 量化脚本。

## 七、状态

- [x] 基线诊断 + 后台截图链路
- [x] 修 zip 编码 bug（贴图 404）
- [x] 材质 PBR 化 + 按材质名分质感
- [x] 程序化摄影棚环境（去掉外链 HDRI）
- [x] 主光方向 / 环境光强度重调
- [x] 椭圆接触阴影
- [x] VRM 兼容（`lightScale`，复验无过曝）
- [x] 测试 + 真浏览器验收 + 文档

---

## 八、第三轮：物理材质 / 动态 / 加载体验（2026-12-03）

### 材质物理化（`MeshPhysicalMaterial`）

`MeshStandardMaterial` 只有 roughness/metalness，做不出「布料 vs 塑料」的差别。
Physical 多了三层物理属性，按材质类别开：

| 材质 | 物理层 | 为什么 |
|---|---|---|
| 眼睛 | `clearcoat 1.0` + `clearcoatRoughness 0.04` | 泪膜。高光叠在虹膜之上，而不是把整个眼白提亮 |
| 牙齿 | `clearcoat 0.45` + `rough 0.28` | 釉质是人体最光滑的表面，否则是一口「粉笔牙」 |
| 皮肤 | `clearcoat 0.1` | 极淡油脂，太强会油光满面 |
| 头发 | `anisotropy 0.3` + `sheen 0.12` | 高光沿发丝拉长成丝光，而不是塑料圆点 |
| 布料 | `sheen 0.34` + `sheenRoughness 0.72` | 绒毛反光。纯哑光看着像纸板 |

**按需分流**：只有真用得到这三层的材质才上 Physical，其余走 Standard
（shader 轻一截）。实测这个模型 20 Physical / 6 Standard。

踩过的坑：
- `anisotropy 0.85` 会让头顶糊成一大片白斑（MMD 头发 UV 走向不统一，
  方向对不上高光就被拉成大片）。
- 头顶那条白带**不是** anisotropy/sheen 造成的 —— 是 `tex/发.png` 里画好的
  发丝高光被直射光放大，MMD 原生渲染也是这样。花了几轮才确认，别再追。
- 金属 `metalness 0.9` 会让金饰过曝成白块（环境贴图是高动态范围），0.7 合适。
- 「齒」是繁体，规则里只写日文「歯」会漏 —— 和布料「帶」同一个坑，第二次踩。

### `roughnessFromShininess` 的映射曲线

MMD 的 `shininess` 普遍写得很小（这个模型全是 5）。原来的
`1 - sqrt(shininess/200)` 会把它算成 **0.84** —— 等于把所有没被规则命中的材质
（睫毛、眉毛、牙齿、作者没改名的「新規」）全压成砂纸质感。

改成分段：30 以下直接给默认 0.68（作者写 5 就是没打算做高光，不是想表达
「极粗糙」），只有明显更高的 shininess 才逐步降低。

### 动态

**镜头呼吸**（`enableCameraBreath`）：极缓慢的视点漂移，幅度 = 相机距离 × 0.0012
（约 3px）。实现要点：
- 必须在 `controls.update()` **之后**叠加一帧偏移 —— OrbitControls 每帧用球坐标
  重算 `camera.position`，偏移不会累积，也不会和拖拽打架；
- 没有 controls 时要从 `cameraBasePosition` 重算，否则会一直往一个方向飘。
- 幅度校准：0.004 时帧间像素差 11%（能看出画面在飘），0.0012 时 6.2–6.9%
  （无呼吸基线 4–6.2%）—— 察觉不到在动，但静止截图之间有细微差别。

**头发/裙摆/丝带摆动**：MMDLoader 不解析物理，这些骨骼默认完全静止，
头发像块板子 —— 这是「假」的最大来源之一。

`parseMmdBoneChain()` 自动识别 `xxx_N_M` 形式的链（这个模型有 44 条：
中央头发 `髮_0_1`→`髮_9_1`、左右发各 6 节、裙摆、丝带）。
`swayAngle()` 三个设计点：
1. 根部几乎不动、末梢摆幅最大（`pow(t, 1.5)`）—— 全链同角度会像一根硬棍在转；
2. 相位沿链延迟（`-depth * phaseStep`）—— 这是「波」的传播，少了它整条链同时摆，
   像被风吹的塑料条；
3. 每条链用名字做稳定散列错开相位/速度，不会整齐划一地一起摆。

有 VMD 时权重降到 0.35（动作本身可能在动这些骨骼）。只认髮/帶/裙/袖/リボン
等关键词，避免误伤手指支撑骨。

实测：44 条骨骼中 37 条在动，根部 0.0000 / 末梢 -0.0195，相位沿链延迟。

### 加载体验

模型 1.3MB + 9 张 2048² 贴图，原来只有一个转圈 +「加载中」。

- `loader.load()` 替代 `loadAsync()` 拿 `onProgress`：主文件 0–92% 真实进度；
- 贴图是 MMDLoader 内部异步加载的、不上报进度 → 主文件到顶后用 trickle
  每 140ms +1% 缓慢爬到 98%，再跳 100%，避免进度条卡住不动；
- 文案按阶段切换（加载模型中 / 读取贴图 / 准备渲染）；
- 1px 细进度条，低调不抢戏；
- 卸载/失败时停掉 trickle 定时器（否则组件销毁后定时器还在改 ref）。

### 验收

- 前端 `type-check` / `lint:ci` / `vitest` **284** / `build` 全绿；
- 材质分流实测：20 Physical / 6 Standard，眼睛/牙齿/皮肤/头发/布料全部命中规则；
- 摆动实测：44 条骨骼 37 条在动，根部 0 / 末梢 -0.0195；
- 加载中 UI 截图 `D:/mmmy/3d-verify/loading-mid.png`；
- 透明浮出模式（聊天页实际场景）复验：边缘干净、阴影自然、布料有层次
  → `D:/mmmy/3d-verify/pop-phys-card.png`。

---

## 九、第四轮：表情辅助层 / 眨眼修正 / 渲染预算（2026-12-03）

### 修：左右眼眨眼在这个模型上从来没生效

`BLINK_LEFT_MORPHS` 原来只有 `左まばたき` 系列，但神里绫华模型用的是
`ウィンク` / `ウィンク右` —— 别名对不上，左右眼差异眨眼永远回落到双眼的
`まばたき`，白做。

补别名后**必须验证左右没搞反**，方法是用顶点坐标而不是截图：
- `左腕` x = **+1.300** → +X 是角色左侧（MMD 坐标系，角色面向 +Z）；
- `ウィンク` 的 morph 顶点 avgX = **+0.326** → 影响左眼 ✓
- `ウィンク右` avgX = **-0.326** → 影响右眼 ✓

`ウィンク２` / `ウィンク２右` 是另一种眼型（可能是"闭眼笑"），
不确定语义，**不放进来自动匹配**。

### 表情辅助层

`笑い` / `悲しみ` 这类整体 morph 主要改眼部，嘴角常常只有一点点。
补一层 `口角上げ` / `口角下げ`，才是"表情到位"而不是"换了张脸"。

`expressionAccents()`（纯函数）：happy → 口角上げ（scale 0.45）、
sad → 口角下げ（0.4）、angry → 口角下げ（0.28）。权重必须 < 1 ——
压过主 morph 会变成歪嘴。`ACCENT_MORPH_NAMES` 要一并进 `MANAGED_MORPH_KEYS`，
否则 VMD 会抢这个通道。

实测：happy → 笑い 0.9 + 喜び 0.9 + 口角上げ 0.405；
sad → 困る 0.9 + 口角下げ 0.36。

（顺带发现：`addMorph` 会把**所有**命中的别名都写一遍，不是取第一个 ——
所以 happy 同时写 `笑い` 和 `喜び`。视觉上正常，是既有行为，未改。）

### 渲染预算

20 个 `MeshPhysicalMaterial` + 2048 阴影 + 2 倍像素密度，在低端设备会掉到 20fps。
卡顿对体验的伤害比画质大，所以：

- `computeRenderBudget()`：桌面 2 / 移动端 1.5 / 4 核或 4G 内存以下 1.5；
- `stepAdaptiveQuality()`：连续 2.5 秒低于 38fps 才降一档（0.25），最低 1.0；
- **只降不升**（反复升降会闪烁）；单帧 > 0.5s 视为异常直接忽略（切后台别误降）。

实测（headless 软渲染，cores=20 走桌面档）：加载完成 canvas 1200×1600
（ratio 2），5 秒后 1050×1400（ratio 1.75）—— 软渲染帧率低，降档正确触发。

### 验收

前端 `type-check` / `lint:ci` / `vitest` **306** / `build` 全绿。

---

## 十、第五轮：MMD 五元音口型适配（2026-12-03）

### 问题：响度不等于元音

旧链路把 RMS 响度直接映射成三档 `ee / oh / aa` —— 越响嘴张得越大。
中文 TTS 说完整句话时，嘴只是跟着音量开合，像鱼。而且别名表是**猜的**：
把 `う` 塞进 `oh`、`え` 塞进 `ee`，等于两个元音共用一个嘴型。

从用户真实 `神里绫华.pmx` 里读出的 morph 是：
`あ / い / う / え / お / ん / 口 / 口横広げ / 口横狭め / まばたき / ウィンク / ウィンク右 / 笑い / 口角上げ / 口角下げ`。
五个假名元音齐全 —— 模型有能力，是代码没用上。

### 做法

1. **`utils/mmdLipSync.ts`（新，纯函数）**
   - `brightnessFromSpectrum()`：按 Hz（不是 bin 下标）划低/中/高三带，
     能量平方求亮度。44100 / 48000、fftSize 128 / 512 都能用；静音返回 null。
   - `visemeFromFrame()`：亮（F2 高）→ `い/え`，暗（F2 低）→ `う/お`，
     中等亮度 + 高能量 → `あ`。`brightness === null` 时**退回旧三档**，
     语音通话旧链路不会突然变样。
   - `frameVisemeWeights()` + `advanceLipVisemeWeights()`：协同发音邻居权重，
     张嘴 halfLife 0.035s / 闭嘴 0.085s（非对称，与帧率无关）。
   - `resolveMouthAliases()`：按模型**实际 morph 列表**选别名，每组只取第一个
     命中的（假名优先），避免 `あ` 和 `a` 同时写导致嘴张两倍。
   - `lipWidthAccents()`：`口横広げ` / `口横狭め` 作为独立辅助层，权重 0.3×。
   - `ん` **刻意不自动识别**：它和轻声的 `う/お` 频谱几乎一样，误判会让
     句子里不停闭嘴，比少一个鼻音更出戏。

2. **音频链路（VRM 行为不变）**
   - `LipSyncEngine` 加可选第三参 `frameCallback`；旧数值回调原样保留，
     没订阅者时不做频谱计算。
   - `webrtcService` 加 `subscribeTtsLipSyncFrame()`，与数值订阅并存；
     `playTtsAudio` / `playTtsBlob` 共用这一条路径，所以两条链路都拿到亮度。
   - `MmdAvatar` 暴露 `updateLipFrame()`，`updateMouthMorph()` 保留为兼容入口。
   - `CharacterPortrait3D` 两个订阅都挂上，VRM 分支没有 `updateLipFrame` 就跳过。

### 验收

- `mmdLipSync.spec.ts` 24 条（含从 PMX 读出的真实 morph 列表断言）；
  `LipSyncEngine.test.ts` 扩到 6 条；前端全量 **343** 条绿；
  `type-check` / `lint:ci` / `build` 全绿；后端 pytest 全绿。
- headless 真浏览器（**不弹窗**）逐个灌帧，`getAnimationState().viseme`
  六个用例 `aa / ii / uu / ee / oh / neutral` 全部正确；
  脸部裁切截图肉眼确认：`aa` 张口、`ii` 窄嘴、`uu` 圆唇、`ee` 横拉 —— 四种不同嘴型
  → `D:/mmmy/3d-verify/lip-{aa,ii,uu,ee}-face.png`。
- 顺带修掉 `mmdAvatarAnimation.ts` 里注释与函数声明粘成一行的格式缺陷。

### 已知的非本轮问题

本地带后端跑 E2E 时 `read-aloud.spec.ts` 的「嘴型有响应」失败：
灌帧回调计数为 0、播放状态回调也为空。用 `git stash push -u` 在**原始代码**
上复现同样失败，确认与本轮改动无关；按 CI 条件（无后端）跑 3 passed / 9 skipped 全绿。

---

## 十一、第六轮：摆动参数的模型级自适应（2026-12-03）

### 发现的真 bug：12 条裙摆被当成 1 条 108 节的链

真机读神里绫华加载后的 `THREE.Bone`：`parseMmdBoneChain()` 只返回
`{chain, depth}`，把名字末尾的**变体号**丢了。`裙_0_0 … 裙_8_11` 共 108 根
骨骼因此被塞进同一个 `swayChains.get('裙')` 数组，再用**数组下标**当深度：

- taper 按 108 节算 → 只有最后几节在动，前面全僵着；
- phaseStep 0.36 × 下标 108 → 相邻节乱晃，根本不是波；
- 12 条独立裙摆本该绕圈错相，实际全部同相或乱相。

模型真实结构（headless 量世界坐标）：**19 条物理链** —— 中发 10 节 / 8.314 单位、
12 条裙摆各 9 节 / 6.153 单位、左右腰带各 6 节 / 4.257、
左右侧发各 6 节 / 1.3、左右发带各 5 节 / 1.618。

### 做法

新模块 `front/src/utils/mmdSway.ts`（纯函数），旧接口从
`mmdAvatarAnimation.ts` 继续重导出，避免一次性 breaking：

- `parseMmdBoneChainFull()` 返回 `{chain, depth, variant}`；
  `indexBones()` 按 `chain|variant` 分组，每根骨骼记录世界坐标。
- `calibrateSwayChains()` 按链长校准：摆幅 `base × √(L/参考长)` 夹 0.6–1.7，
  速度取倒数关系；总相位延迟固定约 2.2 弧度再按真实节号分给每节
  （节多小步、节少大步），**不再用数组下标**。
- 并行链（裙摆 12 条）按变体号把相位铺满一圈 → 绕圈传播的波；
  左右配对共用同一个散列种子，同幅同速、相位镜像差 0.7 弧度。
- 摆轴由根→梢方向定：竖直链绕 X 前后摆（Z 给 35% 立体感），
  横向链改 Z 主导，避免绕自身轴拧成麻花。
- `swayRotation()` 把权重乘进去；`MmdAvatar.applySecondaryMotion()`
  直接用校准结果叠加，有 VMD 时仍是 0.35 线性降权。

### 验收

- `mmdSway.spec.ts` 16 条（用上面量出的真实几何做 fixture）：
  19 链分组、裙摆 12 条相位绕圈、左右镜像、长短发幅速反向、真实节号、缺节不崩、
  摆轴方向、退化链无 NaN；前端全量 **359** 条绿；`type-check` / `lint:ci` /
  `build` 全绿；CI 条件 E2E 3 passed / 9 skipped。
- headless（不弹窗）读真实骨骼旋转：19 条链、NaN 0、所有根节点角度严格 0、
  每条链除根外全部在动；中发末梢 0.0506 rad 最大，裙摆末梢 0.0038–0.0282
  随相位起伏（波的证明）。截图 `D:/mmmy/3d-verify/sway-adaptive.png`。
- 视觉：头发、裙摆自然，无扭曲和明显穿模。

### 踩坑

- 用脚本按锚点截断 `mmdAvatarAnimation.ts` 时把锚点**后面**的
  `breathProfile()` 一起删了，单测报 `breathProfile is not a function`。
  批量替换文件尾部前必须确认锚点之后还有没有代码。

---

## 十二、第七轮：头发/裙摆的惯性响应（2026-12-04）

### 问题：纯正弦只在人物静止时像样

上一轮把摆动参数按模型几何校准了，但它仍然是 `sin(t)`：人物转头、VMD 动头时，
头发完全不受影响。真人的头发会慢半拍甩过去、停下再回弹 —— 少了这一层，
动作一大就露出"程序化"。

### 做法

在 `mmdSway.ts` 里加一层纯函数：

- `shortestAngleDelta(from, to)`：把角差归一到 (-π, π]，绕圈不会突然跳一整圈。
- `stepSwayInertia(state, deltaYaw, delta)`：头部横摆角速度 → 目标滞后角
  （方向相反），再用**临界阻尼弹簧的解析解**积分：
  `x(t) = (x0 + (v0 + ωx0)t)·e^(-ωt)`。
  显式欧拉在 `ω·dt` 较大（掉帧）时一大步和两小步对不上；解析解对
  "一步内目标不变"是精确的，真正帧率无关。滞后角夹在 ±0.07 rad。
- `swayInertiaOffset(state, depth, maxDepth)`：沿链 `t^1.2` 放大 ——
  根部跟着头走，越靠发梢滞后越明显。
- `swayInertiaAxes(calibration)`：取摆动轴的"另一半"（竖直链 Z 左右甩、
  横向链 X），避免和前后摆动挤在同一根轴上。

`MmdAvatar` 每帧在 `applySecondaryMotion()` 里读头部骨骼**世界四元数**，
取前向量的 yaw 与上一帧求差，驱动惯性；模型加载/卸载时重置状态。
`getAnimationState()` 增加 `swayInertia` 供真浏览器验收。

### 验收

- `mmdSway.spec.ts` 27 条（新增 11 条惯性）：转头方向相反、上限、
  停下自然回正、帧率无关（解析解后严格一致）、dt 异常不 NaN、沿链单调放大、轴分配。
- 前端全量 **370** 条绿；`type-check` / `lint:ci` / `build` 全绿；
  CI 条件 E2E 3 passed / 9 skipped。
- headless（不弹窗）真浏览器：静止峰值 0 → 触发 `gaze-away` 转头峰值
  **-0.0368 rad**（与转头方向相反）→ 1.2 秒后回正到 0.0038（< 峰值 50%），
  无 pageerror。截图 `D:/mmmy/3d-verify/sway-inertia.png`。

### 踩坑

- 显式欧拉做弹簧积分时，`ω=9`、`dt=0.04` 已明显偏离，一大步 / 两小步差 35%。
  要"帧率无关"就得用解析解，别只靠调小步长。
- headless 验收依赖后端（模型资源 8000 端口）；这次后端没在跑，
  `waitForFunction` 超时 30 秒。先 `curl /health` 确认再跑。

---

## 十三、第八轮：视线平滑与眨眼联动（2026-12-04）

### 问题：鼠标一动，眼睛瞬移、头同步转

旧实现 `updateGazePosition()` 把归一化坐标**直接**写进眼球骨骼，
头部又用同一个 `gazeX` 乘系数跟随 —— 眼和头同步，像被一根杆子连起来。
真人眼睛先到（saccade 快但有上限），头部慢半拍；扫视之后更容易眨眼；
闭眼瞬间眼球还会轻微上翻（Bell's phenomenon）。

### 做法

新模块 `front/src/utils/mmdGaze.ts`（纯函数）：

- `GazeState` 把「鼠标目标」和「平滑后的实际视线」分开；`stepGaze()` 先按
  halfLife 0.075s 指数逼近，再按 `maxSpeed 4.5 /s` 截断单帧位移 ——
  只做指数逼近的话，目标从最左跳到最右第一帧仍会走一大截，限速才像"转过去"。
- `stepHeadFollow()`：头/身体 halfLife 0.32s，明显慢于眼睛。眼先到头后到。
- `nextBlinkDelayWithGaze()`：视线速度越快，下一次眨眼间隔缩得越多（最多 45%，
  下限 0.35s）——「看完新目标眨一下」。
- `blinkEyePitchOffset()`：眨眼包络 0..1 驱动眼球上翻，峰值 +0.045 rad。
- `MmdAvatar` 的 `updateGazePosition()` 只写目标；每帧 `stepGaze` + `stepHeadFollow`；
  `getAnimationState().gaze` 暴露平滑值与速度供验收。

### 验收

- `mmdGaze.spec.ts` 12 条：逐步逼近不一帧到位、单帧位移不超过 maxSpeed×dt、
  最终收敛、速度升降、异常 dt、头部比眼睛慢、眨眼缩短有上下限、上翻包络。
- 前端全量 **382** 条绿；`type-check` / `lint:ci` / `build` 全绿；
  CI 条件 E2E 3 passed / 9 skipped。
- headless（不弹窗）真浏览器：一帧甩到最右，首帧 gaze.x 只有 **0.30**（限速生效），
  最终收敛 1.00、速度回落到 0；`左目/右目` 骨骼 rotation.y = **0.12**
  （= gaze.x × 0.12，眼球真的转了）；回中后 0.0041；无 pageerror。
  截图 `D:/mmmy/3d-verify/gaze-right.png`。

---

## 十四、第九轮：VMD 过渡与循环质量（2026-12-04）

### 两个真问题

1. **快速切动作会把刚激活的动作停掉**：旧实现 `fadeOutAndStop()` 用
   `window.setTimeout` 在 0.35s 后 `stop()` 旧 action。A→B→A 时，A 的旧定时器
   仍会触发，把重新激活的 A 停掉 —— 角色直接冻住。后台标签页定时器被节流，
   问题更明显。
2. **循环尾部没有处理**：MMD 的 idle 常把末帧做成首帧副本，`LoopRepeat`
   会在接缝处"顿一下"；也有作者首尾姿态不同，循环会跳。

### 做法

- `mmdAvatarAnimation.ts` 新增帧驱动过渡：
  - `advanceMotionTransition()` 按 `delta / duration` 推进；
  - `motionTransitionWeights()` 用 smoothstep（incoming + outgoing 恒为 1）；
  - `MmdAvatar` 每帧在 `mixer.update()` **之前**写权重，过渡结束才 stop 旧动作。
    不再有任何定时器，快速切换时把更早的旧动作直接停掉。
- 新增 `measureLoopSeam(tracks, duration)`（纯函数）：
  - 首尾四元数夹角 / 非四元数差值；
  - `trimTo` 找"末尾连续等于首帧的后缀"，裁到**后缀起点**。
    区分两种末帧回首帧：`0→0.5→1→0.5→0`（运动持续到结尾，不能裁）与
    `0→0.5→0→0→0`（后段是停顿，裁到停顿起点）；
  - 任一轨道末帧仍在动（循环本来就会跳）就放弃裁剪。
- 加载 clip 时量一次接缝，`trimTo` 非空就把 `clip.duration` 设过去（不动关键帧）。
- **A-pose 修正改成按骨骼判断**：记录每份 VMD 实际动画到的骨骼，只有 VMD
  没动的手臂才压成 A-pose。之前"有动作就整条手臂交给动作"，一个只动
  `センター` 的 VMD 会让角色一直平举成 T-pose（验收截图直接抓到了）。
- `getAnimationState()` 增加 `motionTransition`（progress/active/previous）
  与 `motionLoop`（angle/delta/trimmedTo）供验收。

### 验收

- 单测：过渡权重 3 条 + 接缝 5 条；前端全量 **392** 条绿；
  `type-check` / `lint:ci` / `build` 全绿；CI 条件 E2E 3 passed / 9 skipped。
- 合成 3 个 VMD（15 字节骨骼名、末尾带 morph/camera 计数）做 headless 验收：
  - 无缝正弦：`angle 0`、不裁剪；
  - 线性 0→1.5 rad：`angle 1.5`、不裁剪（会跳，但裁剪救不了）；
  - 尾部停顿：`trimmedTo 2.0s`（停顿起点，不是最后不同值）；
  - 快速 A→B→A：过渡中 `progress 0.295`、`active 0.21 + previous 0.79 = 1.0`；
    稳定后 `hasMotion true`、`progress 1`，`センター` 0.35 秒内转了
    **0.10 rad**（没被误停）。
  截图 `D:/mmmy/3d-verify/motion-loop.png`（手臂已是 A-pose）。

### 踩坑

- VMD 的骨骼名字段是 **15 字节**，不是 20（模型名才是 20）。写成 20 会让整个
  文件错位，解析报 `Offset is outside the bounds of the DataView`。
- VMD 末尾还有 `morphCount` / `cameraCount` 两个 uint32，缺了同样越界。
- 解析器按 `骨骼名.quaternion` 命名 track；判断"是否动画到某骨骼"要取第一个点之前的部分。

---

## 十五、第十轮：呼吸节律自然化（2026-12-04）

### 问题：固定正弦 = 机械感

旧实现是 `breath = sin(clockElapsed * speed) * amplitude`：吸和呼各占半个周期、
幅度永远一样、从不深呼吸。情绪只改频率/幅度，改不了节律本身。

### 做法

新模块 `front/src/utils/mmdBreath.ts`（纯函数，不依赖 three / DOM）：

- 相位状态机 + `smootherStep`：吸气段短（`inhaleRatio` 默认 0.42）、呼气段长，
  两端速度归零，吸→呼→吸的折返点不硬；
- 每隔若干完整周期触发一次**深呼吸**，深度按 0.35s 半衰期平滑升到 1.45 倍
  再回落；间隔与倍率按情绪变化（惊讶 4–9 周期、1.7 倍；放松 12–24 周期、1.6 倍）；
- `triggerDeepBreath()` 让 `sigh` cue 立刻带出一口气，不用等随机计时器；
- `breathMouthWeight()` 在深呼吸时给「あ」最多 0.12 的微张嘴，
  说话时（intensity > 0.02）完全让位给元音口型；
- `stepBreath()` 内部按 **0.05s 固定子步**积分，掉帧 / 120Hz 屏幕相位一致；
  超过 1s 的 delta 夹住，切回标签页不会"喘一大气"。
- `MmdAvatar` 不再用 `clockElapsed` 算呼吸；加载时重置；`getAnimationState().breath`
  暴露 value / phase / cycle / depth / inhaling / deep / bodyRotation 供验收。

### 验收

- `mmdBreath.spec.ts` 14 条：吸呼时长比、折返点平滑、深呼吸触发与回落、
  持续周期数、cue 触发、帧率无关、超长 delta、信号有界、张嘴权重。
- 前端全量 **406** 条绿；`type-check` / `lint:ci` / `build` 全绿；
  后端 pytest 全绿；CI 条件 E2E 3 passed / 9 skipped。
- headless（不弹窗，deviceScaleFactor=2）真浏览器：自然段 2 个周期、
  上半身骨骼 ±0.018 rad；`sigh` 后 `deep: true`、深度峰值 **1.4482**、
  骨骼峰值 **0.02577 rad**（约 1.43 倍），无 pageerror。
  截图 `D:/mmmy/3d-verify/breath-{natural,deep}.png`，报告 `breath-report.json`。

### 踩坑

- 验收入口给 `MmdAvatar` 的 `modelUrl` 必须是**完整 URL** —— 组件内部只把
  `mmd.resource_path` / VMD URL 过 `toModelUrl()`，模型主文件直接用调用方传的 URL。
  传相对路径会拿到 Vite 的 `index.html`，报 `Unknown model file extension .<!d.`。
- Vite HMR 会在编辑后刷新页面，正在跑的 `page.evaluate` 报
  `Execution context was destroyed`；改完入口等热更新稳定再跑。
- headless 外部每 100ms 采样得到的吸气占比约 0.58，与理论的 0.42 有偏差
  （采样点与低帧率 RAF 锁相）；精确比例由固定 dt 的单测钉住，别拿外部采样当实现指标。

---

## 十六、第十一轮：渲染质感升级（2026-12-04）

### 问题：不是模型面数不够，是 MSAA 被后处理吃掉了

用户反馈「脸型头发太粗糙，能不能真实一点」。诊断后发现一个硬 bug：
`WebGLRenderer({ antialias: true })` 只对默认帧缓冲有效，一旦启用
`EffectComposer` 做后处理，场景先渲染到离屏 buffer（默认 `multisampling: 0`），
**MSAA 完全失效** —— 边缘锯齿正是"粗糙感"的最大技术来源。

同时确认了一个无法用代码解决的边界：**脸型/发型是模型几何**。
神里绫华 PMX 只有 1.28MB，脸是画在贴图上的二次元平面脸，没有鼻梁/颧骨起伏，
头发是成块几何片。渲染层能提升质感，但改不了骨相。写实方案另见
`2026-12-04-realistic-model-plan.md`。

### 做法

- 新模块 `front/src/utils/mmdVisualQuality.ts`（纯函数）：按 WebGL 版本 +
  设备能力 + 画布大小选画质档位（high/medium/low/minimal），决定 MSAA 采样数、
  是否上 SSAO、亮度/对比微调。透明浮出模式一律 minimal（后处理会出方形暗影）。
- `ThreeScene`：`EffectComposer` 显式传 `multisampling`（WebGL2 才有效）+
  `HalfFloatType` 帧缓冲；高档加 `NormalPass` + `SSAOEffect`（半径 0.045、
  强度 0.4、中性冷灰，二次元脸稍强就糊出脏斑），并加 `BrightnessContrastEffect`。
  新增 `getQualityInfo()` 供真浏览器验收。
- `mmdMaterial.ts`：皮肤加暖色 sheen 近似次表面散射（0.09，脸颊/耳廓掠射角泛血色）；
  眼睛加 `specularIntensity 1.4`（瞳孔高光更湿润）。
- `MmdAvatar`：`needsPhysical` 判断纳入新字段；ThreeScene 传 `portrait-quality=true`，
  只给 MMD 开这套（VRM 的 MToon 挂 SSAO 会出脏斑）。

### 验收

- 单测：`mmdVisualQuality.spec.ts` 7 条 + `mmdMaterial.spec.ts` 3 条；
  前端全量 **416** 条绿；`type-check` / `lint:ci` / `build` 全绿。
- headless（不弹窗）真浏览器：`webgl2: true`、档位 `high`、
  `multisampling: 4`、`ssao: true`、`compositing: true`，无 pageerror。
- 前后对比截图 `D:/mmmy/3d-verify/look-compare-face.png`：
  边缘从锯齿变平滑、脸颊不再偏灰、眼睛高光更清晰、无脏斑黑边。
  全身照 `look-full.png`，报告 `look-report.json`。

### 踩坑

- `antialias: true` 在 EffectComposer 下**无效**，必须设 composer 的 `multisampling`；
  只改 renderer 构造参数是假优化。
- SSAO 第一版用强度 0.55 + 暖褐色 `0x2a1620`，脸颊糊出一层灰；
  降到 0.4 + 中性冷灰 `0x10121c` 才干净。
- 验收入口要给 `MmdAvatar` 传**完整** `modelUrl`（组件只处理 resource_path/VMD）；
  改完入口等 Vite HMR 稳定再跑，否则 `page.evaluate` 报 context destroyed。
- 脸部特写不能靠改 `camera.position` —— 镜头呼吸每帧从 `cameraBasePosition`
  重算会覆盖；要从截图裁剪放大做对比。

---

## 十七、第十二轮：表情微细节（2026-12-05）

### 关键发现：62 个 morph，旧代码只用了约 15 个

用 headless 把神里绫华 PMX 的 `morphTargetDictionary` 全部 dump 出来
（`D:/mmmy/3d-verify/morph-list.json`），共 **62 个 morph**。其中一整套
**眉毛**（`上/下/前` + `上左/上右/下左/下右/前左/前右`）、
**眼角**（`眼角上/眼角下/下眼上`）、**眼神**（`瞳小/ハイライト消/星目`）
在旧代码里**完全没用上** —— 表情只靠主 morph（`笑い/怒り`…）+ 嘴角，
所以看着像"换了张脸"，而不是"在表达情绪"。

### 做法

新模块 `front/src/utils/mmdExpressionDetail.ts`（纯函数）：

- 按主导表情补一层眉毛/眼角/眼神细节，权重 0.08–0.42，永远压过主 morph：
  - 开心：眼角上 + 下眼上 + 星目，眉尾轻扬；
  - 生气：眉压低 + 眉前皱 + 眼角下 + 瞳小；
  - 惊讶：眉上扬 + 瞳小；难过：眼角下 + 眉内侧上扬。
- 左右眉用缓慢 `sin(phase)` 制造微小不对称（完全对称像机器人），
  幅度只有 ±14%，不是抖动。
- 按模型**实际 morph 列表**匹配：有左右变体就分别写，没有就退回共用
  基础 morph，完全没有就跳过（兼容别的模型）。
- `ALL_DETAIL_MORPH_NAMES` 并入 `MANAGED_MORPH_KEYS`，否则 VMD 会抢通道。
- `getAnimationState().detailMorphs` 暴露实际权重快照供 headless 验收。

### 验收

- `mmdExpressionDetail.spec.ts` 11 条：各表情该亮哪些 morph、权重随强度缩放、
  不存在 morph 自动降级、左右不对称、同层只取最强表情。
- 前端全量 **427** 条绿；`type-check` / `lint:ci` / `build` 全绿。
- headless（不弹窗）逐表情截图 `D:/mmmy/3d-verify/expr-{expression}.png`
  + 权重报告 `expr-report.json`，确认六种表情的细节 morph 都精确落在预期档位：
  - happy：眼角上 0.38 / 下眼上 0.22 / 星目 0.18 / 眉上左右 0.10 / 0.14；
  - angry：眉下 0.36 / 0.43 + 眉前 0.29 / 0.35 + 眼角下 0.16 + 瞳小 0.12；
  - sad：眼角下 0.42 + 眉上 0.19 / 0.21；
  - surprised：眉上 0.43 / 0.41 + 瞳小 0.30；
  - relaxed：全部低权重；neutral：空。左右眉有微小不对称，无 pageerror。

### 踩坑

- 验收脚本设置表情后只等 500ms 会读到**上一帧**的 morph 快照：
  `setExpression` 走 `smoothTowards(halfLife 0.14s)`，headless 软渲染帧率低，
  要等 1.5s 表情才收敛，否则 report 会整体错一格（angry 读到 happy 的值）。
- `getAnimationState().detailMorphs` 读的是 morphTargetInfluences，
  在 `clearManagedMorphs()` 清零和重写之间读会拿到旧值；等表情稳定后再读。

---

## 十八、第十三轮：P0 收尾三项（2026-12-10）

这一轮不是加新表现，是把三处「写了但没接通」的代码补完 —— 都属于
"配置面板/文档里有，实际不起作用"的类型。

### 1. `camera_fov` 是死配置

`utils/avatar3d.ts` 的 `resolveModelRender()` 算出了 `cameraFov`（并夹到 10–90），
但 `CharacterPortrait3D` 从没往下传，`ThreeScene` 的相机硬编码 `35`。
**后台改 FOV 完全无效**。

修法：`ThreeScene` 新增 `cameraFov` prop，初始化时用它建 `PerspectiveCamera`，
并 watch 变化只改 `camera.fov` + `updateProjectionMatrix()`（不重建相机）；
`VRMAvatar` / `MmdAvatar` 透传，`CharacterPortrait3D` 传 `render.cameraFov`。

### 2. 切后台不暂停渲染

`ThreeScene` 没有 pause/resume，也没监听 `visibilitychange`。
浏览器虽然会节流后台标签页的 rAF，但 Electron 挂件窗口/被遮挡窗口不一定停；
更关键的是恢复时 `clock.getDelta()` 会返回隐藏期间的时长 ——
呼吸相位、VMD 动作、摆动惯性会在恢复瞬间猛跳一下。

修法：渲染循环加 `renderPaused` 标志与 `renderFrame` 引用；`pauseRender()` 取消 rAF、
`resumeRender()` 先 `clock.getDelta()` 丢弃累积时间再重排帧；监听 `visibilitychange`
自动停/恢复；`defineExpose` 暴露 `pauseRender`/`resumeRender`/`isPaused` 供 Electron 挂件用。

### 3. 思考注视是空壳

`GazeController.setThinking()` 只给 `isThinking` 赋值，**从没被读取** ——
比死代码更彻底。`MmdAvatar.getGazeMode()` 返回 `'thinking'` 也没人消费。

修法：
- `GazeMode` 新增 `Thinking`；`determineMode()` 里思考优先级最高（压过输入框/鼠标）；
- `calcThinkingTarget()` 看向斜右上（+0.55x / +0.42y）并叠两个不同周期正弦缓慢游移；
- 退出思考时显式切回 `Camera` —— 否则当前模式既不是 Camera 也不是 Saccade，
  两个分支都不进，会**卡在 Thinking**（单测抓到）；
- `MmdAvatar` 加 `thinking` 状态：思考时视线目标覆盖鼠标输入，退出回正；
- `CharacterPortrait3D` 加 `thinking` prop（watch + `onModelLoaded` 补一次）；
  Chat 页传 `store.loading`，语音弹窗传 `callPhase === 'thinking'`。

### 验收

- `GazeController.spec.ts` 6 条：思考模式真的切换、视线偏上偏侧、退出回正、
  优先级高于输入框、鼠标不抢、游移随时间变化。
- 前端全量 **433** 条绿；`type-check` / `lint:ci` / `build` 全绿。
- headless（不弹窗）真浏览器：
  - FOV 35 → 70 实际应用到相机（`applied: true`）；
  - 暂停 600ms 帧计数 **125 → 125**（0 帧），恢复后 600ms → **128**；
  - 思考时 gaze 从 (0,0) 偏到 **(0.47, 0.28)**（target 0.55/0.32），
    退出 2.5s 后回落到 (0.08, 0.05)；无 pageerror。
  截图 `D:/mmmy/3d-verify/p0-{fov-35,fov-70,thinking}.png`，报告 `p0-report.json`。

### 踩坑

- headless 软渲染 + SSAO 只有约 7fps（4.5s 跑 33 帧）。验收「视线回正」不能只等 1.2s，
  要等 2.5s 并读 `frameCount` 确认渲染循环真的在跑；否则会误判成"退出思考后视线卡住"。
- 暂停测试放在思考测试**之前**会干扰后续帧调度，验收顺序要先测行为、最后测暂停。

---

## 十九、第十四轮：P1 表现力深化（2026-12-11）

### 1. 头发/裙摆防穿模

摆幅本来就压得保守，但手臂抬起/挥手时头发仍可能扫进手臂。

做法：`mmdSway.ts` 新增 `swayClearanceScale(chainTip, obstacles, options)` ——
按链**末梢**到障碍（肘部）的距离平滑衰减摆幅，贴到表面时保留 `minScale`
（0.25，避免突然僵住）。

三个关键判断（都踩过坑）：

- **只对头发做，裙摆不检测**：裙摆在腿两侧、手臂自然下垂时本来就挨得近，
  也检测的话裙摆会被一直压在最小摆幅，反而僵硬。
- **用末梢不用链根**：侧发的根在头部两侧、离手臂本来就近，拿根判断会把
  所有侧发压死（实测 idle 摆幅被压到 35%）。
- **只在手臂抬起时检测**：判断用**上臂方向**（`左腕`→`左ひじ`），
  不能用高度 —— MMD 的 `左腕` 是**上臂**（根在肩），A-pose 下腕高≈肩高，
  用高度判断永远算"抬起"（实测 obstacleCount 恒为 2）。
- **碰撞参数按模型尺度缩放**：神里绫华身高 **20 单位**（不是 1.7），
  半径/安全距离写死 0.4 等于永不触发。加载时算包围盒高度得 `modelUnit`，
  所有距离乘它。

验收（headless）：正常姿态 `raised:false`、障碍 0、`swayClearance: 1`（不误伤）；
把肘移到头部后 `raised:true`、障碍 1、**clearance 0.309**（触发衰减）。

### 2. 语义化注意力

- **说话看对方**：`GazeController.setSpeaking()` —— 说话时固定 `Camera`、
  不随机扫视，优先级高于输入框聚焦（边说边盯输入框不自然），低于思考。
  MMD 侧说话时把视线目标拉回正前方。Chat 传 `speakPhase === 'playing'`，
  语音弹窗传 `callPhase === 'speaking'`。
- **被叫名字先看过来**：新增 `AvatarCueKind = 'attend'`（头颈回正 + 轻点头 +
  视线锁定对方）；VRM 额外 `triggerAttention()` 强制看相机 1.2 秒（优先级最高，
  计时结束自动恢复）。Chat 发送消息时若包含角色名就触发一次。

### 验收

- 单测：`mmdSway.spec.ts` 新增 6 条防穿模 + `GazeController.spec.ts` 新增 5 条
  说话/注意；前端全量 **444** 条绿；`type-check` / `lint:ci` / `build` 全绿。
- headless：`gaze idle → speaking → idle`；`attend` cue 正常；无 pageerror。
  报告 `D:/mmmy/3d-verify/p1-report.json`。

### 踩坑

- `minSwayClearance` 诊断快照要每帧在 `applySecondaryMotion` 开头重置，
  否则读到的是历史最小值。
- 验收想"抬臂"不能改 `rotation.z`（MMD 骨骼绕自身轴扭转），
  直接改 `左ひじ` 的 local position 更可靠。
