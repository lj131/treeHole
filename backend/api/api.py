import asyncio
import contextvars
import io
import json
import logging
import os
import shutil
import threading
import uuid

from datetime import datetime, timezone
from typing import Any

from contextlib import asynccontextmanager

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, File, Form, HTTPException, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from fastapi.staticfiles import StaticFiles
from openai import OpenAI
from pydantic import BaseModel

from funcation import memory, mmd_archive, model3d, prompt
from funcation import memory_agent
from funcation import group_chat
from funcation import diary_agent
from urllib.parse import quote

from funcation import export_data
from funcation import proactive_stats
from funcation import incoming_call
from funcation import memory_rag
from funcation import recall_agent
from funcation import story_agent
from funcation import world_event_agent
from funcation import character_agent
from funcation import voice_pack, voice_store
from funcation import audio_probe
from funcation import digest
from funcation import memory_echo
from funcation import absence_greeting
from funcation import reply_segmenter
from funcation import chat_history
from funcation import system_config
from funcation.auth import get_current_user, get_db, require_admin, require_approved, require_auth, require_chat_quota
from funcation.usage import record_usage
from funcation import interaction_agent
from funcation.embedding_manager import preload
from funcation.memory_center import MemoryCenter
from funcation.proactive import proactive_engine
from funcation.conversation_manager import conversation_manager
from funcation.utils import remove_file_quietly, retry_sync
from funcation.voice_service import ResolvedVoice, TTSEngineError, voice_service
from funcation import voice_clone
from funcation import disk_cleanup
from funcation.memory_center import memory_scope, with_memory_scope
from funcation.world_tick_scheduler import (
    start_world_tick_scheduler,
    stop_world_tick_scheduler,
    tick_status,
)

load_dotenv()

from . import websocket
from .auth import router as auth_router
from .oauth import router as oauth_router
from funcation import oauth as oauth_module


@asynccontextmanager
async def lifespan(application: FastAPI):
    # ⚠️ 生产误开 mock = 任何人都能用假身份登录（认证被绕过）。
    # 光在文档里写没用，启动必须打一条刺眼的 WARNING。
    if oauth_module.oauth_mode() == "mock":
        logger.warning(
            "============================================================\n"
            "[SECURITY] OAUTH_MODE=mock 已启用：任何人都能用假身份直接登录。\n"
            "           仅限本地开发/联调，**生产环境必须设为 live**。\n"
            "============================================================"
        )
    # Startup
    # 磁盘清理：`data/` 被 gitignore，一直在长也没人注意。
    # 只清**超过保留期**的隔离目录 + 截断只追加的 worker 日志，绝不碰活跃索引。
    # 丢到线程里跑：目录遍历是同步 IO，别阻塞启动。
    # ⚠️ 必须保留任务引用 —— `asyncio.create_task` 的返回值没人持有会被 GC
    # 中途取消（rmtree 删一半消失）。挂到模块级 + 完成时记一条日志。
    global _cleanup_task
    _cleanup_task = asyncio.create_task(asyncio.to_thread(disk_cleanup.run_startup_cleanup))
    _cleanup_task.add_done_callback(_log_cleanup_done)

    tts_task = asyncio.create_task(conversation_manager.process_tts_queue())
    print("[Startup] TTS 语音合成队列已启动")
    tick_task = start_world_tick_scheduler()
    if tick_task:
        print("[Startup] 后台世界 tick 调度器已启动")
    yield
    # Shutdown
    tts_task.cancel()
    try:
        await tts_task
    except asyncio.CancelledError:
        pass
    await stop_world_tick_scheduler()
    # 断开克隆引擎连接。**注意不杀 worker** —— 它是守护进程，故意跨后端重启存活，
    # 这样重启后第一次克隆合成只要 1 秒多，而不是重新加载模型 30 秒。
    # 它会按 VOICE_CLONE_IDLE_EXIT（默认 20 分钟）空闲自退；
    # 要立刻停用 scripts/stop_clone_worker.py。
    await voice_clone.engine.close()
    # 显式释放向量库句柄：进程被强杀时 chromadb 持有的 sqlite 句柄不会释放，
    # 下一个进程打开同一目录可能看到不一致状态（实测 5 次误隔离都发生在反复启停之后）
    memory_rag.release_client()


app = FastAPI(lifespan=lifespan)

# 静态文件服务：角色头像
AVATARS_DIR = os.path.join("data", "avatars")
os.makedirs(AVATARS_DIR, exist_ok=True)
app.mount("/avatars", StaticFiles(directory=AVATARS_DIR), name="avatars")

# 静态文件服务：3D 角色模型（VRM / glTF-Binary）
MODELS_DIR = os.path.join("data", "models")
os.makedirs(MODELS_DIR, exist_ok=True)
app.mount("/models", StaticFiles(directory=MODELS_DIR), name="models")

# 启动时预热 Embedding 模型，避免首次请求等待
try:
    preload()
except Exception as e:
    print(f"[Startup] Embedding 预热失败（将在首次请求时重试）: {e}")

# 配置CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ============================================================
# 新增：WebSocket路由
# ============================================================

# 包含WebSocket路由
app.include_router(websocket.router)
# 认证路由 + 第三方登录（端点 /auth/oauth/*）
app.include_router(auth_router, prefix="/auth")
app.include_router(oauth_router, prefix="/auth")

client = OpenAI(
    api_key=os.getenv("DEEPSEEK_API_KEY"),
    base_url=os.getenv("OPENAI_BASE_URL", "https://api.deepseek.com")
)

# 数据中心单例
mc = MemoryCenter()

logger = logging.getLogger(__name__)

#: 分段之间的停顿（秒）。只在前端已经追上模型输出时才真的 sleep ——
#: 模型本身更慢时不需要额外停，否则只是白白拖长总时长。
#: 取 0.35s：短到不影响"她回得很快"，长到能看出"这是另一条消息"。
SEGMENT_GAP_SEC = 0.35


def _cfg_int(key: str, default: int) -> int:
    """读整型配置，读不到就退回默认值（配置坏了不能打断聊天）。"""
    try:
        return int(system_config.get(key))
    except (Exception, SystemExit):  # noqa: BLE001
        return int(default)


# 磁盘清理任务的强引用（防止被 GC 中途取消，见 lifespan）
_cleanup_task = None


def _log_cleanup_done(task) -> None:
    """启动清理任务的完成回调。

    ⚠️ **必须先判 `cancelled()`**：任务被取消时 `task.exception()` 本身会
    **抛 `CancelledError`**（asyncio 的语义），在 done_callback 里没人接住，
    于是进程退出时吐一大坨 traceback 噪音 —— 启动失败（如端口被占）时必现。
    """
    if task.cancelled():
        logger.debug("[cleanup] 启动清理被取消（进程正在退出）")
        return
    exc = task.exception()
    if exc:
        logger.warning("[cleanup] 启动清理失败（不影响服务）：%s", exc)
    else:
        logger.info("[cleanup] 启动清理完成")



def _safe(label, fn, default=None):
    """非关键路径降级包装：失败时记 warning 并返回 default，不阻断主流程。"""
    try:
        return fn()
    except Exception as e:
        logger.warning("[chat] %s 降级跳过: %s", label, e)
        return default


def _check_character_access(character: dict, user) -> None:
    """检查用户是否有权限访问指定角色。

    内置角色（无 created_by）所有人可访问；
    用户自己的角色可访问；
    管理员可访问全部；
    否则抛出 403。
    """
    created_by = character.get("created_by")
    if created_by is None:
        return  # 内置角色，所有人可访问
    if user.is_admin:
        return  # 管理员可访问全部
    if created_by == user.id:
        return  # 创建者本人
    raise HTTPException(status_code=403, detail="无权访问该角色")


def _load_owned_character(user, character_id: str | None = None) -> dict:
    """加载角色定义（默认当前角色）并做访问权限校验。

    找不到角色时抛 404；无权限时抛 403（由 `_check_character_access` 抛出）。
    """
    char_id = character_id or mc.get_user_current_character_id(user.id)
    try:
        character = mc.load_character_by_id(char_id)
    except Exception:
        raise HTTPException(status_code=404, detail="角色不存在")
    if not isinstance(character, dict):
        raise HTTPException(status_code=404, detail="角色不存在")
    _check_character_access(character, user)
    return character


def _remove_file_quietly(path: str | None, label: str) -> bool:
    """删除单个文件，失败一律降级（不向上抛）。

    **返回值语义 = 「是否已处于删除后的状态」**：文件本来就不存在也算成功（幂等），
    只有真的尝试删除却失败才返回 False。调用方据此决定要不要给用户报 warning——
    把「无需清理」误判成「清理失败」会产出假警告。

    实现已收敛到 `funcation.utils.remove_file_quietly`（语音包存储也在用同一份）。
    """
    return remove_file_quietly(path, label)


def _is_managed_url(url: str | None, prefix: str) -> bool:
    """是否是本服务托管的静态文件 URL（`/models/xxx`、`/avatars/xxx`）。

    外链、空值、以及带路径分隔的非法值都返回 False；只取 basename 防目录穿越。
    """
    if not url or not url.startswith(prefix):
        return False
    name = os.path.basename(url)
    return bool(name) and not name.startswith(".")


def _delete_managed_file(url: str | None, prefix: str, label: str) -> bool:
    """删除由本服务托管的静态文件（仅 `prefix` 前缀，如 `/models/`、`/avatars/`）。

    非托管 URL（外链 / 空值）视为无需处理 → 返回 True（不产生假警告）。
    """
    if not _is_managed_url(url, prefix):
        return True
    base = MODELS_DIR if prefix == "/models/" else AVATARS_DIR
    return _remove_file_quietly(os.path.join(base, os.path.basename(url or "")), label)


def _delete_managed_model_file(url: str | None) -> bool:
    """删除角色 3D 模型文件（`/models/` 前缀）。True = 已清理干净（含本就不存在）。"""
    return _delete_managed_file(url, "/models/", "模型文件")


def _delete_managed_model_assets(config: dict[str, Any] | None) -> bool:
    """删除模型本体 + MMD 贴图/动作 + MMD 资源目录（外链一律忽略）。"""
    if not isinstance(config, dict):
        return True
    ok = _delete_managed_model_file(config.get("url"))
    mmd = config.get("mmd") if isinstance(config.get("mmd"), dict) else {}
    for key in ("motions", "textures"):
        urls = mmd.get(key) if isinstance(mmd.get(key), list) else []
        for url in urls:
            if isinstance(url, str):
                ok = _delete_managed_model_file(url) and ok

    resource_path = mmd.get("resource_path")
    if isinstance(resource_path, str) and resource_path.startswith("/models/"):
        rel = resource_path[len("/models/"):].strip("/")
        if rel and ".." not in rel:
            target = os.path.join(MODELS_DIR, rel.split("/")[0])
            try:
                shutil.rmtree(target, ignore_errors=True)
            except (Exception, SystemExit):  # noqa: BLE001 - 清理失败不阻断解绑
                ok = False
    return ok


def _delete_managed_avatar_file(url: str | None) -> bool:
    """删除角色头像文件（`/avatars/` 前缀）。True = 已清理干净（含本就不存在）。"""
    return _delete_managed_file(url, "/avatars/", "头像文件")


class ChatRequest(BaseModel):
    message: str
    # 多人群聊（E8）：true 时其他人可能插嘴。
    # **默认 False** —— 不开群聊时行为和之前完全一致。
    group: bool = False
    # 活动邀请（E11）：true 时她可能顺势约你出去。
    # **默认 False** —— 不开时和之前完全一致。
    activity_invite: bool = False


class SwitchCharacterRequest(BaseModel):
    character_id: str


class CharacterCreateRequest(BaseModel):
    keyword: str
    name: str | None = None


# 健康检查（Docker / 负载均衡用）
@app.get("/health")
def health():
    """健康检查。

    `rag` 段暴露向量库状态 —— 隔离事件必须能在外部看到，
    不能只躺在日志里（实测曾有 6 次误隔离几个月无人发现）。

    `tick` 段暴露后台世界调度器状态（2026-10-23 加）——
    `RUN_BACKGROUND_TICK=0` 时调度器**静默不启动**，只有一行 INFO 日志。
    我曾因此三天没发现本地 tick 从没跑过，而世界演化/梦境/NPC 互动全挂在它上面。
    所以这里必须能一眼看出"这个环境到底开没开"。

    `oauth` 段（2026-11-06）：`OAUTH_MODE=mock` 会让**任何人用假身份直接登录**，
    生产误开等于认证被绕过。必须外部可见，不能只躺在启动日志里。
    """
    providers = oauth_module.configured_providers()
    return {
        "status": "ok",
        "rag": memory_rag.health_snapshot(),
        "tick": tick_status(),
        "oauth": {
            "mode": oauth_module.oauth_mode(),
            "enabled": [p["provider"] for p in providers if p["enabled"]],
            "mock_allows_anyone": oauth_module.oauth_mode() == "mock",
        },
    }


class RagRebuildRequest(BaseModel):
    """重建向量库索引。不传 user_id/character_id 就是全量重建。"""
    user_id: int | None = None
    character_id: str | None = None


@app.get("/admin/proactive-stats")
def get_proactive_stats(user = Depends(require_admin)):
    """主动性功能的触发统计（管理员）—— 频率调参的依据。

    这三个功能的频率参数（E7 来电 30%/小时、E8 插嘴 25%/轮、
    E11 邀请 25%/轮 + 好感度门槛）**都只有理论值，从没基于真实数据定过**。
    详见 `docs/superpowers/plans/2026-10-22-next-steps.md`。

    数据落在 `data/proactive_stats.json`（**不是** `system_config` ——
    那是配置，这是计数，频率和风险都不同）。
    """
    return {
        "stats": proactive_stats.snapshot(),
        "summary": proactive_stats.summary_lines(),
    }


@app.post("/admin/rag/rebuild")
def rebuild_rag_index(req: RagRebuildRequest, user = Depends(require_admin)):
    """按真源重建向量库索引（管理员）。

    **这不是"恢复数据"** —— 数据从来没丢，一直在 `data/memories/*.rag.json` 里。
    向量库被隔离/清空后检索能力会下降，这个接口把索引重新建起来。

    不传参数 = 全量重建（扫所有 `.rag.json`）。
    """
    mc = MemoryCenter()
    if req.user_id is not None and req.character_id:
        try:
            counts = mc.rebuild_rag_index(req.user_id, req.character_id)
        except (Exception, SystemExit) as e:  # noqa: BLE001
            raise HTTPException(status_code=500, detail=f"重建失败：{e}")
        return {"message": "索引已重建", "target": f"u{req.user_id}/{req.character_id}",
                "indexed": counts}

    result = mc.rebuild_all_rag_indexes()
    msg = f"已重建 {result['characters']} 个角色的索引"
    if result["errors"]:
        msg += f"，{len(result['errors'])} 个失败"
    return {"message": msg, **result}


