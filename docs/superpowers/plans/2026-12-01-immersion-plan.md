# 推进计划（2026-12-01 · 本次允许新增功能）

> **用户授权**：「继续优化我们的系统，给出推进计划，本次允许新增功能」。
> 与前一份（`2026-11-18-next-plan.md`，收尾优先、不加功能）不同，本份**明确允许新增**。
> 但原则不变：**只做能被人感觉到的东西**，不做面板、不做统计页、不做导入导出。

本文每条判断都带**本次实测证据**（命令输出 / 代码位置），不是凭印象。

---

## 一、现状核对（2026-12-01 实跑）

| 项 | 结果 |
|---|---|
| 后端测试 | **780+ 条全绿**（`pytest -q`，1m22s，无 fail） |
| 前端 type-check | **通过**（`vue-tsc --build`，0 error） |
| TODO/FIXME | 业务代码 **0 处**（仅 `vendor/MeloTTS` 有 10 处上游遗留） |
| 世界事件生成 | ✅ **正常**。直接调 `generate_world_event()` 返回完整事件（"校园夏季露天电影夜临时改址风波"） |
| 世界状态数据 | `data/world_state/campus.json` 有 2 条 running 事件 + 3 条历史 |
| 主动消息埋点 | `proactive_stats.json` 仍是 **5 条**（11-16 攒的），距 50 条门槛很远 |

### ⚠️ 一处需要纠正的历史结论

`2026-11-18-next-plan.md` §3.1 写的「**世界演化实际是空转的**（`generate_world_event()` 静默返回 None）」
**在本次实测下不成立** —— 同一函数、同一份数据，直接调用能正常产出事件。

当时 `current_events=0` 的观察，更可能是**验证后数据还原**造成的（`data/world_state/1/campus.json`
现在 `last_tick_date=""`、`current_events=[]`，正是被还原过的空壳）。
**结论：不把"修世界演化"列进计划**，那是个不存在的 bug。真要查，是在 `evolve_world` 里补可观测日志，不是修功能。

### 结论：功能面和稳定性都够，**短板在"用起来的质感"**

代码不缺、测试不红，那还能优化什么？只能是**人感受到的那一层**。以下三项都是本次实测挖出来的。

---

## 二、批次 1｜记忆注入降噪（RAG 精准化）

### 证据（本次实测，`retrieve_memories(1,'linwan', ...)`）

```
Q: 明天有什么安排
  [story]        score=1.1755 | 阶段4：雨夜心事——活动成功后，突降大雨……
  [story]        score=1.1905 | 【主线】林婉的暖流计划……
  [long_memory]  score=1.1934 | （2026-10-23）下午三点集合，小梅提议……
  [relationship] score=1.2730 | 关系等级：亲近（好感度：63），最近变化原因：普通询问安排
  [events]       score=1.3732 | 关系从普通变成朋友
  [profile]      score=1.4277 | 用户城市：未知          ← 最不相关的一条
```

三个问题，全都能在代码里指出来：

1. **`profile` / `relationship` / `story` 已经在 prompt 里结构化注入了**，RAG 又捞一遍 = 纯重复。
   - `prompt.py:519` `build_profile_summary(profile)`
   - `prompt.py:296-311` 关系等级 / 好感度 / 变化原因
   - `prompt.py:399-417` 当前剧情阶段
   - 实测里 `[profile] 用户城市：未知`、`[relationship] 关系等级：亲近（好感度：63）`
     这两条**每一轮都会进 prompt**，而她本来就知道（结构化段已写）。

2. **`FAIR_MIN_PER_COLLECTION = 2` 强制保底**（`memory_rag.py:79`）——
   哪怕这个集合里一条都不相关，也要塞 2 条进去。上面 `[profile] 城市：未知`
   距离 1.4277（全场最差）依然占了一个席位。**保底是为了"别让 story 垄断"，
   但它把"完全不相关"也保进来了。**

3. **没有相关性门槛**：`retrieve_memories` 只按距离排序取前 N，**低于任何阈值都照收**。
   结果就是"她忽然提起一件八竿子打不着的事"——这是陪伴类产品最伤代入感的失败模式之一。

### 做法

1. **集合分层**：`profile` / `relationship` / `story` 三个**不再参与 RAG 保底**
   （它们有结构化注入；仍可被检索到，但不占保底席位、不过阈值不入 prompt）。
   保底只给"语义记忆类"：`long_memory` / `events` / `chat_summary`。
