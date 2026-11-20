# iOS 端可行性方案（PWA，2026-11-20）

## 用户确认的三个前提

1. **后端能跑在本机 / 局域网**（不是云端、也不是"完全没有"）
2. **只想要 PWA**（不上架 App Store、不搞 Capacitor 原生壳）
3. **先出方案文档**，不改代码

---

## 一、结论（先说人话）

**能做，而且比想象中省事**——现有 Vue 前端不用重写，加一个 manifest + 几个 meta 标签，
用户在 iPhone Safari 里"添加到主屏幕"，就有一个全屏、无地址栏、有独立图标的"App"。

**但有一个必须直面的硬限制，它决定这个 App 能做到什么程度：**

> **局域网 HTTP 地址（`http://192.168.x.x`）不是"安全上下文"** —— 这是 W3C/MDN 的明确规则，
> 只有 HTTPS、`localhost`、`127.0.0.0/8` 才算。
> 而 **Service Worker 和麦克风（`getUserMedia`）都要求安全上下文**。
>
> 权威依据：MDN "Secure contexts" —— *"A URL is potentially trustworthy if… scheme is https,
> wss, or file / host is 127.0.0.0/8 or ::1 / host is localhost"*；
> *"Only secure contexts are allowed to register service workers"*。

所以在这个前提下：✅ 文字聊天、记忆、角色、3D 都能用；❌ **语音通话和语音识别会失效**，
❌ 离线缓存（Service Worker）注册不了。

---

## 二、现状核对（基于实际代码，不是印象）

| 项 | 现状 | iOS PWA 影响 |
|---|---|---|
| 技术栈 | Vue 3 + Vite + Pinia，纯 Web | ✅ 直接可用，无需重写 |
| API 地址 | `VITE_API_BASE=\|` 默认 `http://127.0.0.1:8000`；生产 `.env.production` 是 `/api`（靠 nginx） | ⚠️ **必须改成局域网 IP**（如 `http://192.168.1.50:8000`），否则手机连的是它自己 |
| WS 地址 | `webrtcService.ts` 里兜底 `ws://127.0.0.1:8000` | ⚠️ 同上，要跟着改；且语音本身在 HTTP 下不可用 |
| PWA 配置 | **完全没有**——无 manifest、无 Service Worker、无 apple-touch-icon | 要做，这是主要工作量 |
| 3D | Three.js + VRM，模型 17MB | ✅ iOS Safari 支持 WebGL；但 17MB 首屏加载慢，真机要测 |
| 语音识别 | `webkitSpeechRecognition`（`VoiceCallModal.vue`） | ❌ iOS Safari 支持极弱 + 非安全上下文直接不可用 |
| 语音通话 | WebRTC + `getUserMedia` | ❌ 非安全上下文下 `getUserMedia` 被拒 |
| TTS 播放 | `new AudioContext()` / `playTtsBlob` | ⚠️ iOS 要求用户手势才能启动音频，页面得先有点击 |
| 登录 | 用户名密码 JWT + OAuth 骨架 | ✅ localStorage 在 PWA 独立窗口里可用（注意与 Safari 不共享） |
| 已有 Shell | Electron（仅桌面，`electron-builder` 只配了 `win: nsis`） | ❌ 与 iOS 无关，不用动 |

---

## 三、能力矩阵（局域网 HTTP 前提下的真实预期）

| 能力 | 能否用 | 说明 |
|---|---|---|
| 文字聊天（`/chat`） | ✅ | 连局域网后端即可 |
| 角色 / 记忆 / 设置 / 日报 / 群聊旁观 | ✅ | 纯 HTTP 请求 |
| 3D 角色展示 | ✅（待测） | WebGL 支持，但 17MB 模型 + iPhone 性能要真机验 |
| 登录 / JWT | ✅ | 独立窗口 localStorage 可用 |
| **语音通话** | ❌ | `getUserMedia` 需安全上下文，局域网 HTTP 直接拒 |
| **语音识别（说话输入）** | ❌ | 同上 + iOS Safari 本身支持弱 |
| TTS 朗读 | ⚠️ | 需用户先点一下页面解锁 AudioContext |
| 离线缓存 / 后台 | ❌ | Service Worker 注册不了（非安全上下文） |
| 推送通知 | ❌ | 依赖 Service Worker |

