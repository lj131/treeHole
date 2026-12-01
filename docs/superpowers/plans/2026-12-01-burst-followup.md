# 推进计划（2026-12-01 · 分段链路收尾）

> 上一份 [`2026-12-01-immersion-plan.md`](./2026-12-01-immersion-plan.md) 的三批 +
> 两个追加修复都已交付（`3c37c86`，工作树干净：后端 848 条双环境、前端 228 条 / 四项检查全绿）。
>
> 本轮**不再开新功能面**。分段回复上线后还有三处「用户能感觉到、但单测没覆盖到」的残留，
> 全部是**我们自己引入的回归**，优先级高于任何新点子。原则不变：只做能被人感觉到的东西。

本文每条判断都带代码位置，不凭印象。

---

## 一、批次 1｜刷新后历史别缩水

### 证据

`backend/api/api.py:1380-1386`：

```python
@app.get("/history")
def history(...):
    messages = memory.load_memory(user.id, character["id"])
    return {"messages": messages[-10:]}
```

分段前，一轮对话 = 1 条 user + 1 条 assistant，`messages[-10:]` ≈ 最近 5 轮。
分段后，一轮 = 1 条 user + 最多 3 条 assistant（还有插嘴 / 归来问候），
`messages[-10:]` 只剩 **2–3 轮**。前端 `expandBreaks()` 虽然能把气泡还原，
但后端早就先把历史砍掉了 —— 刷新一次，看不到刚才聊过的前几轮。

### 做法

1. 新增纯函数 `funcation/chat_history.py::recent_turns(messages, max_turns=10)`：
   - 按 `role == "user"` 找轮次起点；
   - 从**第 `max_turns` 个倒数 user 消息**开始切到结尾；
   - 这样一轮里的多条 assistant / 插嘴不会拦腰截断。
2. `/history` 改用该函数，不再写死 `[-10:]`。
3. 边界：历史不足 10 轮原样返回；没有 user 消息（纯问候）原样返回；
   `max_turns <= 0` 返回空。

### 验收

- 纯函数测试：造 12 轮 × 4 条，返回最近 10 轮 = 40 条，且第一条一定是 user；
- API 测试：`/history` 返回轮次完整，不再恰好 10 条；
- 实机刷新：能看到超过 3 轮历史。

---

## 二、批次 2｜桌面通知念整轮

### 证据

`front/src/stores/chatStore.ts:260-262`：

```ts
const lastAiMsg = [...this.messages].reverse().find(m => m.role === 'assistant')
if (lastAiMsg?.content) {
  sendNotification(this.characterName, lastAiMsg.content)
}
```

`lastAiMsg.content` 现在只是**最后一段**。上次修朗读时改的是 `Chat.vue::speak()`，
通知这条分支漏了 —— 于是桌面弹窗只显示「这回够详细了吧？」这种尾巴，
用户点开才看到完整回复。

### 做法

用 `utils/chatBurst.ts` 的 `burstStartIndex()` / `burstText()` 拼整轮再通知；
通知标题仍是角色名。`speakingIndex` 那套逻辑不动。

### 验收

新增单测：两段回复触发一次通知，内容是 `第一段。第二段。`，不是只有第二段。

---

## 三、批次 3｜朗读按钮状态统一

### 证据

`front/src/views/Chat.vue:242-246`：

```vue
:class="{ speaking: speakingIndex === burstStartIndex(store.displayMessages, i) }"
:title="speakingIndex === burstStartIndex(...) ? '停止朗读' : '朗读这一整轮'"
...
{{ speakingIndex !== i ? '▶' : speakPhase === 'loading' ? '⋯' : '■' }}
```

高亮和 title 已按「整轮首条」判断，但图标还在按「被点的那条」判断。
点击第 2/3 条气泡朗读时：首条显示 ■，被点的那条却显示 ▶ —— 一轮里出现两种状态。

### 做法

图标条件也改用 `burstStartIndex(store.displayMessages, i) !== i` 的反向判断。
只改模板表达式，不动 `speak()`。

### 验收

真浏览器：点第 3 条朗读 → 这一轮所有朗读按钮都显示 ■ / 「停止朗读」，
停止后全部回到 ▶ / 「朗读这一整轮」。

---

## 四、明确不做

沿用上一份，逐条仍然成立：

| 项 | 为什么 |
|---|---|
| 修「世界演化空转」 | 实测不存在，不修不存在的 bug |
| 调 E7/E8/E11 参数 | 埋点仍 5 条 / 门槛 50 条，现在调就是拍脑袋 |
| 新仪表盘 / 统计页 / 设置面板 | 功能面已够，加了就是堆 |
| 导入导出 / 多角色导出 | 用户点过名 |
| 接真 QQ / 微信 | AppID 全空、没域名没资质 |
| iOS PWA | 用户说「先不管这个」，且局域网 HTTP 不是安全上下文 |

补充：**本轮不开新功能**。上面三项都是修既有回归，不是加东西。

---

## 五、建议顺序

```
状态（2026-12-01）：
✅ 上一轮三批 + 朗读整轮 + 刷新保留气泡 —— 已交付（3c37c86）

本轮（三批全部完成）：
✅ 批次1  历史按轮保留   —— `/history` 改按最近 10 个 user 轮次；纯函数 5 条 + API 1 条；真浏览器 40 条历史气泡全渲染
✅ 批次2  通知念整轮     —— 桌面通知实测 `测试第一段。测试第二段。`；新增 1 条 store 单测
✅ 批次3  朗读按钮统一   —— 真浏览器整轮两个按钮均为 ■ / 「停止朗读」
验收：后端 **854 条**双环境全绿；前端 type-check / lint:ci / **229 单测** / build 全绿；临时脚本已删、工作树无测试数据残留。
```

每批单独开执行计划，做完一批交付一批，不一次性推。

**后续方案**：3D 表现力 / 音色 / 一个新功能（括号动作 → 3D 表演）见
[`2026-12-01-3d-voice-deep-dive.md`](./2026-12-01-3d-voice-deep-dive.md)。

## 六、每项固定动作（项目约定，不变）

1. 后端全量**双环境**跑绿（本机 + `VOICE_CLONE_VENV` 指向不存在路径模拟 CI）
2. 前端 type-check / lint:ci / vitest / build 四项清零
3. 真浏览器实测（单测证明不了「用起来对」）
4. 数据与向量索引**还原/对齐**（E2E 会写真实开发库）
5. 同步 `CLAUDE.md`（改到哪一层同步哪一层）
6. 更新推进文档 + 写记忆日志
