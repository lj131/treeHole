"""3D 模型 API 集成测试：/character/model 上传 / 配置 / 删除 / 权限。

依赖 conftest 的 session 级 TestClient + function 级 tmp_data_dir（cwd 隔离）。
"""
import io
import json
import os
import uuid
import zipfile
from pathlib import Path

import pytest

CHAR_ID = "linwan"


def _unique(prefix="user"):
    return f"{prefix}_{uuid.uuid4().hex[:8]}"


@pytest.fixture
def admin_token(client):
    r = client.post("/auth/login", json={"username": "admin", "password": "admin123"})
    assert r.status_code == 200, r.text
    return r.json()["token"]


@pytest.fixture
def approved_user(client, admin_token):
    """注册 + admin 审批通过，返回 (token, user_id)。"""
    name = _unique()
    pwd = "pass1234"
    reg = client.post("/auth/register", json={"username": name, "password": pwd})
    assert reg.status_code == 200, reg.text
    user_id = reg.json()["user"]["id"]

    apv = client.post(f"/auth/admin/approve/{user_id}",
                      headers={"Authorization": f"Bearer {admin_token}"})
    assert apv.status_code == 200, apv.text

    lg = client.post("/auth/login", json={"username": name, "password": pwd})
    assert lg.status_code == 200, lg.text
    return lg.json()["token"], user_id


@pytest.fixture(autouse=True)
def _clear_character_cache():
    """角色文件有 mtime 缓存（类属性），跨测试的 tmp 目录可能撞 mtime，先清干净。"""
    from funcation.memory_center import MemoryCenter
    MemoryCenter._character_cache.clear()
    yield
    MemoryCenter._character_cache.clear()


@pytest.fixture
def auth(approved_user):
    token, _uid = approved_user
    return {"Authorization": f"Bearer {token}"}


def _model_files():
    """当前 cwd（测试私有 tmp）下 data/models 里已落盘的模型文件。"""
    d = Path("data/models")
    if not d.exists():
        return []
    return sorted(p.name for p in d.iterdir() if p.is_file() and not p.name.startswith("."))


def _char_json(char_id=CHAR_ID):
    return json.loads((Path("data/characters") / f"{char_id}.json").read_text(encoding="utf-8"))


def _avatar_files():
    """当前 cwd（测试私有 tmp）下 data/avatars 里已落盘的头像文件。"""
    d = Path("data/avatars")
    if not d.exists():
        return []
    return sorted(p.name for p in d.iterdir() if p.is_file() and not p.name.startswith("."))


def _bundle_dirs():
    """data/models 下的 MMD 资源目录（token 文件夹，不是散装模型文件）。"""
    d = Path("data/models")
    if not d.exists():
        return []
    return sorted(p.name for p in d.iterdir() if p.is_dir() and not p.name.startswith("."))


def _upload_mmd(client, headers, model=("avatar.pmx", b"PMX" * 64),
                textures=None, motions=None, char_id=CHAR_ID):
    files = [("model", model)]
    files += [("textures", t) for t in (textures or [])]
    files += [("motions", m) for m in (motions or [])]
    return client.post(
        f"/character/model/mmd?character_id={char_id}",
        files=files,
        headers=headers,
    )


def _zip_bytes(entries):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        for name, data in entries.items():
            zf.writestr(name, data)
    return buf.getvalue()


def _upload_mmd_archive(client, headers, entries, filename="bundle.zip", char_id=CHAR_ID):
    return client.post(
        f"/character/model/mmd?character_id={char_id}",
        files={"archive": (filename, _zip_bytes(entries), "application/zip")},
        headers=headers,
    )


def _make_owned_character(user_id: int, char_id: str = "char_owned"):
    """直接落盘一个「属于该用户」的角色（避开 AI 生成角色这条 LLM 路径）。"""
    data = {
        "id": char_id,
        "name": "测试角色",
        "description": "",
        "personality": "",
        "system_prompt": "测试角色",
        "avatar": "",
        "created_by": user_id,
    }
    (Path("data/characters") / f"{char_id}.json").write_text(
        json.dumps(data, ensure_ascii=False), encoding="utf-8"
    )
    return char_id


