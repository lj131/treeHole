"""
Memory Recall Agent — 由 LLM 决定应该检索哪些记忆集合

替代关键词分类器 query_classifier.py。
输入用户消息，返回需要检索的 ChromaDB 集合列表。

特性:
- LLM 语义理解，覆盖所有表达方式
- 5 分钟缓存（同一消息不重复调用大模型）
- 异常时自动回退到默认集合，保证系统可用
"""

import hashlib
import json
import os
import time

from dotenv import load_dotenv
from openai import OpenAI

load_dotenv()

client = OpenAI(
    api_key=os.getenv("DEEPSEEK_API_KEY"),
    base_url=os.getenv("OPENAI_BASE_URL", "https://api.deepseek.com"),
)

# ============================================================
# 可选集合
# ============================================================

#: 全部集合的**权威名单**在 `memory_rag.COLLECTION_TYPES` —— 这里不再重复一份，
#: 避免"改了一边忘了另一边"（曾经 `ALL_COLLECTIONS` 与 `COLLECTION_TYPES` 各写一遍）。

#: **可检索集合** —— 必须与 `memory_rag.RETRIEVAL_COLLECTIONS` 完全一致
#: （`tests/test_rag_relevance.py::test_retrieval_sets_stay_in_sync` 会校验，
#: 不在这里 import 是为了避免把 chromadb 拖进 recall_agent 的导入期）。
#:
#: 2026-12-01：原来这里（和下面的 FALLBACK）把 profile/relationship/story 也算进去，
#: 但这三个集合的内容**已经在 system prompt 里结构化注入了**
#: （画像 / 关系等级+好感度 / 当前剧情阶段），检索回来只是复述；
#: `story` 甚至会把**还没发生的阶段**捞进来造成剧透。
#: `retrieve_memories` 内部也会和白名单取交集，所以这里选错也不会漏进 prompt ——
#: 但选错了会白花一次向量检索，所以两边保持同一份来源。
RETRIEVABLE_COLLECTIONS = ["long_memory", "events", "chat_summary"]

# 异常时的默认回退集合
#: recall 缓存未命中时的兜底集合（不阻塞首 token，LLM 判断放后台 warm）。
#:
#: ⚠️ **`long_memory` 必须在这里**（2026-10-16 补）：它是"关于用户的事实"
#: （「你喜欢喝美式」「你讨厌开会」），几乎所有对话都可能用到。
#: 漏掉它的后果是：`peek_cached_scope` 的 key 含 `user_input`，**不同问题永远 miss**，
#: 于是每个新问题都走兜底 —— 而兜底里没有 long_memory → **永远召不到用户事实**。
FALLBACK_COLLECTIONS = list(RETRIEVABLE_COLLECTIONS)

# ============================================================
# 智能跳过：简单消息不调用 LLM
# ============================================================

SIMPLE_GREETINGS = frozenset([
    "你好", "在吗", "嗯", "好的", "哦", "哈哈",
    "嗨", "早", "晚安", "再见", "谢谢", "拜拜",
    "hello", "hi", "hey", "ok", "嗯嗯", "在",
    "好", "行", "可以", "是的", "对", "没错",
    "谢谢", "多谢", "辛苦了", "没事", "还好",
])

SIMPLE_THRESHOLD_CHARS = 5       # 短于此长度的消息跳过 LLM
SUBSTANTIVE_THRESHOLD_CHARS = 10  # 长于此长度的消息始终调用 LLM
QUESTION_KEYWORDS = ("?", "？", "什么", "怎么", "为什么", "谁", "哪", "吗", "呢", "讲", "说", "告诉我")


def _should_skip_llm(user_input: str) -> bool:
    """判断是否跳过 LLM 调用（简单问候/短消息直接用默认集合）"""
    stripped = user_input.strip()
    if len(stripped) < SIMPLE_THRESHOLD_CHARS:
        return True
    if stripped in SIMPLE_GREETINGS:
        return True
    if len(stripped) > SUBSTANTIVE_THRESHOLD_CHARS:
        return False
    # 5-10 字符：含疑问词则可能是提问，需要 LLM
    if any(kw in stripped for kw in QUESTION_KEYWORDS):
        return False
    # 纯语气词/确认语，不需要 LLM
    return True


# ============================================================
# 缓存
# ============================================================

_cache: dict[str, tuple[list[str], float]] = {}
CACHE_TTL = 300  # 5 分钟


def _cache_key(user_input: str, character_id: str = "") -> str:
    """生成缓存键"""
    raw = f"{character_id}:{user_input.strip().lower()}"
    return hashlib.md5(raw.encode()).hexdigest()


def clear_cache():
    """清除所有缓存"""
    global _cache
    _cache = {}


# ============================================================
# 核心函数
# ============================================================