# 聊天接口
@app.post("/chat")
@with_memory_scope
def chat(req: ChatRequest, user = Depends(require_chat_quota), db = Depends(get_db)):
    """分层降级：关键路径(文件IO/Prompt/DeepSeek/记忆)失败返回 error；
    非关键 agent(事件/剧情/RAG/画像/好感度/状态/向量同步)失败静默跳过。

    `@with_memory_scope`：这个端点会把同一份记忆文件 load→改→save 8-10 次，
    scope 让它们共享同一个 dict（消掉"旧快照覆盖新写入"的 lost update 类问题，
    也省掉重复读盘）。本端点是**同步** `def`，整段跑在同一个线程里，
    ContextVar 全程可见 —— 可以安全启用。
    """
    try:
        user_input = req.message

        # --- 关键路径：加载数据（带兜底）---
        try:
            character = mc.load_user_current_character(user.id)
            char_id = character["id"]
            _check_character_access(character, user)
        except Exception as e:
            logger.error("[chat] 加载角色失败: %s", e)
            return {"error": "角色数据异常，请刷新后重试"}

        messages = _safe("加载聊天历史", lambda: memory.load_memory(user.id, char_id), default=[]) or []
        mem = _safe("加载记忆", lambda: mc.load_memory(user.id, char_id), default={}) or {}
        world = _safe("加载世界观", lambda: mc.load_user_current_world(user.id), default=None)
        world_id = world.get("id") if world else None

        # --- 非关键 agent：世界事件 / 剧情（失败跳过）---
        _safe("世界事件tick", lambda: world_event_agent.tick(mc, user.id, character, world))

        def _story_block():
            story_agent.check_stories(mc, user.id, character, world)
            memory_data = mc.load_memory(user.id, char_id)
            memory_data = story_agent.sync_stories_to_state(memory_data)
            mc.save_memory(user.id, char_id, memory_data)
            _sync_story_to_rag(user.id, char_id, mc, world_id)

        _safe("剧情推进", _story_block)

        # 角色状态（剧情降级后重新读，读不到就用空）
        memory_data = _safe("加载记忆(状态)", lambda: mc.load_memory(user.id, char_id), default={}) or {}
        # E11 闭环：约定到点 → 转 done + 落记忆（和 /chat/stream 同一套懒结算）
        memory_data = _safe(
            "活动约定结算",
            lambda: _settle_activity_due(mc, user.id, char_id, memory_data),
            default=memory_data,
        ) or memory_data
        current_state = memory_data.get("character_state", {})

        # --- 构建 Prompt（关键）---
        try:
            _ws_mode = mc.get_user_world_mode(user.id)
            world_state_data = _safe(
                "世界状态",
                lambda: mc.load_world_state(world.get("id"), user.id, _ws_mode) if world else None,
                default=None,
            )
            npc_social = _safe(
                "NPC社交上下文",
                lambda: interaction_agent.build_social_prompt_for_character(
                    char_id, mc, world_state_data, world.get("id") if world else None, user.id, _ws_mode
                ),
                default=None,
            )

            # RAG 检索（非关键，失败用空）
            recalled_collections = _safe(
                "记忆范围识别",
                lambda: recall_agent.detect_memory_scope(user_input, char_id),
                default=[],
            ) or []
            retrieved = _safe(
                "RAG检索",
                lambda: memory_rag.retrieve_memories(
                    user.id, char_id, user_input, top_k=10, world_id=world_id,
                    collections=recalled_collections,
                ),
                default=[],
            ) or []

            system_prompt = prompt.build_system_prompt(
                character_id=char_id,
                memory_data=mem,
                world=world,
                messages=messages,
                world_state=world_state_data,
                npc_social_context=npc_social,
                retrieved_memories=retrieved,
            )
        except Exception as e:
            logger.error("[chat] 构建 Prompt 失败: %s", e)
            return {"error": "对话上下文构建失败，请重试"}

        if messages and messages[0]["role"] == "system":
            messages[0]["content"] = system_prompt
        else:
            messages.insert(0, {
                "role": "system",
                "content": system_prompt
            })

        # --- 非关键 agent：统一状态更新（画像+好感度+状态）+ RAG同步（失败跳过）---
        def _unified_block():
            mc.update_state_unified(user.id, char_id, user_input, world)
            _sync_profile_to_rag(user.id, char_id, mc, world_id)
            _sync_relationship_to_rag(user.id, char_id, mc, world_id)

        _safe("统一状态更新", _unified_block)

        messages.append({
            "role": "user",
            "content": user_input
        })

        # --- 关键路径：DeepSeek 主回复 ---
        try:
            response = retry_sync(
                lambda: client.chat.completions.create(
                    model="deepseek-chat",
                    messages=messages,
                    temperature=0.9,
                ),
                max_retries=3,
            )
            ai_reply = response.choices[0].message.content
            # 记录用量
            usage = response.usage
            if usage:
                _safe("记录用量", lambda: record_usage(
                    user.id, "chat",
                    tokens_in=usage.prompt_tokens,
                    tokens_out=usage.completion_tokens,
                    db_session=db,
                ))
        except Exception as e:
            logger.error("[chat] DeepSeek 主回复失败: %s", e)
            return {"error": "AI 服务繁忙，请稍后重试"}

        messages.append({
            "role": "assistant",
            "content": ai_reply
        })

        # --- 关键路径：保存 + 记忆提取 ---
        _safe("更新最后聊天时间", lambda: mc.update_last_chat_time(user.id, char_id))
        try:
            memory.save_memory(user.id, char_id, messages)
        except Exception as e:
            logger.error("[chat] 保存聊天历史失败: %s", e)

        # 记忆提取（关键：保证不忘事，但失败不阻断回复）
        def _memory_extract():
            current_memories = mc.get_long_memories_text(user.id, char_id)
            memory_result = memory_agent.extract_memory(user_input, current_memories)
            action = memory_result.get("action", "ignore")
            if action == "add":
                mc.add_long_memory(user.id, char_id, memory_result["memory"])
            elif action == "update":
                mc.update_long_memory(
                    user.id,
                    char_id,
                    memory_result.get("old_memory", ""),
                    memory_result.get("new_memory", "")
                )

        _safe("长期记忆提取", _memory_extract)

        # 梦境懒生成（和 /chat/stream 同一套）：有闸门，通常一次读盘就返回
        _safe("梦境生成", lambda: _ensure_dream_lazy(mc, user.id, char_id, character))

        return {
            "reply": ai_reply,
            "favorability": mc.get_favorability(user.id, char_id)
        }

    except Exception as e:
        # 最后兜底：任何未预期的异常都不返回裸 500
        logger.exception("[chat] 未预期异常: %s", e)
        return {"error": "服务器内部错误，请重试"}


# ============================================================
# SSE 流式聊天（POST /chat/stream）
# ============================================================


#: 性格字段里这些词 → 视为"外向"，插嘴权重加权。
#: 只做关键词命中，不做语义判断 —— 这是点缀信号，不是科学测量。
_HECKLER_EXTROVERT_WORDS = ("外向", "开朗", "活泼", "热情", "健谈", "话多", "社牛", "爱说话")


def _pick_interjection_speaker(mc, world_state, *, user_input: str, main_reply: str,
                               primary_id: str, seed: str):
    """收集加权信号 → 选插嘴者。**信号缺失全部退化为空**，绝不让主链路出问题。

    信号来源（全部已查证存在于数据里）：
    - 候选：NPC 关系矩阵里和主角有关系的人（沿用旧口径）
    - affinity：主角对候选的 favorability（关系矩阵，`{favorability,trust,intimacy}`）
    - relevant：候选的**名字/ID 出现在用户这句话或主回复里**（"聊到谁谁接话"）
    - extrovert：角色 `personality` 命中外向关键词
    - sleeping：`circadian` 深夜 → 全员排除（硬门，和 incoming_call 一致）
    - recent：`npc_registry["recent_hecklers"]`（防连庄）

    为什么 relevant 不用 RAG 结果：实际 `retrieved[i]["collection"]` 只是
    `"long_memory"` 这样的**类型名**，且检索的是当前角色自己的集合 —— 解析不出
    "本轮命中了哪个别的角色"。用文本提及更直接也更可靠。
    """
    from funcation import circadian, group_chat

    registry = ((world_state or {}).get("world_state") or {}).get("npc_registry") or {}
    rels = registry.get("relationships") or {}

    participants = set()
    affinity: dict = {}
    for from_id, targets in rels.items():
        if not isinstance(targets, dict):
            continue
        if from_id == primary_id or primary_id in targets:
            participants.add(from_id)
            for k in targets.keys():
                if k != primary_id:
                    participants.add(k)
        # 主角视角的关系强度（双向都找，取较大的一方）
        if from_id == primary_id:
            for k, rel in targets.items():
                if isinstance(rel, dict):
                    affinity[k] = rel.get("favorability", 50)
        elif primary_id in targets and isinstance(targets[primary_id], dict):
            affinity[from_id] = targets[primary_id].get("favorability", 50)

    if not participants:
        return None

    # 名字/性格映射（一次遍历拿到，避免重复读盘）
    names: dict = {}
    extrovert = set()
    try:
        for c in mc.get_all_characters() or []:
            if not isinstance(c, dict) or not c.get("id"):
                continue
            cid = str(c["id"])
            names[cid] = str(c.get("name") or cid)
            personality = str(c.get("personality") or "")
            if any(w in personality for w in _HECKLER_EXTROVERT_WORDS):
                extrovert.add(cid)
    except Exception:  # noqa: BLE001
        pass

    # 内容相关：候选的名字或 ID 出现在这一轮的话里
    haystack = f"{user_input}\n{main_reply}"
    relevant = {
        cid for cid in participants
        if (names.get(cid) and names[cid] in haystack) or (cid and cid in haystack)
    }

    # 深夜硬门：复用 circadian 单一真源（不自己判小时）
    try:
        sleeping = list(participants) if circadian.current_phase(datetime.now().hour).late_night else []
    except Exception:  # noqa: BLE001
        sleeping = []

    recent = registry.get("recent_hecklers") or []

    plan = group_chat.plan_group_with_signals(
        sorted(participants), primary_id=primary_id, seed=seed,
        affinity=affinity, relevant=relevant, extrovert=extrovert,
        recent=recent, sleeping=sleeping,
    )
    return plan.hecklers[0] if plan.hecklers else None


def _remember_heckler(mc, world_id, user_id: int, pick: str) -> None:
    """记下刚插过嘴的人（防连庄）。**重读再只改自己字段**，避免覆盖并发写入。

    best-effort：失败只记日志，绝不影响主链路。
    """
    try:
        mode = mc.get_user_world_mode(user_id)
        ws = mc.load_world_state(world_id, user_id, mode)
        registry = (ws.get("world_state") or {}).setdefault("npc_registry", {})
        # 去重 + 保留最近 3 个（新的排最前）
        recent = [x for x in (registry.get("recent_hecklers") or []) if x != pick]
        registry["recent_hecklers"] = [pick] + recent[:2]
        ws["world_state"]["npc_registry"] = registry
        mc.save_world_state(world_id, ws, user_id, mode)
    except Exception as e:  # noqa: BLE001
        logger.warning("[chat/stream] 记录最近插话者失败（不影响主链路）: %s", e)


async def _make_interjection(*, mc, user_id: int, primary_id: str, primary_name: str,
                             user_input: str, main_reply: str):
    """E8 群聊：生成一句"别人插嘴"。

    **失败返回 None 且不抛** —— 插嘴是点缀，不该让整轮对话失败。
    多一次 LLM 调用（约 25% 概率才发生），不增加首 token 延迟。
    """
    from funcation import group_chat

    # 候选 = 和主角有关系的其他角色（来自 NPC 社交上下文，不引新接口）
    try:
        # seed 用**消息内容的 hash**，不用分钟：
        # 分钟粒度会让同一分钟内连发的几条消息共享同一判定
        # （要么全插嘴要么全不插），而按内容至少"不同的话不同结果"。
        seed = f"{user_id}|{primary_id}|{_stable_hash(user_input)}"
        if not group_chat.should_heckle(seed):
            return None

        world_id = None
        try:
            _world = mc.load_user_current_world(user_id)
            world_id = _world.get("id") if isinstance(_world, dict) else None
        except Exception:  # noqa: BLE001
            world_id = None

        world_state = None
        if world_id:
            world_state = mc.load_world_state(world_id, user_id, mc.get_user_world_mode(user_id))

        # 选谁插嘴：把加权信号收集委托给纯函数（可单测），这里只喂数据。
        pick = _pick_interjection_speaker(
            mc, world_state, user_input=user_input, main_reply=main_reply,
            primary_id=primary_id, seed=seed,
        )
        if not pick:
            return None

        names = {}
        for c in mc.get_all_characters() or []:
            if isinstance(c, dict) and c.get("id"):
                names[str(c["id"])] = str(c.get("name") or c["id"])
        heckler_name = names.get(pick, pick)

        profile = next(
            (c for c in (mc.get_all_characters() or [])
             if isinstance(c, dict) and c.get("id") == pick),
            {},
        )
        prompt = (
            f"你是群聊里的一个角色，叫{heckler_name}。\n"
            f"人设：{(profile or {}).get('personality', '') or (profile or {}).get('description', '')}\n\n"
            f"用户刚说：{user_input}\n"
            f"{primary_name}刚回到：{main_reply}\n\n"
            "请你**插一句嘴**。要求：\n"
            "1 只能说一句话（20 字以内）\n"
            "2 符合你的人设和说话风格\n"
            "3 像真人群里接话，不要客套、不要总结、不要@人\n"
            "4 直接输出那句话，不要引号、不要解释"
        )

        def _gen():
            resp = client.chat.completions.create(
                model="deepseek-chat",
                messages=[{"role": "user", "content": prompt}],
                temperature=1.0,
                max_tokens=80,
            )
            return (resp.choices[0].message.content or "").strip()

        # ⚠️ 必须在这里自己拿 loop：`loop` 是 chat_stream 的局部变量，
        # 提到模块级函数后就看不见了（踩过：name 'loop' is not defined）。
        loop = asyncio.get_running_loop()
        text = await loop.run_in_executor(None, _gen)
        text = text.strip().strip('"').strip('"').strip("'").strip()
        if not text or len(text) > 60:
            return None

        # 只有在插嘴**真的发出去**之后才记 recent —— 生成失败不该占用"刚说过"的名额
        if world_id:
            _remember_heckler(mc, world_id, user_id, pick)
        return {"speaker": pick, "name": heckler_name, "text": text}
    except Exception as e:  # noqa: BLE001
        logger.warning("[chat/stream] 群聊插嘴失败（不影响主链路）: %s", e)
        return None


def _stable_hash(text: str) -> str:
    """内容的稳定 hash（FNV-1a hex）。同内容同结果，不同内容基本不同。"""
    h = 2166136261
    for ch in text or "":
        h ^= ord(ch)
        h = (h * 16777619) & 0xFFFFFFFF
    return format(h, "08x")