2. **加距离阈值**：`score <= RAG_MAX_DISTANCE`（初值按本次实测定在 **1.25**，
   需用真实数据校准后固化），超阈值直接丢弃。宁可"她想不起来"，也不乱提。
3. **阈值与保底都可配**：走 `system_config`（`FIELDS` 加两项），不硬编码。
4. **顺手清理**：`memory_rag.py:855-858` 的 `print()` 调试输出改成 `logger.debug` ——
   现在每轮聊天都往 stdout 打一段 `====== RAG RETRIEVE ======`。

### ✅ 执行结果（2026-12-01，已完成）

**过程中发现比预想更严重的问题**：真实聊天链路（`/chat/stream` 走
`recall_agent.FALLBACK_COLLECTIONS`）默认检索的是
`["profile", "long_memory", "relationship", "story"]` —— **4 个里 3 个是结构化集合**，
唯一有用的 `long_memory` 还要和它们抢保底席位。
而且 `profile` 集合里 4 条文档全是「用户姓名：未知 / 城市：未知 / 职业：未知」。

**还顺带修掉一个剧透 bug**：`story` 集合有 32 条文档（各阶段原文）。
实测当前剧情在**阶段 1**，而 RAG 把阶段 4/5/6 的原文捞进了 prompt ——
角色会说出她还不该知道的事。这不是噪音，是穿帮。

**改动**（4 个文件）：

| 文件 | 改了什么 |
|---|---|
| `funcation/memory_rag.py` | 新增 `RETRIEVAL_COLLECTIONS`（3 个语义集合）+ `_STRUCTURED_COLLECTIONS`；`retrieve_memories` 与白名单取交集 + 距离门槛过滤；`fair_top_k` 新增 `floor_collections` 参数（结构化集合不占保底）；`max_distance()` / `fair_floor()` 运行时读配置；两处 `print` 改 logger |
| `funcation/recall_agent.py` | `FALLBACK_COLLECTIONS` → 3 个语义集合；LLM 提示词里的可选集合同步收窄（删掉 profile/relationship/story 三条规则）；删掉与 `COLLECTION_TYPES` 重复的 `ALL_COLLECTIONS` |
| `funcation/system_config.py` | 新增「记忆检索（RAG）」组：`rag.max_distance`（1.25）/ `rag.fair_floor`（2），默认值走 `_const_default` |
| `backend/tests/test_rag_relevance.py` | 新增 12 条测试 |

**前后对比（u1 × linwan，同一批 query）**：

| Query | 改前 | 改后 |
|---|---|---|
| 今天天气怎么样 | 6 条（含 `用户情绪：开心`、`关系等级…`） | **0 条**（天气问题不该翻记忆） |
| 你还记得我喜欢什么吗 | 4 条 story 阶段 + 2 条 long_memory | **3 条 long_memory** |
| 明天有什么安排 | 4 条 story 阶段 + 2 条 long_memory | **3 条 long_memory**（不再剧透） |
| 我们上次说的那件事 | 3 条 long_memory + 3 条冗余 | **4 条 long_memory + 2 条 events** |

**真实 prompt 校验**：`【相关记忆】` 段里已无任何 `[profile]` / `[relationship]` / `[story]`；
结构化段（`关系：亲近（友好），好感度63`、`当前阶段：阶段1`）仍在，没有重复。

**配置实时生效验证**：`rag.max_distance` 1.25 → 1.10，同一条 query 命中数 3 → 0，
改回 1.25 恢复 —— 确认不是导入期快照（`system_config.json` 已还原为 `{}`）。

**测试**：后端 **790 条全绿**，本机 + `VOICE_CLONE_VENV` 指向不存在路径（模拟 CI）两种环境都过。
前端未改动，type-check 早前已通过。

### 验收

- 同一批 query 跑前后对比，输出"注入了哪几条、为什么"的表；
- 单测覆盖：超阈值不注入 / 语义集合仍保底 / profile 不再占席位；
- 真实 `/chat/stream` 一轮，确认 prompt 里没有重复的画像与关系。

### 风险

阈值太高 → 她想不起用户说过的事（**比乱提更伤**）。所以：先量分布再定值，
并且做成可配 + 有回滚开关。

---

## 三、批次 2｜她说人话（分段回复 + 打字节奏）

### 证据

- `front/src/stores/chatStore.ts:155-168`：`onToken` 把 token 全追加进**同一个气泡**，
  `_finishStream` 直接收尾。**一次回复永远是一大段。**
- `front/src/api/chat.ts` 的 SSE 只有 `token / done / memories / interjection / invitation` 五种事件，
  **没有"分段"这个概念**。
