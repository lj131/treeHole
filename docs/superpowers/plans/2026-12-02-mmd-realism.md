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