**一句话**：这是一个"能聊天、能看她、不能语音"的版本。

---

## 四、如果想让语音也能用 —— 唯一解是给局域网套 HTTPS

不是买公网域名/服务器，有两个本地方案：

1. **自签证书 + 局域网 HTTPS**：给 Vite / nginx 配自签证书，`https://192.168.x.x` 访问。
   iOS 会警告"不受信任的证书"，需在「设置 → 通用 → 关于本机 → 证书信任设置」手动信任。
   信任后 `192.168.x.x` 算安全上下文吗？—— **不算**。MDN 的可信 origin 列表只认
   `https` 通用情况，自签证书即使被系统信任，浏览器是否认作 trustworthy 要看具体实现，
   **不能保证**，需真机实测。这条路不推荐。
2. **局域网 DNS + `.localhost` 后缀**：把后端域名配成 `treehole.localhost` 之类，
   `.localhost` 结尾的 host 天然算安全上下文——但这要改手机的 DNS/hosts，普通人做不到。

**结论：在"只有局域网、没有公网服务器"的前提下，语音能力基本拿不到。别在方案里承诺它。**

---

## 五、实施步骤（若用户说"做"）

### 批次 1：最小可用 PWA（不加新功能，只加壳）
1. `front/public/manifest.webmanifest`——名称「树洞 / treeHole」、`display: standalone`、
   `start_url: /`、图标（复用现有 favicon 或新做 192/512 PNG）
2. `front/index.html` 加 meta：`apple-mobile-web-app-capable=yes`、
   `apple-mobile-web-app-status-bar-style`、`apple-touch-icon`、`theme-color`
3. `index.html` 注册 manifest 的 `<link rel="manifest">`
4. 构建：`npm run build` 后的 `dist/` 能被手机访问即可

### 批次 2：让 API 指向局域网
5. 把 `VITE_API_BASE` / `VITE_WS_BASE` 改成**构建时可注入**，默认值保留 `127.0.0.1:8000`
   —— 复用现有 `system_config` 的"env > 默认"思路，不动业务逻辑
6. 后端启动时允许局域网绑定（`--host 0.0.0.0`），并确认 CORS / 认证在跨 IP 下正常

### 批次 3：真机验收（必须，不能只靠构建成功）
7. iPhone Safari 打开 `http://192.168.x.x:5173` → 分享 → 添加到主屏幕
8. 验证：独立窗口启动、无地址栏、图标正确、文字聊天可用、3D 能加载
9. 如实记录语音/TTS 的实际表现（预期不可用/需手势）

### 不做
- ❌ Service Worker（非安全上下文注册不了，写了也是死代码）
- ❌ 语音相关的"适配"改动（改不出安全上下文）
- ❌ Capacitor / 原生壳（用户明确只要 PWA）
- ❌ 任何新功能

---

## 六、成本与风险

- **代码量**：批次 1+2 大约 4-6 个文件、100 行以内，纯配置 + 静态文件
- **硬门槛**：需要**真 iPhone 验收**——方案里所有 iOS 行为判断都必须真机确认，Windows 上的 Playwright 模拟不了 Safari
- **最大风险**：用户对"App"的预期是"像原生 App 一样什么都能用"，但语音这块在局域网 HTTP 下拿不到。**预期管理比代码更重要**——这份方案的作用就是把这条讲清楚

---

## 七、决策点

- 如果接受"能聊天、能看 3D、不能语音" → 按批次 1-3 做
- 如果语音是刚需 → 需要先解决 HTTPS/服务器，PWA 这条路走不通
- 如果只是想在手机上看看效果 → 其实不开 PWA，Safari 直接访问局域网地址也能看，PWA 只多了"全屏 + 图标"