- 全仓库搜 `分段|segments|typing` 只在 TTS 报错文案和 CSS 里命中 —— 功能不存在。

### 为什么这是最该做的

真人发微信不会一次甩 200 字。现在的观感是"她在念稿"，不是"她在跟你说话"。
拆成 1–3 条气泡 + 气泡之间的停顿，是**单位改动量下体感提升最大**的一项。

### 做法

1. **后端**（`api/api.py` 的 `/chat/stream`）：在 token 推流过程中做**句级切分**——
   当缓冲累计 ≥ `SEG_MIN_CHARS`（约 28 字）且刚遇到句末标点（。！？…~ 换行），
   推一个 `data: {"break": true}` 事件，然后继续。
   **不改 LLM 输出、不改存储**（历史里仍是完整文本）。
2. **前端**（`chatStore.ts` + `Chat.vue`）：收到 `break` 就结束当前气泡、新建一个；
   两个气泡之间插入 **260–700ms 随机延迟**（"打字中"态），避免机械感。
3. **只作用于文本聊天**。语音通话（`conversation_manager` → TTS 队列）**完全不动** ——
   分段会让 TTS 断句变怪、嘴型节奏乱。
4. 边界：短回复（< 40 字）不拆；代码块/列表不拆；流式被 abort 时不留半截气泡。

### ✅ 执行结果（2026-12-01，已完成）

**踩到的真坑：token 是多字符的。**
第一版实现只查"缓冲区最后一个字符是不是句号"。实测第一次跑就失败 ——
整段 65 字的回复全挤进一个气泡，`break` 只在最后一句才发出（等于没切）。
原因：DeepSeek 的 token 是 2~4 个汉字一块，`"清单。（停了一下）"` 作为一块到达时
末尾是 `）`，句号在中间。**改成在块内部找断点、把一块切成"前半 / 断点 / 后半"**
才真正生效（`ReplySegmenter.feed()` 返回事件列表而不是 bool）。

**改动**（6 个文件 + 3 个新文件）：

| 文件 | 改了什么 |
|---|---|
| `funcation/reply_segmenter.py`（新） | 纯逻辑切分器：句末标点断、引号未闭合不断、每段门槛一致、段数封顶 |
| `api/api.py` | `/chat/stream` 接入切分器；`SEGMENT_GAP_SEC=0.35s` 仅在队列空时 sleep |
| `funcation/system_config.py` | 新增「聊天节奏」组：`chat.segment_max`(3) / `chat.segment_min_chars`(50) |
| `front/src/api/chat.ts` | 新增 `onBreak` 回调，`data.break` 分支放在 token 分支之前 |
| `front/src/stores/chatStore.ts` | `msgIndex` 改 `let`；`memoriesIndex` 固定第一条；`_dropEmptyTrailingBubbles()`；错误时清整轮 |
| `front/src/views/Chat.vue` | 分段气泡缩进 46px、头像/名字落在最后一条、记忆回响挪到最后一条、淡入动画 |
| `front/src/types/api.ts` | `ChatMessage.continuation` |
| `tests/test_reply_segmenter.py`（新） | 18 条 |
| `front/src/stores/__tests__/chatStore.segment.spec.ts`（新） | 7 条 |

**顺带修掉的老 bug**：`regenerate()` 只删最后一条 assistant 消息，
而且 `send()` 会自己 push 用户消息 —— 结果界面上出现**两条一模一样的提问**。
现在切到 `lastUserIdx` 再重发。

**视觉迭代（截图验收 3 轮）**：
1. 第一版：头像在第一条气泡底部 → 卡在两条气泡中间，看起来像换了个人说话。
2. 第二版：头像改到第一条顶部（`align-items: flex-start`）→ 和其它消息"头像在气泡下方"
   不一致，前后割裂。
3. **定稿**：头像和名字都落在**这一轮的最后一条**（和普通消息同一位置），
   其余气泡 `padding-left: 46px` 让位。截图确认三条气泡左对齐、头像在末尾、记忆回响在最后。

**真实链路验收**（`/chat/stream` 实跑 + Playwright 截图）：
```
（回得挺快）名额。（顿了顿）钱和场地是死物，能算清。      ← 气泡 1
名额是活人抢，谁都想多塞自己人。                          ← 气泡 2（无头像）
（补了一句）我写的方案不按嗓门排，按实际需要排。            ← 气泡 3（头像 + 名字）
                                                          💭 参考了 3 条记忆
```
读起来就是"她连发三条"，不是"她在念稿"。

