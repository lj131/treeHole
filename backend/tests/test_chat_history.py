"""聊天历史按轮切片（2026-12-01 分段收尾）。"""
from funcation.chat_history import recent_turns


def _turn(n: int, segments: int = 3) -> list[dict]:
    return [{"role": "user", "content": f"问{n}"}] + [
        {"role": "assistant", "content": f"答{n}-{i}", "continuation": i > 0}
        for i in range(segments)
    ]


def test_recent_turns_keeps_whole_last_10_turns():
    """12 轮 × 4 条 → 只回最近 10 轮（40 条），不是最后 10 条消息"""
    msgs: list[dict] = []
    for i in range(12):
        msgs.extend(_turn(i))

    out = recent_turns(msgs, max_turns=10)

    assert len(out) == 40
    assert out[0] == {"role": "user", "content": "问2"}
    assert out[-1] == {"role": "assistant", "content": "答11-2", "continuation": True}


def test_never_cuts_a_burst_in_the_middle():
    """切点必须落在 user 上；assistant 的插嘴/分段不会被拦腰截断"""
    msgs: list[dict] = []
    for i in range(12):
        msgs.extend(_turn(i))
    msgs.append({"role": "assistant", "content": "插嘴", "speaker": "小梅"})

    out = recent_turns(msgs, max_turns=2)

    assert out[0]["role"] == "user"
    assert out[0]["content"] == "问10"
    assert out[-1]["content"] == "插嘴"
    # 最近两轮的 assistant 全在
    assert sum(1 for m in out if m["content"].startswith("答")) == 6


def test_short_history_is_unchanged():
    msgs = _turn(0, segments=1) + _turn(1, segments=2)
    assert recent_turns(msgs, max_turns=10) == msgs


def test_history_without_user_messages_is_kept():
    """纯问候（没有 user 轮次）不能被当成「0 轮」砍掉"""
    msgs = [{"role": "assistant", "content": "你终于来了。"}]
    assert recent_turns(msgs) == msgs


def test_zero_max_turns_returns_empty():
    assert recent_turns(_turn(0), max_turns=0) == []
    assert recent_turns(_turn(0), max_turns=-3) == []
