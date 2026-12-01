"""流式回复分段器（2026-12-01）。

目的：让长回复像真人一样分几条发。切分只影响**展示**，
`full_reply` 与落库历史仍是完整文本 —— 所以这里测的是"在哪断"，不是"断得对不对"。

⚠️ 关键：token 是**多字符**的。`"清单。（停了一下）"` 作为一块到达时末尾是 `）`，
只查 `buf[-1]` 会永远断不了 —— 这些测试特意用多字符块覆盖它。
"""
import pytest

from funcation.reply_segmenter import EVENT_BREAK, EVENT_TEXT, ReplySegmenter


def split(text: str, chunk: int = 1, **kw) -> list[str]:
    """按 `chunk` 个字符一块喂（模拟真实 token 流），返回切出来的段落。"""
    seg = ReplySegmenter(**kw)
    out, cur = [], ""
    for i in range(0, len(text), chunk):
        for kind, payload in seg.feed(text[i:i + chunk]):
            if kind == EVENT_TEXT:
                cur += payload or ""
            elif kind == EVENT_BREAK:
                out.append(cur)
                cur = ""
    out.append(cur)
    return out


def test_short_reply_is_not_split():
    """短回复不切 —— 否则会切出「嗯。」这种碎片"""
    assert split("嗯，我在。", min_chars=50) == ["嗯，我在。"]


def test_breaks_only_at_sentence_end():
    """逗号/顿号不断，只在句末标点断"""
    text = "我先去了图书馆，然后去了食堂，最后回到宿舍，一路上都在想你说的话。"
    segs = split(text, min_chars=10, max_segments=5)

    assert segs[0].endswith("。")
    assert all(not s.endswith("，") for s in segs)


def test_respects_min_chars():
    """第一段没攒够 min_chars 就不许断，哪怕已经出现句号"""
    segs = split("好的。" * 20, min_chars=50)
    assert len(segs[0]) >= 50


def test_does_not_break_inside_quotes():
    """引号没闭合不断 —— 否则会把别人的话切成两半"""
    text = "她说「好的我知道了。」然后就走了。"
    segs = split(text, min_chars=5, max_segments=5)
    assert "「好的我知道了。」" in segs[0]


def test_max_segments_caps_the_split():
    """段数封顶：长回复不能变成一堆气泡，且一个字都不许丢"""
    text = "这一句话用来凑字数。 " * 40
    segs = split(text, min_chars=10, max_segments=3)
    assert len(segs) <= 3
    assert "".join(segs) == text


def test_max_segments_one_disables_splitting():
    """`chat.segment_max=1` = 关闭分段（回到一整段）"""
    text = "第一句。第二句。第三句。"
    assert split(text, min_chars=10, max_segments=1) == [text]


def test_newline_is_a_break_point():
    """换行也算天然段落边界"""
    text = "第一行写点东西在这里凑够字数吧\n第二行继续写"
    segs = split(text, min_chars=10, max_segments=3)
    assert len(segs) == 2
    assert segs[0].endswith("\n")


def test_no_content_lost():
    """切分不能吞字（最要紧的一条）"""
    text = (
        "今天下午我一直在图书馆整理资料，窗外的光一点点斜过来。"
        "后来我去买了杯咖啡，回来发现你已经坐在那里了。"
        "你到底在想什么呢？"
    )
    assert "".join(split(text, min_chars=30, max_segments=3)) == text


def test_empty_input_does_not_break():
    seg = ReplySegmenter(min_chars=10)
    assert seg.feed("") == []
    assert seg.feed("   ") == [(EVENT_TEXT, "   ")]


def test_min_chars_has_a_floor():
    """小于 10 字就开始断，切出来没法看 —— 强制抬到 10"""
    assert ReplySegmenter(min_chars=1).min_chars == 10
    assert ReplySegmenter(min_chars=0).min_chars == 10


