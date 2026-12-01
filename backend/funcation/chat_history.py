"""聊天历史展示切片（2026-12-01）。

`/history` 早先写死 `messages[-10:]`。分段回复上线后一轮可能是
「1 条 user + 3 条 assistant（+ 插嘴 / 问候）」，10 条原始消息只剩 2–3 轮，
刷新一次就看不到刚才聊过的前几轮。

这里按**用户轮次**切：一轮里的所有 assistant / 插嘴都完整保留，
不会被从中间截断。只影响展示，不改真源。
"""
from typing import Any, Dict, List, Sequence

DEFAULT_MAX_TURNS = 10


def recent_turns(
    messages: Sequence[Dict[str, Any]],
    max_turns: int = DEFAULT_MAX_TURNS,
) -> List[Dict[str, Any]]:
    """取最近 `max_turns` 个用户轮次，返回从第一轮 user 到结尾的所有消息。

    边界：
    - `max_turns <= 0` → 空列表；
    - 历史不足 / 没有 user 消息（纯问候）→ 原样返回，不砍半轮；
    - 切点一定落在 user 消息上，不会把一轮分段回复切掉一半。
    """
    if max_turns <= 0:
        return []

    items = list(messages)
    user_indices = [
        i for i, m in enumerate(items)
        if isinstance(m, dict) and m.get("role") == "user"
    ]
    if len(user_indices) <= max_turns:
        return items

    return items[user_indices[-max_turns]:]
