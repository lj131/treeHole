"""记忆检索的相关性门槛与集合分层（2026-12-01）。

背景（实测）：`retrieve_memories` 原来有两个问题 ——
  ① `FAIR_MIN_PER_COLLECTION=2` 保证**每个**集合都进 prompt，于是
     `[profile] 用户城市：未知`（距离 1.4277，全场最差）每轮都进去；
  ② 完全没有相关性门槛，距离多差都照收。
再加上 `recall_agent.FALLBACK_COLLECTIONS` 默认就检索 profile/relationship/story，
而这三个的内容**本来就在 system prompt 里**（画像 / 关系等级 / 当前剧情阶段）——
结果就是"她忽然提一件八竿子打不着的事"。

修法：结构化集合退出检索范围；语义集合按距离门槛过滤；保底只给语义集合。
"""
import pytest

from funcation import memory_rag, recall_agent, system_config

# ⚠️ 必须在**模块导入期**抓住真函数：
# conftest 的 `disable_rag` 是 session 级 fixture，会把 `retrieve_memories`
# 替换成 `lambda: []`。测试模块在 collection 阶段导入（早于 fixture 执行），
# 所以这里拿到的是原始实现。（踩过："单跑过、全量挂"。）
_REAL_RETRIEVE = memory_rag.retrieve_memories


def it(collection, score, text=None):
    return {
        "collection": collection,
        "score": score,
        "text": text or f"{collection}-{score}",
        "metadata": {},
    }


# ── 集合分层 ──────────────────────────────────────────────


def test_retrieval_sets_stay_in_sync():
    """两份名单必须一致 —— 否则一边改了另一边忘了，检索白花一次且看不出问题"""
    assert recall_agent.RETRIEVABLE_COLLECTIONS == memory_rag.RETRIEVAL_COLLECTIONS


def test_structured_collections_are_never_searched(monkeypatch):
    """显式要求检索 profile/relationship/story 也不该发出任何查询"""
    calls = []

    def fake_single(**kwargs):
        calls.append(kwargs["collection_type"])
        return [it(kwargs["collection_type"], 0.1)]

    monkeypatch.setattr(memory_rag, "_retrieve_single", fake_single)

    result = _REAL_RETRIEVE(
        1, "linwan", "随便问问",
        collections=["profile", "relationship", "story"],
    )

    assert calls == []          # 一条查询都没发
    assert result == []


def test_only_semantic_collections_are_queried(monkeypatch):
    calls = []

    def fake_single(**kwargs):
        calls.append(kwargs["collection_type"])
        return []

    monkeypatch.setattr(memory_rag, "_retrieve_single", fake_single)
    _REAL_RETRIEVE(1, "linwan", "随便问问", collections=None)

    assert sorted(calls) == sorted(memory_rag.RETRIEVAL_COLLECTIONS)
    assert "profile" not in calls
    assert "story" not in calls


# ── 相关性门槛 ────────────────────────────────────────────


def test_items_beyond_threshold_are_dropped(monkeypatch):
    monkeypatch.setattr(memory_rag, "max_distance", lambda: 1.25)
    monkeypatch.setattr(memory_rag, "fair_floor", lambda: 0)
    monkeypatch.setattr(
        memory_rag, "_retrieve_single",
        lambda **kw: [it(kw["collection_type"], 1.20), it(kw["collection_type"], 1.90)],
    )

    result = _REAL_RETRIEVE(1, "linwan", "q", collections=["long_memory"])

    assert [r["score"] for r in result] == [1.20]


def test_threshold_boundary_is_inclusive(monkeypatch):
    """正好等于门槛的条目保留（避免"调成 1.25 结果 1.25 那条没了"的困惑）"""
    monkeypatch.setattr(memory_rag, "max_distance", lambda: 1.25)
    monkeypatch.setattr(memory_rag, "fair_floor", lambda: 0)
    monkeypatch.setattr(
        memory_rag, "_retrieve_single",
        lambda **kw: [it(kw["collection_type"], 1.25)],
    )

    assert len(_REAL_RETRIEVE(1, "linwan", "q", collections=["long_memory"])) == 1


def test_all_above_threshold_returns_empty(monkeypatch):
    """全都超门槛 → 宁可返回空（她想不起来），也不硬塞"""
    monkeypatch.setattr(memory_rag, "max_distance", lambda: 1.0)
    monkeypatch.setattr(memory_rag, "fair_floor", lambda: 2)
    monkeypatch.setattr(
        memory_rag, "_retrieve_single",
        lambda **kw: [it(kw["collection_type"], 1.30), it(kw["collection_type"], 1.40)],
    )

    assert _REAL_RETRIEVE(1, "linwan", "q", collections=["long_memory"]) == []