def test_bad_config_values_fall_back():
    """配置写坏（None / 负数）不能把聊天打断"""
    seg = ReplySegmenter(min_chars=None, max_segments=None)  # type: ignore[arg-type]
    assert seg.min_chars > 0
    assert seg.max_segments >= 1


@pytest.mark.parametrize("text", ["", "。", "。。。", "   。"])
def test_degenerate_inputs(text):
    split(text, min_chars=10)


def test_segments_are_roughly_balanced():
    """门槛固定 → 切出来长度接近，不会出现 50/90/10 这种尾巴"""
    segs = split("这是一句用来测试的话。 " * 12, min_chars=20, max_segments=3)
    assert len(segs) >= 2
    body = [len(s) for s in segs[:-1]]
    assert max(body) - min(body) <= 12


# ── 多字符 token（真实 DeepSeek 行为）─────────────────────────


def test_multi_char_chunks_are_still_split():
    """**回归**：一块里含着句号时，不能因为"末尾不是句号"就永远断不了。

    实测原实现把整段 65 字的回复塞进一个气泡，只因为最后一块是
    `"清单。（停了一下）"` —— 末尾是 `）`。
    """
    text = (
        "（隔了一阵才回，语气还是冷的）最近？（顿了顿）清点体育馆的损失，"
        "重排校庆的方案，晚上理物资清单。（停了一下）都是些没人愿意干的活。"
    )
    segs = split(text, chunk=3, min_chars=40, max_segments=3)

    assert len(segs) >= 2, "多字符 token 下必须还能切开"
    assert "".join(segs) == text
    assert segs[0].endswith("。")


def test_break_lands_exactly_after_punctuation():
    """断点必须紧贴句号 —— 不能把句号后面的字带进上一段"""
    text = "第一句写满二十个字来凑够门槛吧。第二句接着往下说。"
    segs = split(text, chunk=4, min_chars=10, max_segments=3)
    for s in segs[:-1]:
        assert s.endswith("。"), f"段尾不是句号：{s!r}"


# ── 断点偏移（刷新后还原气泡）─────────────────────────────


def test_breaks_offsets_reconstruct_the_full_text():
    """`breaks` 存进历史后，前端按偏移切片必须能拼回原文，一个字不差"""
    text = (
        "（沉默了几秒才回，语气还是硬，但没刚才那么冲了）名额。"
        "大社团不肯让，小社团争不到。（又补一句）你问这个干嘛。"
    )
    seg = ReplySegmenter(min_chars=15, max_segments=3)
    for i in range(0, len(text), 3):
        seg.feed(text[i:i + 3])

    assert len(seg.breaks) >= 1
    assert seg.breaks == sorted(seg.breaks)
    assert all(b <= len(text) for b in seg.breaks)

    stored = seg.storage_breaks(len(text))
    assert stored
    assert all(0 < b < len(text) for b in stored)

    pieces, prev = [], 0
    for b in stored:
        pieces.append(text[prev:b])
        prev = b
    pieces.append(text[prev:])
    assert "".join(pieces) == text
    # 每一段都该在句末断开（断点落在标点之后）
    for p in pieces[:-1]:
        assert p.endswith("。"), f"断点不在句末：{p!r}"


def test_no_break_offset_at_very_end_after_storage_filter():
    """末尾断点在落历史前会被丢掉（流里会先建空泡，前端也已经丢掉）"""
    text = "第一句写满十五个字来凑门槛。第二句收尾。"
    seg = ReplySegmenter(min_chars=15, max_segments=3)
    for i in range(0, len(text), 2):
        seg.feed(text[i:i + 2])

    assert all(b < len(text) for b in seg.storage_breaks(len(text)))


def test_breaks_match_number_of_break_events():
    seg = ReplySegmenter(min_chars=10, max_segments=4)
    events = []
    for ch in "第一句话够长了。第二句话也够长。第三句再来一次。第四句收尾。":
        events.extend(seg.feed(ch))

    n_break = sum(1 for kind, _ in events if kind == EVENT_BREAK)
    assert n_break == len(seg.breaks)