**测试**：后端 **806 条**双环境全绿；前端 215 单测 + type-check + lint:ci + build 全过。

**数据还原**：验证过程往林婉的聊天历史写了 7 轮测试对话，已按内容定位裁掉
（备份在 `D:/mmmy/_bak_1201/`）；`world_state/campus.json` 被 tick 推进过，已 `git checkout` 还原；
`system_config.json` 回到 `{}`。

### 验收

- 真浏览器截图：一条长回复呈现为 2–3 个气泡，间距正常、头像只出现一次；
- 语音通话回归一次（确认没被带坏）；
- vitest 覆盖切分函数（边界：无标点、超长单句、以"~"结尾）。

### 风险

切分点切在句中 → 读起来别扭。所以只认**句末标点**，不认逗号；并给前端一个
"合并相邻短段"的兜底。

---

## 四、批次 3｜她会想你（离开归来的反应）

### 证据

- `last_chat_time` 字段**已存在**（`conversation_manager.py:273` 写入，`dream_agent` 在读）。
- 但全仓库搜 `欢迎回来 / welcome_back / absence` **0 命中** ——
  **系统完全不知道"你多久没来了"这件事。**
- 现有主动消息（`proactive_trigger.py`）的触发源是：梦境 / 冲突 / 世界事件 / 剧情，
  **没有一条是"因为想你"**。

### 为什么值得做（新增功能）

这是本份计划里唯一真正的新功能，也是最贴合产品定位的一个：
陪伴类产品的核心不是"她记得世界"，是"**她在意你在不在**"。
离开三天回来，她第一句仍是"嗯，什么事"—— 这比任何 UI 瑕疵都致命。

### 做法

1. **数据**：记忆里已有 `last_chat_time`，再加一个 `last_seen_at`（前端每次进聊天页心跳写入），
   用来区分"离开"和"只是没说话"。
2. **分档**（纯函数，可单测）：
   | 间隔 | 反应强度 |
   |---|---|
   | < 6 小时 | 不触发（正常聊天） |
   | 6–24 小时 | 轻描淡写一句（"今天挺忙？"） |
   | 1–3 天 | 明显情绪（"我以为你不来了"） |
   | > 3 天 | 强情绪 + 可能先赌气（"哦，你还知道回来"），性格决定方向 |
3. **生成**：走一次**轻量 LLM 调用**（不是主回复链路），输入是角色性格 + 好感度 + 间隔 + 最近一条记忆，
   输出一句 20–40 字的开场。**必须过主动消息的冷却门**，避免和梦境/世界事件撞车重复说。
4. **落点**：前端进聊天页时调 `GET /chat/greeting`，有内容就作为一条 assistant 消息插入
   （并落历史，否则刷新就没了）。
5. **可关**：`system_config` 加开关，默认开。

### ✅ 执行结果（2026-12-01，已完成）

**没想到的是：不需要新字段。** 原方案写"加 `last_seen_at` 记录用户进页面时间"——
但 `last_chat_time`（`conversation_manager.py:273` 每次聊天后写）本身就够用，
再拿 `absence_greeting.greeted_for` 记住"这次离开已经问候过"就是天然幂等键：
聊过天 `last_chat_time` 自己会变，下一次离开自动重新具备资格。
**少一个字段、少一处写入、少一个失同步点。**

**改动**：

| 文件 | 改了什么 |
|---|---|
| `funcation/absence_greeting.py`（新） | 纯函数 `level_for` / `should_greet` + prompt 约束 + 输出清洗 + `mark_greeted` |
| `api/api.py` | 新增 `GET /chat/greeting`：判定 → LLM 生成 → 落历史 → 打标记 |
| `funcation/system_config.py` | 「聊天节奏」组加 `chat.absence_greeting_hours`（默认 6，0=关闭） |
| `api/chat.ts` | `getGreeting()` |
| `chatStore.ts` | `fetchGreeting()`，失败静默 |
| `Chat.vue` | `onMounted` 在 `initChatService()` **之后**调问候（否则和刷新抢顺序） |
| `tests/test_absence_greeting.py`（新） | 29 条 |

**三档语气实测**（同一角色，只改 `last_chat_time`）：

| 离开 | level | 她说的 |
|---|---|---|
| 8 小时 | 1 | 「（抬了下眼）来了？正好，小羽那份名单我还想再对一遍。」 |
| 30 小时 | 2 | 「（抬眼看了看，收回视线）还以为你不来了。名单我看了，还行。」 |
| 102 小时 | 3 | 「（别过头）校庆的事我应下了，你要是有空就来看看，没空……也随你。」 |

