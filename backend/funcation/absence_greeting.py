"""她记得你多久没来 —— 归来时的第一句话。

## 为什么需要它

现在系统**完全不知道"你多久没来了"**：`last_chat_time` 字段一直在写，
但没有任何地方读它来做反应。离开三天回来，她第一句仍是"嗯，什么事"——
这比任何 UI 瑕疵都伤。陪伴类产品的核心不是"她记得世界"，是"她在意你在不在"。

现有主动消息（`proactive_trigger`）的触发源是梦境 / 冲突 / 世界事件 / 剧情，
**没有一条是"因为想你"**。

## 为什么判定是纯函数

频率必须可控、可单测（不用等真时间、不依赖 LLM）。和 `incoming_call.should_call()`
/ `tension.py` / `circadian.py` 同一个模式：**代码决定"要不要"，LLM 只负责"怎么说"**。

## 三条硬约束

1. **不重复**：一次"离开"只问候一次。用 `last_chat_time` 的值做幂等键 ——
   聊过天它就变了，下次离开才会再触发。不需要额外的 `last_seen_at`。
2. **不撞车**：她 30 分钟内刚主动说过话（梦境/世界事件），就别再来一句"你终于来了"。
3. **不过火**：语气强度按离开时长分档，并且**受好感度约束** ——
   好感度低时"你怎么才来"会像道德绑架。
"""
from __future__ import annotations

import json
import logging
import re
from datetime import datetime
from typing import Any, Dict, Optional

logger = logging.getLogger(__name__)

#: 分档门槛（小时）：≥6h 轻、≥24h 明显、≥72h 强。
#: 低于 6 小时不触发 —— 上班/睡觉回来一次都问候会变成打卡机。
TIER_HOURS = (6, 24, 72)

#: 默认门槛（= 第一档）。配置项 `chat.absence_greeting_hours` 的默认值取这里，
#: 不要在 schema 里硬编码数字（会盖住常量、打挂 monkeypatch 测试）。
DEFAULT_MIN_HOURS = TIER_HOURS[0]

#: 刚主动说过话就别再问候（分钟）。避免"她刚发来一条梦"紧接着"你终于来了"。
RECENT_PROACTIVE_MINUTES = 30

#: 生成的回复长度约束（字符）。太长就不像随口一句了。
MAX_REPLY_CHARS = 60


def level_for(hours: float) -> int:
    """离开时长 → 语气强度 0~3（0 = 不问候）。纯函数。"""
    if hours < TIER_HOURS[0]:
        return 0
    if hours < TIER_HOURS[1]:
        return 1
    if hours < TIER_HOURS[2]:
        return 2
    return 3


def _parse_time(raw: Any) -> Optional[datetime]:
    if not isinstance(raw, str) or not raw:
        return None
    try:
        return datetime.fromisoformat(raw)
    except (ValueError, TypeError):
        return None


def should_greet(
    memory_data: Optional[Dict[str, Any]],
    *,
    now: Optional[datetime] = None,
    min_hours: float = TIER_HOURS[0],
) -> tuple[int, float]:
    """要不要问候、用第几档。返回 `(level, 离开小时数)`，level=0 表示不问候。

    `min_hours` 来自配置（`chat.absence_greeting_hours`，0 = 关闭）。
    """
    if min_hours <= 0 or not isinstance(memory_data, dict):
        return 0, 0.0

    now = now or datetime.now()
    raw_last = memory_data.get("last_chat_time")
    last = _parse_time(raw_last)
    if last is None:
        # 从没聊过 = 没有"离开"这回事（新用户不该被问候）
        return 0, 0.0

    hours = (now - last).total_seconds() / 3600
    if hours < min_hours:
        return 0, hours

    # 一次离开只问候一次：聊过天 last_chat_time 就变了，这里自然失效
    greeted_for = (memory_data.get("absence_greeting") or {}).get("greeted_for")
    if greeted_for and greeted_for == raw_last:
        return 0, hours

    # 她刚主动说过话 → 别紧接着又来一句
    last_proactive = _parse_time((memory_data.get("proactive") or {}).get("last_time"))
    if last_proactive is not None:
        if (now - last_proactive).total_seconds() / 60 < RECENT_PROACTIVE_MINUTES:
            return 0, hours

    return level_for(hours), hours