def test_missing_score_is_kept(monkeypatch):
    """没有 score 的条目不能因为字段缺失被吞掉（排序时自然沉底）"""
    monkeypatch.setattr(memory_rag, "max_distance", lambda: 1.25)
    monkeypatch.setattr(memory_rag, "fair_floor", lambda: 0)
    monkeypatch.setattr(
        memory_rag, "_retrieve_single",
        lambda **kw: [{"collection": kw["collection_type"], "text": "no score", "metadata": {}}],
    )

    assert len(_REAL_RETRIEVE(1, "linwan", "q", collections=["long_memory"])) == 1


def test_threshold_is_read_at_runtime(monkeypatch):
    """配置改了必须**下一轮就生效**，不能是导入期快照（否则"可配置"是假的）"""
    monkeypatch.setattr(
        memory_rag, "_retrieve_single",
        lambda **kw: [it(kw["collection_type"], 1.20)],
    )
    monkeypatch.setattr(memory_rag, "fair_floor", lambda: 0)

    monkeypatch.setattr(memory_rag, "max_distance", lambda: 1.25)
    assert len(_REAL_RETRIEVE(1, "linwan", "q", collections=["long_memory"])) == 1

    monkeypatch.setattr(memory_rag, "max_distance", lambda: 1.10)
    assert _REAL_RETRIEVE(1, "linwan", "q", collections=["long_memory"]) == []


def test_config_defaults_are_wired():
    """schema 里必须真有这两项，且默认值来自模块常量"""
    assert system_config.get("rag.max_distance") == memory_rag.RAG_MAX_DISTANCE_DEFAULT
    assert system_config.get("rag.fair_floor") == memory_rag.FAIR_MIN_PER_COLLECTION


# ── 保底只给语义集合 ──────────────────────────────────────


def test_floor_does_not_pin_structured_collections():
    """story 分数最低，但保底不给它留席位 → 被 long_memory 挤掉"""
    items = [
        it("story", 0.50),
        it("long_memory", 1.90),
        it("long_memory", 1.95),
    ]
    picked = memory_rag.fair_top_k(
        items, top_k=2, min_per_collection=2,
        floor_collections=memory_rag._FAIR_FLOOR_COLLECTIONS,
    )

    assert [p["collection"] for p in picked] == ["long_memory", "long_memory"]


def test_floor_still_protects_semantic_collections():
    """语义集合之间仍然公平：events 再差也要有席位"""
    items = [it("long_memory", 1.00 + i * 0.01) for i in range(8)] + [it("events", 1.99)]
    picked = memory_rag.fair_top_k(
        items, top_k=3, min_per_collection=1,
        floor_collections=memory_rag._FAIR_FLOOR_COLLECTIONS,
    )

    assert "events" in [p["collection"] for p in picked]


def test_floor_none_keeps_legacy_behaviour():
    """不传 floor_collections 时行为与改动前一致（老测试不能被打破）"""
    items = [it("story", 0.50), it("long_memory", 1.90)]
    picked = memory_rag.fair_top_k(items, top_k=2, min_per_collection=2)

    assert {p["collection"] for p in picked} == {"story", "long_memory"}


def test_floor_zero_disables_pinning(monkeypatch):
    """rag.fair_floor=0 → 完全按相关性排，不保底"""
    monkeypatch.setattr(memory_rag, "max_distance", lambda: 2.0)
    monkeypatch.setattr(memory_rag, "fair_floor", lambda: 0)
    monkeypatch.setattr(
        memory_rag, "_retrieve_single",
        lambda **kw: [it(kw["collection_type"], 1.00 + len(kw["collection_type"]) / 100)],
    )

    result = _REAL_RETRIEVE(1, "linwan", "q", collections=["long_memory", "events"], top_k=1)

    assert len(result) == 1
    assert result[0]["collection"] == "events"   # 分数更低（名字更长），纯相关性胜出


# ── 边界 ──────────────────────────────────────────────────


def test_empty_collections_short_circuits(monkeypatch):
    called = []
    monkeypatch.setattr(memory_rag, "_retrieve_single", lambda **kw: called.append(1) or [])
    assert _REAL_RETRIEVE(1, "linwan", "q", collections=["story"]) == []
    assert called == []


def test_unknown_collection_is_ignored(monkeypatch):
    called = []
    monkeypatch.setattr(memory_rag, "_retrieve_single", lambda **kw: called.append(1) or [])
    _REAL_RETRIEVE(1, "linwan", "q", collections=["brand_new"])
    assert called == []


@pytest.mark.parametrize("bad", [None, "", "nope"])
def test_max_distance_falls_back_on_bad_config(monkeypatch, bad):
    """配置被写坏时退回常量，不能抛出去打断聊天"""
    monkeypatch.setattr(system_config, "get", lambda key: bad)
    assert memory_rag.max_distance() == memory_rag.RAG_MAX_DISTANCE_DEFAULT
