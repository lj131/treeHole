# 写实人像模型接入方案（2026-12-04）

> 用户原话：「这个模型还是太粗糙了你不觉得吗，这个脸型头发什么的，不能真实一点吗」
>
> 结论先说：**脸型和发型是模型几何，代码改不了**；渲染层已经优化到二次元模型的天花板。
> 想要真正的"真人感"，必须换一个写实风格的高精度模型。

## 一、为什么渲染优化救不了"脸型粗糙"

本轮先做了渲染层能做的全部事（见 `2026-12-02-mmd-realism.md` 第十轮）：

| 改动 | 效果 | 局限 |
|---|---|---|
| EffectComposer 开 MSAA 4x | 边缘从锯齿变平滑（关键 bug：`antialias:true` 走 composer 后失效） | 不改变轮廓形状 |
| SSAO（眼窝/发缝/衣褶接触阴影） | 有了一点立体感 | 二次元脸的"阴影"是画在贴图上的，SSAO 稍强就糊出脏斑 |
| 皮肤暖色 sheen（次表面散射近似） | 脸颊/耳廓掠射角泛一点血色 | 模型没有厚度/次表面信息，只能近似 |
| 眼睛 specularIntensity 1.4 | 瞳孔高光更亮更湿润 | 眼睛本身是贴图画的，没法变成立体眼球 |
| 亮度/对比微调 | 通透感略好 | — |

**face-to-face 对比截图**：`D:/mmmy/3d-verify/look-compare-face.png`（改前 / 改后并排）。

真正的瓶颈是模型本身：

- 脸型：贴图绘制的二次元脸，几何上是一块近乎平的面，没有鼻梁/颧骨的真实起伏；
- 头发：成块的几何片 + 贴图，没有发丝级细节；
- 面数：整个 PMX 只有 1.28MB，是典型的游戏低模。

这些不是调材质/光照能补出来的。要变"真人"，只能换模型。

## 二、可行路径（按推荐度排序）

### 路径 A：用户提供写实模型文件（最可行）

项目**已经支持** `.glb / .gltf / .vrm` 上传与渲染，无需改后端：

1. 用户准备一个写实风格的 GLB / VRM 模型（见下方来源建议）；
2. 在角色页面走现有的 `POST /character/model` 上传接口
   （支持 .vrm/.glb/.gltf，自动写入 `model3d` 配置）；
3. 前端 `CharacterPortrait3D` 按 `format` 自动选 `VRMAvatar`，加载后套用现有光照/呼吸/视线/口型链路。

**需要确认的一点**：写实 GLB 若是非 VRM 标准骨架（人名骨骼而非 `VRM` humanoid），
`VRMAvatar.vue` 的 `VRMHumanoid` 会找不到骨骼 → 静态站桩。
所以推荐优先选 **VRM 格式的写实模型**，或确认 GLB 带 VRMCore 扩展。

### 路径 B：写实 VRM 模型来源建议

| 来源 | 说明 | 授权注意 |
|---|---|---|
| VRoid Hub | 有大量 VRM 模型，含写实风格 | 必须确认模型作者的「二次创作/商用」许可 |
| Ready Player Me | 可生成半写实头像，导出 GLB/VRM | 免费额度可用，导出格式需确认 |
| Sketchfab | 写实人像 GLB 多 | 多数是 CC-BY，需署名；部分禁商用 |
| 专业建模（外包/自建模） | 最可控，能做写实骨相 + 发丝 | 成本高、周期长 |

### 路径 C：AI 生成写实形象再转 3D（当前不可行）

当前工具链没有 text-to-3D / image-to-3D 能力；AI 生成的是 2D 图片，
不能直接用在本项目的 3D 渲染链路里。若以后接入 3D 生成服务，
产出仍需转成 GLB/VRM 并绑定骨架才能复用现有动作/表情系统。

## 三、换成写实模型后需要适配的部分

写实模型骨相/材质和二次元 MMD 完全不同，换模型后这些点要复核：

1. **光照**：写实 PBR 皮肤不需要 MMD 的 2.7 倍光照（`lightScale`），
   用 VRM 默认的 1 即可，否则过曝成一片白；
2. **表情**：写实模型的 morph 命名和二次元不同（不会是「笑い/まばたき」），
   `VRMAvatar` 的 expressionManager 靠 VRM 标准 blendshape，通常能直接对上；
3. **口型**：写实 VRM 用 `VRMAvatar.updateMouthMorph()` 的响度驱动，
   和 MMD 的五元音不是一套，换模型后走 VRM 那条即可；
4. **头发物理**：写实模型若有 VRM spring bone，three-vrm 会自动处理摆动；
   若没有，静态头发会显得僵，需要额外加程序化摆动；
5. **画质档位**：`portraitQuality`（MSAA/SSAO）目前只对 MMD 开。
   写实 PBR 模型更能吃 SSAO 的红利，可在 `CharacterPortrait3D` 里给写实 VRM 也打开。

## 四、下一步需要用户决策

1. 用哪条路径？（推荐 A：用户提供写实 VRM/GLB 模型）
2. 如果有模型文件，直接上传给我，我来做接入 + 光照/表情/口型适配 + headless 截图验收；
3. 如果还没有模型，我可以帮忙：给出具体的模型来源清单 + 授权注意事项，
   或评估某个具体模型的格式兼容性。

## 五、本轮渲染改动的文件清单

- `front/src/utils/mmdVisualQuality.ts`（新增）：画质档位纯函数配置（MSAA/SSAO/亮度对比）。
- `front/src/utils/mmdMaterial.ts`：皮肤暖色 SSS sheen、眼睛 specularIntensity。
- `front/src/components/3d/ThreeScene.vue`：composer 开 MSAA、NormalPass + SSAO、BrightnessContrast。
- `front/src/components/3d/MmdAvatar.vue`：材质构造接新字段 + `portrait-quality` prop。
- `front/src/utils/__tests__/mmdVisualQuality.spec.ts`（新增）+ `mmdMaterial.spec.ts`：单测。
