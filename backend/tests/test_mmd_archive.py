"""MMD 压缩包解压：路径安全 / 资源识别 / 编码 / 限额。"""
import zipfile

import pytest

from funcation import mmd_archive


def _zip(path, entries):
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, data in entries.items():
            zf.writestr(name, data)
    return str(path)


def test_decode_zip_name_legacy_shift_jis():
    raw = "モデル.pmx".encode("shift_jis")
    legacy = raw.decode("cp437")
    assert mmd_archive.decode_zip_name(legacy, 0) == "モデル.pmx"


def test_decode_zip_name_respects_utf8_flag():
    assert mmd_archive.decode_zip_name("模型.pmx", 0x800) == "模型.pmx"


def test_decode_zip_name_keeps_ascii():
    assert mmd_archive.decode_zip_name("model.pmx", 0) == "model.pmx"


@pytest.mark.parametrize("name", ["tex/发.png", "tex/肌.png", "服.png", "面.png"])
def test_decode_zip_name_gbk_beats_shift_jis_halfwidth(name):
    """GBK 中文名不能被 Shift-JIS 抢走。

    回归 2026-12-02：`decode_zip_name` 原本"先试 Shift-JIS，成功即返回"，
    而 Shift-JIS 的 0xA1–0xDF 是单字节半角片假名区，几乎所有 GBK 双字节
    都能被它"成功"解码成 `ｷ｢` 这类半角片假名 —— GBK 分支永远走不到。
    实测后果：神里绫华.zip 的 `tex/发.png`、`tex/肌.png` 落盘成
    `tex/ｷ｢.png`、`tex/ｼ｡.png`，PMX 内部引用对不上 → 头发和皮肤贴图 404。
    """
    raw = name.encode("gbk")
    legacy = raw.decode("cp437")
    # 前提：只要 Shift-JIS 能"成功"误解码，结果一定不是原名。
    # 「服」「面」这类字节在 Shift-JIS 里直接非法（抛异常），不会走误解码路径。
    try:
        mis = raw.decode("shift_jis")
    except UnicodeDecodeError:
        mis = None
    if mis is not None:
        assert mis != name
    assert mmd_archive.decode_zip_name(legacy, 0) == name


def test_decode_zip_name_still_prefers_real_shift_jis():
    """修 GBK 优先不能把真正的日文名带歪。"""
    for name in ("モデル.pmx", "髪.png", "テクスチャ/肌.bmp"):
        raw = name.encode("shift_jis")
        legacy = raw.decode("cp437")
        assert mmd_archive.decode_zip_name(legacy, 0) == name


def test_extract_nested_bundle_keeps_relative_paths(tmp_path):
    archive = _zip(tmp_path / "bundle.zip", {
        "MyModel/model.pmx": b"PMX" * 16,
        "MyModel/tex/body.png": b"\x89PNG" + b"t" * 32,
        "MyModel/idle.vmd": b"VMD" * 8,
        "MyModel/readme.txt": b"ignore me",
        "__MACOSX/._model.pmx": b"junk",
        ".DS_Store": b"junk",
    })
    dest = tmp_path / "dest"

    result = mmd_archive.extract_mmd_archive(archive, str(dest))

    assert result.model_path == "MyModel/model.pmx"
    assert result.textures == ("MyModel/tex/body.png",)
    assert result.motions == ("MyModel/idle.vmd",)
    assert (dest / "MyModel" / "model.pmx").exists()
    assert (dest / "MyModel" / "tex" / "body.png").exists()
    assert not (dest / "MyModel" / "readme.txt").exists()
    assert result.skipped >= 3


def test_extract_rejects_path_traversal(tmp_path):
    archive = _zip(tmp_path / "bundle.zip", {
        "model.pmx": b"PMX" * 8,
        "../escape.png": b"x" * 16,
    })
    with pytest.raises(ValueError, match="路径不合法"):
        mmd_archive.extract_mmd_archive(archive, str(tmp_path / "dest"))
    assert not (tmp_path / "escape.png").exists()


def test_extract_rejects_symlink_entry(tmp_path):
    path = tmp_path / "bundle.zip"
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("model.pmx", b"PMX" * 8)
        link = zipfile.ZipInfo("link.png")
        link.external_attr = 0o120777 << 16
        zf.writestr(link, b"")
    with pytest.raises(ValueError, match="符号链接"):
        mmd_archive.extract_mmd_archive(str(path), str(tmp_path / "dest"))


def test_extract_rejects_multiple_models(tmp_path):
    archive = _zip(tmp_path / "bundle.zip", {
        "a.pmx": b"PMX" * 8,
        "b.pmd": b"PMD" * 8,
    })
    with pytest.raises(ValueError, match="多个模型"):
        mmd_archive.extract_mmd_archive(archive, str(tmp_path / "dest"))


def test_extract_rejects_missing_model(tmp_path):
    archive = _zip(tmp_path / "bundle.zip", {"body.png": b"x" * 16})
    with pytest.raises(ValueError, match="没有找到"):
        mmd_archive.extract_mmd_archive(archive, str(tmp_path / "dest"))


def test_extract_rejects_duplicate_paths_case_insensitive(tmp_path):
    archive = _zip(tmp_path / "bundle.zip", {
        "model.pmx": b"PMX" * 8,
        "Body.png": b"a" * 16,
        "body.png": b"b" * 16,
    })
    with pytest.raises(ValueError, match="重复文件路径"):
        mmd_archive.extract_mmd_archive(archive, str(tmp_path / "dest"))


def test_extract_rejects_oversize_uncompressed(tmp_path, monkeypatch):
    archive = _zip(tmp_path / "bundle.zip", {
        "model.pmx": b"PMX" * 1024,
        "body.png": b"x" * 1024,
    })
    monkeypatch.setattr(mmd_archive, "max_uncompressed_bytes", lambda: 128)
    with pytest.raises(ValueError, match="解压后过大"):
        mmd_archive.extract_mmd_archive(archive, str(tmp_path / "dest"))


def test_extract_rejects_empty_asset(tmp_path):
    archive = _zip(tmp_path / "bundle.zip", {
        "model.pmx": b"PMX" * 8,
        "body.png": b"",
    })
    with pytest.raises(ValueError, match="文件为空"):
        mmd_archive.extract_mmd_archive(archive, str(tmp_path / "dest"))


def test_extract_accepts_sphere_maps(tmp_path):
    archive = _zip(tmp_path / "bundle.zip", {
        "model.pmx": b"PMX" * 8,
        "toon.spa": b"SPA" * 8,
        "toon.sph": b"SPH" * 8,
    })
    result = mmd_archive.extract_mmd_archive(archive, str(tmp_path / "dest"))
    assert result.textures == ("toon.spa", "toon.sph")


def test_pick_active_motion_prefers_idle():
    assert mmd_archive.pick_active_motion(("dance.vmd", "idle_loop.vmd")) == "idle_loop.vmd"
    assert mmd_archive.pick_active_motion(("待機.vmd", "dance.vmd")) == "待機.vmd"
    assert mmd_archive.pick_active_motion(("b.vmd", "a.vmd")) == "a.vmd"
    assert mmd_archive.pick_active_motion(()) == ""
