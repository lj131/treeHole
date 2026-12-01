"""流式回复分段器 —— 让角色像真人一样"分几条发"。

问题：`/chat/stream` 把 DeepSeek 的 token 一路追加进**同一个气泡**，
于是再长的回复也是一整段糊上去 —— 观感是"她在念稿"，不是"她在跟你说话"。

做法：在 token 流里找**句子边界**断开，前端把每一段渲染成独立气泡。
**不改 LLM 输出、不改存储** —— 历史里存的仍是完整文本，切分只影响展示。

设计要点：
1. **不在第一个 token 就断**：第一段要攒够 `min_chars` 才允许断，
   否则会切出"嗯。"这种碎片。第一段本来就随 token 实时出现，攒字不增加等待。
2. **每段门槛一致**（默认 50 字）：试过"越往后门槛越高"（50/90/130），
   结果 150 字的回复被切成 50/90/10 —— 尾巴只剩 10 个字，像话没说完。
   固定门槛切出来是 50/50/50，读起来才像正常连发。
3. **只在句末标点断**：逗号、顿号一律不断（切在句中读起来别扭）。
4. **引号没闭合不断**：「她说。我知道了。」这类会在引号中间断开。
5. **段数封顶**（默认 3）：不然 300 字的回复会变成 7 个气泡。

⚠️ **token 是多字符的**（DeepSeek 常见 2~4 个汉字一块），所以不能只看
`buf[-1]` 是不是句号 —— `"清单。（停了一下）"` 作为一块到达时，末尾是 `）`，
句号在中间，只查末尾会**永远断不了**（2026-12-01 实测踩到）。
因此 `feed()` 在**块内部**找断点，把块切成"前半 / 断点 / 后半"再返回。
"""
from __future__ import annotations

#: 允许断开的句末标点。**不含逗号/顿号/分号** —— 断在句中比不断更难读。
BREAK_CHARS = "。！？!?…～~"

#: 成对引号：左开右闭。只要某个左引号比右引号多，就认为"还在引号里"。
_QUOTE_PAIRS = (("「", "」"), ("『", "』"), ("“", "”"))

#: 默认值（可被 `system_config` 覆盖，见 `api/api.py`）
DEFAULT_MIN_CHARS = 50
DEFAULT_MAX_SEGMENTS = 3

#: `feed()` 返回的事件类型
EVENT_TEXT = "text"
EVENT_BREAK = "break"


def _inside_quote(text: str) -> bool:
    """是否还在未闭合的引号里（是 → 不许断）。"""
    for left, right in _QUOTE_PAIRS:
        if text.count(left) > text.count(right):
            return True
    return False


class ReplySegmenter:
    """有状态的切分器：喂 token，吐出"该发哪些字 / 该在哪断"。

    用法（见 `api/api.py` 的 `/chat/stream`）：

        seg = ReplySegmenter()
        for kind, payload in seg.feed(token):
            if kind == EVENT_TEXT:
                yield token_event(payload)
            else:
                yield break_event
    """

    def __init__(self, min_chars: int = DEFAULT_MIN_CHARS,
                 max_segments: int = DEFAULT_MAX_SEGMENTS):
        # `is None` 而不是 `or`：0 是"配置写错了"，不是"没配"，
        # 交给下面的下界收敛（→10）比静默换成默认值更好预测。
        if min_chars is None:
            min_chars = DEFAULT_MIN_CHARS
        if max_segments is None:
            max_segments = DEFAULT_MAX_SEGMENTS
        # 下界兜底：小于 10 字就开始断，切出来的碎片没法看
        self.min_chars = max(10, int(min_chars))
        self.max_segments = max(1, int(max_segments))
        self.buf = ""
        self.segments = 1
        #: 每个断点在**整段回复**里的字符偏移。落进历史后，前端刷新时
        #: 按同样的偏移把一条消息拆回多条气泡 —— 不然"连发三条"刷新后
        #: 会合并成一条（2026-12-01 踩过）。
        self.breaks: list[int] = []
        self.consumed = 0

    # ------------------------------------------------------------------
    def _find_cut(self, text: str) -> int | None:
        """在 `text` 里找**可以断开的位置**（返回切点，None = 这块不能断）。

        切点是"断点字符的下一个下标"，即 `text[:cut]` 归上一段。
        """
        if self.max_segments <= 1 or self.segments >= self.max_segments:
            return None

        base = len(self.buf)
        for i, ch in enumerate(text):
            if ch not in BREAK_CHARS and ch != "\n":
                continue
            if base + i + 1 < self.min_chars:
                continue
            # 引号必须在这一段内闭合，否则会把别人的话切成两半
            if _inside_quote(self.buf + text[: i + 1]):
                continue
            return i + 1
        return None

    def feed(self, text: str) -> list[tuple[str, str | None]]:
        """喂一块 token，返回事件列表：`[("text", 片段), ("break", None), ...]`"""
        events: list[tuple[str, str | None]] = []
        if not text:
            return events

        self.consumed += len(text)
        cut = self._find_cut(text)
        if cut is None:
            self.buf += text
            events.append((EVENT_TEXT, text))
            return events

        head, tail = text[:cut], text[cut:]
        self.buf += head
        events.append((EVENT_TEXT, head))
        events.append((EVENT_BREAK, None))
        # `consumed` 已经包含 tail，减去它才是断点的真实偏移
        self.breaks.append(self.consumed - len(tail))
        self.buf = ""
        self.segments += 1

        # 尾巴进新段。长 token 里可能还藏着下一个断点，递归处理（会自然收敛）。
        events.extend(self.feed(tail))
        return events

    def storage_breaks(self, total_chars: int) -> list[int]:
        """要落进历史的断点：丢掉越界和正好落在末尾的。

        流可能在最后一个句号上断开，前端会丢掉那个空尾泡
        （`_dropEmptyTrailingBubbles`），历史里也不该留这个偏移。
        """
        return [b for b in self.breaks if 0 < b < total_chars]