**完全分开了**：轻档是随口一提，中档有点情绪但不质问，强档先赌气再露在意。
没有出现"我很想你"或"你怎么才回来"这种直白/算账式表达 —— `_TIER_GUIDE`
里的上限和好感度约束起作用了。

**幂等实测**：第一次 → `{"message": "...", "level": 3, "hours": 102.0}`，
立刻第二次 → `{"message": null, "level": 0, "hours": 102.0}`。

**前端实机**：Playwright 打开聊天页，最后一条 assistant 气泡是
「（抬眼看了看，又低下头）还知道回来啊……名单的事，我记着呢。」，
头像/名字/布局正常。

**关键设计点**：
- **生成失败不标记已问候** —— 否则这次离开就永远收不到那句话；
- **落历史失败只记日志** —— 不落的话刷新一次就没了，用户会以为是自己幻觉；
- `proactive.last_time` 在 30 分钟内就跳过（她刚发过梦/世界事件，别紧接着又来一句）；
- 语气强度上限写死在 `_TIER_GUIDE`，不让模型自由发挥（说重了就是道德绑架）。

**数据还原**：测试写入的 `last_chat_time` / `absence_greeting` 和 3 条问候历史，
已从 `D:/mmmy/_bak_1201/linwan_pre_greeting.json` / `history_pre_greeting.json` 还原。

### 验收

- 手动改 `last_chat_time` 造出 6h / 2d / 5d 三档，各跑一次真实 `/chat/greeting`，看语气是否真的分档；
- 确认同一天多次进页面**不重复触发**（幂等）；
- 确认不会和 `/proactive` 60s 轮询打架。

### 风险

- 情绪演过头会变味（"你怎么才回来"说重了像道德绑架）。**强度上限写进 prompt 约束**，并按好感度缩放。
- 每次进页面一次 LLM 调用 = 成本。**加日期幂等 + 冷却**，一天最多一次。

---

## 五、明确不做

| 项 | 为什么 |
|---|---|
| 修"世界演化空转" | **本次实测证明不存在**（见 §1）。不修不存在的 bug |
| 调 E7/E8/E11 参数 | 埋点仍 5 条 / 门槛 50 条，现在调就是拍脑袋 |
| 新仪表盘 / 统计页 / 设置面板 | 功能面已够，加了就是堆 |
| 导入导出 / 多角色导出 | 用户点过名 |
| 接真 QQ / 微信 | AppID 全空、没域名没资质 |
| iOS PWA | 用户说「先不管这个」，且局域网 HTTP 不是安全上下文，语音走不通 |

---

## 六、建议顺序

```
状态（2026-12-01）：
✅ 批次1  RAG 降噪        —— 完成。发现并修掉 story 剧透 + 结构化集合重复注入，790 条测试双环境全绿
✅ 批次2  分段回复        —— 完成。修掉多字符 token 断不开的问题；截图确认三条气泡读起来像连发
✅ 批次3  离开归来        —— 完成。三档语气实测分开；发现不需要 last_seen_at，用 last_chat_time 即可幂等
—— 本轮三批全部结束。

追加修复（批次 2 收尾）：
✅ 朗读整轮            —— 分段后朗读只念最后一段 / 手动要点三次；改用整轮拼接后合成
✅ 刷新后保留气泡      —— 断点偏移 `breaks` 落历史，`expandBreaks()` 刷新时还原；实测 4/4 段、原文一致；后端 848 双环境 + 前端 228/四项全绿
```

每批单独开执行计划（`YYYY-MM-DD-slug.md`），做完一批交付一批，不一次性推。

**后续**：本轮三批 + 两个追加修复已交付（`3c37c86`）。分段链路还有三处收尾
（历史按轮保留 / 通知念整轮 / 朗读按钮状态），见
[`2026-12-01-burst-followup.md`](./2026-12-01-burst-followup.md)。

## 七、每项的固定动作（项目约定）

1. 后端全量**双环境**跑绿（本机 + `VOICE_CLONE_VENV` 指向不存在路径模拟 CI）
2. 前端 type-check / lint:ci / vitest / build 四项清零
3. 真浏览器实测（单测证明不了"用起来对"）
4. 数据与向量索引**还原/对齐**（E2E 会写真实开发库）
5. 同步 `CLAUDE.md`（改到哪一层同步哪一层）
6. 更新推进文档 + 写记忆日志