def _ensure_dream_lazy(mc, user_id: int, char_id: str, character: dict) -> None:
    """聊天后**懒生成**一场梦（不依赖后台 tick）。**绝不抛**。

    tick 在本地/CI 是关的（`RUN_BACKGROUND_TICK=0`），只挂 tick 的话梦永远不出现。
    `dream_agent` 内部有闸门（一天一场 / 不叠加 / 有新素材才生成）和非阻塞生成锁，
    这里只负责给它一个**一定会被调到**的时机。

    梦**次日**才会被 `/proactive` 投递（`dream_agent.is_ready_to_deliver`），
    所以"聊天后生成"不会让用户几分钟后收到"我昨晚梦到……"。
    """
    from funcation import dream_agent

    try:
        dream_agent.ensure_dream_pending(mc, user_id, char_id, character)
    except (Exception, SystemExit) as e:  # noqa: BLE001 - 挂在聊天主链路后面
        logger.warning("[dream] 懒生成失败（不影响聊天）: %s", e)


def _settle_activity_due(mc, user_id: int, char_id: str, mem: dict) -> dict:
    """活动约定到点了 → 转成 `done` 并落一条长期记忆。**绝不抛**。

    **懒结算**（不依赖后台 tick）：每次聊天开头顺手结算一次，
    所以 tick 没开的环境也不会卡在"约好了但永远没去"。
    绝大多数情况 `settle_due` 返回 None，零 IO。

    返回最新的 memory dict；结算失败就返回原样（下次聊天重试）。
    """
    from funcation import activity_invite as ai

    if not ai.settle_due(mem):
        return mem
    try:
        # 重读：`mem` 是请求开头加载的，可能已经被并发的后台 agent 改过
        fresh = mc.load_memory(user_id, char_id)
        due = ai.settle_due(fresh)
        if not due:
            return fresh
        fresh["activity_invitation"] = {
            **(fresh.get("activity_invitation") or {}),
            **due["record"],
        }
        mc.save_memory(user_id, char_id, fresh)
        # 先落真源（.rag.json）再建索引，且写失败不能影响聊天 —— add_long_memory 内部已保证
        if due.get("memory_text"):
            mc.add_long_memory(user_id, char_id, due["memory_text"])
        logger.info("[activity] 约定已结算为 done：%s", fresh["activity_invitation"].get("activity"))
        return fresh
    except Exception as e:  # noqa: BLE001
        logger.warning("[activity] 约定结算失败（下次聊天重试）: %s", e)
        return mem


async def _make_activity_invitation(*, mc, user_id: int, primary_id: str, primary_name: str,
                                    user_input: str, main_reply: str):
    """E11：她主动约你出去（生成邀请内容）。

    **失败返回 None 且不抛** —— 邀请是增进，不该让整轮对话失败。
    纯函数先决策（不花 token），命中才调 LLM。
    """
    from funcation import activity_invite as ai

    mem = mc.load_memory(user_id, primary_id)
    # seed 用内容 hash（同 E8：分钟粒度会让同一分钟内连发的消息共享判定）
    decision = ai.should_invite(mem, seed=f"{user_id}|{primary_id}|{_stable_hash(user_input)}")
    if not decision.invite:
        return None

    # 埋点：触发一次邀请（频率调参的依据，见 docs/superpowers/plans/2026-10-22-next-steps.md）
    proactive_stats.record("activity_invitation", "triggered")

    character = mc.load_user_current_character(user_id) or {}
    persona = character.get("personality", "") or character.get("description", "")

    prompt = (
        f"你是{primary_name}。人设：{persona}\n\n"
        f"用户刚说：{user_input}\n"
        f"你刚回到：{main_reply}\n\n"
        "请你**顺势约用户出去一次**。只输出 JSON，不要任何解释：\n"
        '{"activity": "活动名（10字内）", "message": "你说的一句话（40字内）", '
        '"when_hours": 24}\n'
        "要求：\n"
        "1 活动要具体（如「周末的电影」「傍晚的河堤」），别写「出去玩」这种空话\n"
        "2 语气符合人设，像真人开口约人，不要客套\n"
        "3 message 里不要出现 @ 或引号\n"
        "4 when_hours 是**从现在起多少小时后去**（整数，1-72），"
        "必须和活动描述对得上（说「傍晚」就填 6 左右，说「周末」就填 40 左右）"
    )

    def _gen():
        resp = client.chat.completions.create(
            model="deepseek-chat",
            messages=[{"role": "user", "content": prompt}],
            temperature=1.1,
            max_tokens=140,
        )
        return (resp.choices[0].message.content or "").strip()

    try:
        loop = asyncio.get_running_loop()
        raw = await loop.run_in_executor(None, _gen)
        # LLM 可能返回带 ```json 包裹或多余文字，抠出第一个 {...}
        start, end = raw.find("{"), raw.rfind("}")
        if start < 0 or end <= start:
            return None
        payload = ai.clean_invitation_payload(json.loads(raw[start:end + 1]))
        if not payload:
            return None
        payload["by"] = primary_id
        return payload
    except Exception as e:  # noqa: BLE001
        logger.warning("[activity] 邀请生成失败: %s", e)
        return None


@app.post("/chat/stream")
@with_memory_scope
async def chat_stream(req: ChatRequest, user=Depends(require_chat_quota), db=Depends(get_db)):
    """流式聊天：主回复逐 token 推送（SSE），非关键 agent 后台异步执行。

    事件格式:
        data: {"token":"你"}       — 单个 token
        data: {"done":true,"favorability":75}  — 完成
        data: {"error":"..."}      — 错误
    """
    loop = asyncio.get_event_loop()
    user_input = req.message

    # ── Phase 1: 关键路径 — 加载数据 ──
    try:
        character = await loop.run_in_executor(
            None, lambda: mc.load_user_current_character(user.id)
        )
        char_id = character["id"]
        _check_character_access(character, user)
        # E8：说话者名字（单聊模式下就是主角名；群聊插嘴另有其人）
        speaker_name = character.get("name", char_id)
    except Exception as e:
        logger.error("[chat/stream] 加载角色失败: %s", e)

        async def _err_gen():
            yield f"data: {json.dumps({'error': '角色数据异常，请刷新后重试'})}\n\n"

        return StreamingResponse(_err_gen(), media_type="text/event-stream")

    # ── Phase 1+2: 关键路径 — 加载数据 + 构建 Prompt（按依赖图并发） ──
    #
    # 依赖图：
    #   轮 1：messages | mem | world | recalled  ← 4 个任务无相互依赖，同时跑
    #         （recalled = recall_agent LLM 调用 ~300ms，是这一轮的瓶颈；
    #           IO 可被它的延迟完全吸收）
    #   轮 2：world_state | retrieved            ← world_state 依赖 world，
    #                                              retrieved 依赖 recalled+world_id
    #   轮 3：npc_social                         ← 依赖 world_state + char_id
    #   轮 4：build_system_prompt                ← 依赖以上全部
    try:
        # ── 轮 1 ──
        # recall_agent 改为：先 peek 缓存（同步几 ms），未命中则用 FALLBACK 跑 RAG
        # 不阻塞首 token，LLM 调用放后台 warm 缓存供下一轮。
        # ⚠️ 这里必须用 `copy_context().run` 包一层：
        # `run_in_executor` **不继承** ContextVar，直接把 fn 丢进线程池的话，
        # 线程里看不到上面的 memory_scope —— 于是变成"事件循环里走缓存、
        # 线程池里读盘"，两边各拿一个 dict 对象，互相覆盖（比不用缓存更糟）。
        # `copy_context()` 捕获当前 context（含 scope 的 dict 对象），
        # 线程里对同一个 dict 的读写对事件循环可见。
        in_executor = lambda fn: loop.run_in_executor(None, contextvars.copy_context().run, fn)
        recalled = recall_agent.peek_cached_scope(user_input, char_id)
        if recalled is None:
            recalled = list(recall_agent.FALLBACK_COLLECTIONS)
            # 后台调 LLM 写缓存：run_in_executor 一调用就在 loop 里跑了，
            # 不 await 即 fire-and-forget。warm_cache_async 内部吞所有异常，
            # 所以即使 Future 没人 await 也不会冒出 "Future exception was never retrieved" 警告。
            loop.run_in_executor(
                None,
                lambda: recall_agent.warm_cache_async(user_input, char_id),
            )

        messages, mem, world = await asyncio.gather(
            in_executor(lambda: _safe("加载聊天历史", lambda: memory.load_memory(user.id, char_id), default=[]) or []),
            in_executor(lambda: _safe("加载记忆", lambda: mc.load_memory(user.id, char_id), default={}) or {}),
            in_executor(lambda: _safe("加载世界观", lambda: mc.load_user_current_world(user.id), default=None)),
        )
        world_id = world.get("id") if world else None
        _ws_mode = mc.get_user_world_mode(user.id)

        # E11 闭环：约定到点 → 转 done + 落一条长期记忆（懒结算，不依赖后台 tick）。
        # **必须在 build_system_prompt 之前** —— 否则这一轮她还会说"约好了要去"。
        mem = await in_executor(lambda: _safe(
            "活动约定结算",
            lambda: _settle_activity_due(mc, user.id, char_id, mem),
            default=mem,
        )) or mem

        # ── 轮 2 ──
        world_state_data, retrieved = await asyncio.gather(
            in_executor(lambda: _safe("世界状态",
                                      lambda: mc.load_world_state(world.get("id"), user.id, _ws_mode) if world else None,
                                      default=None)),
            in_executor(lambda: _safe(
                "RAG检索",
                lambda: memory_rag.retrieve_memories(
                    user.id, char_id, user_input, top_k=10, world_id=world_id,
                    collections=recalled,
                ),
                default=[],
            ) or []),
        )

        # ── 轮 3 ──
        npc_social = await in_executor(lambda: _safe(
            "NPC社交上下文",
            lambda: interaction_agent.build_social_prompt_for_character(
                char_id, mc, world_state_data, world.get("id") if world else None, user.id, _ws_mode
            ),
            default=None,
        ))

        # ── 轮 4 ──
        system_prompt = await in_executor(lambda: prompt.build_system_prompt(
            character_id=char_id,
            memory_data=mem,
            world=world,
            messages=messages,
            world_state=world_state_data,
            npc_social_context=npc_social,
            retrieved_memories=retrieved,
        ))
    except Exception as e:
        logger.error("[chat/stream] 构建 Prompt 失败: %s", e)

        async def _err_gen2():
            yield f"data: {json.dumps({'error': '对话上下文构建失败，请重试'})}\n\n"

        return StreamingResponse(_err_gen2(), media_type="text/event-stream")

    if messages and messages[0]["role"] == "system":
        messages[0]["content"] = system_prompt
    else:
        messages.insert(0, {"role": "system", "content": system_prompt})

    messages.append({"role": "user", "content": user_input})

    # ── Phase 3: 启动后台非关键 agent ──
    async def _bg_agents():
        """后台异步执行：世界事件 / 剧情 / 统一状态更新 + RAG 同步"""
        try:
            await loop.run_in_executor(
                None,
                lambda: _safe("世界事件tick",
                              lambda: world_event_agent.tick(mc, user.id, character, world)),
            )
        except Exception:
            pass
        try:
            await loop.run_in_executor(
                None,
                lambda: _safe("剧情推进", lambda: (
                    story_agent.check_story(mc, user.id, character, world),
                    _updated := mc.load_memory(user.id, char_id),
                    _updated := story_agent.sync_story_to_state(_updated),
                    mc.save_memory(user.id, char_id, _updated),
                    _sync_story_to_rag(user.id, char_id, mc, world_id),
                )),
            )
        except Exception:
            pass
        try:

            def _unified_with_rag():
                mc.update_state_unified(user.id, char_id, user_input, world)
                _sync_profile_to_rag(user.id, char_id, mc, world_id)
                _sync_relationship_to_rag(user.id, char_id, mc, world_id)

            await loop.run_in_executor(
                None,
                lambda: _safe("统一状态更新", _unified_with_rag),
            )
        except Exception:
            pass

    bg_task = asyncio.create_task(_bg_agents())

    # ── Phase 4: SSE 流式生成 ──
    #
    # 流水线设计（避免轮询，让 token 真正即时下发）：
    # _stream_producer 在独立线程跑 DeepSeek streaming，每拿到一个 token 就通过
    # loop.call_soon_threadsafe 把它 put 进 asyncio.Queue；_stream_generator 协程
    # await queue.get() 真正阻塞唤醒，没有 sleep 轮询。

    token_queue: asyncio.Queue = asyncio.Queue()

    def _stream_producer():
        """在独立线程中调用 DeepSeek streaming，将 token 投递到事件循环的 asyncio.Queue。"""
        try:
            stream = client.chat.completions.create(
                model="deepseek-chat",
                messages=messages,
                temperature=0.9,
                stream=True,
            )
            for chunk in stream:
                if chunk.choices and chunk.choices[0].delta.content:
                    loop.call_soon_threadsafe(
                        token_queue.put_nowait, ("token", chunk.choices[0].delta.content)
                    )
            loop.call_soon_threadsafe(token_queue.put_nowait, ("done", None))
        except Exception as exc:
            loop.call_soon_threadsafe(token_queue.put_nowait, ("error", str(exc)))

    async def _post_process(full_reply: str, breaks: list[int]):
        """SSE 关闭后在后台跑：保存历史 + 记忆提取 + 记录用量 + 等待 bg_agents。

        前端在 done 那一刻就拿到 favorability，loading 立刻消失；不阻塞 SSE 关闭。

        `breaks` 是分段断点在全文里的字符偏移。存进历史，前端刷新时才能把
        "连发三条"还原成三条 —— 否则一刷新就合并成一条（2026-12-01 修）。
        """
        messages.append({"role": "assistant", "content": full_reply, "breaks": breaks})
        try:
            await loop.run_in_executor(
                None,
                lambda: (
                    mc.update_last_chat_time(user.id, char_id),
                    memory.save_memory(user.id, char_id, messages),
                ),
            )
        except Exception as e:
            logger.warning("[chat/stream] 保存历史失败: %s", e)

        def _memory_extraction():
            current_memories = mc.get_long_memories_text(user.id, char_id)
            mr = memory_agent.extract_memory(user_input, current_memories)
            action = mr.get("action", "ignore")
            if action == "add":
                mc.add_long_memory(user.id, char_id, mr["memory"])
            elif action == "update":
                mc.update_long_memory(
                    user.id, char_id,
                    mr.get("old_memory", ""),
                    mr.get("new_memory", ""),
                )

        await loop.run_in_executor(
            None, lambda: _safe("长期记忆提取", _memory_extraction)
        )
        # record_usage 需要独立 Session：_post_process 在 SSE 关闭后异步跑，
        # 此时 FastAPI 已关闭请求的 db session，所以这里打开一个短期新 session。
        await loop.run_in_executor(
            None,
            lambda: _safe("记录用量", lambda: _record_usage_stream(user.id)),
        )
        try:
            await asyncio.wait_for(bg_task, timeout=5.0)
        except asyncio.TimeoutError:
            logger.warning("[chat/stream] 后台 agent 未在 5s 内完成，已跳过")

        # 梦境懒生成：放在**最后** —— 前面都是主链路，梦没生成不影响这轮对话。
        # 有闸门（一天一场/不叠加/有新素材），绝大多数情况是一次纯读盘就返回。
        await loop.run_in_executor(
            None,
            lambda: _safe("梦境生成", lambda: _ensure_dream_lazy(mc, user.id, char_id, character)),
        )

    async def _stream_generator():
        # 记忆回响（E3）：在 token 之前把"这轮参考了哪些记忆"发出去，
        # 用户看到角色开始打字时标记就已经在了。
        # **空列表也发** —— 前端据此区分"这次没参考记忆"和"还没收到"。
        yield f"data: {json.dumps({'memories': memory_echo.pick_echoes(retrieved)}, ensure_ascii=False)}\n\n"

        full_reply = ""
        # 分段：让回复像真人一样分几条发（见 funcation/reply_segmenter.py）。
        # 只切**展示**，`full_reply` 与落库的历史仍是完整文本。
        segmenter = reply_segmenter.ReplySegmenter(
            min_chars=_cfg_int("chat.segment_min_chars", reply_segmenter.DEFAULT_MIN_CHARS),
            max_segments=_cfg_int("chat.segment_max", reply_segmenter.DEFAULT_MAX_SEGMENTS),
        )
        stream_thread = threading.Thread(target=_stream_producer, daemon=True)
        stream_thread.start()

        # 真正阻塞等待 token，不轮询
        while True:
            msg_type, data = await token_queue.get()
            if msg_type == "token":
                full_reply += data
                # E8 群聊：带上说话者。**单聊模式下也带**（前端按开关决定显不显示），
                # 这样事件结构一致，不用让前端猜测"这次有没有 speaker 字段"。
                #
                # 分段：一块 token 可能被切成"前半 / 断点 / 后半"三段 ——
                # 断点前后的字必须分别落到两个气泡里，所以按事件逐条下发。
                for kind, payload in segmenter.feed(data):
                    if kind == reply_segmenter.EVENT_BREAK:
                        yield f"data: {json.dumps({'break': True}, ensure_ascii=False)}\n\n"
                        # 只在"我们已经追上模型"时才真的停一下 —— 队列里还压着 token
                        # 说明模型本身就更慢，再睡只是白白拖长总时长。
                        if token_queue.empty():
                            await asyncio.sleep(SEGMENT_GAP_SEC)
                    else:
                        yield f"data: {json.dumps({'token': payload, 'speaker': char_id, 'speaker_name': speaker_name}, ensure_ascii=False)}\n\n"
            elif msg_type == "done":
                break
            elif msg_type == "error":
                logger.error("[chat/stream] DeepSeek 流式失败: %s", data)
                yield f"data: {json.dumps({'error': 'AI 服务繁忙，请稍后重试'})}\n\n"
                # 错误也要把 bg_task 收尾，不然会泄漏
                asyncio.create_task(_drain_bg_task(bg_task))
                return

        # 发送 done + favorability，然后立即关闭 SSE。后处理放后台跑。
        favorability = await loop.run_in_executor(
            None, lambda: mc.get_favorability(user.id, char_id)
        )
        yield f"data: {json.dumps({'done': True, 'favorability': favorability})}\n\n"

        # ── E8 群聊插嘴 ──
        # 主答已完整返回、用户已在读，这时追加一句"别人说的话"。
        # **只拼一个额外事件**，和 done 平级 —— 前端把它渲染成独立消息。
        # 失败只记日志：插嘴是点缀，不该影响主链路。
        if getattr(req, "group", False):
            interjection = await _make_interjection(
                mc=mc,
                user_id=user.id,
                primary_id=char_id,
                primary_name=speaker_name,
                user_input=user_input,
                main_reply=full_reply,
            )
            if interjection:
                # 埋点：插嘴一次（25%/轮 是否太吵，要靠这个数说话）
                proactive_stats.record("group_interjection", "triggered")
                yield f"data: {json.dumps({'interjection': interjection}, ensure_ascii=False)}\n\n"

        # ── E11 活动邀请 ──
        # 她主动约你出去。同样在 done 之后追加（用户在读了，不挡首 token）。
        # **必须先落库再发事件** —— 否则用户接受时找不到那条邀请
        # （而且刷新页面会重复弹）。
        if getattr(req, "activity_invite", False):
            invitation = await _make_activity_invitation(
                mc=mc,
                user_id=user.id,
                primary_id=char_id,
                primary_name=speaker_name,
                user_input=user_input,
                main_reply=full_reply,
            )
            if invitation:
                try:
                    _mem = mc.load_memory(user.id, char_id)
                    _mem["activity_invitation"] = {
                        **(_mem.get("activity_invitation") or {}),
                        **invitation,
                        "status": "pending",
                        "created_at": datetime.now().isoformat(),
                    }
                    mc.save_memory(user.id, char_id, _mem)
                except Exception as _e:  # noqa: BLE001
                    logger.warning("[chat/stream] 邀请落库失败: %s", _e)
                payload = dict(invitation)
                payload["status"] = "pending"
                yield f"data: {json.dumps({'invitation': payload}, ensure_ascii=False)}\n\n"

        # 后处理（保存历史/记忆/用量）独立 task 跑，不阻塞 SSE 关闭
        # 末尾的空段前端已丢掉，历史里也别留这个偏移
        stored_breaks = segmenter.storage_breaks(len(full_reply))
        asyncio.create_task(_post_process(full_reply, stored_breaks))

    return StreamingResponse(
        _stream_generator(),
        media_type="text/event-stream",
        headers={
            # 关闭 nginx / 反向代理对 SSE 的缓冲，否则 token 会被攒着批量发
            "X-Accel-Buffering": "no",
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
        },
    )


