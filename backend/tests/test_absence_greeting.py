"""「你终于来了」—— 离开归来的问候判定（2026-12-01）。

判定是纯函数，所以能固定时间测。核心是三条：
  ① 分档（6h / 1 天 / 3 天）
  ② **一次离开只问候一次**（幂等键 = last_chat_time 的值）
  ③ 她刚主动说过话就别紧接着又来一句
"""
from datetime import datetime, timedelta

import pytest

from funcation import absence_greeting as ag

NOW = datetime(2026, 12, 1, 15, 0, 0)


def mem(hours_ago: float | None, **extra):
    """造一份记忆：`hours_ago` 小时前聊过天。None = 从没聊过。"""
    d = dict(extra)
    if hours_ago is not None:
        d["last_chat_time"] = (NOW - timedelta(hours=hours_ago)).isoformat()
    return d


# ── 分档 ──────────────────────────────────────────────────


@pytest.mark.parametrize(
    "hours,expected",
    [
        (0, 0), (5.9, 0), (6, 1), (23.9, 1), (24, 2), (71.9, 2), (72, 3), (500, 3),
    ],
)
def test_level_boundaries(hours, expected):
    assert ag.level_for(hours) == expected


def test_never_chatted_means_no_greeting():
    """新用户没有"离开"这回事"""
    assert ag.should_greet({}, now=NOW) == (0, 0.0)
    assert ag.should_greet(None, now=NOW) == (0, 0.0)


def test_short_absence_does_not_greet():
    level, hours = ag.should_greet(mem(3), now=NOW)
    assert level == 0
    assert hours == pytest.approx(3)


def test_tiers_map_to_levels():
    assert ag.should_greet(mem(8), now=NOW)[0] == 1
    assert ag.should_greet(mem(30), now=NOW)[0] == 2
    assert ag.should_greet(mem(100), now=NOW)[0] == 3


def test_zero_disables_feature():
    """`chat.absence_greeting_hours=0` = 关闭"""
    assert ag.should_greet(mem(100), now=NOW, min_hours=0) == (0, 0.0)


def test_bad_timestamp_does_not_crash():
    assert ag.should_greet({"last_chat_time": "不是时间"}, now=NOW) == (0, 0.0)
    assert ag.should_greet({"last_chat_time": 12345}, now=NOW) == (0, 0.0)


# ── 幂等：一次离开只问候一次 ──────────────────────────────


def test_greets_only_once_per_absence():
    m = mem(100)
    assert ag.should_greet(m, now=NOW)[0] == 3

    ag.mark_greeted(m, now=NOW)
    assert ag.should_greet(m, now=NOW)[0] == 0
    # 一小时后仍然不重复
    assert ag.should_greet(m, now=NOW + timedelta(hours=1))[0] == 0


def test_new_chat_rearms_the_greeting():
    """聊过天 last_chat_time 变了 → 下一次离开可以再问候"""
    m = mem(100)
    ag.mark_greeted(m, now=NOW)
    assert ag.should_greet(m, now=NOW)[0] == 0

    m["last_chat_time"] = (NOW - timedelta(hours=30)).isoformat()
    assert ag.should_greet(m, now=NOW)[0] == 2


def test_mark_greeted_uses_last_chat_time_as_key():
    m = mem(50)
    ag.mark_greeted(m, now=NOW)
    assert m["absence_greeting"]["greeted_for"] == m["last_chat_time"]
    assert m["absence_greeting"]["at"].startswith("2026-12-01T15:00")


# ── 不撞车：她刚说过话 ────────────────────────────────────


def test_skips_when_she_just_spoke():
    m = mem(100, proactive={"last_time": (NOW - timedelta(minutes=10)).isoformat()})
    assert ag.should_greet(m, now=NOW)[0] == 0


def test_allows_after_proactive_cooldown():
    m = mem(100, proactive={"last_time": (NOW - timedelta(hours=2)).isoformat()})
    assert ag.should_greet(m, now=NOW)[0] == 3


def test_broken_proactive_time_is_ignored():
    m = mem(100, proactive={"last_time": "garbage"})
    assert ag.should_greet(m, now=NOW)[0] == 3


# ── prompt 约束 ───────────────────────────────────────────


def test_prompt_carries_personality_and_limits():
    character = {"name": "林婉", "personality": "高冷、嘴硬"}
    m = mem(100, favorability=63, relationship={"level": "亲近"})
    p = ag.build_prompt(character, m, level=3, hours=100)

    assert "林婉" in p
    assert "高冷" in p
    assert "好感度 63" in p
    # 防"道德绑架"的硬约束必须写进去
    assert "不要指责" in p
    assert "20~40 字" in p


def test_prompt_uses_days_for_long_absence():
    p = ag.build_prompt({"name": "x"}, mem(100), level=3, hours=100)
    assert "4.2 天" in p
    p2 = ag.build_prompt({"name": "x"}, mem(10), level=1, hours=10)
    assert "10 小时" in p2


def test_prompt_low_favorability_asks_for_distance():
    p = ag.build_prompt({"name": "x"}, mem(100, favorability=20), level=3, hours=100)
    assert "疏远" in p


# ── 输出清洗 ──────────────────────────────────────────────


@pytest.mark.parametrize(
    "raw,expected",
    [
        ("  嗯，你来了。  ", "嗯，你来了。"),
        ("「嗯，你来了。」", "嗯，你来了。"),
        ("“嗯，你来了。”", "嗯，你来了。"),
        ("", ""),
    ],
)
def test_clean_strips_wrapping(raw, expected):
    assert ag._clean(raw) == expected


def test_clean_truncates_long_reply():
    long_text = "这一句话特别长" * 20 + "。"
    out = ag._clean(long_text)
    assert len(out) <= ag.MAX_REPLY_CHARS


def test_clean_cuts_at_sentence_end_when_possible():
    """截断时尽量收在句号上，别切出半句"""
    long_text = "第一句写到这里就够了。" + "后面还有很多很多话" * 10
    out = ag._clean(long_text)
    assert len(out) <= ag.MAX_REPLY_CHARS
    assert out.endswith("。")


def test_clean_keeps_normal_reply_untouched():
    text = "（别过头）你还知道回来。"
    assert ag._clean(text) == text
