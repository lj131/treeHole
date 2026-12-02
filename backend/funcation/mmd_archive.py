"""MMD 压缩包上传：安全解压 + 资源识别。

MMD 的贴图路径写在 PMX/PMD 内部，必须保持相对目录。让用户传一个 zip
比逐个选文件可靠得多，但 zip 也是典型的不可信输入：路径穿越、压缩炸弹、
同名覆盖、Windows/日语文件名编码都要处理。

设计原则：
- 只解压 MMD 需要的三类资源（模型 / 贴图 / 动作），其它文件（readme、
  license、`.DS_Store`、`__MACOSX`）直接跳过；
- 路径一律过 `model3d.safe_asset_path()`，落盘前再用 realpath 确认没跑出目标目录；
- 解压总量和条目数都有上限，按块写入并实时计数（`ZipInfo.file_size` 可以被伪造）；
- 失败时抛 `ValueError`，消息可直接回给前端。
"""

from __future__ import annotations

import os
import zipfile
from dataclasses import dataclass

from . import model3d

#: 压缩包本身的大小上限（默认取模型上限的 4 倍，至少 64MB）
MIN_ARCHIVE_MB = 64
ARCHIVE_SIZE_MULTIPLIER = 4

#: 解压后总大小上限（压缩包上限的 2 倍）
UNCOMPRESSED_MULTIPLIER = 2

#: 条目数上限：正常 MMD 包几百个文件，2000 已经非常宽松
MAX_ENTRIES = 2000

#: 解压时单次读取块大小
CHUNK_SIZE = 1024 * 1024

#: 压缩包里常见的垃圾文件 / 目录
_JUNK_DIRS = {"__MACOSX"}
_JUNK_NAMES = {".ds_store", "thumbs.db", "desktop.ini"}

#: 模型扩展名（与 model3d.EXTENSION_FORMAT_MAP 保持一致）
_MODEL_EXTENSIONS = {".pmx", ".pmd"}


@dataclass(frozen=True)
class MMDArchiveResult:
    """解压结果里的相对路径（posix 风格，不带 `/models/{token}/` 前缀）。"""

    model_path: str
    textures: tuple[str, ...]
    motions: tuple[str, ...]
    skipped: int


def max_archive_bytes() -> int:
    """压缩包大小上限：跟随模型上传上限放大 4 倍，最低 64MB。"""
    base = model3d.max_model_bytes()
    return max(MIN_ARCHIVE_MB * 1024 * 1024, base * ARCHIVE_SIZE_MULTIPLIER)


def max_uncompressed_bytes() -> int:
    return max_archive_bytes() * UNCOMPRESSED_MULTIPLIER


def decode_zip_name(name: str, flag_bits: int = 0) -> str:
    """还原 zip 里的文件名。

    Python 对没有 UTF-8 标志位的条目按 cp437 解码，日文/中文 zip 会变成乱码。
    这里把 cp437 还原成原始字节，再在 UTF-8 / Shift-JIS / GBK 里挑**最可信**的。

    **不能简单按顺序取第一个成功的编码**。Shift-JIS 的 0xA1–0xDF 是单字节
    半角片假名区，几乎任何 GBK 双字节都能被它"成功"解码 —— 实测「发」的
    GBK 是 `0xB7 0xA2`，Shift-JIS 会读成 `ｷ｢`；「肌」的 `0xBC 0xA1` 读成 `ｼ｡`。
    先试 Shift-JIS 就永远走不到 GBK 分支，贴图全部 404（2026-12-02 实测
    神里绫华.zip 的 `tex/发.png` / `tex/肌.png` 就是这么丢的）。

    所以改成按解码结果**打分**：真实汉字/假名加分，半角片假名（误解码的
    典型特征）扣分，控制字符重扣。同分时保持 UTF-8 > Shift-JIS > GBK 的顺序。
    """
    if flag_bits & 0x800:
        return name
    try:
        raw = name.encode("cp437")
    except UnicodeEncodeError:
        return name

    best: tuple[int, str] | None = None
    for encoding in ("utf-8", "shift_jis", "gbk"):
        try:
            decoded = raw.decode(encoding)
        except UnicodeDecodeError:
            continue
        if not decoded or "\x00" in decoded:
            continue
        score = _decoded_name_score(decoded)
        # 严格大于才替换：同分保留先试的编码（UTF-8 优先）
        if best is None or score > best[0]:
            best = (score, decoded)
    return best[1] if best else name


#: Shift-JIS 的半角片假名区（U+FF61–U+FF9F）。误把 GBK 当 Shift-JIS 解码时，
#: 结果会整段落在这里，是识别误解码最可靠的信号。
_HALFWIDTH_KATAKANA = range(0xFF61, 0xFFA0)


def _decoded_name_score(text: str) -> int:
    """给解码结果打分：越高越像真实文件名。"""
    score = 0
    for ch in text:
        code = ord(ch)
        if code < 0x80:  # ASCII：中性
            continue
        if code in _HALFWIDTH_KATAKANA:
            score -= 3  # 误解码的典型特征
        elif 0x3040 <= code <= 0x30FF:  # 平假名 / 全角片假名
            score += 3
        elif 0x4E00 <= code <= 0x9FFF or 0x3400 <= code <= 0x4DBF:  # CJK 汉字
            score += 3
        elif 0xFF01 <= code <= 0xFF60 or 0xFFA0 <= code <= 0xFFEF:  # 全角符号
            score += 1
        elif code < 0x20 or 0xE000 <= code <= 0xF8FF:  # 控制字符 / 私用区
            score -= 50
    return score