def peek_cached_scope(
    user_input: str,
    character_id: str = "",
) -> list[str] | None:
    """
    快速路径：只查缓存 / 短消息跳过分支，绝不调 LLM。

    用于 /chat/stream 关键路径：先用 peek 拿结果，未命中（None）则用
    FALLBACK_COLLECTIONS 跑 RAG（不阻塞首 token），同时后台 task 调
    detect_memory_scope 把结果写入缓存供下一轮使用。

    返回:
        命中 → 集合列表（可能是 LLM 历史结果或短消息默认值）
        未命中 → None
    """
    key = _cache_key(user_input, character_id)
    if key in _cache:
        collections, timestamp = _cache[key]
        if time.time() - timestamp < CACHE_TTL:
            return collections

    if _should_skip_llm(user_input):
        # 短消息分支也写缓存，下次 peek 直接命中
        result = list(FALLBACK_COLLECTIONS)
        _cache[key] = (result, time.time())
        return result

    return None


def warm_cache_async(user_input: str, character_id: str = "") -> None:
    """阻塞调 LLM 把 recall 结果写入缓存。配合 asyncio.create_task 后台跑使用，不返回结果。"""
    try:
        detect_memory_scope(user_input, character_id, use_cache=True)
    except Exception as e:
        print(f"[recall_agent] warm_cache_async 失败: {e}")


def detect_memory_scope(
    user_input: str,
    character_id: str = "",
    use_cache: bool = True,
) -> list[str]:
    """
    由 LLM 判断当前消息需要检索哪些记忆集合。

    参数:
        user_input: 用户消息
        character_id: 角色 ID（用于缓存隔离）
        use_cache: 是否使用缓存

    返回:
        集合名称列表，例如 ["profile", "relationship"]
    """
    # ── 缓存检查 ──
    key = _cache_key(user_input, character_id)
    if use_cache and key in _cache:
        collections, timestamp = _cache[key]
        if time.time() - timestamp < CACHE_TTL:
            return collections

    # ── 简单消息跳过 LLM ──
    if _should_skip_llm(user_input):
        print(f"[recall_agent] 简单消息，跳过LLM，使用默认集合: {FALLBACK_COLLECTIONS}")
        if use_cache:
            _cache[key] = (list(FALLBACK_COLLECTIONS), time.time())
        return list(FALLBACK_COLLECTIONS)

    # ── LLM 调用 ──
    try:
        result = _call_llm(user_input)
    except Exception as e:
        print(f"[recall_agent] LLM 调用失败，回退到默认集合: {e}")
        result = None

    # ── 解析结果 ──
    if result and "collections" in result:
        collections = [
            c for c in result["collections"]
            if c in RETRIEVABLE_COLLECTIONS
        ]
        if collections:
            # 写入缓存
            if use_cache:
                _cache[key] = (collections, time.time())
            print(f"[recall_agent] 检测到集合: {collections} (原因: {result.get('reason', '')})")
            return collections

    # ── 回退 ──
    print("[recall_agent] 回退到默认集合")
    return FALLBACK_COLLECTIONS


# ============================================================
# LLM 调用
# ============================================================


def _call_llm(user_input: str) -> dict | None:
    """调用 DeepSeek 判断需要检索的集合"""

    collection_list = "\n".join(f"- {c}" for c in RETRIEVABLE_COLLECTIONS)

    prompt = f"""你是记忆检索规划器。

用户消息：
"{user_input}"

可用的记忆集合（只能从以下选择）：
{collection_list}

集合说明：
- events: 事件记录（特定时间发生的事情，如考试、运动会、约会，以及关系变化）
- long_memory: 长期记忆（用户说过的事实，如爱好、经历、偏好）
- chat_summary: 聊天摘要（历史对话的摘要总结）

请判断：用户的这条消息，需要从哪些集合中检索相关记忆？

返回 JSON：
{{"collections": ["集合1", "集合2", ...], "reason": "简要说明为什么选择这些集合（不超过20字）"}}

规则：
1. 只返回真正相关的集合，不要全部返回
2. 如果用户提及过去发生的事/共同经历 → events
3. 如果用户询问特定时间的事/活动 → events
4. 如果用户询问偏好/习惯/事实 → long_memory
5. 如果用户要求回顾对话历史 → chat_summary
6. 普通闲聊可能只需要 long_memory
7. 最少返回 1 个，最多返回 3 个集合
8. 只返回 JSON，不要任何其他内容"""

    response = client.chat.completions.create(
        model="deepseek-chat",
        messages=[
            {
                "role": "system",
                "content": "你是记忆检索规划器。只返回 JSON，不要任何其他文字。",
            },
            {"role": "user", "content": prompt},
        ],
        temperature=0,
        response_format={"type": "json_object"},
        max_tokens=200,
    )

    content = response.choices[0].message.content.strip()
    return json.loads(content)