def _record_usage_stream(user_id: int):
    """为流式聊天记录用量（在独立的短生命周期 DB session 里跑）。"""
    from funcation.auth import SessionLocal
    db2 = SessionLocal()
    try:
        record_usage(user_id, "chat", db_session=db2)
    finally:
        db2.close()


async def _drain_bg_task(bg_task: asyncio.Task):
    """错误路径下也消化 bg_task，避免 'Task was destroyed but it is pending' 警告。"""
    try:
        await asyncio.wait_for(bg_task, timeout=5.0)
    except (asyncio.TimeoutError, Exception):
        pass


# ============================================================
# RAG 同步辅助函数
# ============================================================


def _sync_profile_to_rag(user_id: int, char_id: str, mc: MemoryCenter, world_id: str | None):
    """将当前画像字段同步到 profile 集合（upsert）"""
    profile = mc.get_profile(user_id, char_id)
    field_labels = {"name": "姓名", "city": "城市", "job": "职业", "mood": "情绪"}
    for field, label in field_labels.items():
        value = profile.get(field, "")
        text = f"用户{label}：{value}" if value else f"用户{label}：未知"
        memory_rag.upsert_memory(
            user_id, char_id, "profile", text,
            doc_id=f"u{user_id}_{char_id}_profile_{field}",
            metadata={"field": field, "world_id": world_id or ""},
        )


def _sync_story_to_rag(user_id: int, char_id: str, mc: MemoryCenter, world_id: str | None):
    """将所有活跃剧情同步到 story 集合（upsert 每条故事的概览 + 当前阶段）"""
    mem = mc.load_memory(user_id, char_id)
    stories = mem.get("stories", [])
    if not stories:
        return

    for story in stories:
        if story.get("status") != "active":
            continue
        story_id = story.get("id", "")
        if not story_id:
            continue

        story_type = story.get("type", "main")
        type_label = "主线" if story_type == "main" else "支线"

        # 剧情概览
        overview = f"【{type_label}】{story.get('title', '')}。{story.get('description', '')}"
        memory_rag.upsert_memory(
            user_id, char_id, "story", overview,
            doc_id=f"u{user_id}_{char_id}_story_{story_id}_overview",
            metadata={
                "story_id": story_id,
                "story_type": story_type,
                "world_id": world_id or "",
            },
        )

        # 各阶段
        stages = story.get("stages", [])
        current_stage_idx = story.get("stage", 0)
        for i, stage_text in enumerate(stages):
            prefix = "【当前阶段】" if i == current_stage_idx else ""
            memory_rag.upsert_memory(
                user_id, char_id, "story", f"{prefix}{stage_text}",
                doc_id=f"u{user_id}_{char_id}_story_{story_id}_stage_{i}",
                metadata={
                    "story_id": story_id,
                    "story_type": story_type,
                    "stage_index": i,
                    "is_current": i == current_stage_idx,
                    "world_id": world_id or "",
                },
            )


def _sync_relationship_to_rag(user_id: int, char_id: str, mc: MemoryCenter, world_id: str | None):
    """将当前关系同步到 relationship 集合（upsert）"""
    mem = mc.load_memory(user_id, char_id)
    rel = mem.get("relationship", {})
    level = rel.get("level", "普通")
    reason = rel.get("last_reason", "")
    fav = mem.get("favorability", 50)
    if reason:
        text = f"关系等级：{level}（好感度：{fav}），最近变化原因：{reason}"
    else:
        text = f"关系等级：{level}（好感度：{fav}）"
    memory_rag.upsert_memory(
        user_id, char_id, "relationship", text,
        doc_id=f"u{user_id}_{char_id}_relationship",
        metadata={"level": level, "favorability": fav, "world_id": world_id or ""},
    )


# 获取好感度
@app.get("/favorability")
def favorability(user = Depends(require_auth)):
    char_id = mc.get_user_current_character_id(user.id)
    return {
        "favorability": mc.get_favorability(user.id, char_id)
    }


# 获取用户画像
@app.get("/profile")
def profile(user = Depends(require_auth)):
    char_id = mc.get_user_current_character_id(user.id)
    return {
        "profile": mc.get_profile(user.id, char_id)
    }


# 保存用户画像
@app.post("/profile")
def save_profile(req: ChatRequest, user = Depends(require_approved)):
    char_id = mc.get_user_current_character_id(user.id)
    try:
        profile = json.loads(req.message)
        mem = mc.load_memory(user.id, char_id)
        mem["profile"] = profile
        mc.save_memory(user.id, char_id, mem)
    except:
        pass
    return {
        "message": "保存成功"
    }


# 获取历史记录
@app.get("/history")
def history(user = Depends(require_auth)):
    character = mc.load_user_current_character(user.id)
    messages = memory.load_memory(user.id, character["id"])
    # 分段后一轮可能是 1 user + 3 assistant，写死 [-10:] 只剩 2–3 轮。
    # 按用户轮次切，保证刷新后还能看到前几轮完整对话（2026-12-01 修）。
    return {
        "messages": chat_history.recent_turns(messages)
    }


# 获取记忆
@app.get("/memory")
def get_memory(user = Depends(require_auth)):
    character = mc.load_user_current_character(user.id)
    messages = memory.load_memory(user.id, character["id"])
    user_messages = [
        msg["content"]
        for msg in messages
        if msg["role"] == "user"
    ]
    return {
        "memory": user_messages
    }


# 清空记忆
@app.post("/clear-memory")
def clear_memory(user = Depends(require_approved)):
    character = mc.load_user_current_character(user.id)
    memory.clear_memory(user.id, character["id"])
    return {
        "message": "清空成功"
    }


# 获取角色列表（用户只能看到自己的角色 + 内置角色，管理员看全部）
@app.get("/characters")
def get_characters(user = Depends(require_auth)):
    if user.is_admin:
        return {"characters": mc.get_all_characters()}
    return {
        "characters": mc.get_all_characters(user_id=user.id)
    }


# 切换角色
@app.post("/character/switch")
def switch_character(req: SwitchCharacterRequest, user = Depends(require_approved)):
    character = mc.load_character_by_id(req.character_id)
    _check_character_access(character, user)
    mc.set_user_current_character(user.id, req.character_id)
    return {
        "message": "切换成功"
    }


# 获取世界列表
@app.get("/worlds")
def get_worlds(user = Depends(require_auth)):
    return {
        "worlds": mc.get_all_worlds()
    }


# 切换世界
@app.post("/world/switch")
def switch_world(req: SwitchCharacterRequest, user = Depends(require_approved)):
    mc.set_user_current_world(user.id, req.character_id)
    return {
        "message": "切换成功"
    }


# 获取长期记忆
@app.get("/long-memory")
def get_long_memory(user = Depends(require_auth)):
    char_id = mc.get_user_current_character_id(user.id)
    return {
        "long_memory": mc.get_long_memories(user.id, char_id)
    }


# 获取事件
@app.get("/events")
def get_events(user = Depends(require_auth)):
    char_id = mc.get_user_current_character_id(user.id)
    return {
        "events": mc.get_events(user.id, char_id)
    }


# ============================================================
# 角色日记本（E9）—— 她用第一人称写日记，用户可"偷看"
# ============================================================


@app.get("/diary")
def get_diary(user = Depends(require_approved)):
    """今天的日记（没有就**懒生成**一篇）+ 最近几篇历史。

    **懒生成**而不是接后台 tick：`world_tick_scheduler` 在本地/CI 是禁用的
    （`RUN_BACKGROUND_TICK=0`），接 tick 等于永远看不到日记。
    代价是首次打开要等 1-3 秒（前端有 loading 态）。

    返回 `{"diary": null, "history": []}` 表示她今天没写（素材不足）——
    **不报错**，空和"没写"是不同状态，前端据此显示不同文案。
    """
    char_id = mc.get_user_current_character_id(user.id)
    character = mc.load_user_current_character(user.id) or {}
    memory_data = mc.load_memory(user.id, char_id)

    diary = diary_agent.ensure_diary(mc, user.id, char_id, character, memory_data)
    # ensure_diary 返回 None 可能是"刚生成失败"或"没素材"，
    # 但 memory 里可能已经有（之前生成的）—— 以 memory 为准
    latest = diary or memory_data.get("diary") or None

    return {
        "diary": latest,
        "history": diary_agent.get_diary_history(
            mc.load_memory(user.id, char_id), diary_agent.MAX_DIARY_HISTORY
        ),
    }


# ============================================================
# 数据导出（E11）—— 用户能把自己的数据带走
# ============================================================


