# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Working Agreement (read first)

**改完代码就改 CLAUDE.md。** 任何改动只要影响下面任一项，必须在同一次提交里同步本文件（以及对应的 `backend/CLAUDE.md` / `front/CLAUDE.md`）：

- 新增 / 删除 / 改名 API 路由、agent 模块、store、路由页面
- 改 `/chat` 或 `/chat/stream` 的 agent 编排顺序、并发策略、降级策略
- 改 prompt 结构（数据源、规则数、attitude 文本）
- 改鉴权 / 配额 / 隔离规则
- 改 Docker / nginx / CI 配置
- 改环境变量、目录布局、数据文件 schema

文档过时比没有文档更糟 —— 后续 Claude 会照着错的描述改代码。如果一次改动让本文件某节失真却没时间更新，至少在该节加一行 `> ⚠️ STALE: <日期> <原因>` 标记。

## Project Overview

This is a **character-based AI chat system** (AI companion simulator) split across two independent sub-projects:

| Sub-project | Directory | Tech | Port |
|---|---|---|---|
| Backend API | `backend/` | Python FastAPI + DeepSeek | 8000 |
| Frontend SPA | `front/` | Vue 3 + TypeScript + Vite | 5173 (dev) |

两个子项目共用**仓库根的一个 git repo**（早期是各自独立的 repo，已合并，
`backend/.git` / `front/.git` 都不存在了）。每个子目录有自己的 `CLAUDE.md`，
深挖某个方向去读对应的那份；本文件覆盖的是**两边单看都看不出来的跨切面**。

**项目状态与推进方向**: `PROJECT_ANALYSIS.md` 是 **2026-07-17 的快照，已过时**（当时还有 P0/P1 技术债，现已全部清偿）。真正在维护中的是 [docs/superpowers/plans/2026-09-18-system-advancement-plan.md](./docs/superpowers/plans/2026-09-18-system-advancement-plan.md) —— 按优先级分 P0-P3，每完成一项会在表里标注；单个功能的执行计划放在同目录 `YYYY-MM-DD-slug.md`。

## 功能索引（2026-10-15）

按"我想改 X"查对应的章节，不用通读全文：