# ---------- GET ----------

def test_get_model_unconfigured(client, tmp_data_dir, auth):
    r = client.get(f"/character/model?character_id={CHAR_ID}", headers=auth)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["character_id"] == CHAR_ID
    assert body["model3d"] is None
    assert body["max_size_mb"] > 0
    assert "neutral" in body["supported_expressions"]


def test_get_model_requires_auth(client, tmp_data_dir):
    r = client.get(f"/character/model?character_id={CHAR_ID}")
    assert r.status_code in (401, 403), r.text


def test_get_model_unknown_character_404(client, tmp_data_dir, auth):
    r = client.get("/character/model?character_id=no_such_char", headers=auth)
    assert r.status_code == 404, r.text


# ---------- 上传 ----------

def test_upload_vrm_binds_to_character(client, tmp_data_dir, auth):
    payload = b"glTF-fake-binary" * 64
    r = client.post(
        f"/character/model?character_id={CHAR_ID}",
        files={"file": ("avatar.vrm", payload, "application/octet-stream")},
        headers=auth,
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["message"] == "模型上传成功"
    cfg = body["model3d"]
    assert cfg["format"] == "vrm"
    assert cfg["url"].startswith(f"/models/{CHAR_ID}_")
    assert cfg["enabled"] is True

    # 文件真的落盘 + 内容一致
    files = _model_files()
    assert len(files) == 1, files
    assert Path("data/models", files[0]).read_bytes() == payload

    # 角色 JSON 已写入 model3d
    saved = _char_json()
    assert saved["model3d"]["url"] == cfg["url"]

    # GET 能读回同一份配置
    got = client.get(f"/character/model?character_id={CHAR_ID}", headers=auth).json()
    assert got["model3d"]["url"] == cfg["url"]


def test_upload_glb_uses_glb_format(client, tmp_data_dir, auth):
    r = client.post(
        f"/character/model?character_id={CHAR_ID}",
        files={"file": ("avatar.glb", b"x" * 128, "model/gltf-binary")},
        headers=auth,
    )
    assert r.status_code == 200, r.text
    assert r.json()["model3d"]["format"] == "glb"
    assert _model_files()[0].endswith(".glb")


def test_upload_rejects_unsupported_extension(client, tmp_data_dir, auth):
    r = client.post(
        f"/character/model?character_id={CHAR_ID}",
        files={"file": ("virus.exe", b"MZ" * 32, "application/octet-stream")},
        headers=auth,
    )
    assert r.status_code == 200, r.text
    assert "error" in r.json()
    # 不留残渣（临时 .part 也要清掉）
    assert _model_files() == []
    assert "model3d" not in _char_json()


def test_upload_rejects_oversize(client, tmp_data_dir, auth, monkeypatch):
    monkeypatch.setenv("MODEL_MAX_MB", "0.001")  # ≈1KB
    r = client.post(
        f"/character/model?character_id={CHAR_ID}",
        files={"file": ("big.vrm", b"y" * 5000, "application/octet-stream")},
        headers=auth,
    )
    assert r.status_code == 200, r.text
    assert "过大" in r.json()["error"]
    assert _model_files() == []


def test_reupload_replaces_and_cleans_old_file(client, tmp_data_dir, auth):
    first = client.post(
        f"/character/model?character_id={CHAR_ID}",
        files={"file": ("a.vrm", b"a" * 100, "application/octet-stream")},
        headers=auth,
    ).json()["model3d"]["url"]

    second = client.post(
        f"/character/model?character_id={CHAR_ID}",
        files={"file": ("b.vrm", b"b" * 100, "application/octet-stream")},
        headers=auth,
    ).json()["model3d"]["url"]

    assert first != second
    files = _model_files()
    assert len(files) == 1, files  # 旧文件被清理
    assert Path("data/models", files[0]).read_bytes() == b"b" * 100


def test_single_upload_rejects_mmd_with_hint(client, tmp_data_dir, auth):
    """MMD 必须有 bundle，单文件上传不能生成半成品配置。"""
    r = client.post(
        f"/character/model?character_id={CHAR_ID}",
        files={"file": ("avatar.pmx", b"x" * 128, "application/octet-stream")},
        headers=auth,
    )
    assert r.status_code == 200, r.text
    assert "/character/model/mmd" in r.json()["error"]
    assert _model_files() == []
    assert _bundle_dirs() == []


def test_upload_requires_approved(client, tmp_data_dir):
    """pending 用户（未审批）不能上传模型。"""
    name = _unique()
    client.post("/auth/register", json={"username": name, "password": "pass1234"})
    token = client.post("/auth/login",
                        json={"username": name, "password": "pass1234"}).json()["token"]
    r = client.post(
        f"/character/model?character_id={CHAR_ID}",
        files={"file": ("a.vrm", b"z" * 10, "application/octet-stream")},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert r.status_code == 403, r.text


# ---------- MMD 多文件上传 ----------

def test_upload_mmd_bundle_keeps_relative_asset_paths(client, tmp_data_dir, auth):
    """贴图子目录不能被拍平：PMX 内部引用的是相对路径。"""
    r = _upload_mmd(
        client, auth,
        textures=[
            ("tex/body.png", b"\x89PNG" + b"t" * 64, "image/png"),
            ("face.jpg", b"\xff\xd8" + b"f" * 64, "image/jpeg"),
        ],
        motions=[("idle.vmd", b"VMD" * 32, "application/octet-stream")],
    )
    assert r.status_code == 200, r.text
    body = r.json()
    cfg = body["model3d"]
    assert body["message"] == "MMD 模型上传成功"
    assert cfg["format"] == "pmx"
    assert cfg["url"].endswith(".pmx")
    assert cfg["mmd"]["resource_path"].startswith("/models/")
    assert cfg["mmd"]["resource_path"].endswith("/")
    assert cfg["mmd"]["textures"] == [
        f"{cfg['mmd']['resource_path']}tex/body.png",
        f"{cfg['mmd']['resource_path']}face.jpg",
    ]
    assert cfg["mmd"]["motions"] == [f"{cfg['mmd']['resource_path']}idle.vmd"]
    assert cfg["mmd"]["active_motion"] == cfg["mmd"]["motions"][0]
    assert "warning" not in body

    token = cfg["mmd"]["resource_path"].strip("/").split("/")[-1]
    bundle = Path("data/models", token)
    assert (bundle / "tex" / "body.png").read_bytes() == b"\x89PNG" + b"t" * 64
    assert (bundle / "idle.vmd").read_bytes() == b"VMD" * 32
    assert (bundle / os.path.basename(cfg["url"])).exists()

    got = client.get(f"/character/model?character_id={CHAR_ID}", headers=auth).json()
    assert got["model3d"]["mmd"] == cfg["mmd"]


def test_upload_mmd_without_textures_returns_warning(client, tmp_data_dir, auth):
    r = _upload_mmd(client, auth)
    assert r.status_code == 200, r.text
    assert "贴图" in r.json()["warning"]
    assert r.json()["model3d"]["mmd"]["motions"] == []


def test_upload_mmd_accepts_pmd(client, tmp_data_dir, auth):
    r = _upload_mmd(client, auth, model=("old.pmd", b"PMD" * 16))
    assert r.status_code == 200, r.text
    assert r.json()["model3d"]["format"] == "pmd"


def test_upload_mmd_rejects_non_mmd_model(client, tmp_data_dir, auth):
    r = _upload_mmd(client, auth, model=("avatar.vrm", b"x" * 128))
    assert r.status_code == 200, r.text
    assert "仅支持" in r.json()["error"]
    assert _bundle_dirs() == []
    assert "model3d" not in _char_json()


def test_upload_mmd_rejects_bad_texture_and_cleans_bundle(client, tmp_data_dir, auth):
    r = _upload_mmd(
        client, auth,
        textures=[("evil.exe", b"MZ" * 32, "application/octet-stream")],
    )
    assert r.status_code == 200, r.text
    assert "贴图格式" in r.json()["error"]
    assert _bundle_dirs() == []
    assert "model3d" not in _char_json()


def test_upload_mmd_rejects_bad_motion_and_cleans_bundle(client, tmp_data_dir, auth):
    r = _upload_mmd(client, auth, motions=[("dance.txt", b"nope" * 8)])
    assert r.status_code == 200, r.text
    assert "动作格式" in r.json()["error"]
    assert _bundle_dirs() == []


def test_upload_mmd_rejects_path_traversal(client, tmp_data_dir, auth):
    r = _upload_mmd(client, auth, textures=[("../escape.png", b"x" * 32, "image/png")])
    assert r.status_code == 200, r.text
    assert "非法资源路径" in r.json()["error"]
    assert _bundle_dirs() == []
    assert not (Path("data") / "escape.png").exists()
    assert not Path("escape.png").exists()


def test_upload_mmd_replaces_old_model_and_bundle(client, tmp_data_dir, auth):
    first = client.post(
        f"/character/model?character_id={CHAR_ID}",
        files={"file": ("a.vrm", b"a" * 100, "application/octet-stream")},
        headers=auth,
    ).json()["model3d"]["url"]

    r = _upload_mmd(client, auth, textures=[("body.png", b"p" * 32, "image/png")])
    assert r.status_code == 200, r.text
    cfg = r.json()["model3d"]

    assert os.path.basename(first) not in _model_files()
    assert len(_bundle_dirs()) == 1
    assert cfg["mmd"]["resource_path"].strip("/").split("/")[-1] == _bundle_dirs()[0]
    assert len(_model_files()) == 0, "MMD 模型本体在 bundle 里，不应散落在 data/models 根"


def test_delete_mmd_removes_bundle(client, tmp_data_dir, auth):
    r = _upload_mmd(
        client, auth,
        textures=[("body.png", b"p" * 32, "image/png")],
        motions=[("idle.vmd", b"v" * 32)],
    )
    assert r.status_code == 200, r.text
    assert len(_bundle_dirs()) == 1

    deleted = client.delete(f"/character/model?character_id={CHAR_ID}", headers=auth)
    assert deleted.status_code == 200, deleted.text
    assert "warning" not in deleted.json()
    assert _bundle_dirs() == []
    assert client.get(f"/character/model?character_id={CHAR_ID}",
                      headers=auth).json()["model3d"] is None


def test_upload_mmd_requires_approved(client, tmp_data_dir):
    name = _unique()
    client.post("/auth/register", json={"username": name, "password": "pass1234"})
    token = client.post("/auth/login",
                        json={"username": name, "password": "pass1234"}).json()["token"]
    r = _upload_mmd(client, {"Authorization": f"Bearer {token}"})
    assert r.status_code == 403, r.text


# ---------- MMD 压缩包上传 ----------

def test_upload_mmd_archive_nested_bundle(client, tmp_data_dir, auth):
    r = _upload_mmd_archive(client, auth, {
        "MyModel/model.pmx": b"PMX" * 64,
        "MyModel/tex/body.png": b"\x89PNG" + b"t" * 64,
        "MyModel/idle.vmd": b"VMD" * 32,
        "MyModel/dance.vmd": b"VMD" * 16,
        "MyModel/readme.txt": b"ignore",
        "__MACOSX/._model.pmx": b"junk",
    })
    assert r.status_code == 200, r.text
    body = r.json()
    cfg = body["model3d"]
    assert body["message"] == "MMD 压缩包上传成功"
    assert cfg["format"] == "pmx"
    assert cfg["url"].endswith("/MyModel/model.pmx")
    assert cfg["mmd"]["resource_path"].endswith("/MyModel/")
    assert cfg["mmd"]["textures"] == [f"{cfg['mmd']['resource_path']}tex/body.png"]
    assert len(cfg["mmd"]["motions"]) == 2
    # idle 优先于 dance，哪怕字母序在前
    assert cfg["mmd"]["active_motion"].endswith("/idle.vmd")

    token = cfg["mmd"]["resource_path"].strip("/").split("/")[-2]
    bundle = Path("data/models", token)
    assert (bundle / "MyModel" / "model.pmx").exists()
    assert (bundle / "MyModel" / "tex" / "body.png").exists()
    assert not (bundle / "MyModel" / "readme.txt").exists()
    assert "ignored_files" in body


def test_upload_mmd_archive_rejects_non_zip(client, tmp_data_dir, auth):
    r = _upload_mmd_archive(client, auth, {"model.pmx": b"PMX" * 8}, filename="bundle.rar")
    assert r.status_code == 200, r.text
    assert ".zip" in r.json()["error"]
    assert _bundle_dirs() == []


def test_upload_mmd_archive_rejects_conflict_with_manual_files(client, tmp_data_dir, auth):
    r = client.post(
        f"/character/model/mmd?character_id={CHAR_ID}",
        files=[
            ("archive", ("bundle.zip", _zip_bytes({"model.pmx": b"PMX" * 8}), "application/zip")),
            ("model", ("avatar.pmx", b"PMX" * 8, "application/octet-stream")),
        ],
        headers=auth,
    )
    assert r.status_code == 200, r.text
    assert "二选一" in r.json()["error"]
    assert _bundle_dirs() == []


def test_upload_mmd_archive_rejects_traversal(client, tmp_data_dir, auth):
    r = _upload_mmd_archive(client, auth, {
        "model.pmx": b"PMX" * 8,
        "../escape.png": b"x" * 32,
    })
    assert r.status_code == 200, r.text
    assert "路径不合法" in r.json()["error"]
    assert _bundle_dirs() == []
    assert not (Path("data") / "escape.png").exists()


def test_upload_mmd_archive_rejects_multiple_models(client, tmp_data_dir, auth):
    r = _upload_mmd_archive(client, auth, {
        "a.pmx": b"PMX" * 8,
        "b.pmd": b"PMD" * 8,
    })
    assert r.status_code == 200, r.text
    assert "多个模型" in r.json()["error"]
    assert _bundle_dirs() == []


def test_upload_mmd_archive_without_textures_returns_warning(client, tmp_data_dir, auth):
    r = _upload_mmd_archive(client, auth, {"model.pmx": b"PMX" * 8})
    assert r.status_code == 200, r.text
    assert "贴图" in r.json()["warning"]


def test_upload_mmd_archive_replaces_old_bundle(client, tmp_data_dir, auth):
    first = _upload_mmd_archive(client, auth, {"model.pmx": b"PMX" * 8}).json()
    old_token = first["model3d"]["mmd"]["resource_path"].strip("/").split("/")[-1]

    second = _upload_mmd_archive(client, auth, {
        "Nested/other.pmd": b"PMD" * 8,
        "Nested/body.png": b"p" * 32,
    }).json()
    new_token = second["model3d"]["mmd"]["resource_path"].strip("/").split("/")[-2]

    assert old_token != new_token
    assert not Path("data/models", old_token).exists()
    assert Path("data/models", new_token, "Nested", "other.pmd").exists()
    assert second["model3d"]["format"] == "pmd"


# ---------- 配置 ----------

def test_config_requires_existing_model(client, tmp_data_dir, auth):
    r = client.post(f"/character/model/config?character_id={CHAR_ID}",
                    json={"scale": 1.5}, headers=auth)
    assert r.status_code == 200, r.text
    assert "error" in r.json()


def test_config_can_create_from_external_url(client, tmp_data_dir, auth):
    r = client.post(
        f"/character/model/config?character_id={CHAR_ID}",
        json={"url": "https://cdn.example.com/char.glb"},
        headers=auth,
    )
    assert r.status_code == 200, r.text
    cfg = r.json()["model3d"]
    assert cfg["url"] == "https://cdn.example.com/char.glb"
    assert cfg["format"] == "glb"


def test_config_clamps_and_persists(client, tmp_data_dir, auth):
    client.post(f"/character/model?character_id={CHAR_ID}",
                files={"file": ("a.vrm", b"a" * 100, "application/octet-stream")},
                headers=auth)

    r = client.post(
        f"/character/model/config?character_id={CHAR_ID}",
        json={"scale": 99, "camera_fov": 200, "default_expression": "excited",
              "auto_rotate": True},
        headers=auth,
    )
    assert r.status_code == 200, r.text
    cfg = r.json()["model3d"]
    assert cfg["scale"] == 5.0            # clamp 上界
    assert cfg["camera_fov"] == 90.0      # clamp 上界
    assert cfg["default_expression"] == "neutral"  # 非法表情回退
    assert cfg["auto_rotate"] is True
    assert cfg["url"].startswith("/models/")       # 未传 url 时保留原值

    # 落盘 + GET 一致
    assert _char_json()["model3d"]["scale"] == 5.0
    assert client.get(f"/character/model?character_id={CHAR_ID}",
                      headers=auth).json()["model3d"]["scale"] == 5.0


def test_config_can_switch_active_motion(client, tmp_data_dir, auth):
    r = _upload_mmd(
        client, auth,
        motions=[("idle.vmd", b"i" * 32), ("dance.vmd", b"d" * 32)],
    )
    assert r.status_code == 200, r.text
    motions = r.json()["model3d"]["mmd"]["motions"]
    assert len(motions) == 2

    r = client.post(
        f"/character/model/config?character_id={CHAR_ID}",
        json={"mmd": {"active_motion": motions[1]}},
        headers=auth,
    )
    assert r.status_code == 200, r.text
    mmd = r.json()["model3d"]["mmd"]
    assert mmd["active_motion"] == motions[1]
    assert mmd["resource_path"].startswith("/models/")
    assert _char_json()["model3d"]["mmd"]["active_motion"] == motions[1]


def test_config_rejects_unknown_active_motion(client, tmp_data_dir, auth):
    r = _upload_mmd(client, auth, motions=[("idle.vmd", b"i" * 32)])
    motions = r.json()["model3d"]["mmd"]["motions"]
    r = client.post(
        f"/character/model/config?character_id={CHAR_ID}",
        json={"mmd": {"active_motion": "/models/evil.vmd"}},
        headers=auth,
    )
    assert r.status_code == 200, r.text
    assert r.json()["model3d"]["mmd"]["active_motion"] == motions[0]


def test_config_partial_update_keeps_other_fields(client, tmp_data_dir, auth):
    client.post(f"/character/model?character_id={CHAR_ID}",
                files={"file": ("a.vrm", b"a" * 100, "application/octet-stream")},
                headers=auth)
    client.post(f"/character/model/config?character_id={CHAR_ID}",
                json={"scale": 1.7, "camera_distance": 2.2}, headers=auth)
    r = client.post(f"/character/model/config?character_id={CHAR_ID}",
                    json={"camera_fov": 45}, headers=auth)
    cfg = r.json()["model3d"]
    assert cfg["scale"] == 1.7
    assert cfg["camera_distance"] == 2.2
    assert cfg["camera_fov"] == 45.0


# ---------- 删除 ----------

def test_delete_model_removes_file_and_field(client, tmp_data_dir, auth):
    client.post(f"/character/model?character_id={CHAR_ID}",
                files={"file": ("a.vrm", b"a" * 100, "application/octet-stream")},
                headers=auth)
    assert _model_files()

    r = client.delete(f"/character/model?character_id={CHAR_ID}", headers=auth)
    assert r.status_code == 200, r.text
    assert r.json()["model3d"] is None
    assert _model_files() == []
    assert "model3d" not in _char_json()
    assert client.get(f"/character/model?character_id={CHAR_ID}",
                      headers=auth).json()["model3d"] is None


def test_delete_without_model_is_noop(client, tmp_data_dir, auth):
    r = client.delete(f"/character/model?character_id={CHAR_ID}", headers=auth)
    assert r.status_code == 200, r.text
    assert r.json()["model3d"] is None


def test_delete_does_not_touch_external_url(client, tmp_data_dir, auth):
    """外链 URL 不是本服务托管文件，删除时不应误删本地目录内容。"""
    client.post(f"/character/model/config?character_id={CHAR_ID}",
                json={"url": "https://cdn.example.com/x.vrm"}, headers=auth)
    client.delete(f"/character/model?character_id={CHAR_ID}", headers=auth)
    assert _model_files() == []


# ---------- 权限隔离 ----------

def test_other_users_character_is_forbidden(client, tmp_data_dir, auth):
    """普通用户不能给别人的角色配模型 → 403。"""
    other = {"id": "char_other", "name": "别人的角色", "created_by": 999999}
    (Path("data/characters") / "char_other.json").write_text(
        json.dumps(other, ensure_ascii=False), encoding="utf-8")

    r = client.get("/character/model?character_id=char_other", headers=auth)
    assert r.status_code == 403, r.text

    r = client.post("/character/model?character_id=char_other",
                    files={"file": ("a.vrm", b"a" * 10, "application/octet-stream")},
                    headers=auth)
    assert r.status_code == 403, r.text


# ---------- 列表摘要 ----------

def test_characters_list_exposes_model_summary(client, tmp_data_dir, auth):
    client.post(f"/character/model?character_id={CHAR_ID}",
                files={"file": ("a.vrm", b"a" * 100, "application/octet-stream")},
                headers=auth)

    r = client.get("/characters", headers=auth)
    assert r.status_code == 200, r.text
    chars = {c["id"]: c for c in r.json()["characters"]}
    assert chars[CHAR_ID]["model3d"]["format"] == "vrm"
    # 未配置的角色为 null
    assert chars.get("maid", {}).get("model3d") is None


# ---------- 清理失败必须降级（真实踩到的坑） ----------

def _boom_remove(*_args, **_kwargs):
    """模拟 os.remove 被环境拦下：Windows 文件占用 / 杀软 / 沙箱包装层。

    注意 SystemExit 是 BaseException，`except Exception` 接不住——
    某些沙箱 shim 正是用它表达「拒绝删除」。
    """
    raise SystemExit(1)


def test_delete_survives_file_removal_failure(client, tmp_data_dir, auth, monkeypatch):
    """文件删不掉时，DELETE 仍要解绑成功并返回 warning，不能 500。"""
    import api.api as api_module

    url = client.post(f"/character/model?character_id={CHAR_ID}",
                      files={"file": ("a.vrm", b"a" * 100, "application/octet-stream")},
                      headers=auth).json()["model3d"]["url"]

    monkeypatch.setattr(api_module.os, "remove", _boom_remove)
    r = client.delete(f"/character/model?character_id={CHAR_ID}", headers=auth)

    assert r.status_code == 200, r.text
    body = r.json()
    assert body["model3d"] is None
    assert "warning" in body

    # 解绑落盘了，但文件还在（如实反映）
    assert "model3d" not in _char_json()
    assert os.path.basename(url) in _model_files()


def test_delete_without_warning_when_file_removed(client, tmp_data_dir, auth):
    """正常删除时不带 warning 字段。"""
    client.post(f"/character/model?character_id={CHAR_ID}",
                files={"file": ("a.vrm", b"a" * 100, "application/octet-stream")},
                headers=auth)
    r = client.delete(f"/character/model?character_id={CHAR_ID}", headers=auth)
    assert r.status_code == 200
    assert "warning" not in r.json()


def test_delete_is_idempotent_when_file_already_gone(client, tmp_data_dir, auth):
    """模型文件已被手工删掉时，解绑不应报「删除失败」（无需清理 ≠ 清理失败）。"""
    url = client.post(f"/character/model?character_id={CHAR_ID}",
                      files={"file": ("a.vrm", b"a" * 100, "application/octet-stream")},
                      headers=auth).json()["model3d"]["url"]
    Path("data/models", os.path.basename(url)).unlink()

    r = client.delete(f"/character/model?character_id={CHAR_ID}", headers=auth)
    assert r.status_code == 200, r.text
    assert "warning" not in r.json()
    assert r.json()["model3d"] is None


def test_reupload_survives_old_file_cleanup_failure(client, tmp_data_dir, auth, monkeypatch):
    """旧文件清不掉也不能影响新模型上传。"""
    import api.api as api_module

    client.post(f"/character/model?character_id={CHAR_ID}",
                files={"file": ("old.vrm", b"o" * 100, "application/octet-stream")},
                headers=auth)

    monkeypatch.setattr(api_module.os, "remove", _boom_remove)
    r = client.post(f"/character/model?character_id={CHAR_ID}",
                    files={"file": ("new.vrm", b"n" * 100, "application/octet-stream")},
                    headers=auth)

    assert r.status_code == 200, r.text
    assert r.json()["model3d"]["format"] == "vrm"
    files = _model_files()
    assert len(files) == 2, files  # 旧的残留 + 新的
    # 角色指向的是新文件，且新文件内容正确
    new_url = _char_json()["model3d"]["url"]
    assert Path("data/models", os.path.basename(new_url)).read_bytes() == b"n" * 100
    assert b"o" * 100 in {Path("data/models", f).read_bytes() for f in files}


# ---------- 删除角色时的静态资源清理（防孤儿文件） ----------

def test_delete_character_cleans_model_and_avatar(client, tmp_data_dir, approved_user):
    """删除角色必须连带清掉它的 3D 模型和头像文件，否则永久堆积孤儿文件。"""
    token, uid = approved_user
    h = {"Authorization": f"Bearer {token}"}
    cid = _make_owned_character(uid)

    client.post(f"/character/model?character_id={cid}",
                files={"file": ("a.vrm", b"a" * 100, "application/octet-stream")},
                headers=h)
    client.post("/character/switch", json={"character_id": cid}, headers=h)
    client.post("/character/avatar",
                files={"file": ("a.png", b"\x89PNG" + b"p" * 64, "image/png")},
                headers=h)

    assert len(_model_files()) == 1
    assert len(_avatar_files()) == 1

    r = client.post("/character/delete", json={"character_id": cid}, headers=h)
    assert r.status_code == 200, r.text
    assert "已删除" in r.json()["message"]
    assert "warning" not in r.json()
    assert _model_files() == [], "模型文件应被清理"
    assert _avatar_files() == [], "头像文件应被清理"
    assert not (Path("data/characters") / f"{cid}.json").exists()


def test_delete_character_survives_cleanup_failure(client, tmp_data_dir, approved_user, monkeypatch):
    """文件删不掉（占用/权限/沙箱拦截）也要删掉角色，并如实返回 warning。"""
    import api.api as api_module

    token, uid = approved_user
    h = {"Authorization": f"Bearer {token}"}
    cid = _make_owned_character(uid)
    client.post(f"/character/model?character_id={cid}",
                files={"file": ("a.vrm", b"a" * 100, "application/octet-stream")},
                headers=h)

    monkeypatch.setattr(api_module.os, "remove", _boom_remove)
    r = client.post("/character/delete", json={"character_id": cid}, headers=h)

    assert r.status_code == 200, r.text
    assert "warning" in r.json()


def test_delete_character_without_model_is_fine(client, tmp_data_dir, approved_user):
    """没配模型/头像的角色删除不应报错、不应有 warning。"""
    token, uid = approved_user
    h = {"Authorization": f"Bearer {token}"}
    cid = _make_owned_character(uid, "char_bare")

    r = client.post("/character/delete", json={"character_id": cid}, headers=h)
    assert r.status_code == 200, r.text
    assert "warning" not in r.json()


# ---------- 默认角色路径（不带 character_id） ----------

def test_default_character_path_after_switch(client, tmp_data_dir, auth):
    client.post("/character/switch", json={"character_id": "maid"}, headers=auth)
    r = client.get("/character/model", headers=auth)
    assert r.status_code == 200, r.text
    assert r.json()["character_id"] == "maid"