@app.get("/export")
def export_my_data(format: str = "markdown", user = Depends(require_approved)):
    """导出**当前用户当前角色**的数据。

    - `format=markdown`（默认）：人读的"纪念册"
    - `format=json`：机器读/备份

    ⚠️ 只导当前用户的当前角色，不导别人的数据。
    ⚠️ 走白名单收集（`funcation/export_data.py`）—— 不把整个 memory dict 倒出去，
    否则 `api_key`/`token` 之类会跟着出去。
    """
    fmt = (format or "markdown").strip().lower()
    if fmt not in ("markdown", "json"):
        raise HTTPException(status_code=400, detail="format 只支持 markdown 或 json")

    char_id = mc.get_user_current_character_id(user.id)
    character = mc.load_user_current_character(user.id) or {}
    char_name = str(character.get("name") or char_id)

    data = export_data.collect_export_data(
        mc, user.id, char_id, character, messages=None
    )
    body = export_data.render_markdown(data) if fmt == "markdown" else export_data.render_json(data)

    stamp = datetime.now().strftime("%Y%m%d")
    filename = f"treeHole-{char_name}-{stamp}.{'md' if fmt == 'markdown' else 'json'}"
    # 文件名可能有中文/空格，按 RFC 5987 做 filename*（否则下载名会乱码）
    quoted = quote(filename)
    return Response(
        content=body,
        media_type="text/markdown; charset=utf-8" if fmt == "markdown" else "application/json; charset=utf-8",
        headers={
            "Content-Disposition": f"attachment; filename=\"export.{('md' if fmt == 'markdown' else 'json')}\"; filename*=UTF-8''{quoted}",
        },
    )


# ============================================================
# 新增：角色信息
# ============================================================


# 获取当前角色详情
@app.get("/character/current")
def get_current_character(user = Depends(require_auth)):
    """获取当前角色的完整静态定义"""
    character = mc.load_user_current_character(user.id)
    _check_character_access(character, user)
    return {
        "character": character
    }


# 上传角色头像
@app.post("/character/avatar")
async def upload_character_avatar(file: UploadFile = File(...), user = Depends(require_approved)):
    """上传当前角色的头像图片"""
    char_id = mc.get_user_current_character_id(user.id)

    # 校验角色访问权限
    character = mc.load_user_current_character(user.id)
    _check_character_access(character, user)

    # 校验文件类型
    allowed_types = {"image/png", "image/jpeg", "image/gif", "image/webp"}
    if file.content_type not in allowed_types:
        return {"error": f"不支持的文件类型: {file.content_type}，仅支持 PNG/JPG/GIF/WebP"}

    # 生成唯一文件名
    ext = file.filename.split(".")[-1] if "." in (file.filename or "") else "png"
    filename = f"{char_id}_{uuid.uuid4().hex[:8]}.{ext}"
    filepath = os.path.join(AVATARS_DIR, filename)

    # 保存文件
    with open(filepath, "wb") as f:
        shutil.copyfileobj(file.file, f)

    # 更新角色定义中的 avatar 字段（character 已在 line 825 加载）
    character["avatar"] = f"/avatars/{filename}"
    mc.save_character(character)

    return {"message": "头像上传成功", "avatar": character["avatar"]}


# ============================================================
# 3D 角色模型（VRM / glTF）
# ============================================================


class Model3DConfigRequest(BaseModel):
    """3D 模型配置（全部可选，只覆盖传入的字段）"""
    url: str | None = None
    format: str | None = None
    enabled: bool | None = None
    scale: float | None = None
    rotation_y: float | None = None
    position: dict[str, float] | None = None
    camera_distance: float | None = None
    camera_height: float | None = None
    camera_fov: float | None = None
    default_expression: str | None = None
    auto_rotate: bool | None = None
    background: str | None = None
    mmd: dict[str, Any] | None = None


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


# 获取角色 3D 模型配置
@app.get("/character/model")
def get_character_model(character_id: str | None = None, user = Depends(require_auth)):
    """读取角色的 3D 模型配置（未配置时 model3d 为 null，前端回退 2D 头像）"""
    character = _load_owned_character(user, character_id)
    raw = character.get("model3d")
    config = None
    if isinstance(raw, dict) and raw.get("url"):
        try:
            config = model3d.normalize_config(raw)
        except ValueError:
            config = None
    return {
        "character_id": character.get("id"),
        "model3d": config,
        "supported_expressions": list(model3d.SUPPORTED_EXPRESSIONS),
        "max_size_mb": model3d.max_model_bytes() // (1024 * 1024),
    }


# 上传 3D 模型文件（.vrm / .glb / .gltf）
@app.post("/character/model")
async def upload_character_model(
    file: UploadFile = File(...),
    character_id: str | None = None,
    user = Depends(require_approved),
):
    """上传角色的 3D 模型文件并绑定到角色。

    先落临时文件再校验（避免非法文件占位），校验通过后原子改名；
    旧模型文件若由本服务托管则一并清理。
    """
    character = _load_owned_character(user, character_id)

    os.makedirs(MODELS_DIR, exist_ok=True)
    tmp_path = os.path.join(MODELS_DIR, f".upload_{uuid.uuid4().hex}.part")
    try:
        with open(tmp_path, "wb") as f:
            shutil.copyfileobj(file.file, f)
        size = os.path.getsize(tmp_path)
        try:
            ext, fmt = model3d.validate_upload(file.filename, size)
            if model3d.is_mmd_format(fmt):
                raise ValueError("MMD 模型请走 /character/model/mmd，需同时上传贴图和动作资源")
        except ValueError as e:
            return {"error": str(e)}

        filename = model3d.build_model_filename(character["id"], ext, uuid.uuid4().hex[:8])
        final_path = os.path.join(MODELS_DIR, filename)
        os.replace(tmp_path, final_path)
    finally:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except (Exception, SystemExit):  # noqa: BLE001 - 临时文件清理 best-effort
                pass

    old = character.get("model3d") if isinstance(character.get("model3d"), dict) else {}
    if old.get("url") != f"/models/{filename}":
        _delete_managed_model_assets(old)

    config = model3d.build_default_config(f"/models/{filename}", fmt, updated_at=_now_iso())
    character["model3d"] = config
    mc.save_character(character)

    return {"message": "模型上传成功", "model3d": config}