def _normalize_entry_name(name: str) -> str:
    """统一分隔符、去掉 `./` 前缀；绝对路径和 `..` 交给 safe_asset_path 拒绝。"""
    normalized = (name or "").replace("\\", "/").strip()
    while normalized.startswith("./"):
        normalized = normalized[2:]
    return normalized


def _is_junk(name: str) -> bool:
    parts = [part for part in name.split("/") if part]
    if any(part in _JUNK_DIRS for part in parts):
        return True
    base = parts[-1].lower() if parts else ""
    return base in _JUNK_NAMES or base.startswith("._")


def classify_asset(name: str) -> str | None:
    """按扩展名判断资源类型；不认识的返回 None（跳过）。"""
    ext = os.path.splitext(name.lower())[1]
    if ext in _MODEL_EXTENSIONS:
        return "model"
    if ext in model3d.MMD_TEXTURE_EXTENSIONS:
        return "texture"
    if ext in model3d.MMD_MOTION_EXTENSIONS:
        return "motion"
    return None


def pick_active_motion(motions: tuple[str, ...] | list[str]) -> str:
    """优先选 idle/待机/loop 类动作，否则取排序后的第一个。"""
    if not motions:
        return ""
    keywords = ("idle", "待機", "待机", "stand", "loop")

    def score(path: str) -> int:
        base = os.path.basename(path).lower()
        return 0 if any(word in base for word in keywords) else 1

    return sorted(motions, key=lambda path: (score(path), path))[0]


def _entry_names(zf: zipfile.ZipFile) -> list[tuple[zipfile.ZipInfo, str, str]]:
    """返回 (info, 解码后的名字, 安全相对路径)，只包含需要解压的资源。"""
    if len(zf.infolist()) > MAX_ENTRIES:
        raise ValueError(f"压缩包条目过多（上限 {MAX_ENTRIES} 个）")

    entries: list[tuple[zipfile.ZipInfo, str, str]] = []
    seen: set[str] = set()
    for info in zf.infolist():
        if info.is_dir():
            continue
        if info.flag_bits & 0x1:
            raise ValueError(f"压缩包包含加密文件，无法处理: {info.filename}")

        # 符号链接：外部属性高 16 位是 Unix mode，S_IFLNK = 0o120000。
        # 注意括号：`&` 的优先级低于 `==`，少一层括号会让判断恒为假。
        if ((info.external_attr >> 16) & 0o170000) == 0o120000:
            raise ValueError(f"压缩包包含符号链接，已拒绝: {info.filename}")

        decoded = _normalize_entry_name(decode_zip_name(info.filename, info.flag_bits))
        if not decoded or _is_junk(decoded):
            continue
        kind = classify_asset(decoded)
        if kind is None:
            continue

        try:
            rel = model3d.safe_asset_path(decoded)
        except ValueError as exc:
            raise ValueError(f"压缩包内路径不合法: {decoded!r}") from exc

        key = rel.lower()
        if key in seen:
            raise ValueError(f"压缩包内有重复文件路径: {rel}")
        seen.add(key)

        if info.file_size <= 0:
            raise ValueError(f"压缩包内文件为空: {rel}")
        if info.file_size > model3d.max_model_bytes():
            raise ValueError(
                f"压缩包内文件过大: {rel}（{info.file_size / 1024 / 1024:.1f}MB）"
            )

        entries.append((info, decoded, rel))
    return entries


def extract_mmd_archive(archive_path: str, dest_dir: str) -> MMDArchiveResult:
    """把 zip 里的 MMD 资源安全解压到 `dest_dir`。

    `dest_dir` 由调用方保证是全新的空目录；失败时调用方负责清理。
    """
    try:
        zf = zipfile.ZipFile(archive_path)
    except zipfile.BadZipFile as exc:
        raise ValueError("不是有效的 zip 压缩包") from exc

    with zf:
        entries = _entry_names(zf)
        models = [rel for _info, _decoded, rel in entries if classify_asset(rel) == "model"]
        if not models:
            raise ValueError("压缩包里没有找到 .pmx / .pmd 模型")
        if len(models) > 1:
            names = "、".join(models[:3])
            raise ValueError(f"压缩包里包含多个模型（{names}），请只保留一个")

        declared_total = sum(info.file_size for info, _decoded, _rel in entries)
        if declared_total > max_uncompressed_bytes():
            raise ValueError(
                f"压缩包解压后过大（{declared_total / 1024 / 1024:.0f}MB），"
                f"上限 {max_uncompressed_bytes() / 1024 / 1024:.0f}MB"
            )

        os.makedirs(dest_dir, exist_ok=True)
        root = os.path.realpath(dest_dir)
        total = 0
        written: list[str] = []

        for info, _decoded, rel in entries:
            dest = os.path.join(dest_dir, *rel.split("/"))
            real_dest = os.path.realpath(dest)
            if real_dest != root and not real_dest.startswith(root + os.sep):
                raise ValueError(f"压缩包内路径越界: {rel}")

            os.makedirs(os.path.dirname(dest), exist_ok=True)
            with zf.open(info) as src, open(dest, "wb") as out:
                while True:
                    chunk = src.read(CHUNK_SIZE)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > max_uncompressed_bytes():
                        raise ValueError(
                            f"压缩包解压后过大，上限 "
                            f"{max_uncompressed_bytes() / 1024 / 1024:.0f}MB"
                        )
                    out.write(chunk)
            written.append(rel)

        model_path = models[0]
        textures = tuple(sorted(rel for rel in written if classify_asset(rel) == "texture"))
        motions = tuple(sorted(rel for rel in written if classify_asset(rel) == "motion"))
        skipped = len(zf.infolist()) - len(entries)
        return MMDArchiveResult(
            model_path=model_path,
            textures=textures,
            motions=motions,
            skipped=skipped,
        )