| 想改什么 | 看哪节 |
|---|---|
| 记忆 / 好感度 / 画像 / 剧情 | [记忆真源划分](#记忆真源划分向量库是索引不是存储p0-1-72026-10-14-根治) + `backend/CLAUDE.md` 的 MemoryCenter |
| 主动消息 / 世界 tick | [后台 World Tick](#后台-world-tick-p0) + 多剧情系统 |
| 聊天主流程 / 首 token 延迟 | [Data Flow: Chat Message Lifecycle](#data-flow-chat-message-lifecycle) |
| 3D 模型 / 立绘 | [3D 角色模型](#3d-角色模型-vrm-gltf-mmd) |
| 声音 / 音色 | [语音包](#语音包-voice-pack) |
| 桌面挂件 / 托盘 / 开机自启 | [Electron 桌面挂件](#electron-桌面挂件-d3) |
| 梦境日记 | [梦境日记 (D2)](#梦境日记-d2-2026-10-14) |
| NPC 群聊旁观 | [NPC 群聊旁观 (D4)](#npc-群聊旁观-d4-2026-10-15) |
| 世界日报 / 时间线 | [世界日报 (E1)](#世界日报-e1-2026-10-16) |
| 关系网 / 关系时间线 | [关系可视化 (E2/E4)](#关系可视化-e2e4-2026-10-16) |
| NPC 吵架 / 关系危机 / 倾诉 | [关系张力与冲突 (E6)](#关系张力与冲突-e6-2026-10-16) |
| 聊天里"参考了 N 条记忆" | [记忆回响 (E3)](#记忆回响-e3-2026-10-16) |
| 凌晨/深夜角色语气不同 | [角色作息 (E5)](#角色作息-e5-2026-10-17) |
| 她主动打过来 | [主动来电 (E7)](#主动来电-e7-2026-10-17) |
| 群聊时别人会插嘴 | [多人群聊 (E8)](#多人群聊-e8-2026-10-17) |
| 她会约你出去 | [AI 主动发起活动（计划外）](#ai-主动发起活动-2026-10-20计划外项目) |
| 偷看她的日记 | [角色日记本 (E9)](#角色日记本-e9-2026-10-21) |
| 往世界里加一件事 | [世界事件注入 (E10)](#世界事件注入-e10-2026-10-22) |
| 把我的数据带走 | [数据导出 (E11)](#数据导出-e11-2026-10-22) |
| 磁盘 / 体积 / 数据目录 | [磁盘清理策略](#磁盘清理策略-p2-322026-10-14) |

**踩坑速查**（来自实测，别重复踩）：见文末 [Known Issues](#known-issues)，
重点是**测试会污染真实向量库**和**本机 `http_proxy` 拦 `127.0.0.1`** 这两条。

## Quick Start (Full Stack)

### 本地开发

```bash
# ── venv 在仓库根 treeHole/.venv，**不在 backend/.venv** ──

# 方式一：一键脚本（起后端 + 前端，Ctrl-C 全停）
cd D:/mmmy/treeHole
./scripts/dev.sh                    # Git Bash / WSL

# 方式二：手动（两个终端，**后端务必 cd 进 backend/**）
# Terminal 1 — Backend
cd D:/mmmy/treeHole/backend
../.venv/Scripts/python.exe -m uvicorn api.api:app --reload --port 8000

# Terminal 2 — Frontend
cd front
npm install
npm run dev
```

**跑后端必须在 `backend/` 目录**。`data/` 是**相对 cwd** 的
（`MEMORIES_DIR = "data/memories"`、`data/users.db`、`data/world_state/`…全一样）：
在仓库根起后端 → 整套数据会建到**根目录 `data/`**，和 `backend/data/` **分裂成两份**
（2026-10-15 踩过：用 `--app-dir backend` 从根目录起，根目录多出一份 users.db，
真数据在 `backend/data/` 里，白忙一场）。**不要图省事用 `--app-dir`。**

反过来，`memory_rag.PERSIST_DIR` 是**绝对路径**（`BASE_DIR/data/chroma`），不受 cwd 影响 ——
这一点在测试隔离时很重要（见 `backend/CLAUDE.md` 的测试架构）。

**验证起来了**：
```bash
curl -s --noproxy '*' http://127.0.0.1:8000/health
# → {"status":"ok","rag":{"persist_dir":"D:\\...\\backend\\data\\chroma", ...,"healthy":true}}
```
> 本机有 `http_proxy`，**不加 `--noproxy '*'` 可能拿到 502**（代理拦了 127.0.0.1）。
> 换 `http://localhost:8000` 通常也能通。

### 测试

```bash
# 后端（全 mock DeepSeek / ChromaDB，不需要真实 key）
cd backend
../.venv/Scripts/python.exe -m pytest                 # 全量
../.venv/Scripts/python.exe -m pytest tests/test_api_integration.py
../.venv/Scripts/python.exe -m pytest -k relationship

# 模拟 CI（本机有 voice-clone sidecar 而 CI 没有时用）
cd backend && VOICE_CLONE_VENV=/definitely/no/such/venv ../.venv/Scripts/python.exe -m pytest -q

# 前端
cd front
npm run type-check      # vue-tsc --build
npm run lint:ci         # oxlint + eslint，**不带 --fix**（见 front/CLAUDE.md）
npm run test            # vitest
```

### Docker 部署

```bash
# 1. 准备环境变量（复制 .env.example 并填入真实 key）
cp .env.example .env

# 2. 构建并启动
docker compose build
docker compose up -d

# 3. 验证
curl http://localhost/api/health        # → {"status": "ok"}
curl http://localhost/api/characters    # → 角色列表
# 浏览器打开 http://localhost → 前端 SPA
```

**架构**：nginx 反向代理（`/`→前端SPA，`/api/*`→后端，`/voice/*`→WebSocket）。前端 API 地址通过 `VITE_API_BASE` 构建时环境变量控制（本地 `http://127.0.0.1:8000`，Docker `/api`）。

> ⚠️ **本机 `http_proxy` 会拦 `127.0.0.1`**：`curl http://127.0.0.1:5173` 可能返回 **502**，
> 换 `http://localhost:5173` 才通；node `fetch` 同样被拦。
> 本机自测 curl 一律加 `--noproxy '*'`。

## Cross-Cutting Architecture

### Data Flow: Chat Message Lifecycle

**前端默认走 SSE 流式 (`POST /chat/stream`)**；非流式 `POST /chat` 仅作兜底，仍然存在但 chatStore 不再调用。

```
[用户在 Chat.vue 输入]
  → chatStore.send(message) → sendChatStream() (front/src/api/chat.ts)
  → POST /chat/stream  (SSE: text/event-stream)
  ─────────────── 后端 (backend/api/api.py:chat_stream) ───────────────
  Phase 1+2 关键路径 — 加载数据 + 构建 Prompt（按依赖图分轮 asyncio.gather 并发）
           轮 1：peek recall 缓存（同步几 ms，未命中 → fire-and-forget 后台
                 warm，本次用 FALLBACK_COLLECTIONS）+ messages | mem | world 并行
           轮 2：world_state | memory_rag.retrieve_memories 并行
           轮 3：interaction_agent.build_social_prompt_for_character
           轮 4：prompt.build_system_prompt
  Phase 3  非关键 agent — asyncio.create_task(_bg_agents()) 后台并发
           ├─ world_event_agent.tick
           ├─ story_agent.check_story + sync + RAG sync
           └─ unified_state_agent (画像+好感度+状态 三合一) + RAG sync
  Phase 4  DeepSeek stream=True 在独立线程跑，token 经 asyncio.Queue +
           loop.call_soon_threadsafe 即时唤醒协程（无 sleep 轮询）
           → 逐 token 推送 SSE: {"token": "你"}
           响应头带 X-Accel-Buffering: no，避免 nginx 缓冲 SSE
  Phase 5  yield {"done": true, "favorability": ...} 后立即关闭 SSE 连接
           保存历史 + memory_agent.extract_memory + record_usage + 等待 _bg_agents
           全部移到 asyncio.create_task(_post_process(...)) 后台跑，不阻塞前端
  ─────────────────────────────────────────────────────────────────
  ← 前端 sendChatStream 用 fetch + ReadableStream 逐行解析
  ← chatStore 推占位 assistant 消息，loading=true 显示 typing 气泡
  ← 首 token 到达 → streaming=true，typing 气泡消失，token 拼进占位气泡
  ← onDone → loading=false / streaming=false，后台拉状态
```

**性能特征（实测）**：首 token 延迟约 900ms（recall 缓存命中）/ 1300ms（首次 + 后台 warm recall）。`_bg_agents` 在主回复同时跑；`_post_process` 在 SSE 关闭后跑，前端 `loading` 立即清掉。

### 流式 vs 非流式：何时用哪个

| 场景 | 接口 | 说明 |
|---|---|---|
| 普通聊天（前端 UI） | `/chat/stream` | 默认。SSE 逐 token，非关键 agent 后台并发 |
| 兜底 / 脚本调用 / 不支持 SSE 的客户端 | `/chat` | 同步串行，返回 `{reply, favorability}`。不要在新前端代码里用 |
| 语音通话 | WebSocket `/voice/call` | 见 `backend/CLAUDE.md` 的 conversation_manager 一节 |

改 `/chat/stream` 时**必须**同步检查 `/chat`（两份编排逻辑结构一样但分开维护），并更新本文件的 Phase 描述。

### 性能优化已落地的点（不要再"优化"它们）

- **三合一 unified_state_agent**（`funcation/unified_state_agent.py`）：原 `profile_agent` + `relationship_agent` + `state_agent` 合并成 1 次 LLM 调用（temp=0，`response_format=json_object`）。`mc.update_state_unified()` 是入口。**改任意一个旧 agent 之前**先确认 `/chat` 和 `/chat/stream` 走的是新还是旧 —— 当前都走 unified。
- **后台 task 并发**：`/chat/stream` 把 world_event / story / unified_state 放进 `asyncio.create_task(_bg_agents())`，5 秒 `asyncio.wait_for` 超时。
- **recall_agent 后台化（首 token 省 1-2s）**：`/chat/stream` 关键路径用 `recall_agent.peek_cached_scope()` 只查缓存（同步几 ms），未命中时用 `FALLBACK_COLLECTIONS = [profile, relationship, story]` 直接跑 RAG，**不阻塞首 token**；同时 `loop.run_in_executor` fire-and-forget 调 `warm_cache_async()` 把 LLM 结果写进 5 分钟缓存供下一轮使用。代价：首次询问相关话题时召回略宽（多查/少查 1-2 个集合），重复或类似话题在缓存窗口内召回精准。**不要回退到同步调 `detect_memory_scope()`**。
- **Phase 1+2 并发结构（asyncio.gather 分轮）**：`/chat/stream` 按依赖图分 4 轮跑（轮 1: messages|mem|world ‖ 轮 2: world_state|RAG ‖ 轮 3: npc_social ‖ 轮 4: prompt）。**实测收益约 50ms**（IO 本来就快，主要瓶颈被 recall 后台化吃掉了），保留这个结构主要是多用户并发更友好，不是首 token 大头。
- **流式 token 即时下发（不轮询）**：`_stream_producer` 在线程里跑 DeepSeek `stream=True`，通过 `loop.call_soon_threadsafe(token_queue.put_nowait, ...)` 把 token 投递到 `asyncio.Queue`；协程 `await queue.get()` 真正阻塞唤醒。**之前用 `queue.Queue + get_nowait + asyncio.sleep(0.01)` 轮询的写法已废弃** —— Windows 上 sleep 分辨率 15.6ms 会让 token 积压成块。
- **SSE 立即关闭**：`yield {"done": true}` 之后用 `asyncio.create_task(_post_process(full_reply))` 把保存历史 / 记忆提取 / 记录用量 / 等 `bg_task` 全部推到后台，`_stream_generator` 立即 return。前端 `loading` 状态在 `onDone` 那一刻就清掉，不会"token 流完了但 typing 气泡还转 1-5s"。
- **前端 streaming 状态分离 loading**：`chatStore.streaming` 在首 token 到达时翻 true，`Chat.vue` 的 typing 三点气泡 `v-if="loading && !streaming"`，避免和正在被填充的 assistant 占位气泡叠加。
- **响应头禁用代理缓冲**：`StreamingResponse` 带 `X-Accel-Buffering: no` + `Cache-Control: no-cache`，否则 nginx / 部分反向代理会攒齐再发 SSE 块。
- **prompt 瘦身**：规则从 19 条 → 8 条；4 段 attitude 大段文字 → `attitude_short`（"冷淡/普通/友好/亲近"）+ `mood_short` 内联到规则 #2。详见 `funcation/prompt.py:432-498`。
- **角色文件 mtime 缓存**：`prompt.py:_load_character()` 和 `memory_center.py:load_character_by_id()` 都加了 dict + mtime 缓存，文件未变时直接返回内存缓存，避免每次请求重复读磁盘。改角色 JSON 文件后首次请求自动失效（mtime 变了）。

### 记忆真源划分：向量库是**索引**，不是存储（P0 §1-7，2026-10-14 根治）

**这是本项目最容易踩坑的地方，动记忆相关代码前必读。**

| 字段 | 真源 | 向量库角色 |
|---|---|---|
| `profile` / `story` / `relationship` | `data/memories/{uid}/{char}.json` | 派生索引（`_sync_*_to_rag`） |
| `long_memory` / `events` / `chat_summary` | **`data/memories/{uid}/{char}.rag.json`** | 派生索引（`MemoryCenter.add_*`） |

**向量库随时可以删掉重建**（`POST /admin/rag/rebuild`）。
2026-10-14 之前后三个字段**只存在于向量库**，于是向量库一被隔离就等于**静默丢数据**
（真实发生过 6 次误隔离）。

- **删/改长期记忆必须走真源 + 重建索引**：`mc.delete_long_memory()` /
  `mc.update_long_memory()` 都是「改 `.rag.json` → `_index_to_rag()` 全量重建」。
  ⚠️ 2026-10-21 修过一个真 bug：`DELETE /long-memory` 改的是**主 JSON** 的
  `long_memory`（该字段早在真源迁移后就是 `None`），而 `get_long_memories()`
  读 `.rag.json` → **删除永远无效**。改完之后必须重建索引，否则用户以为删了、
  角色下一轮又"想起来"。
- **这是把历史上一处反向迁移改回来**：`_migrate_to_chroma()` 当年刻意
  `data.pop("long_memory")` 把字段搬进向量库。现在是 `_migrate_from_chroma()`（幂等）。
- **为什么另起 `.rag.json` 不塞进主 JSON**：主 JSON 的 `save_memory()` 是「用调用方快照
  整体覆盖」，而聊天流程是 `load → add_chat_summary(×2) → save_memory(旧快照)` ——
  `add_*` 和 `save_memory` 会争同一个文件。另起文件 = 两个 writer 各写各的，零冲突。
- **改这块的铁律**：
  1. 新增"只靠向量库"的字段 = 重新引入丢数据风险 → **先落 JSON，再建索引**
  2. 索引写失败**不能**让数据写入失败（`_index_to_rag` 是 best-effort，只记日志）
  3. 反向迁移**读不到向量库时什么都不做** —— 绝不能把"读不到"当成"没有"而写出空真源

### 记忆时间轴（2026-11-09，第三档批次 1）

**问题**：`long_memory` 原来只是 `list[str]`，没有时间。10-31 实测撞到 ——
用户说「今天有点累」，她回「**明天三点半**，撑得住就来」，而这句来自 **9 天前**的
一条记忆「三人约好明天下午三点集合」。模型看到"明天"无从判断是哪天的明天。

**做法（零 schema 迁移）**：`funcation/memory_timeline.py` 的纯函数 + 四处接入
- **写**：`add_long_memory()` 加 `（YYYY-MM-DD）` 前缀（6 个写入方全走这一个入口）；
  按**正文**去重，同一句隔天再提取不会变两条
- **写（治本）**：`memory_agent` 的提取规则**禁止相对时间**，要写就写绝对日期，
  不知道日期就不写时间
- **读**：`prompt.build_memory_summary()` 给每条记忆加显式标签 —— 有日期的保留日期，
  老数据标「（日期不明·旧事）」；含相对时间的把「明天」改写成「当时的『明天』」
  并逐条附「〔旧安排·已失效，禁止据此约时间〕」；再加规则 + ❌ 错误示范。
  **只改给模型看的文本，真源一个字不动**（可逆）
- **改/删**：`update_long_memory` / `delete_long_memory` 必须**前缀无关**匹配
  （`same_memory()`），否则 LLM 返回的 `old_memory` 命中不了 → 更新静默失败；
  更新时**沿用原日期**（`with_same_date()`）

⚠️ **实测四轮，别把"加了前缀"当成修好了**：
| 版本 | 结果 |
|---|---|
| 只加日期前缀 + 一句温和说明 | 复发（「明天三点半，撑得住就来」） |
| 每条加「（日期不明）」+ 规则写硬 | 3 句里 2 句复发 |
| 去活化相对时间 + 逐条硬提示 + 提取端禁相对时间 | **4 句里 1 句复发** |

**已知限制**：用户直接问「明天要做什么」这种最强诱导下，仍可能从老记忆里拼出
「三点半后勤门口」。这是 LLM 遵循度 + 历史脏数据，prompt 层压不到 100%。
根治要清洗历史 `.rag.json`（把相对时间改成绝对日期或删除），属数据治理，
**动用户数据前必须先确认**。

### 请求级记忆缓存 (§3.4，2026-10-15)

一次 `/chat` 会把同一份记忆文件 `load → 改 → save` **8-10 次**。
`funcation/memory_center.py:memory_scope()`（ContextVar）让请求内所有记忆读写
**共享同一个 dict 对象**：

- **性能**：8 次读盘 → 1 次
- **正确性（更重要）**：请求内所有写者拿到同一个对象，
  "A 用旧快照覆盖 B 刚写的字段"这类 lost update 被**结构性消灭**

三个关键约束（改动前必读）：
1. **写透不延迟**：`save_memory` 仍每次落盘，进程中途挂掉只丢正在写的那一笔
2. **`/chat`（同步端点）直接启用**；`/chat/stream`（async + `run_in_executor`）
   的 `in_executor` **必须**用 `contextvars.copy_context().run` 包一层 ——
   `run_in_executor` **不继承** ContextVar，否则"事件循环走缓存、线程池读盘"
   会互相覆盖，**比不用缓存更糟**
3. `load_memory` 缓存命中也要**重新同步三个检索型字段**（`add_*` 独立写它们）

### 磁盘清理策略 (P2 §3.2，2026-10-14)

`funcation/disk_cleanup.py`，进程启动时由 lifespan 在**后台线程**跑一次（不阻塞启动）：
- 删掉**超过 30 天保留期**的历史隔离目录（`chroma_corrupt_*` / `chroma_new`）
- 截断只追加的 `data/tmp/clone/worker.log`（超 1MB 只留尾部 200KB）
- 手动清理：`backend/scripts/cleanup_disk.py`（`--dry-run` / `--days`）

**安全约束**：前缀白名单（绝不做模糊匹配）+ 显式排除活跃 `chroma`（双保险）、
保留期、best-effort、有 dry-run。**长驻追加的日志只能原地 `os.truncate`，
不能 tmp + replace**（POSIX 下写方 fd 会指向已 unlink 的旧 inode，日志写进黑洞）。

### 梦境日记 (D2, 2026-10-14 / 2026-10-31 补懒生成 + 次日投递)

角色基于**用户的聊天摘要**（`chat_summary`）生成一场"梦"，次日由主动消息投递。
- `funcation/dream_agent.py` — `ensure_dream_pending()`（三条闸门：不叠加 / 一天一场 /
  有新素材才生成）+ `mark_delivered()`
- **两条生成路径（2026-10-31）**：① 后台 tick；② **聊天后懒生成**
  （`api._ensure_dream_lazy`，`/chat` 与 `/chat/stream` 都接）。
  tick 在本地/CI 是关的，只挂 tick = 梦永远不出现。两条路径靠**非阻塞生成锁**
  互斥（抢不到就跳过，不排队等 LLM）。
- **次日投递（2026-10-31 修的真 bug）**：`/proactive` 是**每 60 秒轮询**的，
  原来梦一生成就被立刻说成"我昨晚梦到……"（下午三点说"昨晚"）。
  现在投递端统一走 `dream_agent.is_ready_to_deliver()`，要求 `dream.date < 今天`。
- 数据在 `memory["dream"]`（待投递）+ `memory["dreams"]`（历史，最多 20 条）
- `/memory/full` 带出 `dreams` / `dream`；前端 `MemoryView` 的「🌙 梦境日记」卡片
- **`detect_trigger` 对 dream 分支只读不清 flag**，由引擎在 `generate_message`
  **成功后**才标记已投递 —— 否则被冷却拦下时梦会凭空消失

### NPC 群聊旁观 (D4, 2026-10-15)

用户旁观 NPC 之间的群聊。**后端 100% 已有**，只补了前端出口：
- `interaction_agent.apply_interaction_result` 早就在往 `world_state` 写
  `npc_registry.recent_interactions`（含 `dialogues`）
- `GET /world/interactions` / `POST /world/interaction/simulate` 早就存在
- 前端 `views/NpcGroupChatView.vue` + 路由 `/npc` + 导航「👥 群聊旁观」：
  对话气泡（彩色头像：同名字恒同色）、关系三条数值条、八卦、世界影响
- 社交数据已从 `AboutView`（它是"系统设置"页）搬走，只留入口卡片

### 世界日报 (E1, 2026-10-16)

把散落各处的世界演化聚合成**一条按时间倒序的时间线**：世界事件 / NPC 互动 / 八卦 /
世界影响 / 剧情 / 梦境 / 主动消息 / 关系里程碑 / 记忆事件（9 类）。

**纯聚合，零新增 LLM 调用** —— 数据全都在，只是散着。
`world_tick_scheduler` 每 30 分钟演化世界，但用户只看到零散几条主动消息；
日报是让"世界一直在动"这件事**被看见**的那个面。

- `funcation/digest.py` —— 纯函数（时间解析 / 条目构建 / 排序 / 概览），**无 IO**
- `GET /world/digest?days=N`（默认 **7** 天，`require_approved`）
- `views/DigestView.vue` + 路由 `/digest` + 导航「📰 世界日报」
- `utils/digest.ts` —— 分组 / 日期标签 / 类别元数据（纯函数，可单测）

**⚠️ 三个必须知道的坑**（都是实现时撞出来的）：

1. **三种时间格式混杂** —— `"2026-06-05 17:13"`（NPC 互动类）/ `"2026-06-17"`
   （世界事件 / 剧情 / 梦境 / 里程碑）/ ISO 带微秒（主动消息）。
   统一走 `parse_digest_time()`，**失败返回 None 且不抛**（一条坏数据不能毁整份日报）。
2. **时间窗按"天"算，不能按秒** —— 纯日期粒度解析成当天 00:00，
   若 cutoff 是 `now - days` 的 12:00，那天的数据会被误杀。
   现在是 `days=3` = 今天 + 前两天。
3. **别写 `days or DEFAULT`** —— `0` 是合法值但 falsy，会被当成"没传"。
   用 `digest.normalize_days()`。

**角色名要显式传**：记忆文件里**不存角色名**（`character_state` 只有 mood/energy/
current_event），不传 `names` 映射时间线会显示 `linwan` 而不是「林婉」。
API 从 `mc.get_all_characters()` 取。

### 关系可视化 (E2/E4, 2026-10-16)

让"社交模拟"看得见 —— **零后端改动**（数据早就有了，只是没画出来）。

- **E2 关系网**（`/npc` 页顶部）：力导向图，粗细+亮度=好感，孤立者虚线标出
- **E4 关系时间线**（MemoryView「💝 你们的关系」）：认识 N 天 + 好感曲线 + 里程碑

**⚠️ 关系数据是有向的、而且不对称**（实测）：
只有 `linwan→maid`、`linwan→xiaomei`、`maid→xiaomei`，**没有任何反向条目**。
→ `utils/relationship.ts` 一律**归一化成无向边**，两向都有时取较高值。

**⚠️ 力导向必须确定性**：`utils/forceGraph.ts` 初始位置按索引均分圆周，
**不用随机** —— 否则单测 flaky + 每次刷新图都在跳。自己写 40 行，不引 d3-force。

**⚠️ `peak_fav_date` / `min_fav_date` 可能是空串**（不是 bug：初始峰值就是 50，
好感没超过它就不写日期）→ 前端日期为空时**只显示数值**。

**⚠️ 截图两个坑**：SVG `<text>` 要用 `textContent`（`innerText` 取到空）；
`.navbar` 是 sticky，`fullPage` 截图会在页面中部重复渲染它 → 截视口。

### 关系张力与冲突 (E6, 2026-10-16)

让世界**能变坏**：NPC 会争吵 / 误会 / 关系恶化，当事角色**来找用户倾诉**。

**为什么需要**：系统原本只会往好的方向走。prompt 里**有**负向 delta 示例
（争吵 -10 / 背叛 -20），但**没有指令鼓励生成冲突** → LLM 默认"和谐"，
实测关系只涨（50 → 51 → 55）。**没有冲突就没有故事。**

**核心设计：张力由代码决定，prompt 只负责"怎么吵得自然"。**
让 LLM 自由发挥会导致频率失控（要么天天吵、要么永远不吵）。

- `funcation/tension.py` —— **纯函数**：张力决策 / 冲突检测 / 冷却判定
  - 等级 `0` 平和（**默认，老路径行为不变**）/ `1` 摩擦 / `2` 冲突
  - **冷却 7 天**（`CONFLICT_COOLDOWN_DAYS`，刚吵过一律平和）
  - 依据：最低信任度 + 裂痕（好感明显低于初始 50）+ 关系对数量
  - **用自己算的伪随机**（不用 `random` 模块）→ 可测、不受全局状态影响
- `interaction_agent._tension_section()` —— 三档 prompt 指令，
  **每档都留"缓和"出口**（否则关系一路跌到底，世界会崩）
- `detect_conflict()` 挑明显负向（fav 或 trust delta ≤ **-5**；
  **亲密度下降不算** —— 那是"疏远"不是"吵架"）
- 冲突 → 写用户角色记忆的 `conflict_notice` → `detect_trigger` 的 `conflict` 分支
  → `proactive_message_agent` 生成**吐槽**（不是事件报告）

**四条设计约束**：只通知一方（跌幅最大的）/ 只通知 `severity >= 2` /
受冷却约束 / 写**调用方传的 `user_id`**（不是 `_SYSTEM_USER_ID`）。

**`conflict` 优先级在 dream 之后、world_event 之前**（冲突是强情绪该先说，
但 dream 有"昨晚"的时效性）。**只读不清 flag**，由 engine 投递成功后清
—— 同 dream 的理由：被冷却拦下时不能让这件事凭空消失。

**⚠️ `_SYSTEM_USER_ID = 1` 和 admin 的 id 是同一个值。**
NPC 世界记忆写系统用户（世界共享），冲突倾诉必须写真实 `user_id`。改动这块别写混。

### 记忆回响 (E3, 2026-10-16)

让"她记得"这件事可见：助手消息上一个 `💭 参考了 N 条记忆`，点开看具体内容。

- `funcation/memory_echo.py` —— **纯函数**：挑出该展示哪几条
- `/chat/stream` 在**首个 token 之前**发 `{"memories": [...]}`
- 前端把 memories **挂到该条助手消息上**（不是全局 store —— 每条消息不同）

**⚠️ 措辞是设计决策**：不写"她想起了你说过 XX" —— **召回 ≠ 使用**。
一旦用户发现"她说想起了 X 但我根本没说过 X"，信任就没了。**诚实 > 煽情。**

**⚠️ `score` 是 distance（越小越相关）**，且**分数区间极窄**（实测 1.22~1.47）
→ 不能用绝对阈值，只能相对排序取前 N。

**⚠️ 只有三个集合算"记忆回响"**：`long_memory` / `profile` / `events`。
`story`（剧情设定）和 `relationship`（关系状态）**排除** —— 那不是"记得"。
短文本与短句占位词（「用户姓名：未知」）是噪音，也剔除。

**⚠️ `FALLBACK_COLLECTIONS` 必须含 `long_memory`**（2026-10-16 补）：
`peek_cached_scope` 的 key 含 `user_input`，**不同问题永远 miss** → 每个新问题走兜底；
兜底里没有 long_memory 就等于**永远召不到"关于用户的事实"**。

**⚠️ 曾经的两个召回缺陷（2026-10-17 已修，见 `memory_rag.py`）**：
1. **集合间不公平** —— `retrieve_memories` 原本是全局 top_k，`story` 文档多时
   占满席位把 long_memory 挤掉。已由 `fair_top_k()` 修复（每集合保底 2 条）。
2. **更严重：`world_id` 过滤漏掉长期记忆** —— `long_memory`/`events`/
   `chat_summary` 的 metadata **没有 `world_id`**（`rebuild_collection_from_items`
   只写 user_id/character_id），而查询带 `where_filter` → **一条都查不到**，
   等于这三个集合从未进过 prompt。已由 `applies_world_filter()` 修复
   （查询侧不加过滤，因为这三种"没有世界属性"）。

### 角色作息 (E5, 2026-10-17)

让角色知道现在几点 —— 凌晨 3 点她应该有睡意，而不是"傍晚的林婉"精神饱满地秒回。

- `funcation/circadian.py` —— **纯函数**：`current_phase(hour)` 分七档
  （凌晨/清晨/上午/上午/下午/傍晚/深夜），每档带 `hint`（给 LLM 的行为指引）
- `prompt.py` 在"世界背景"后注入 `# 当前时间` 段

**⚠️ 用"用户本地时间"而不是 `world_state.time_period`** ——
后者是设定在"夏天校园里的傍晚"且一天才 tick 一次，和用户当下无关。

**⚠️ 刻意不做"深夜不回复"**（凌晨发消息得不到回应，用户第一反应是"坏了"）。
prompt 末尾钉死"**角色设定优先**，时间只影响状态和语气"，防止 LLM 过度强调"我很困"。

**⚠️ 所有时段都注入，不只深夜**（原方案想省 token，后改为全注入）——
让角色知道"现在几点"对**一致性**有价值，否则她可能在下午说"晚安"。

### 主动来电 (E7, 2026-10-17)

她打过来，不是你打过去。语音链路**早已存在**（`WS /voice/call` + `voiceCallStore`
+ `VoiceCallModal`），E7 只加了"该不该打"和来电 UI。

- `funcation/incoming_call.py` —— **纯函数**判定（零 LLM）
- `GET /voice/incoming`（查）/ `POST /voice/incoming/answer`（反馈）
- `IncomingCallModal.vue`（WebAudio 响铃）→ **接听复用 `startCall()`**

**三条硬约束**：深夜不打（复用 `circadian` 的 `late_night`）/
拒绝冷却 **2 小时** / 接听间隔 30 分钟 + **每日上限 3 次**。

**⚠️ seed 必须带小时**（`f"{uid}|{cid}|%Y-%m-%d-%H"`）：
概率 30% 配**固定 seed** = 判定永不变，要么每次都打要么永远不打 ——
等于对七成用户这个功能不存在。

**⚠️ 发现来电后前端要立刻 POST answer**：一是防刷新/多标签重复弹，
二是拒绝要触发后端冷却，否则她会一直打。

### 多人群聊 (E8, 2026-10-17)

工具栏「👥 群聊」开关（**默认关**）。开了之后主角答完，**别人可能插一句嘴**。

**核心设计：主链路不变，插嘴独立追加。**

- 主答完全走原链路（零回归风险）；SSE 的 `{token}` 多带 `speaker`/`speaker_name`
- 主答 `done` 后，约 **25%** 概率才追加一次小 LLM 调用生成插嘴
  → 新事件 `{"interjection": {...}}`，前端渲染成独立消息（带那个人的头像）
- `funcation/group_chat.py` —— 纯函数选人（**插嘴者不能是主角**、25% 概率、一轮最多 1 个）

**⚠️ seed 必须用消息内容的 hash，不能用分钟** ——
分钟粒度会让同一分钟内连发的几条消息**共享同一判定**（要么全插要么全不插）。

**⚠️ 头像/名字只在"开群聊且 speaker 是别人"时才切换** ——
单聊模式视觉零变化。

群成员来源：`npc_registry.relationships` 里与主角有关系的角色（不引新接口）。

**发言权调度（2026-11-16 批次 2）**：从"随机抽人"升级为加权选人，仍纯函数：
- `plan_group_with_signals()`（**旧 `plan_group` 一行不动**，并存）—— 权重：
  内容相关 **+3.0**（最强，"聊到谁谁接话"）> 关系强度 favorability +0~2.0 >
  外向 +0.5；**最近插过的人 ×0.15**（降权不禁止，保留自然感）
- `api._pick_interjection_speaker()` 收集信号：候选/affinity 来自 `npc_registry`、
  外向来自角色 `personality`、**相关 = 名字/ID 出现在用户这句话或主回复里**
  （⚠️ 不能用 RAG 结果 —— `retrieved[i]["collection"]` 只是 `"long_memory"` 这样的
  类型名，检索的也是当前角色自己的集合，解析不出"本轮命中了哪个别的角色"）
- **深夜硬门**：`circadian.late_night` → 全员排除（和来电一致）
- 插嘴**发出后**才写 `npc_registry["recent_hecklers"]`（保留最近 3 个，重读只改这字段防并发覆盖）
- 概率门 25% 不变，仍先过滤；实测 5 轮里 1 轮触发（符合预期）
- 判据注意：加权是概率系统，**小样本连庄不算 bug** —— 实测"提到小梅"时小梅 18%
  概率仍连庄一次，但防连庄把她的权重压到 0.645（其他角色 2.9），82% 会换人

### AI 主动发起活动 (2026-10-20，**计划外**项目)

她约你出去 —— 「傍晚的江边步道，别迟到。」你接受或拒绝，**并且她记得**。

**⚠️ 这是计划外项目**：推进计划里的 E11 是「数据导出」，这是用户另提的需求，
方案在 `docs/superpowers/plans/2026-10-20-e11-activity-invitation.md`。

**闭环四步**（缺一不可）：
1. 她回复完后判断要不要约 → 生成邀请
2. 聊天流里一张邀请卡片（活动 + 她的话 + 接受/拒绝）
3. `POST /activity/invitation/answer` 落库（幂等，拒绝触发 3 天冷却）
4. **接受后 prompt 注入约定** —— 下次聊天她会提起

**第 4 步是关键**：没有它，用户接受后发现她再也不提，比不约更糟。

`funcation/activity_invite.py`（纯函数）五条约束：
不重复（pending 时不再约）/ 拒绝冷却 3 天 / **好感度门槛 30**（不熟不约，
缺失按 0 保守处理）/ 深夜不约（复用 `circadian`）/ 25% 概率。

**⚠️ seed 用内容 hash 不用分钟**（同 E8教训）。
**⚠️ LLM 产出必须过 `clean_invitation_payload()`** —— 只留 activity/message/when_hours，
丢掉一切额外字段（别把 LLM 的 internal_note 存进用户数据）。

#### 约定的"过程"（2026-10-31 补，状态机闭环）

原来 `accepted` 是**终态**，两个真 bug：

1. 约定永远"还没去" —— prompt 每次都注入"你们约好了要一起去"，说几个月
2. `accepted` **不挡新邀请**，下一次邀请直接把那条约定**覆盖掉**（静默丢约定）

现在：

```
pending ──接受──→ accepted ──到点(settle)──→ done（落一条长期记忆）
   └─48h 没人回─→ 过期（原来会永久挡住所有后续邀请）
```

- **`scheduled_at` 是绝对时间**：生成邀请时 LLM 给 `when_hours`（1-72），
  接受时换算成绝对时间落库。之后判断"到点没有"只看这一个字段，不解析自然语言。
  老数据没有它 → 用 `answered_at + DEFAULT_DELAY_HOURS`（20h）。
- **懒结算，不依赖后台 tick**：`api._settle_activity_due()` 在**每轮聊天开头**跑
  （`/chat` 和 `/chat/stream` 都有），到点就转 `done` + `add_long_memory()` 落记忆。
  所以 tick 没开的环境也不会卡在"约好了但永远没去"。
  **没到点时零 IO**（挂在主链路，不能白读盘）。
- **`activity_prompt()` 分四种说法**：还没到（今天/明天/X月X日）、就在几小时内（期待）、
  已过点未结算（如实说时间过了）、`done`（变成回忆）。
- **结算必须幂等**：`done` 之后 `settle_due()` 返回 None，否则聊十句写十条一样的记忆。
- **失败绝不抛**：结算挂在聊天主链路，`save_memory` / `add_long_memory` 失败都只记 warning。

### 角色日记本 (E9, 2026-10-21)

她写第一人称日记，用户点聊天页工具栏「📔 日记」偷看。`GET /diary`。

**⚠️ 懒生成，不接后台 tick**：`world_tick_scheduler` 在本地/CI 是禁用的
（`RUN_BACKGROUND_TICK=0`，启动日志会打出），真实数据 `dreams: []` 证明梦从未生成过。
接 tick = 永远看不到日记。改成用户打开面板时现写（1-3 秒，前端有 loading 态）。

**⚠️ 不与梦境共用引擎**：`funcation/diary_agent.py` 是新模块，
四处都不同 —— 文体（平实 vs 荒诞）、素材（**NPC 互动+世界事件** vs 用户聊天摘要）、
触发（懒生成 vs 投递制）、存储（**`diary`/`diaries` 新字段**，不与 `dreams` 混）。

**⚠️ 懒生成必须幂等**：`diary_due()` 判断今天是否已有，已有就直接返回 ——
否则用户每开一次面板就烧一次 LLM。

**⚠️ 无素材不写**（NPC 互动和世界事件都空 → 返回 None 且不调 LLM）：
编一篇空的比没有更糟。

### 世界事件注入 (E10, 2026-10-22)

用户在 DigestView 手动加一个事件（"下周有校园祭"），**NPC 会在对话里提起它**。
组件 `WorldEventPanel.vue`。

**⚠️ 后端零改动 —— 端点早已存在**：`POST /world/event/create`（手动 + AI 自动生成
+ `apply_world_impact_to_user` 影响应用）、`GET /world/events`、`POST /world/event/update`。
前端以前只接了 `/world/interactions`，**事件注入没有 UI** —— 缺的只是这一个入口。

**⚠️ 别搞错两个"事件"**：
- `worlds/*.json` 的 `world_event` = **世界设定**（静态背景，只有 `title`+`impact`）
- `world_state/*.json` 的 `current_events` = **动态事件**（结构完整，prompt 会注入）

**⚠️ `importance` 是 `int`**（真实数据 6、7），不是 `"low/medium/high"` ——
传字符串给 `POST /world/event/create` 会 **422**。

NPC 反应链路：`status=="running"` 的事件被 `prompt.py` 以「进行中的事件」
注入 system prompt（`interaction_agent.py` 也会读），所以注入即生效、无需额外开发。

### 数据导出 (E11, 2026-10-22)

`GET /export?format=markdown|json`，前端在 Settings「📦 我的数据」。
Markdown 是"你和 XX 的纪念册"，JSON 是完整结构化数据。

**⚠️ 白名单收集，别把 memory dict 倒出去**：`funcation/export_data.py` 用
`_pick(source, WHITELIST` 只取明确要的字段。`character_state`/`self_awareness`/`story`
曾经被"整个倒出去"—— 测试一跑就红（我在里面塞的 `secret` 被导出了），
**那是真安全漏洞**。

**⚠️ 导出内容含 `diaries` 和 `dreams`** —— 这两块是纪念册价值的大头。

**⚠️ 文件名走 RFC 5987**（`filename*=UTF-8''<urlencoded>`），
否则中文角色名在 `Content-Disposition` 里会乱码。

**⚠️ 渲染别输出字面 "None"**：空值跳过，列表用顿号分隔（别带 Python 方括号引号）。

### Two Separate "Memory" Systems (Critical Distinction)

The backend has **two independent memory systems** — confusing these causes bugs:

1. **Structured state** (`data/memories/{user_id}/{characterId}.json`): Single JSON per (user, character) holding profile, favorability, long_memory, events, chat_summary, relationship, character_state, story, self_awareness. Managed by `MemoryCenter` class.

2. **Chat history** (`data/memories/{characterId}_memory.json`): Raw message array `[{role, content}]`. Managed by `memory.py` module (plain functions, no class).

### Backend: `funcation/` Directory

The package name is intentionally `funcation` (not `function`). All imports use this spelling. There's no `__init__.py` — imports use `from funcation import module_name`.

Every `*_agent.py` follows the same pattern: initializes its own OpenAI client pointing at DeepSeek, reads `DEEPSEEK_API_KEY` from env, and calls `deepseek-chat`. Most use `response_format={"type": "json_object"}` or manual `json.loads()` to parse structured output.

### Standalone Script: `backend/search.py`

A separate LangChain + Tavily + ChromaDB agent (not wired into the API). Uses `sentence-transformers/all-MiniLM-L6-v2` for embeddings and persists to `./memory_db`. Has its own chat loop, independent of the FastAPI server. Requires `TAVILY_API_KEY` in `.env`.

### API Key Location

All secrets are in `backend/.env`: `DEEPSEEK_API_KEY` and `TAVILY_API_KEY`. Both root `.gitignore` and `backend/.gitignore` ignore `.env`; `.env.example` at the project root is the template (covers backend secrets + Docker build args like `VITE_API_BASE`).

### Known Issues

- `/chat` uses **layered degradation** — see `backend/CLAUDE.md` for the `_safe` helper detail.
- `MemoryCenter` uses lazy imports to avoid circular imports.
- Frontend API URL is **not hardcoded** — it's configured via `VITE_API_BASE` / `VITE_WS_BASE` (default `http://127.0.0.1:8000`). Docker deploys set `VITE_API_BASE=/api` for nginx reverse proxy.
- `.env` is gitignored; use `.env.example` as template.
- **Legacy agents**: `state_agent.py` 已删除。`profile_agent.py` 仅保留 `generate_caring_message()`（被 `/caring-message` API 使用），`relationship_agent.py` 仅保留 `get_relationship_level()`（被 `update_state_unified()` 使用）。两者的 LLM 调用函数已废弃，不要在新代码中引用。
- **测试会污染真实向量库**（踩过 **4 次**）：`memory_rag.PERSIST_DIR` 是**绝对路径**，不受 `monkeypatch.chdir` 隔离影响。`tests/conftest.py` 已有 `_isolate_chroma` autouse 兜底；新测试文件若需要真实 chromadb，自己再 patch 一次即可（函数级 fixture 会覆盖 autouse）。**注意 `_migrate_from_chroma` 会从向量库反向读**，所以 patch 索引路径不只是"写隔离"，也是"读隔离"。
- **环境层的坑**：本环境 CLI shim 会拦 Python 的 `os.remove`（删大文件触发批量删除保护，抛 `SystemExit`，`except Exception` 接不住）→ 清理逻辑一律 best-effort（`except (Exception, SystemExit)`）。`rm "$TEMP/..."` 会报 `embedded drive prefix is not allowed` → 用 `cd` 到具体目录或用 msys 路径。Git Bash 的 `/tmp` 与 Windows Python 的临时目录**不是同一个地方**，备份别放 `/tmp`。
- **`data/` 是相对 cwd 的**：在仓库根起后端会把整套数据建到根目录，跟 `backend/data/` 分裂成两份。**永远 `cd backend` 再起**；根 `.gitignore` 已加 `/data/users.db` 等兜底。
- **两个 linter 有偶发误报**：`npm run lint:ci` 的 oxlint + eslint 并行跑，偶尔报一批错，单文件/整轮重跑就 0 错。看到"突然一片红"先复跑再查。

### 前端导航与页面

底部导航：首页 / 角色聊天 / 角色 / 记忆 / **群聊旁观** / 剧情 / 设置。
`<900px` 时 Chat.vue 隐藏左右侧栏，改为底部 Tab（💬聊天 / 🎭角色 / 💖好感 / 🧠记忆）+ 抽屉面板。
`AdminView`（`/admin`）仅管理员可见，由路由守卫拦。`/widget` 是 Electron 挂件专用全屏页。
`/poc-3d` 是独立的 3D 验证页。修改导航时同步检查 `App.vue` 的 `RouterLink` 与 `router/index.ts` 的 `meta.title`。

### 后台 World Tick (P0)

`funcation/world_tick_scheduler.py` 在 FastAPI lifespan 中启动一个 asyncio 后台循环，定时为活跃用户的当前世界跑 `world_event_agent.tick(force=True)`。**角色现在不聊天时也活着** —— 用户下次上线时通过 proactive 看到"刚才发生了什么"。

关键设计：
- 单一 asyncio task，不引入 APScheduler。沿用项目已有的后台任务模式
- 限流：每个 (user, world) 至少间隔 `WORLD_TICK_MIN_INTERVAL_MIN` 分钟（默认 30）；用 world_state 的 `last_bg_tick_time` 字段记录（独立于 `/chat` 触发的 `last_tick_date`）
- 用户过滤：只处理 `last_chat_time` 在 `WORLD_TICK_ACTIVE_DAYS` 天内的用户（默认 7），避免空跑
- 启动延迟 60s 再开始第一轮，避免和 startup 抢资源
- 优雅停止：lifespan shutdown 时 `_stop_event.set()` + 5s 等待，超时则 cancel

环境变量：
- `RUN_BACKGROUND_TICK=0` 完全禁用（本地开发可关）
- `WORLD_TICK_LOOP_SEC` 主循环间隔（默认 1800 = 30 分钟）
- `WORLD_TICK_MIN_INTERVAL_MIN` 单个 world 最小间隔（默认 30）
- `WORLD_TICK_ACTIVE_DAYS` 活跃用户判定窗口（默认 7）

调用链：`_scheduler_loop` → `_tick_one_user` → `world_event_agent.tick(force=True)` → `process_notifications`（apply_character_impact + link_story + mark_proactive_notice）。每用户独立 try/except，一个失败不影响其他。

### 多剧情系统 (A3)

`funcation/story_agent.py` 已从单剧情升级为多剧情（主线 + 支线）支持。

**数据模型**:
- `memory_data["stories"]` — 剧情列表，每条 Story dict: `id, title, type(main|side), status(active|paused|completed), stage, max_stage, stages[], branch_points[], tags[], started_at, last_advance_date, changed`
- `memory_data["story_history"]` — 已完成剧情的归档列表
- 保留 `memory_data["story"]` 兼容字段（取第一条 active main）
- `MemoryCenter._migrate_story_format()` 懒迁移旧格式 → 新格式

**核心函数**:
- `check_stories(mc, user_id, character, world)` — 主入口，推进 active 剧情 + 归档完成 + 生成新主线
- `advance_story(story, memory_data)` — 推进单条 stage+1，好感度阈值/心情变化触发分支存档
- `trigger_side_story(mc, user_id, character, world, event, notification_type)` — world_event 联动生成支线（≤3 条 active side）
- `sync_stories_to_state(memory_data)` — 将激活主线反映到 character_state（不覆盖 world_event）

**兼容**: `check_story()` 和 `sync_story_to_state()` 保留为 shim，内部委托新函数。

**API 变更**:
- `GET /story` → 返回 `{stories, story_history, story}`（story 为兼容字段）
- `POST /story/advance` — 手动推进指定剧情
- `POST /story/branch` — 手动存档分支点

**前端**: MemoryView 剧情 Tab 显示多线卡片（主线/支线标签 + 进度 + 分支点数量）。

### 角色自我意识 (A4)

让角色"记得自己"——关系如何一路演变、好感升温还是冷却、对社交圈 NPC 有自己的看法。**零新增 LLM 调用**：全部基于已有数据做确定性计算 + prompt 注入，不拖慢首 token。

**数据模型** (`memory_center.py`):
- `memory_data["self_awareness"]` — `{first_chat_date, peak_favorability, peak_fav_date, min_favorability, min_fav_date, milestones[], fav_trail[]}`
- `milestones` — 关系等级变化轨迹 `[{date, from, to}]`（最多 8 条）
- `fav_trail` — 每日好感快照 `[{date, value}]`（最多 10 条，同日覆盖），用于感知升温/冷却
- `_ensure_self_awareness(data)` — 懒补字段（旧记忆文件无此字段；用当前好感作峰值/低谷初值），在 `load_memory()` 中调用，幂等

**更新入口**: `update_state_unified()` 在算完好感/关系后调 `_track_self_awareness(mem, old_level, new_level, favorability)`——记里程碑、刷新峰值/低谷、追加好感快照，随 `save_memory` 落盘。**不新增 LLM 调用**。

**Prompt 渲染** (`prompt.py`):
- `_build_self_awareness_section(self_awareness, favorability, relationship_level)` — 渲染"自我觉察"段：关系演变轨迹（`普通 → 朋友 → 亲近`）+ 升温/冷却感知（对比 fav_trail 首尾，差 ≥8 触发）+ 峰值回落怀念（peak − 当前 ≥15 触发）。无数据返回空串
- 模板插入位置：历史经历之后、规则之前
- 新增规则 #9：鼓励角色回顾关系变化、对 NPC 表达看法

**NPC 看法** (`interaction_agent.py`):
- `_npc_attitude(favorability, intimacy)` — 好感分档生成主观措辞（"很合得来" / "看不太顺眼" 等）
- `build_social_prompt_for_character()` 新增「你对ta们的看法」段：挑出好感最高/最低的 NPC 各一条，让角色能主动谈论

### Electron 桌面挂件 (D3)

D3 MVP 将角色做成 Windows 桌面常驻小窗。**后端不新增接口**，复用现有 `/chat/stream`、`/proactive`、`/character/current`、`/relationship` 等接口。

**前端结构**:
- `front/electron/main.ts` — Electron 主进程：透明、无边框、置顶窗口；开发模式加载 `http://127.0.0.1:5173/#/widget`，生产模式加载 `dist/index.html#/widget`。源码是 `.ts`，靠 `esbuild` 打成 `dist-electron/main.cjs`
- `front/electron/preload.ts` — 通过 `contextBridge` 暴露 `window.widgetApi`
- `front/src/views/DesktopWidget.vue` — `/widget` 路由 UI：compact 头像气泡 + expanded 迷你聊天窗
- `front/src/stores/widgetStore.ts` — 挂件模式、主动冒泡开关、置顶/自启偏好
- `front/src/router/index.ts` 使用 hash history，保证 Electron file:// 打包后路由可用

**脚本**（在 `front/`）:
- `npm run electron:dev` — 启动 Vite + Electron 桌面挂件
- `npm run electron:build` — 构建前端和 Electron 主进程
- `npm run electron:pack` — electron-builder 打包 Windows 安装包

**⚠️ `window.widgetApi` 的类型必须在 `front/src/types/api.ts`**（一个确实被全项目 import 的 module）。
历史上放在 `types/electron.d.ts` 里，**没有任何文件 import 它**，tsc 不求值其中
的 `declare global` → `window.widgetApi` 报 "Property does not exist on type 'Window'"，
而且只在真正用到该字段的文件里报错，极难定位（2026-10-15 修掉）。

**已实现的能力**（2026-10-15 D3 增强）：
- **系统托盘**：`Tray` + 菜单（显示/隐藏、置顶勾选态、退出）；左键点击切换显隐
- **点窗口 × 不退出**，只是隐藏（`quitting` 标志 + `close` 事件 `preventDefault`）——
  否则"托盘"没有意义
- **开机自启**：`app.setLoginItemSettings({ openAtLogin })`（**不引 `auto-launch` 包**）
  - IPC resolve 的是**系统里的实际结果**（被组策略否决时上层能看到事实）
  - store `syncAutoLaunch()` 以系统状态为权威；localStorage 只是"上次的期望"
- **3D 立绘与聊天页同源**：两边都用 `character?.model3d`。
  以前挂件有 `hasCustomModel()` 闸门，导致用内置 demo 模型时
  **聊天页是 3D、挂件里是静态头像**（2026-10-15 修）。省资源靠低配渲染
  （`enableControls:false` + `enableBodyFollow:false`），不是"不渲染"

**依赖**: `electron`, `electron-builder`, `concurrently`, `wait-on`, `esbuild`（devDependencies）。如本机缺 Node/npm，需先安装 Node 20.19+ 或 22.12+。

### 3D 角色模型 (VRM / glTF / MMD)

角色可绑定 3D 模型，聊天页 / 语音通话 / 桌面挂件统一走 `CharacterPortrait3D` 渲染；未绑定、WebGL 不可用或加载失败时**自动降级为 2D 头像**（永不白屏）。MMD（`.pmx` / `.pmd` + 贴图 + `.vmd`）已完整支持。

**数据流**：

```
VRM / glTF：CharactersView 上传 .vrm/.glb
  → POST /character/model（multipart）→ data/models/{char_id}_{hex}.{ext}

MMD：CharactersView 传 zip（推荐），或 .pmx/.pmd + 贴图 + .vmd
  → POST /character/model/mmd（archive 或 model+textures[]+motions[]）
  → data/models/{token}/ 保留 PMX 内部相对贴图路径
  → model3d.mmd{resource_path, motions, active_motion, textures}

两者都写进角色 JSON 的 model3d{url, format, scale, rotation_y, camera_*, ...}
  → GET /character/current、/characters（摘要）把 model3d 带给前端
  → utils/avatar3d.ts:resolveModelRender() 归一化成渲染参数
  → CharacterPortrait3D → VRMAvatar（VRM/glTF）或 MmdAvatar（MMD）
```

- **后端**：`funcation/model3d.py`（纯函数：白名单 / 大小限制 / clamp / 摘要）+ `api/api.py` 4 个路由；静态托管 `/models`（同 `/avatars`）。详见 `backend/CLAUDE.md`。
- **前端**：`utils/avatar3d.ts` + `components/3d/*` + `CharactersView` 配置弹窗。详见 `front/CLAUDE.md`。
- **MMD 是整套资源，不是单文件**：贴图路径写在 PMX/PMD 内部，必须整包上传并保持相对目录；单文件接口会拒绝 `.pmx/.pmd` 并提示改走 `/character/model/mmd`。**推荐直接传 zip**：后端安全解压、自动识别模型/贴图/动作，模型在子目录时 `resource_path` 会自动指向模型所在目录；手动多文件上传作为备用入口保留。MMDLoader 来自 `front/src/vendor/mmd/`（three 0.185 已移除内置实现），资源路径和 VMD URL 都要过 `toModelUrl()` 补 API base。表情/嘴型走 morph target，VMD 动作走 `AnimationMixer`，材质在加载后升级为 `MeshStandardMaterial`（MMDToonMaterial 在 0.185 下不产出可见像素）。
- **MMD 表现力（2026-12-02）**：动作层按 VMD URL 缓存 `AnimationAction`，切 `active_motion` 走 0.35s crossfade；无 VMD 时程序化 idle（姿势池 + 呼吸）接管，并把 T-pose 压成 A-pose（`MMD_ARM_REST_Z`，有 VMD 时不叠）。表情分「基础 / cue / 点击」三层平滑混合，每帧先清被管理的 morph 再写；眨眼分左右眼 + 18% 连眨，嘴型分 aa/oh/ee 三档。纯计算在 `utils/mmdAvatarAnimation.ts`，单测钉住；已用用户真实 `神里绫华.zip` 真浏览器验收（贴图完整、笑/偏头/张嘴可见）。
- **MMD 实物感（2026-12-02 第二轮）**：材质 Lambert → `MeshStandardMaterial`，按材质名分质感（`utils/mmdMaterial.ts`：眼睛 0.16 / 金属 metalness 0.8 / 头发 0.38 / 皮肤 0.58 / 布料 0.82）；环境贴图换成程序化人像摄影棚（`components/3d/studioEnvironment.ts`），**外链 HDRI 已删**（常 404、拖首屏、写实天空偏冷）；接触阴影改成椭圆渐变贴图（`ShadowMaterial` 会拖长影子且不支持 alphaMap）。**关键坑：光照强度不能全局翻倍** —— PBR 需要约 3 倍，但 VRM 的 MToon 会直接过曝，所以 `ThreeScene` 有 `lightScale`（默认 1），只有 MmdAvatar 传 3.0。另修掉 zip 文件名 GBK 被 Shift-JIS 抢走的 bug（详见 `backend/CLAUDE.md`）。
- **MMD 五元音口型（2026-12-03）**：`front/src/utils/mmdLipSync.ts` 从频谱亮度分前后元音（亮→い/え、暗→う/お、中亮+高能量→あ），不再把响度当元音；别名按模型**实际 morph 列表**选（`resolveMouthAliases()`，假名优先、每组只取一个，避免叠加），`口横広げ`/`口横狭め` 做独立宽度辅助层。`ん` 刻意不自动识别（与轻声う/お难分，误判会不停闭嘴）。两条音频链路（`LipSyncEngine` 的 `frameCallback`、`webrtcService.subscribeTtsLipSyncFrame()`）都新增了帧回调，**旧数值回调原样保留**，VRM 行为不变；没有频谱时退回响度三档。
- **MMD 摆动模型级自适应（2026-12-03）**：`front/src/utils/mmdSway.ts`。`parseMmdBoneChainFull()` 保留名字末尾的**变体号**，按 `链名|变体` 分组 —— 旧实现丢掉变体，把神里绫华 12 条 9 节裙摆合并成 1 条 108 节链，taper/相位全错。摆幅/速度按世界空间链长校准（√映射，夹 0.6–1.7），波的位置用骨骼名里的**真实节号**而非数组下标；并行链按变体把相位铺满一圈，左右配对同幅同速、镜像差 0.7；摆轴由根→梢方向定（竖直链 X 主导、横向链 Z 主导）。旧 `swayAngle` / `swayOptionsForChain` / `parseMmdBoneChain` 仍从 `mmdAvatarAnimation.ts` 重导出，仅兼容用。
- **MMD 摆动惯性（2026-12-04）**：纯正弦只在静止时像样。`mmdSway.ts` 的 `stepSwayInertia()` 用头部世界朝向的横摆角速度驱动滞后角，**临界阻尼弹簧解析解**积分（`x(t)=(x0+(v0+ωx0)t)e^(-ωt)`），显式欧拉在掉帧时会偏离、一大步和两小步对不上。滞后角夹 ±0.07 rad，沿链 `t^1.2` 向发梢放大；惯性轴取摆动轴的"另一半"（竖直链 Z、横向链 X）。`MmdAvatar` 每帧读头部世界四元数求 yaw 差，模型加载/卸载重置；`getAnimationState().swayInertia` 供验收。
- **MMD 视线与眨眼（2026-12-04）**：`front/src/utils/mmdGaze.ts`。鼠标只写**目标**，实际视线由 `stepGaze()` 平滑（halfLife 0.075s）+ 限速（4.5/s）得到，避免瞬移；头/身体用 `stepHeadFollow()`（0.32s）慢半拍，眼先到头后到。眨眼联动：视线速度越快下一次眨眼间隔越短（最多 45%，下限 0.35s）；闭眼时 `blinkEyePitchOffset()` 让眼球上翻（Bell's phenomenon）。`getAnimationState().gaze` 暴露平滑值与速度供验收。桌面聊天页 `enable-gaze-control` 为 true。
- **VMD 过渡与循环（2026-12-04）**：过渡改成**帧驱动**（`advanceMotionTransition` + smoothstep 权重，incoming+outgoing 恒为 1），**绝不能用 setTimeout 停旧动作** —— A→B→A 时旧定时器会把刚激活的 A 停掉、角色冻住。循环用 `measureLoopSeam()` 量首尾差：`trimTo` 裁到"末尾连续等于首帧的后缀起点"，区分「运动持续到结尾（不能裁）」与「后段是停顿（裁掉）」，任一轨道末帧仍在动就放弃。A-pose 修正**按骨骼判断**：记录每份 VMD 动画到的骨骼，只修正没被动的手臂，否则只动 `センター` 的 VMD 会让角色平举 T-pose。`getAnimationState()` 暴露 `motionTransition` / `motionLoop` 供验收。
- **MMD 呼吸节律（2026-12-04）**：`front/src/utils/mmdBreath.ts` 用相位状态机取代固定的 `sin(t*speed)`：吸气占 0.42 周期（`smootherStep` 两端速度归零）、呼气更长，每隔若干周期触发一次深呼吸（深度 0.35s 半衰期平滑升降，间隔/倍率随情绪）；`triggerDeepBreath()` 让 `sigh` cue 立刻带出一口气，`breathMouthWeight()` 在深呼吸时给「あ」最多 0.12 的微张嘴、说话时让位。`stepBreath()` 内部按 **0.05s 固定子步**积分，帧率无关；超过 1s 的 delta 夹住。别再用 `clockElapsed` 算呼吸。`getAnimationState().breath` 暴露 value/phase/cycle/depth/deep/bodyRotation 供验收。
- **人像渲染质感（2026-12-04）**：`antialias:true` 在 `EffectComposer` 下**完全无效**（离屏 buffer 默认 `multisampling:0`），必须给 composer 显式传 `multisampling`。`front/src/utils/mmdVisualQuality.ts` 按 WebGL2/设备/画布大小选档位（high/medium/low/minimal），高档上 `NormalPass` + `SSAOEffect`（半径 0.045、强度 0.4、**中性冷灰**——暖褐 AO 叠二次元肤色会显脏），透明模式一律 minimal（否则方形暗影）。皮肤暖色 sheen 近似 SSS（0.09）、眼睛 `specularIntensity 1.4`。`ThreeScene` 的 `portraitQuality` 只给 MMD 开，VRM 的 MToon 挂 SSAO 会出脏斑。**脸型/发型是模型几何，渲染救不了** —— 要真写实必须换模型，见 `docs/superpowers/plans/2026-12-04-realistic-model-plan.md`。
- **MMD 表情微细节（2026-12-05）**：神里绫华有 **62 个 morph**，旧代码只用了约 15 个 —— 整套眉毛（`上/下/前`+左右）、眼角（`眼角上/下/下眼上`）、眼神（`瞳小/星目`）全闲置。`front/src/utils/mmdExpressionDetail.ts` 按主导表情补一层细节（开心=笑眼+星目、生气=压眉+皱眉+眼角下、惊讶=扬眉+瞳小、难过=眼角下+眉内侧上扬），权重 0.08–0.42 永远压过主 morph；左右眉用缓慢 sin 做微小不对称（±14%，不是抖动）；按模型实际 morph 列表降级（有左右变体就分别写、没有就退回共用）。`ALL_DETAIL_MORPH_NAMES` 并入 `MANAGED_MORPH_KEYS` 防 VMD 抢通道。**验收设表情后要等 1.5s**：`setExpression` 走 smoothTowards，headless 软渲染帧率低，等 500ms 会读到上一帧快照（整体错一格）。
- **3D 配置与性能收尾（2026-12-10）**：① `camera_fov` 之前是死配置（`resolveModelRender` 算了但没往下传，相机硬编码 35），现在 `ThreeScene` 有 `cameraFov` prop 并用 watch 只改 `camera.fov`；② `ThreeScene` 加 `pauseRender`/`resumeRender` + `visibilitychange` 自动停/恢复，**恢复前必须 `clock.getDelta()` 丢弃累积时间**，否则呼吸/VMD/摆动惯性会在恢复瞬间猛跳；③ 思考注视：`GazeController` 的 `setThinking()` 原本只赋值不读取（空壳），现在有 `GazeMode.Thinking` + `calcThinkingTarget()`（斜右上 + 缓慢游移），**退出时必须显式切回 Camera**，否则会卡在 Thinking（单测抓到）；`CharacterPortrait3D.thinking` 由 Chat 页 `store.loading` / 语音 `callPhase==='thinking'` 驱动。
- **摆动防穿模（2026-12-11）**：`mmdSway.swayClearanceScale()` 按头发**末梢**到肘部障碍的距离衰减摆幅。四条硬规则：① 只对头发，裙摆自然贴身不检测；② 用末梢不用链根（侧发根离手臂本来就近）；③ 只在**上臂方向**抬起时检测 —— MMD 的 `左腕` 是**上臂**，A-pose 下腕高≈肩高，用高度判断永远算抬起；④ 碰撞半径/安全距离乘 `modelUnit`（神里绫华身高 **20 单位**，写死 0.4 永不触发）。
- **语义化注意力（2026-12-11）**：`GazeController.setSpeaking()` 说话时固定 Camera 不扫视（压过输入框、低于思考）；`attend` cue + `triggerAttention()` 被叫名字先看过来。Chat 传 `speakPhase==='playing'` / 消息含角色名触发 attend。
- **降级顺序**：`model3d.url`（`enabled!==false`）→ 旧字段 `vrm_model` → 内置 demo `/models/rpm_demo.vrm`；WebGL 缺失或模型加载失败 → 静态头像。
- **上限**：单文件默认 64MB（`MODEL_MAX_MB` 可覆盖）。
- **3D 场景背景**：非透明模式用 `components/3d/sceneBackground.ts` 程序化生成的柔和夜色（低饱和渐变 + 极淡星点 + 细噪点防 banding）；透明模式交给页面。HDRI **只喂 `scene.environment`**，不当背景 —— 写实天空照配二次元人物很出戏。
- **无框浮出**：`CharacterPortrait3D` 的 `popOut`（默认 `true`）会去掉深色底/圆角裁切，把画布放大到槽位的 1.34 倍并底部锚定，让人物探出卡片顶边。**只在容器有足够上边距时开** —— 当前开在聊天页左栏角色卡（人物探出卡片）和语音通话弹窗（面板内大立绘，受拖动条占位限制不探出）；移动端抽屉 / 桌面挂件 / 角色页预览都显式传 `:pop-out="false"`（容器太矮或会裁切）。尺寸参数集中在 `utils/avatar3d.ts` 的 `POP_OUT_SCALE` / `POP_OUT_FRAMING_SCALE` / `POP_OUT_BOTTOM_OFFSET`，有单测钉住"头顶不能被窗口裁掉"这条约束；改槽位尺寸或卡片内边距时必须重新核对。

### 语音包 (Voice Pack)

**每个角色可以配自己的声音**，语音包由**管理员**在 `/settings` 的「🔊 语音包」区块统一维护（所有 `/voice/*` 接口都是 `require_admin` —— 语音包是全局资源，改动会影响所有角色和所有用户）。

- **包里同时装两样东西**：音色参数（`engine` / `voice_name` / 语速 / 音调 / 音量）+ 参考音频。现在只有 `edge` 引擎（`edge-tts` 云端、音色是固定名字）真正能合成；参考音频先存下来，**接克隆引擎时只要新增一个 engine 值 + 一个适配器**，存储/接口/前端都不用动。
- **编辑已有语音包必须保住参考音频**：`PATCH` 走的是局部更新，`reference_audio` 由上传接口单独管理（更新时只保留旧值）。踩过的坑：把 `reference_text` 也按这个规则写成"只读旧值"，结果创建时永远为空、更新时改不动 —— 文本字段要读**入参**，音频字段才只保留旧值。
- **引擎可插拔但不静默降级**：选了 `clone` 而引擎没部署 → 明确报错（试听返 503 带原因），不会偷偷用别的音色顶替。UI 会按 `engine_available` 给包打「引擎未部署」标记。
- **音色解析链**：角色绑定的语音包 → 旧的按角色写死映射 → 环境变量兜底；返回带 `source` 说明"这个声音是哪来的"。
- **存储全局单份**（`data/voice_packs.json` + `data/voice_bindings.json` + `data/voice_refs/`），所以运行时合成**不需要 user_id**，语音通话链路一行没改。改包必须清 TTS 缓存。
- **两个实测坑**：edge-tts 云端会偶发失败（同一段文本连打 4 次可能挂 2 次）→ 已加重试；`pitch` 对部分中文音色**无效**（+0/+30/-30Hz 输出字节数完全相同）→ 界面上如实说明。

详见 `backend/CLAUDE.md`（模块与接口）与 `front/CLAUDE.md`（设置页与 API 客户端）。

### Git & CI/CD

- **单一根级 repo**（`treeHole/.git`）。早期 `backend/`、`front/` 各自有独立 repo，已合并，现在**没有** `backend/.git` / `front/.git`。
- GitHub Actions CI (`.github/workflows/ci.yml`)：push / PR 触发，跑后端 pytest（DeepSeek/ChromaDB 全 mock）+ 前端 vitest + Playwright e2e（仅 chromium，**没有后端进程** → 新 E2E 用例必须能在无后端时优雅 skip）。
- **CI runner 固定 `ubuntu-24.04`**：`ubuntu-latest` 已切到 26.04，Playwright 1.60 明确不支持（`npx playwright install --with-deps chromium` 直接失败）。等 Playwright 支持 26.04 再改回 `ubuntu-latest`。
- **Actions job 日志要 admin 权限**才能下载，仓库外的协作者只能看到 `Process completed with exit code 1`。CI 已把 pytest 输出 tee 到文件并在失败时写进 `GITHUB_STEP_SUMMARY` —— 排查 CI 失败先读 job summary，别急着改代码。
- **CI 偶发失败要先分辨是代码还是环境**：2026-12-02 同一份代码 backend job 出现过
  26 分钟挂死失败、2 分半快速失败、146 秒成功三种结果 → 外部依赖抖动，不是代码缺陷。
  本地 901 条全绿 + CI summary 里的具体报错，才能定性。
- GitHub Actions deploy (`.github/workflows/deploy.yml`)：构建两个镜像，验证后端起得来，SSH 部署。
- Docker Compose: `docker compose up -d`，nginx (80) 代理 `/api/*`→后端，`/voice/*`→后端 WS，`/`→前端 SPA。
- **推之前先在两种环境跑一遍**：本机 + `VOICE_CLONE_VENV=<不存在路径>` 模拟 CI（本机有 voice-clone sidecar，CI 没有，只在一种环境下绿过不代表 CI 也绿）。

### Auth System
- **JWT-based auth**: SQLite (SQLAlchemy) user store, PyJWT tokens, bcrypt password hashing.
- Roles: admin (default: admin/admin123), user (pending→approved).
- Permissions: unauthenticated → login/register only; pending → read-only (browse, no chat/create); approved → full access; admin → full + user approval + quota approval.
- Backend: `funcation/auth.py` (User model + JWT + FastAPI Depends), `api/auth.py` (routes). Read endpoints open, write endpoints require `require_approved`.
- Frontend: `authStore` (Pinia), `AuthModal` (login/register popup), `request.ts` auto-attaches Bearer token. Pending users see disabled inputs / hidden action buttons.
- 3rd-party OAuth fields reserved: `oauth_provider`, `oauth_id` on User model.
- **第三方登录（QQ / 微信，2026-11-06 接好骨架）**：`funcation/oauth.py`（provider 抽象 +
  state 签名）+ `api/oauth.py`（`/auth/oauth/*`）+ 前端 `OAuthCallbackView.vue`。
  - **两种模式**：`OAUTH_MODE=mock` 不发外网、用确定性假身份跑通全链路（本地/测试）；
    `live` 只启用配齐 AppID/Secret 的 provider。密钥只走 env，**不进 `system_config`**。
  - ⚠️ **QQ 硬性要求**（官方 WIKI）：回调地址**不能用 localhost / 端口 / IP**，
    必须公网域名；**回调域不能带 `#`**（本项目是 Vue hash 路由）—— 所以第三方回调落在
    **后端** `/auth/oauth/{p}/callback`，后端再 302 回前端 `{FRONTEND_BASE}/#/oauth/callback`，
    token 放 `#` 之后（fragment 不发给服务器），前端落地后立刻 `replaceState` 擦掉地址栏。
    地址不一致 QQ 返回 **100010**；域名还要能在 `<HEAD>` 放验证代码过归属校验。
  - ⚠️ **QQ 的响应格式不是标准 JSON**：token 是 **querystring**，
    `oauth2.0/me` 是 **JSONP** `callback({...});`，`get_user_info` 的 `ret=0` 才是成功
    （别写 `info.get("ret") or -1`，会把 0 当假值，昵称头像静默丢失 —— 测试抓到过）。
  - `(oauth_provider, oauth_id)` 有**部分唯一索引**（`_migrate_oauth_index()` 幂等建），
    并发回调靠 `IntegrityError` 后重查复用，不开重号。OAuth 用户用随机占位密码满足
    `password_hash NOT NULL`，等价于关闭密码登录。
  - `OAUTH_DEFAULT_STATUS=approved`（默认免审批）；设 `pending` 则沿用管理员审批流。
  - ⚠️ **QQ openid 与微信 openid 互不相通** —— 同一个人用两家登会得到两个账号，
    本期如实接受，未做绑定/合并。微信有 `unionid`，QQ 没有。
  - 详见 `docs/superpowers/plans/2026-11-06-oauth-login.md`。
- **Character isolation**: Each character has a `created_by` field (user ID). Regular users see only built-in characters + their own; admins see all. Enforced by `_check_character_access()` in `api.py` on `/character/switch`, `/character/avatar`, `/chat`, `/character/current`.
- **Memory isolation**: Per-user memory state is also scoped by user ID — different users chatting with the same character do not share favorability, long_memory, profile, or chat history. See `MemoryCenter` for the keying scheme.
- **Admin quota approval**: Beyond role approval (pending→approved), admins also approve per-user resource quotas (e.g. character creation limits). See `api/auth.py` for the approval endpoints.

### World Modes (public/private)
- `public` — 全员共享，事件同步，所有用户看到相同的世界状态
- `private` — 用户私有副本，独立演化
- 切换：`POST /world/switch` 传入 `mode: "public" | "private"`，数据隔离在 `data/world_state/{user_id}/{world_id}.json`
- `world_tick_scheduler` 对 private world 同样生效，每用户独立 tick