#: 每档的语气要求。**强度上限写死在这里**，不让模型自由发挥 ——
#: 说重了就是道德绑架（"你怎么才回来"），陪伴产品里这是赶人走。
_TIER_GUIDE = {
    1: "半天没见。轻描淡写一句就行，别表现出太在意，像随口一提。",
    2: "一两天没见。可以有一点点情绪（比如『还以为你不来了』），但仍然克制，不要质问。",
    3: "好几天没见。情绪明显一些：可以先冷淡/赌气一句，再露出在意；"
       "或者反过来先忍不住关心。**具体往哪个方向由你的性格决定**。",
}


def build_prompt(
    character: Dict[str, Any],
    memory_data: Dict[str, Any],
    level: int,
    hours: float,
) -> str:
    """拼生成用的 prompt。纯函数，方便单测语气约束是否写进去了。"""
    name = character.get("name") or "她"
    personality = character.get("personality") or character.get("description") or ""
    favor = memory_data.get("favorability", 50)
    relationship = (memory_data.get("relationship") or {}).get("level", "普通")

    memories = [str(m) for m in (memory_data.get("long_memory") or []) if m]
    recent = memories[-1] if memories else ""

    if hours < 48:
        away = f"{hours:.0f} 小时"
    else:
        away = f"{hours / 24:.1f} 天"

    return f"""你在扮演「{name}」。

人设：{personality}
和对方的关系：{relationship}（好感度 {favor}/100）

情况：对方已经 {away} 没有和你说话了，现在刚刚打开对话界面。

语气要求：{_TIER_GUIDE.get(level, _TIER_GUIDE[1])}

约束（很重要）：
1. 只输出对方会看到的那一句话，20~40 字，不要任何解释或旁白
2. 可以用括号写小动作，比如（顿了顿）、（别过头）
3. 不要说"我很想你"这种直白的告白 —— 你的性格不允许
4. 不要指责对方、不要阴阳怪气地算账
5. 不要提问式地审问对方去哪了
6. 不要提到"天数""小时"这类数字
7. 如果好感度低于 40，语气要更疏远，甚至只是淡淡应一声

{f"你最近记得的一件事：{recent}" if recent else ""}

直接输出那一句话："""


def _clean(text: str) -> str:
    text = (text or "").strip()
    text = re.sub(r"^```.*?\n|```$", "", text, flags=re.S).strip()
    # 模型偶尔会带引号包住整句，去掉外层引号
    for left, right in (("「", "」"), ("“", "”"), ('"', '"')):
        if text.startswith(left) and text.endswith(right) and len(text) > 2:
            text = text[1:-1].strip()
    # 超长截断（宁可短，别写成一段小作文）
    if len(text) > MAX_REPLY_CHARS:
        cut = text[:MAX_REPLY_CHARS]
        for ch in "。！？!?…":
            idx = cut.rfind(ch)
            if idx >= 10:
                cut = cut[: idx + 1]
                break
        text = cut
    return text


def generate(
    client,
    character: Dict[str, Any],
    memory_data: Dict[str, Any],
    level: int,
    hours: float,
) -> Optional[str]:
    """调一次轻量 LLM 生成开场白。失败返回 None（问候是点缀，不该影响主链路）。"""
    try:
        response = client.chat.completions.create(
            model="deepseek-chat",
            messages=[{"role": "user", "content": build_prompt(character, memory_data, level, hours)}],
            temperature=1.0,
            max_tokens=120,
        )
        text = _clean(response.choices[0].message.content or "")
        return text or None
    except Exception as e:  # noqa: BLE001 - 生成失败不能打断进页面
        logger.warning("[absence_greeting] 生成失败: %s", e)
        return None


def mark_greeted(memory_data: Dict[str, Any], *, now: Optional[datetime] = None) -> Dict[str, Any]:
    """记下"这次离开已经问候过了"。幂等键是 `last_chat_time` 的当前值。"""
    now = now or datetime.now()
    memory_data["absence_greeting"] = {
        "greeted_for": memory_data.get("last_chat_time") or "",
        "at": now.isoformat(),
    }
    return memory_data


def debug_state(memory_data: Dict[str, Any]) -> str:
    """诊断用：一眼看出为什么没触发。"""
    return json.dumps(
        {
            "last_chat_time": memory_data.get("last_chat_time"),
            "greeted_for": (memory_data.get("absence_greeting") or {}).get("greeted_for"),
        },
        ensure_ascii=False,
    )