# 上传 MMD 模型（PMX/PMD + 贴图 + VMD 动作）
@app.post("/character/model/mmd")
async def upload_character_mmd_model(
    model: UploadFile | None = File(default=None),
    archive: UploadFile | None = File(default=None),
    textures: list[UploadFile] = File(default=[]),
    motions: list[UploadFile] = File(default=[]),
    character_id: str | None = Form(None),
    user = Depends(require_approved),
):
    """上传 MMD 模型及其附属资源并绑定到角色。

    两种方式二选一：
    - `archive`：.zip 整包，保留 PMX 内部相对贴图路径（推荐）；
    - `model` + `textures[]` + `motions[]`：手动逐个上传。

    整套资源放进 `/models/{token}/`，`MMDLoader.setResourcePath()` 指向
    **模型所在目录**（模型可能位于 zip 的子目录里）。
    """
    character = _load_owned_character(user, character_id)
    token = uuid.uuid4().hex[:12]
    bundle_dir = os.path.join(MODELS_DIR, token)
    os.makedirs(bundle_dir, exist_ok=True)
    archive_tmp = os.path.join(MODELS_DIR, f".mmd_{token}.zip.part")

    def _write(upload: UploadFile, dest: str) -> int:
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        with open(dest, "wb") as f:
            shutil.copyfileobj(upload.file, f)
        return os.path.getsize(dest)

    def _write_limited(upload: UploadFile, dest: str, limit: int) -> int:
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        total = 0
        with open(dest, "wb") as f:
            while True:
                chunk = upload.file.read(1024 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > limit:
                    raise ValueError(
                        f"压缩包过大，上限 {limit / 1024 / 1024:.0f}MB"
                    )
                f.write(chunk)
        return total

    def _resource_path(model_rel: str) -> str:
        parent = os.path.dirname(model_rel)
        return f"/models/{token}/{parent}/" if parent else f"/models/{token}/"

    committed = False
    archive_skipped = 0
    try:
        if archive is not None and model is not None:
            raise ValueError("压缩包和单文件模型只能二选一")
        if archive is None and model is None:
            raise ValueError("请上传 MMD 压缩包，或至少选择一个 .pmx / .pmd 模型")
        if archive is not None and (textures or motions):
            raise ValueError("压缩包里已经包含贴图/动作，请勿再单独上传")

        if archive is not None:
            ext = os.path.splitext((archive.filename or "").lower())[1]
            if ext != ".zip":
                raise ValueError("MMD 压缩包仅支持 .zip")
            _write_limited(archive, archive_tmp, mmd_archive.max_archive_bytes())
            parsed = mmd_archive.extract_mmd_archive(archive_tmp, bundle_dir)
            model_rel = parsed.model_path
            fmt = model3d.detect_format(model_rel)
            if not fmt or not model3d.is_mmd_format(fmt):
                raise ValueError("压缩包里的模型必须是 .pmx / .pmd")
            texture_rels = list(parsed.textures)
            motion_rels = list(parsed.motions)
            archive_skipped = parsed.skipped
        else:
            tmp_model = os.path.join(bundle_dir, f".model_{uuid.uuid4().hex}.part")
            try:
                size = _write(model, tmp_model)
                ext, fmt = model3d.validate_upload(model.filename, size)
                if not model3d.is_mmd_format(fmt):
                    raise ValueError("MMD 上传仅支持 .pmx / .pmd 模型")
                model_rel = model3d.build_model_filename(character["id"], ext, token)
                os.replace(tmp_model, os.path.join(bundle_dir, model_rel))
            finally:
                if os.path.exists(tmp_model):
                    try:
                        os.remove(tmp_model)
                    except (Exception, SystemExit):
                        pass

            texture_rels = []
            for upload in textures:
                rel = model3d.safe_asset_path(upload.filename or "")
                model3d.validate_mmd_asset(
                    upload.filename,
                    _write(upload, os.path.join(bundle_dir, rel)),
                    "texture",
                )
                texture_rels.append(rel)

            motion_rels = []
            for upload in motions:
                rel = model3d.safe_asset_path(upload.filename or "")
                model3d.validate_mmd_asset(
                    upload.filename,
                    _write(upload, os.path.join(bundle_dir, rel)),
                    "motion",
                )
                motion_rels.append(rel)

        resource_path = _resource_path(model_rel)
        texture_urls = [f"/models/{token}/{rel}" for rel in texture_rels]
        motion_urls = [f"/models/{token}/{rel}" for rel in motion_rels]
        active_rel = mmd_archive.pick_active_motion(motion_rels)
        config = model3d.build_default_config(
            f"/models/{token}/{model_rel}",
            fmt,
            mmd={
                "resource_path": resource_path,
                "motions": motion_urls,
                "active_motion": f"/models/{token}/{active_rel}" if active_rel else "",
                "textures": texture_urls,
            },
            updated_at=_now_iso(),
        )
        committed = True
    except (Exception, SystemExit) as e:  # noqa: BLE001 - 上传失败要清理整个 bundle
        return {"error": str(e) if isinstance(e, ValueError) else f"MMD 上传失败: {e}"}
    finally:
        if os.path.exists(archive_tmp):
            try:
                os.remove(archive_tmp)
            except (Exception, SystemExit):
                pass
        if not committed:
            shutil.rmtree(bundle_dir, ignore_errors=True)

    old = character.get("model3d") if isinstance(character.get("model3d"), dict) else {}
    _delete_managed_model_assets(old)

    character["model3d"] = config
    mc.save_character(character)
    result: dict[str, Any] = {
        "message": "MMD 压缩包上传成功" if archive is not None else "MMD 模型上传成功",
        "model3d": config,
    }
    if archive_skipped:
        result["ignored_files"] = archive_skipped
    if not texture_urls:
        result["warning"] = (
            "未找到贴图；请确认 zip 内保留了相对目录"
            if archive is not None
            else "未上传贴图；如果模型贴图丢失，请连同贴图层一起重新上传"
        )
    return result


# 更新 3D 模型配置（缩放 / 相机 / 表情 / 外链 URL 等）
@app.post("/character/model/config")
def update_character_model_config(
    req: Model3DConfigRequest,
    character_id: str | None = None,
    user = Depends(require_approved),
):
    """局部更新 3D 模型配置；角色未配置模型时需提供 url 才能创建。"""
    character = _load_owned_character(user, character_id)
    existing = character.get("model3d") if isinstance(character.get("model3d"), dict) else {}

    patch = {k: v for k, v in req.model_dump(exclude_unset=True).items() if v is not None}
    merged = {**existing, **patch}
    # mmd 是嵌套结构：只改 active_motion 时不能把 resource_path / motions 冲掉。
    if isinstance(patch.get("mmd"), dict) and isinstance(existing.get("mmd"), dict):
        merged["mmd"] = {**existing["mmd"], **patch["mmd"]}
    if not merged.get("url"):
        return {"error": "角色尚未配置 3D 模型，请先上传模型或提供 url"}

    try:
        config = model3d.normalize_config(merged)
    except ValueError as e:
        return {"error": str(e)}

    config["updated_at"] = _now_iso()
    character["model3d"] = config
    mc.save_character(character)
    return {"message": "配置已更新", "model3d": config}


# 移除 3D 模型（回退 2D 头像）
@app.delete("/character/model")
def delete_character_model(character_id: str | None = None, user = Depends(require_approved)):
    """解绑角色的 3D 模型；托管文件一并删除。"""
    character = _load_owned_character(user, character_id)
    old = character.get("model3d") if isinstance(character.get("model3d"), dict) else None
    if not old:
        return {"message": "该角色未配置 3D 模型", "model3d": None}

    removed = _delete_managed_model_assets(old)
    character.pop("model3d", None)
    mc.save_character(character)

    result: dict = {"message": "已移除 3D 模型", "model3d": None}
    if not removed:
        # 解绑成功但文件没删掉（被占用/权限），如实告知，别假装干净
        result["warning"] = "模型已解绑，但文件删除失败，可手动清理 data/models/ 下的残留文件"
    return result


# 创建角色（关键词 + AI 生成完整人设）
@app.post("/character/create")
def create_character(req: CharacterCreateRequest, user = Depends(require_approved), db = Depends(get_db)):
    """根据关键词由 DeepSeek 生成一个新角色并保存"""
    # 角色数限制（admin 不限）
    if not user.is_admin:
        user_chars = [c for c in mc.get_all_characters() if c.get("created_by") == user.id]
        if len(user_chars) >= user.character_limit:
            return {"error": f"已达角色数量上限({user.character_limit}个)，请删除部分角色后再创建"}

    data = character_agent.generate_character(req.keyword)
    if not data:
        return {"error": "角色生成失败，请重试"}

    # 用户自定义名字覆盖 AI 生成值
    if req.name:
        data["name"] = req.name

    # 生成唯一 ID（char_ + 8 位 hex），与头像命名风格一致；碰撞时循环兜底
    existing_ids = {c["id"] for c in mc.get_all_characters()}
    char_id = f"char_{uuid.uuid4().hex[:8]}"
    while char_id in existing_ids:
        char_id = f"char_{uuid.uuid4().hex[:8]}"

    character = {
        "id": char_id,
        "name": data["name"],
        "description": data["description"],
        "personality": data["personality"],
        "system_prompt": data["system_prompt"],
        "avatar": "",  # 空，后续可上传
        "created_by": user.id,  # 记录创建者
    }

    mc.save_character(character)

    # 记录用量
    _safe("记录用量", lambda: record_usage(user.id, "character_create", db_session=db))

    # 记忆文件无需手动创建：首次 /chat 时 load_memory() 会自动建默认记忆
    return {"character": character}


# 删除角色
class DeleteCharacterRequest(BaseModel):
    character_id: str


@app.post("/character/delete")
def delete_character(req: DeleteCharacterRequest, user = Depends(require_approved)):
    character_id = req.character_id
    """删除角色（仅创建者或 admin 可删）。内置角色（无 created_by）禁止删除。"""
    # 加载角色定义
    character = mc.load_character_by_id(character_id)
    if not character:
        return {"error": "角色不存在"}

    created_by = character.get("created_by")
    if created_by is None:
        return {"error": "内置角色不可删除"}

    if not user.is_admin and created_by != user.id:
        return {"error": "无权删除该角色", "status": 403}

    # 删除角色定义文件（best-effort：删不掉也不阻断，下面还有记忆/历史要清）
    _remove_file_quietly(os.path.join("data", "characters", f"{character_id}.json"),
                         "角色定义")

    # 删除记忆文件
    _remove_file_quietly(
        os.path.join("data", "memories", str(created_by), f"{character_id}.json"),
        "记忆文件",
    )

    # 删除该角色托管的静态资源：3D 模型 + 头像
    # （否则 data/models、data/avatars 会永久堆积孤儿文件）
    leaked: list[str] = []
    model_cfg = character.get("model3d") if isinstance(character.get("model3d"), dict) else None
    if model_cfg and not _delete_managed_model_assets(model_cfg):
        leaked.append("3D 模型")
    if not _delete_managed_avatar_file(character.get("avatar")):
        leaked.append("头像")

    # 删除聊天历史 + 向量集合（清理失败不阻断：角色定义已删，剩下的都是残留）
    try:
        from funcation import memory as mem_module
        mem_module.delete_memory(created_by, character_id)

        from funcation import memory_rag
        memory_rag.purge_character(created_by, character_id)
    except (Exception, SystemExit) as e:  # noqa: BLE001 - 清理 best-effort
        logger.warning("[character/delete] 历史/向量清理失败 %s: %s", character_id, e)

    result: dict = {"message": f"角色 {character.get('name', character_id)} 已删除"}
    if leaked:
        result["warning"] = (
            f"{'、'.join(leaked)}文件删除失败，可手动清理 data/models/ 与 data/avatars/"
        )
    return result


# 获取角色状态
@app.get("/character/state")
def get_character_state(user = Depends(require_auth)):
    """获取当前角色状态（心情、精力、当前事件）"""
    char_id = mc.get_user_current_character_id(user.id)
    return {
        "state": mc.get_character_state(user.id, char_id)
    }


# ============================================================
# 新增：关系信息
# ============================================================


# 获取关系信息
@app.get("/relationship")
def get_relationship(user = Depends(require_auth)):
    """获取当前角色与用户的关系（等级、最近变化原因）"""
    char_id = mc.get_user_current_character_id(user.id)
    mem = mc.load_memory(user.id, char_id)
    relationship = mem.get("relationship", {})
    return {
        "relationship": relationship,
        "favorability": mem.get("favorability", 50)
    }


# ============================================================
# 新增：剧情
# ============================================================


# 获取当前剧情
@app.get("/story")
def get_story(user = Depends(require_auth)):
    """获取当前所有剧情（主线 + 支线 + 历史归档）"""
    char_id = mc.get_user_current_character_id(user.id)
    mem = mc.load_memory(user.id, char_id)
    stories = mem.get("stories", [])
    story_history = mem.get("story_history", [])
    # 兼容旧前端：仍返回 story 字段（取主线 active 的第一条）
    main_active = next(
        (s for s in stories if s.get("type") == "main" and s.get("status") == "active"),
        None,
    )
    return {
        "stories": stories,
        "story_history": story_history,
        "story": main_active or {},  # 兼容字段
    }


class StoryAdvanceRequest(BaseModel):
    story_id: str


@app.post("/story/advance")
def advance_story_api(req: StoryAdvanceRequest, user = Depends(require_approved)):
    """手动推进指定剧情的当前阶段"""
    from funcation import story_agent

    char_id = mc.get_user_current_character_id(user.id)
    mem = mc.load_memory(user.id, char_id)
    stories = mem.get("stories", [])

    target = next((s for s in stories if s.get("id") == req.story_id), None)
    if not target:
        return {"error": "剧情未找到"}
    if target.get("status") != "active":
        return {"error": "剧情非激活状态，不能推进"}
    if story_agent.is_story_finished(target):
        return {"error": "剧情已完结"}

    target, branch_created = story_agent.advance_story(target, mem)
    mem["stories"] = stories
    mc.save_memory(user.id, char_id, mem)
    return {
        "message": "已推进",
        "story": target,
        "branch_created": branch_created,
    }


class StoryBranchRequest(BaseModel):
    story_id: str
    reason: str = "手动存档"


@app.post("/story/branch")
def branch_story_api(req: StoryBranchRequest, user = Depends(require_approved)):
    """手动在当前 stage 创建一个分支存档点"""
    char_id = mc.get_user_current_character_id(user.id)
    mem = mc.load_memory(user.id, char_id)
    stories = mem.get("stories", [])

    target = next((s for s in stories if s.get("id") == req.story_id), None)
    if not target:
        return {"error": "剧情未找到"}

    import datetime as _dt
    stage = target.get("stage", 0)
    branch_points = target.setdefault("branch_points", [])
    branch_points.append({
        "stage": stage,
        "at": _dt.datetime.now().strftime("%Y-%m-%d"),
        "reason": req.reason,
        "favorability": mem.get("favorability", 50),
        "alt_direction": "（手动存档点）",
    })
    mc.save_memory(user.id, char_id, mem)
    return {"message": "已存档分支点", "story": target}


# ============================================================
# 新增：聊天摘要
# ============================================================


# 获取聊天摘要
@app.get("/chat-summary")
def get_chat_summary(user = Depends(require_auth)):
    """获取聊天摘要列表"""
    char_id = mc.get_user_current_character_id(user.id)
    return {
        "chat_summary": mc.get_chat_summary(user.id, char_id)
    }


# ============================================================
# 新增：主动消息 & 关心消息
# ============================================================


# 获取主动消息
@app.get("/proactive-message")
def get_proactive_message(user = Depends(require_auth)):
    """获取角色的主动问候消息（基于好感度和离线时间）"""
    char_id = mc.get_user_current_character_id(user.id)
    return {
        "message": mc.get_proactive_message(user.id, char_id)
    }


@app.get("/chat/greeting")
def get_absence_greeting(user = Depends(require_approved)):
    """「你终于来了」—— 用户隔了一段时间回来时，她的第一句话。

    判定是纯函数（`funcation/absence_greeting.should_greet`），这里只负责
    生成 + 落历史 + 打标记。**一次离开只问候一次**（幂等键 = `last_chat_time` 的值）。

    返回 `{"message": str | None, "level": 0-3, "hours": float}`。
    `message=null` 是常态（刚聊完、已问候过、功能关着），前端静默处理。
    """
    char_id = mc.get_user_current_character_id(user.id)
    character = mc.load_user_current_character(user.id) or {}
    mem = mc.load_memory(user.id, char_id) or {}

    level, hours = absence_greeting.should_greet(
        mem, min_hours=_cfg_int("chat.absence_greeting_hours", 6)
    )
    if level <= 0:
        return {"message": None, "level": 0, "hours": round(hours, 1)}

    text = absence_greeting.generate(client, character, mem, level, hours)
    if not text:
        # 生成失败**不标记已问候** —— 否则这次离开就永远收不到那句话了
        return {"message": None, "level": level, "hours": round(hours, 1)}

    # 落历史：不落的话刷新一次就没了（用户会以为是自己幻觉）
    try:
        history = memory.load_memory(user.id, char_id) or []
        history.append({"role": "assistant", "content": text})
        memory.save_memory(user.id, char_id, history)
    except Exception as e:  # noqa: BLE001
        logger.warning("[greeting] 落历史失败（不影响本次显示）: %s", e)

    try:
        mem = absence_greeting.mark_greeted(mem)
        mc.save_memory(user.id, char_id, mem)
    except Exception as e:  # noqa: BLE001
        logger.warning("[greeting] 打标记失败（可能重复问候一次）: %s", e)

    return {"message": text, "level": level, "hours": round(hours, 1)}



# 获取关心消息
@app.get("/caring-message")
def get_caring_message(user = Depends(require_auth)):
    """获取角色的关心消息（基于用户画像）"""
    char_id = mc.get_user_current_character_id(user.id)
    msg = mc.get_caring_message(user.id, char_id)
    return {
        "message": msg
    }


# ============================================================
# 新增：事件管理
# ============================================================


class EventRequest(BaseModel):
    event: str


# 添加自定义事件
@app.post("/events")
def add_event(req: EventRequest, user = Depends(require_approved)):
    """手动添加一个事件"""
    char_id = mc.get_user_current_character_id(user.id)
    mc.add_event(user.id, char_id, req.event)
    return {
        "message": "事件已添加",
        "events": mc.get_events(user.id, char_id)
    }


# ============================================================
# 新增：长期记忆管理
# ============================================================


class MemoryItemRequest(BaseModel):
    memory: str


class MemoryUpdateRequest(BaseModel):
    old_memory: str
    new_memory: str


# 添加长期记忆
@app.post("/long-memory/add")
def add_long_memory(req: MemoryItemRequest, user = Depends(require_approved)):
    """手动添加一条长期记忆"""
    char_id = mc.get_user_current_character_id(user.id)
    mc.add_long_memory(user.id, char_id, req.memory)
    return {
        "message": "记忆已添加",
        "long_memory": mc.get_long_memories(user.id, char_id)
    }


# 更新长期记忆
@app.post("/long-memory/update")
def update_long_memory(req: MemoryUpdateRequest, user = Depends(require_approved)):
    """手动更新一条长期记忆"""
    char_id = mc.get_user_current_character_id(user.id)
    mc.update_long_memory(user.id, char_id, req.old_memory, req.new_memory)
    return {
        "message": "记忆已更新",
        "long_memory": mc.get_long_memories(user.id, char_id)
    }


# 删除长期记忆
@app.delete("/long-memory")
def delete_long_memory(req: MemoryItemRequest, user = Depends(require_approved)):
    """删除一条长期记忆。

    ⚠️ 2026-10-21 修：这里原本改**主 JSON** 的 `long_memory`，但真源在
    `.rag.json`（`get_long_memories` 从那里读），真实数据里主 JSON 该字段
    已是 `None` → 删除永远无效。现在走 `mc.delete_long_memory()`（真源 + 重建索引）。
    """
    char_id = mc.get_user_current_character_id(user.id)
    removed = mc.delete_long_memory(user.id, char_id, req.memory)
    if not removed:
        # 404 而不是 200+"未找到"：调用方需要能区分"删成功了"和"根本没这条"
        raise HTTPException(status_code=404, detail="未找到该记忆")
    return {
        "message": "记忆已删除",
        "long_memory": mc.get_long_memories(user.id, char_id),
    }


# ============================================================
# RAG 记忆检索 (Memory RAG)
# ============================================================


class MemoryRagAddRequest(BaseModel):
    collection_type: str
    text: str
    metadata: dict | None = None


class MemoryRagUpdateRequest(BaseModel):
    collection_type: str
    old_text: str
    new_text: str


class MemoryRagDeleteRequest(BaseModel):
    collection_type: str
    text: str


@app.get("/memory/search")
def search_memory_rag(query: str, top_k: int = 5, user = Depends(require_auth)):
    """跨所有集合语义检索记忆"""
    char_id = mc.get_user_current_character_id(user.id)
    world_id = mc.get_user_current_world_id(user.id)
    results = memory_rag.retrieve_memories(
        user.id, char_id, query, top_k=top_k, world_id=world_id
    )
    return {"character_id": char_id, "query": query, "results": results}


@app.post("/memory/add")
def add_memory_rag(req: MemoryRagAddRequest, user = Depends(require_approved)):
    """向指定集合添加一条向量记忆"""
    char_id = mc.get_user_current_character_id(user.id)
    world_id = mc.get_user_current_world_id(user.id)
    if req.metadata is None:
        req.metadata = {}
    req.metadata.setdefault("world_id", world_id)
    doc_id = memory_rag.add_memory(
        user.id, char_id, req.collection_type, req.text, req.metadata
    )
    return {"message": "记忆已添加", "doc_id": doc_id}


@app.post("/memory/update")
def update_memory_rag(req: MemoryRagUpdateRequest, user = Depends(require_approved)):
    """更新向量记忆（删除旧文本，插入新文本）"""
    char_id = mc.get_user_current_character_id(user.id)
    world_id = mc.get_user_current_world_id(user.id)
    doc_id = memory_rag.update_memory(
        user.id, char_id, req.collection_type, req.old_text, req.new_text,
        metadata={"world_id": world_id},
    )
    return {"message": "记忆已更新", "doc_id": doc_id}


@app.post("/memory/delete")
def delete_memory_rag(req: MemoryRagDeleteRequest, user = Depends(require_approved)):
    """从向量存储中删除一条记忆"""
    char_id = mc.get_user_current_character_id(user.id)
    success = memory_rag.delete_memory(user.id, char_id, req.collection_type, req.text)
    return {"message": "记忆已删除" if success else "未找到匹配的记忆"}


@app.get("/memory/stats")
def memory_stats_rag(user = Depends(require_auth)):
    """获取当前角色各集合的文档数量（ChromaDB + JSON 混合统计）"""
    char_id = mc.get_user_current_character_id(user.id)
    stats = memory_rag.get_collection_stats(user.id, char_id)
    # profile / story / relationship 存在 JSON 中，不在 ChromaDB，需要单独统计
    mem = mc.load_memory(user.id, char_id)
    profile = mem.get("profile", {})
    stats["profile"] = sum(1 for v in profile.values() if v) if profile else 0
    stories = mem.get("stories", [])
    stats["story"] = sum(1 for s in stories if s.get("status") == "active")
    relationship = mem.get("relationship", {})
    stats["relationship"] = 1 if relationship.get("level") else 0
    return {"character_id": char_id, "collections": stats}


# ============================================================
# 新增：完整记忆数据
# ============================================================


# 获取完整记忆数据
@app.get("/memory/full")
def get_full_memory(user = Depends(require_auth)):
    """获取当前角色的记忆数据。

    ⚠️ 2026-10-22：这里原本 `return {"memory": mem}` 把**整个 memory dict**
    原样吐给前端（`require_auth` 即可，零字段过滤）—— 和 E11 数据导出修的是
    同一类问题。现在用 `FULL_MEMORY_FIELDS` 白名单收敛，挡住
    `conflict_notice`/`proactive`/`seen_world_event_ids`/`world_event_notice`
    这些内部字段。

    注意 `long_memory`/`events`/`chat_summary` 的真源在 `.rag.json`（不在 memory
    主 JSON），前端本来就用专门端点取，所以这里可能没有这几个键。
    """
    char_id = mc.get_user_current_character_id(user.id)
    mem = mc.load_memory(user.id, char_id)
    return {
        "memory": export_data.pick_fields(mem, export_data.FULL_MEMORY_FIELDS)
    }


# ============================================================
# 新增：世界信息
# ============================================================


# 获取当前世界详情
@app.get("/world/current")
def get_current_world(user = Depends(require_auth)):
    """获取当前世界的完整定义 + 模式"""
    world = mc.load_user_current_world(user.id)
    mode = mc.get_user_world_mode(user.id)
    return {
        "world": world,
        "mode": mode
    }


# ============================================================
# 世界事件系统 (World Event Agent)
# ============================================================


class WorldEventCreateRequest(BaseModel):
    title: str = ""
    description: str = ""
    importance: int = 5
    auto_generate: bool = False


class WorldEventUpdateRequest(BaseModel):
    event_id: str
    title: str | None = None
    description: str | None = None
    importance: int | None = None
    progress: int | None = None
    status: str | None = None


class WorldTickRequest(BaseModel):
    force: bool = False


@app.get("/world")
def get_world(user = Depends(require_auth)):
    """获取当前世界静态定义 + 动态状态（事件、环境），按 mode 路由"""
    world = mc.load_user_current_world(user.id)
    if not world:
        return {"error": "world not found"}
    mode = mc.get_user_world_mode(user.id)
    return world_event_agent.get_world_snapshot(mc, world, user.id, mode)


@app.get("/world/events")
def get_world_events(user = Depends(require_auth)):
    """获取当前世界事件列表（进行中 + 历史），按 mode 路由"""
    world_id = mc.get_user_current_world_id(user.id)
    mode = mc.get_user_world_mode(user.id)
    return {
        "world_id": world_id,
        "mode": mode,
        "current_events": mc.get_current_events(world_id, user.id, mode),
        "history_events": mc.get_history_events(world_id, user.id, mode),
        "world_state": mc.get_world_runtime_state(world_id, user.id, mode),
    }


@app.post("/world/event/create")
def create_world_event(req: WorldEventCreateRequest, user = Depends(require_approved)):
    """创建世界事件（手动或 AI 自动生成），按 mode 路由"""
    world = mc.load_user_current_world(user.id)
    character = mc.load_user_current_character(user.id)
    mode = mc.get_user_world_mode(user.id)

    event_data = None
    if not req.auto_generate:
        event_data = {
            "title": req.title,
            "description": req.description,
            "importance": req.importance,
            "progress": 0,
            "status": "running",
            "impact": [],
        }

    event, world_data = world_event_agent.create_event(
        mc,
        world,
        event_data=event_data,
        auto_generate=req.auto_generate or not req.title,
        user_id=user.id,
        mode=mode,
    )

    if not event:
        return {"error": "事件创建失败"}

    # 创建事件对当前用户即时影响（公共世界用 seen 去重）
    world_event_agent.apply_world_impact_to_user(
        mc, user.id, character, world,
        [{"type": "created", "event": dict(event)}], mode,
    )

    return {
        "message": "世界事件已创建",
        "event": event,
        "current_events": world_data.get("current_events", []),
    }


@app.post("/world/event/update")
def update_world_event(req: WorldEventUpdateRequest, user = Depends(require_approved)):
    """更新世界事件（进度、状态、标题等），按 mode 路由"""
    world = mc.load_user_current_world(user.id)
    character = mc.load_user_current_character(user.id)
    world_id = world.get("id") or mc.get_user_current_world_id(user.id)
    mode = mc.get_user_world_mode(user.id)

    updates = req.model_dump(exclude={"event_id"}, exclude_none=True)
    event, world_data, notification_type = world_event_agent.update_event(
        mc,
        world_id,
        req.event_id,
        updates,
        user_id=user.id,
        mode=mode,
    )

    if not event:
        return {"error": "事件不存在"}

    if notification_type:
        world_event_agent.apply_world_impact_to_user(
            mc, user.id, character, world,
            [{"type": notification_type, "event": dict(event)}], mode,
        )

    return {
        "message": "世界事件已更新",
        "event": event,
        "current_events": world_data.get("current_events", []),
        "history_events": world_data.get("history_events", []),
    }


@app.post("/world/tick")
def world_tick(req: WorldTickRequest = WorldTickRequest(), user = Depends(require_approved)):
    """推进世界时间线：事件进度 + 自动生成 + 角色/剧情联动"""
    world = mc.load_user_current_world(user.id)
    character = mc.load_user_current_character(user.id)

    result = world_event_agent.tick(
        mc,
        user.id,
        character,
        world,
        force=req.force,
    )

    return result


@app.get("/world/interactions")
def get_world_interactions(user = Depends(require_auth)):
    """获取 NPC 间关系与近期互动记录，按 mode 路由"""
    world_id = mc.get_user_current_world_id(user.id)
    mode = mc.get_user_world_mode(user.id)
    return interaction_agent.get_interaction_snapshot(mc, world_id, user.id, mode)


@app.post("/world/interaction/simulate")
def simulate_world_interaction(user = Depends(require_approved)):
    """手动触发一次多角色互动模拟（基于当前世界事件），按 mode 路由"""
    world = mc.load_user_current_world(user.id)
    mode = mc.get_user_world_mode(user.id)
    result = interaction_agent.run_interaction(mc, world, None, user.id, mode)
    return result


@app.get("/world/digest")
def get_world_digest(days: int = digest.DEFAULT_DAYS, user = Depends(require_approved)):
    """世界日报：这段时间"世界发生了什么"，按时间倒序。

    **纯聚合，零 LLM 调用** —— 世界事件 / NPC 互动 / 八卦 / 梦境 / 剧情 /
    主动消息 / 关系里程碑 全都已经存在，只是散落在 world_state 和各角色的记忆里。

    为什么要它：`world_tick_scheduler` 每 30 分钟演化世界，但用户只看到零散几条
    主动消息，根本不知道世界一直在动。
    """
    world_state = mc.load_user_current_world(user.id)
    char_ids = mc.list_user_memory_characters(user.id)
    memories = {cid: mc.load_memory(user.id, cid) for cid in char_ids}
    rag_data = {cid: mc.load_rag_memory(user.id, cid) for cid in char_ids}
    # 角色名映射：记忆文件里**不存**角色名，不给它时间线会显示 "linwan" 而不是「林婉」
    names = {
        str(c.get("id")): str(c.get("name") or c.get("id"))
        for c in mc.get_all_characters()
        if isinstance(c, dict) and c.get("id")
    }

    entries = digest.build_entries(
        world_state=world_state,
        memories=memories,
        rag_data=rag_data,
        names=names,
        days=days,
    )
    summary = digest.summarize(entries)
    now = datetime.now()
    return {
        "generated_at": now.isoformat(timespec="minutes"),
        "range": {"days": digest.normalize_days(days)},
        "entries": entries,
        "counts": summary["counts"],
        "summary": summary["text"],
        "total": summary["total"],
    }


# ============================================================
# 主动问候
# ============================================================
@app.get("/proactive")
def proactive(user = Depends(require_auth)):
    character = mc.load_user_current_character(user.id)
    world = mc.load_user_current_world(user.id)
    message = proactive_engine.run(mc, user.id, character, world)
    return {
        "message": message
    }


# ============================================================
# 语音包（Voice Pack）—— 管理员维护的全局库
#
# 设计要点：
# - **仅管理员**可读写（`require_admin`）：语音包是全局资源，会影响所有角色和所有用户；
# - 存储是全局单份（`data/voice_packs.json` + `data/voice_bindings.json`），
#   所以运行时合成 TTS 不需要 user_id，语音通话链路一行都没改；
# - 包里同时装「音色参数」和「参考音频」：前者现在 edge 引擎直接吃，
#   后者存下来给将来的克隆引擎用，接口和前端都不用再动。
# ============================================================

PREVIEW_TEXT_DEFAULT = "你好呀，我是这个语音包的声音，很高兴认识你。"


class VoicePackRequest(BaseModel):
    """语音包字段（全部可选，PATCH 语义：只覆盖传入的字段）"""
    name: str | None = None
    description: str | None = None
    engine: str | None = None
    voice_name: str | None = None
    speaking_rate: float | None = None
    pitch: float | None = None
    volume: float | None = None
    style: str | None = None
    reference_text: str | None = None


class VoicePreviewRequest(BaseModel):
    """试听：传 pack_id 听已存的包，或者传即时参数听还没保存的配置"""
    pack_id: str | None = None
    text: str | None = None
    engine: str | None = None
    voice_name: str | None = None
    speaking_rate: float | None = None
    pitch: float | None = None
    volume: float | None = None
    # 克隆引擎试听用：还没保存的配置没有 pack_id，只能显式把参考音频路径传进来。
    # 不传的话 _synth_clone 会因为"没有参考音频"直接 503 —— 用户根本没法试听克隆音色。
    reference_audio: str | None = None


class VoiceBindingRequest(BaseModel):
    character_id: str
    pack_id: str | None = None  # None = 解绑，回退到内置默认音色


def _voice_bad_request(message: str) -> HTTPException:
    return HTTPException(status_code=400, detail=message)


def _load_pack_or_404(pack_id: str) -> tuple[list[dict], dict]:
    """读出语音包库并定位某个包；不存在 → 404"""
    packs = voice_store.load_packs()
    pack = voice_pack.find_pack(packs, pack_id)
    if not pack:
        raise HTTPException(status_code=404, detail="语音包不存在")
    return packs, pack


def _write_pack(pack: dict) -> None:
    """写回单个语音包（新增或更新），并清空 TTS 缓存。

    缓存必须清 —— 否则改了音色还在放旧音频，用户会以为没生效。
    """
    packs = voice_store.load_packs()
    for idx, item in enumerate(packs):
        if item.get("id") == pack["id"]:
            packs[idx] = pack
            break
    else:
        if len(packs) >= voice_pack.max_packs():
            raise _voice_bad_request(f"语音包数量已达上限（{voice_pack.max_packs()} 个）")
        packs.append(pack)
    voice_store.save_packs(packs)
    voice_service.clear_cache()


def _pack_view(pack: dict) -> dict:
    """对外暴露的语音包形状。

    **所有返回单个包的接口都必须走这里** —— 漏掉 `engine_available` 会让
    前端在"编辑保存后"拿不到引擎状态，只能靠再刷一次列表自愈。
    """
    view = voice_pack.summarize_pack(pack)
    view["engine_available"] = voice_service.engine_available(view.get("engine", ""))
    return view


# 可用音色 + 引擎状态（配置界面用）
@app.get("/voice/voices")
async def list_voice_options(user = Depends(require_admin)):
    """返回可选音色目录与各引擎的可用状态。

    音色优先问 edge-tts 要在线列表，网络不通则退回内置静态表 —— 配置页不能因此变空白。
    """
    return {
        "voices": await voice_service.list_edge_voices(),
        "engines": voice_service.available_engines(),
        "default_voice": voice_pack.FALLBACK_VOICE,
        "max_packs": voice_pack.max_packs(),
        "max_ref_size_mb": voice_pack.VOICE_REF_MAX_MB,
        "allowed_audio_exts": sorted(voice_pack.ALLOWED_AUDIO_EXTS),
    }


# 语音包列表
@app.get("/voice/packs")
def list_voice_packs(user = Depends(require_admin)):
    """全局语音包库 + 每个角色当前生效的音色来源"""
    packs, bindings = voice_store.load_library()

    items = [_pack_view(pack) for pack in packs]

    characters = mc.get_all_characters(user.id)
    bindings_view = []
    for char in characters:
        char_id = char.get("id")
        resolved = voice_pack.resolve_voice_config(
            character_id=char_id, packs=packs, bindings=bindings
        )
        bindings_view.append({
            "character_id": char_id,
            "character_name": char.get("name") or char_id,
            "avatar": char.get("avatar") or "",
            "pack_id": bindings.get(char_id),
            "effective_source": resolved.get("source"),
            "effective_voice": resolved.get("voice_name"),
            "effective_pack_name": resolved.get("pack_name"),
        })

    return {
        "packs": items,
        "bindings": bindings_view,
        "max_packs": voice_pack.max_packs(),
    }


# 新建语音包
@app.post("/voice/packs")
def create_voice_pack(req: VoicePackRequest, user = Depends(require_admin)):
    """新建语音包。参数越界会被 clamp，非法值直接 400 而不是写进存储。"""
    payload = {k: v for k, v in req.model_dump(exclude_unset=True).items() if v is not None}
    try:
        pack = voice_pack.normalize_pack(payload)
    except voice_pack.VoicePackError as e:
        raise _voice_bad_request(str(e))

    now = _now_iso()
    pack["created_at"] = now
    pack["updated_at"] = now
    _write_pack(pack)
    return {"message": "语音包已创建", "pack": _pack_view(pack)}


# 更新语音包
@app.patch("/voice/packs/{pack_id}")
def update_voice_pack(pack_id: str, req: VoicePackRequest, user = Depends(require_admin)):
    """局部更新语音包（只覆盖传入字段）"""
    _, existing = _load_pack_or_404(pack_id)
    payload = {k: v for k, v in req.model_dump(exclude_unset=True).items() if v is not None}
    if not payload:
        return {"message": "没有需要更新的字段", "pack": _pack_view(existing)}

    try:
        pack = voice_pack.normalize_pack(payload, pack_id=pack_id, existing=existing)
    except voice_pack.VoicePackError as e:
        raise _voice_bad_request(str(e))

    pack["created_at"] = existing.get("created_at") or _now_iso()
    pack["updated_at"] = _now_iso()
    _write_pack(pack)
    return {"message": "语音包已更新", "pack": _pack_view(pack)}


# 删除语音包
@app.delete("/voice/packs/{pack_id}")
def delete_voice_pack(pack_id: str, user = Depends(require_admin)):
    """删除语音包：同时清掉参考音频，并解除所有指向它的角色绑定（不留悬空引用）"""
    packs, pack = _load_pack_or_404(pack_id)

    packs = [p for p in packs if p.get("id") != pack_id]
    voice_store.save_packs(packs)

    bindings = voice_store.load_bindings()
    cleaned = voice_pack.prune_bindings(bindings, packs)
    if cleaned != bindings:
        voice_store.save_bindings(cleaned)

    ref_removed = voice_store.remove_ref(pack_id)
    voice_service.clear_cache()

    result: dict = {"message": "语音包已删除", "unbound": sorted(set(bindings) - set(cleaned))}
    if not ref_removed:
        # 解绑成功但音频没删掉（被占用/权限），如实告知，别假装干净
        result["warning"] = "语音包已删除，但参考音频文件清理失败，可手动检查 data/voice_refs/"
    return result


# 上传参考音频（音色克隆用）
@app.post("/voice/packs/{pack_id}/reference")
async def upload_voice_reference(
    pack_id: str,
    file: UploadFile = File(...),
    user = Depends(require_admin),
):
    """上传参考音频。

    与 3D 模型上传同一套写法：先落 `.part` → 校验大小/格式 → 原子改名；
    换格式重传时清掉旧文件，避免同时留下 .wav 和 .mp3。
    """
    packs, pack = _load_pack_or_404(pack_id)

    try:
        ext = voice_pack.validate_ref_upload(file.filename, file.content_type)
    except voice_pack.VoicePackError as e:
        raise _voice_bad_request(str(e))

    voice_store.ensure_dirs()
    tmp_path = voice_store.ref_path(pack_id, f".{uuid.uuid4().hex}.part")
    try:
        with open(tmp_path, "wb") as f:
            shutil.copyfileobj(file.file, f)
        size = os.path.getsize(tmp_path)
        if size <= 0:
            raise _voice_bad_request("上传的音频是空文件")
        if size > voice_pack.max_ref_bytes():
            raise _voice_bad_request(
                f"参考音频超过 {voice_pack.VOICE_REF_MAX_MB}MB 上限"
                f"（当前 {size / 1024 / 1024:.1f}MB）"
            )
        final_path = voice_store.ref_path(pack_id, ext)
        os.replace(tmp_path, final_path)
    finally:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except (Exception, SystemExit):  # noqa: BLE001 - 临时文件清理 best-effort
                pass

    # 清掉同名的旧格式文件（换格式重传时不能同时留下 .wav 和 .mp3）
    for name in os.listdir(voice_store.REFS_DIR):
        candidate = os.path.join(voice_store.REFS_DIR, name)
        if candidate == final_path:
            continue
        if name.startswith(f"{pack_id}."):
            remove_file_quietly(candidate, "voice_ref_old")

    pack["reference_audio"] = f"{voice_store.REFS_DIR}/{os.path.basename(final_path)}".replace("\\", "/")
    pack["updated_at"] = _now_iso()

    # 时长校验：只警告，不阻断。短音频能传（用户可能就是想试试），
    # 但要让他知道效果可能不行 —— 否则他只会觉得"克隆质量好差"。
    seconds = audio_probe.probe_duration_seconds(final_path)
    warning = audio_probe.duration_warning(seconds)
    if warning:
        logger.info(
            "[voice] pack=%s 参考音频偏短（%.1fs）", pack_id, seconds or -1
        )
    _write_pack(pack)

    return {
        "message": "参考音频已上传",
        "pack": _pack_view(pack),
        "size_kb": round(size / 1024, 1),
        # None = 读不出来（非 WAV / 文件损坏），前端区分"未知"和"没问题"
        "duration_seconds": round(seconds, 1) if seconds is not None else None,
        "warning": warning,
    }


# 删除参考音频
@app.delete("/voice/packs/{pack_id}/reference")
def delete_voice_reference(pack_id: str, user = Depends(require_admin)):
    """删掉参考音频（保留语音包本身）"""
    _, pack = _load_pack_or_404(pack_id)
    removed = voice_store.remove_ref(pack_id)
    pack["reference_audio"] = None
    pack["updated_at"] = _now_iso()
    _write_pack(pack)

    result: dict = {"message": "参考音频已删除", "pack": _pack_view(pack)}
    if not removed:
        result["warning"] = "记录已清除，但文件删除失败，可手动检查 data/voice_refs/"
    return result


# ============================================================
# 主动来电（E7）—— 她打过来，不是你打过去
# ============================================================


@app.get("/voice/incoming")
def get_incoming_call(user = Depends(require_approved)):
    """现在该不该给你打电话？

    返回 `{"incoming": bool, "character_id": str, "reason": str}`。
    `incoming=false` 时前端什么都不做（**不弹窗、不响铃**）。

    判定是**纯函数**（`funcation/incoming_call.py`）：时段 + 双冷却 + 每日上限 + 概率。
    不调 LLM，所以在首屏轮询的预算内。
    """
    char_id = mc.get_user_current_character_id(user.id)
    character = mc.load_user_current_character(user.id) or {}
    mem = mc.load_memory(user.id, char_id)

    # 判定是**纯函数**（`funcation/incoming_call.py`）：时段 + 双冷却 + 每日上限 + 概率。
    # 不调 LLM，所以在首屏轮询的预算内。
    #
    # ⚠️ seed 必须带**小时**：概率是 30%，如果 seed 固定成 "uid|cid"，
    # 这个用户的判定就永远不变 —— 要么每次都打，要么永远不打
    # （30% 命中率配上固定 seed 等于"对七成用户这个功能不存在"）。
    # 带上小时后，每个小时是一次独立判定，一天内自然分布。
    now = datetime.now()
    decision = incoming_call.should_call(
        mem, now=now, seed=f"{user.id}|{char_id}|{now.strftime('%Y-%m-%d-%H')}"
    )

    if not decision.call:
        return {"incoming": False, "reason": decision.reason}

    # 记一次"已拨出"（每日上限靠它）。**best-effort**：写失败也只影响下一次判定，
    # 不能让用户接不到电话。
    try:
        mem["incoming_call"] = {**(mem.get("incoming_call") or {}),
                                **incoming_call.note_call_made(mem.get("incoming_call"))}
        mc.save_memory(user.id, char_id, mem)
    except Exception as e:  # noqa: BLE001
        logger.warning("[voice/incoming] 记录拨出失败（不影响本次来电）: %s", e)

    return {
        "incoming": True,
        "character_id": char_id,
        "character_name": character.get("name", char_id),
        "reason": decision.reason,
        "greeting_hint": decision.greeting_hint,
    }


@app.post("/voice/incoming/answer")
def answer_incoming_call(req: dict, user = Depends(require_approved)):
    """接听 / 拒绝后的反馈。

    **幂等**：重复 POST 不崩、不重复记（每次只是覆盖 last_action）。
    拒绝会触发 2 小时冷却，所以这个反馈必须落库。
    """
    char_id = mc.get_user_current_character_id(user.id)
    action = str((req or {}).get("action") or "")
    if action not in ("answered", "declined"):
        raise HTTPException(status_code=400, detail="action 必须是 answered 或 declined")

    # 埋点：接听/拒绝（30%/小时 + 每日 3 次 是否太松，要看这个比例）
    proactive_stats.record("incoming_call", action)

    record = incoming_call.build_answer_record(action)
    if not record:
        return {"ok": False}

    mem = mc.load_memory(user.id, char_id)
    mem["incoming_call"] = {**(mem.get("incoming_call") or {}), **record}
    mc.save_memory(user.id, char_id, mem)
    return {"ok": True, "action": action}


# 试听
@app.post("/voice/preview")
async def preview_voice(req: VoicePreviewRequest, user = Depends(require_admin)):
    """用某个语音包合成一句示例，直接返回音频字节。

    支持两种用法：传 `pack_id` 听已保存的包；或传即时参数听还没保存的配置
    （新建语音包时可以先试听再决定要不要存）。
    """
    text = (req.text or "").strip() or PREVIEW_TEXT_DEFAULT
    if len(text) > 200:
        text = text[:200]

    if req.pack_id:
        _, pack = _load_pack_or_404(req.pack_id)
        # 直接用这个包本身解析，绕开全局绑定（试听不该受"当前绑给谁"影响）
        resolved = voice_pack.resolve_voice_config(
            character_id="", packs=[pack], bindings={"": pack["id"]}
        )
        voice = ResolvedVoice.from_mapping(resolved)
    else:
        payload = {
            k: v
            for k, v in {
                "name": "试听",
                "engine": req.engine,
                "voice_name": req.voice_name,
                "speaking_rate": req.speaking_rate,
                "pitch": req.pitch,
                "volume": req.volume,
                "reference_audio": req.reference_audio,
            }.items()
            if v is not None
        }
        try:
            pack = voice_pack.normalize_pack(payload)
        except voice_pack.VoicePackError as e:
            raise _voice_bad_request(str(e))
        voice = ResolvedVoice(
            engine=pack["engine"],
            voice_name=pack["voice_name"],
            speaking_rate=pack["speaking_rate"],
            pitch=pack["pitch"],
            volume=pack["volume"],
            style=pack["style"],
            # 注意：`normalize_pack` 里 reference_audio 刻意只从 base（已存在的包）读，
            # 只有上传接口会写它。即时试听没有 base，所以这里**显式覆盖**，
            # 否则克隆配置永远没法试听（会报"没有参考音频"）。
            reference_audio=req.reference_audio or pack.get("reference_audio"),
            source="preview",
        )

    try:
        audio = await voice_service.synthesize(text, voice)
    except TTSEngineError as e:
        # 引擎没部署 / 网络不通：明确告诉调用方原因，而不是返回一段静音
        raise HTTPException(status_code=503, detail=str(e))

    return Response(content=audio, media_type="audio/mpeg")


# 角色 → 语音包 绑定
@app.post("/voice/bindings")
def bind_voice_pack(req: VoiceBindingRequest, user = Depends(require_admin)):
    """给角色指定语音包；`pack_id=null` 表示解绑（回退内置默认音色）"""
    character_id = (req.character_id or "").strip()
    if not character_id:
        raise _voice_bad_request("character_id 不能为空")

    # 角色必须真实存在，避免绑到不存在的 ID 上
    try:
        character = mc.load_character_by_id(character_id)
    except Exception:
        raise HTTPException(status_code=404, detail="角色不存在")
    if not isinstance(character, dict):
        raise HTTPException(status_code=404, detail="角色不存在")

    bindings = voice_store.load_bindings()
    if req.pack_id is None:
        bindings.pop(character_id, None)
        message = "已解绑，回退到内置默认音色"
    else:
        _load_pack_or_404(req.pack_id)
        bindings[character_id] = req.pack_id
        message = "已绑定语音包"

    voice_store.save_bindings(bindings)
    voice_service.clear_cache()

    packs = voice_store.load_packs()
    resolved = voice_pack.resolve_voice_config(
        character_id=character_id, packs=packs, bindings=bindings
    )
    return {"message": message, "character_id": character_id, "effective": resolved}


# ============================================================
# 聊天页朗读（TTS）
#
# 语音通话之外的第二条 TTS 链路：让**文本聊天**也能听到角色的声音。
# 与 /voice/preview 的区别：
# - 这是**普通用户功能**（require_approved），不是管理员功能；
# - 不接收音色参数，而是按角色解析绑定的语音包 —— 这正是语音包在主场景生效的地方。
# ============================================================


class ChatTtsRequest(BaseModel):
    text: str
    character_id: str | None = None


@app.post("/chat/tts")
async def chat_tts(req: ChatTtsRequest, user = Depends(require_approved)):
    """把一段文本合成为当前角色音色的语音，直接返回音频字节。

    复用 `voice_service.synthesize_speech()`：它已经按角色解析语音包（绑定的包 →
    旧的写死映射 → 全局兜底），并按「角色 + 文本 + 音色指纹」缓存，
    所以重复朗读同一句不会重复打云端。
    """
    text = (req.text or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail="文本不能为空")
    if len(text) > voice_pack.MAX_SYNTH_CHARS:
        raise HTTPException(
            status_code=400,
            detail=f"文本过长（上限 {voice_pack.MAX_SYNTH_CHARS} 字），请分段朗读",
        )

    # 默认用当前角色；显式传了就校验访问权限（内置角色所有人可用）
    character = _load_owned_character(user, req.character_id)
    character_id = character.get("id")

    try:
        audio = await voice_service.synthesize_speech(text=text, character_id=character_id)
    except TTSEngineError as e:
        # 引擎不可用（未部署 / 上游故障）→ 明确告诉调用方，绝不返回静音
        raise HTTPException(status_code=503, detail=str(e))

    return Response(content=audio, media_type="audio/mpeg")


# ============================================================
# 系统配置（仅管理员）
#
# 让管理员在界面上改运行时配置，而不是「改 .env → 重启」。
# 优先级：配置文件 > 环境变量 > 代码默认值 —— 所以不配任何东西时行为与改动前一致。
# 密钥类配置（JWT / 默认管理员密码 / 各家 API key）**刻意不进 schema**：
# 在界面上改密钥是安全风险，也会让现有会话全部失效。
# ============================================================


class SystemConfigPatchRequest(BaseModel):
    """局部更新。值为 null 表示删除该覆盖、恢复默认。"""
    values: dict[str, Any] | None = None


@app.get("/admin/config")
def get_system_config(user = Depends(require_admin)):
    """返回配置 schema + 当前生效值。前端按 schema 渲染，不写死表单。"""
    return system_config.snapshot()


@app.patch("/admin/config")
def update_system_config(req: SystemConfigPatchRequest, user = Depends(require_admin)):
    """局部更新配置。

    **先全部校验再落盘** —— 一次提交里有一个非法值就整批不写，
    避免留下「半套配置」这种最难排查的状态。
    """
    if not req.values:
        raise HTTPException(status_code=400, detail="values 不能为空")

    try:
        system_config.save(req.values)
    except system_config.ConfigError as e:
        raise HTTPException(status_code=400, detail=str(e))

    # 音色等即时生效的配置改完要让 TTS 缓存失效，否则还在放旧音频
    voice_service.clear_cache()
    return system_config.snapshot()

# ============================================================
# 活动邀请（E11）—— 她约你出去，你接受/拒绝
# ============================================================


@app.post("/activity/invitation/answer")
def answer_activity_invitation(req: dict, user = Depends(require_approved)):
    """接受 / 拒绝她的邀请。

    **幂等**：重复 POST 只是覆盖 status，不会重复记录。
    拒绝会触发 3 天冷却，所以这个反馈必须落库。
    """
    from funcation import activity_invite as ai

    char_id = mc.get_user_current_character_id(user.id)
    action = str((req or {}).get("action") or "")
    if action not in ("accepted", "declined"):
        raise HTTPException(status_code=400, detail="action 必须是 accepted 或 declined")

    mem = mc.load_memory(user.id, char_id)
    current = mem.get("activity_invitation") or {}
    # 生成邀请时 LLM 给了"多久之后去"，接受时换算成绝对时间落库
    record = ai.build_answer_record(action, when_hours=current.get("when_hours"))
    if not record:
        return {"ok": False}

    # 埋点：用户接受/拒绝（"约不出来"是频率低还是门槛高，要看这个比例）
    proactive_stats.record("activity_invitation", action)

    mem["activity_invitation"] = {**current, **record}
    mc.save_memory(user.id, char_id, mem)
    return {"ok": True, "action": action, "scheduled_at": record.get("scheduled_at")}

