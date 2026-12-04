<div align="center">

<img src="assets/logo.svg" width="84" height="84" alt="AGY Pet Logo" />

# AGY Pet (`agy-pet`)

> 社区安全加固分支，非 Google 官方认证。默认关闭会话记录监控、Agent 消息及会话标题；参见 [SECURITY.md](SECURITY.md)。尚未完成实际宿主集成验证。

**面向 Google Antigravity 的 Codex 同款无边框透明悬浮桌宠、1-PNG 单图动态宠、32-bit 像素舞台与多 Session 状态提醒插件。**

[![Version](https://img.shields.io/badge/version-0.6.3-3b82f6.svg)](plugin.json)
[![Platform](https://img.shields.io/badge/Antigravity-社区插件架构-10b981.svg)](plugin.json)
[![Zero Patch](https://img.shields.io/badge/客户端魔改-零补丁-8b5cf6.svg)](#项目架构)
[![License: MIT](https://img.shields.io/badge/License-MIT-f59e0b.svg)](LICENSE)

**[English](./README.md)** | 简体中文

</div>

<p align="center">
  <img src="assets/demo.gif" width="100%" alt="AGY Pet 实机动态演示 — 透明悬浮迷你像素舞台、上下文提醒与贴边探头偷看" />
</p>

<table>
  <tr>
    <td align="center" width="50%">
      <img src="sidecars/pet/public/scenes/desk-light.jpg" alt="阳光书桌 — 32-bit 像素舞台" width="100%" /><br />
      <sub><b>阳光书桌（Day Desk）</b>· 浅色主题自动匹配</sub>
    </td>
    <td align="center" width="50%">
      <img src="sidecars/pet/public/scenes/desk-dark.jpg" alt="深夜书房 — 32-bit 像素舞台" width="100%" /><br />
      <sub><b>深夜书房（Dark Desk）</b>· 深色主题自动匹配</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="sidecars/pet/public/scenes/garden.jpg" alt="樱花庭院 — 32-bit 像素舞台" width="100%" /><br />
      <sub><b>樱花庭院（Sakura）</b>· 落樱氛围舞台</sub>
    </td>
    <td align="center" width="50%">
      <img src="sidecars/pet/public/scenes/night.jpg" alt="静谧夜空 — 32-bit 像素舞台" width="100%" /><br />
      <sub><b>静谧夜空（Night）</b>· 深夜写码舞台</sub>
    </td>
  </tr>
</table>

---

## ✨ 核心特性

- **🖼️ 单图秒变动态宠（1-PNG Instant Pet · 内置自动抠除纯色/白底）**
  - 无需精灵表、无需 PS！在衣柜抽屉上传**任意一张** PNG / WebP / JPG，默认开启纯前端 **一键抠除纯色/白色背景**（四角 Flood-Fill + 边缘羽化去白边 + 脚底贴地裁剪），立即赋予角色呼吸起伏、抛物线跳跃走动、工作微动、庆祝弹跳、打盹压扁、报错抖动与鼠标微弱倾斜跟随；悬停自定义卡片左上角 `×` 即可一键移除。
- **🧹 会话级 `>150k` 上下文膨胀标注与跳转提醒**
  - 本地只读解析 `transcript.jsonl` 精确计算各会话真实上下文水位与缓存命中率。当任意会话超过 `150k` tokens 时，直接在**对应的会话横幅条**上标注琥珀/珊瑚色 **`🧹 172k`** 徽章与建议压缩提示——点击该会话卡片即可秒跳过去自行决定何时输入 `/compact`（绝不越权自动代发指令）。
- **🎨 4 套 32-bit 像素房间舞台、4 只内置像素宠与多 Agent 伴宠**
  - 内置 **麻薯猫（Mochi）**、**小比波（Bibo）**、**小柴柴（Kuro）**、**皮普企鹅（Pip）** 与 **4 套精绘 32-bit 像素房间场景**（极简 Studio / 书桌明暗双主题 / 樱花庭院 / 静谧夜空），配备 2 列实时 `<canvas>` 图鉴网格、物理投喂与 XP 亲密度成长；当前会话的子 Agent / `/swarm` 成员会化身迷你伴宠站在两侧，点击即可直跳对应会话。
- **🪟 Codex 同款无边框透明悬浮模式（macOS 原生）**
  - 一键弹出基于 macOS 原生 `NSPanel` + `WKWebView` 的全透明无边框悬浮宠（仅约 160 KB 零依赖 Swift 二进制），支持全桌面跨 Space 常驻或仅贴附 Antigravity 窗口。
  - **全屏应用 / 游戏时自动隐藏**：默认开启，检测到其他前台应用进入 macOS 真实全屏（如看电影、打游戏、演示）自动让位隐藏，退出全屏无缝恢复；可在右键 **`窗口与快捷键` → `全屏应用 / 游戏时自动隐藏`** 随时切换。
  - **右键隐藏 + 顶部状态栏一键恢复**：右键选择 **`隐藏桌宠`** 或按 **`⌃⌥P`** 隐藏后，macOS 顶部状态栏会自动出现小爪印图标，随时单击即刻唤醒。
  - **丝滑连续缩放（`60%–165%`）、可选迷你舞台背景与桌面三件套**：悬浮角色身后可开启与侧边栏同步的**迷你圆角像素房间背景**（右键 `背景舞台` 一键切换）；触控板双指捏合、`⌘ + 滚轮` 实时脚底锚定缩放；内置零辅助功能弹窗的 Carbon 全局热键（**`⌃⌥P`** 显隐 / **`⌃⌥K`** 秒唤新建与回复 / **`⌃⌥M`** 迷你胶囊）、灵动岛 **Mini 迷你胶囊**、**屏幕贴边侧身探头偷看**、透明点击穿透与 16 方向视线追踪。
- **📊 Codex 同款横幅堆叠与展开 + 底部三功能胶囊 `[ ✎ | ılı | ∧ ]`**
  - 接入官方 `ConversationService` 与只读生命周期 Hooks，宠物头顶悬浮 Codex 同款层叠横幅（标题 + 实时动作、滑动关闭、`+N` 计数），脚底配备 `[ ✎ 新建/回复 | ılı 实时律动跳转 | ∧ 展开堆叠 ]`。
  - **主动状态提醒、新建任务 / 原地回复与 `<5ms` 秒跳**：后台会话完成、等待确认、报错或拉起子 Agent 自动置顶提醒；点击横幅或 `∧` 向上扇形展开卡片，经 SSE + 轮询兜底桥接秒跳会话，并支持原地新建后台任务或直接中文拼音快捷回复。
- **🐾 无缝兼容 Codex Pets（v1 & v2）+ `/hatch-pet` AI 现场孵宠**
  - 自动扫描 `~/.codex/pets/*/pet.json` 与 `spritesheet.webp`/`.png`（兼容 `8×9` v1 与 `8×11` v2 `192×208` 网格，自动检测真实帧数与 16 方向视线），也可用 `/hatch-pet` 描述任意角色由 AI 自动生图并打包精灵表。
- **🛡️ 100% 官方插件规范（零宿主补丁 & 无损自动迁移）**
  - 仅使用官方 `plugin.json`、只读 `hooks.json`（刻意不挂 `PreToolUse`，绝不干扰工具审批）、`sidecars/pet` 与 `skills/hatch-pet`。从旧版 `antigravity-pet` 升级时，现有 XP、亲密度、浮窗偏好与自定义宠会自动无损迁移至 `agy-pet`。

---

## 🚀 安装与使用

### 方式一：通过 Antigravity CLI 一键安装

```bash
agy plugin install https://github.com/marspater/agy-pet
```

### 方式二：Git 克隆并软链安装（支持热重载）

克隆仓库并软链到 Antigravity 全局插件目录（无需重启客户端，秒级自动热加载）：

```bash
git clone https://github.com/marspater/agy-pet.git
mkdir -p ~/.gemini/config/plugins
ln -sfn "$(pwd)/agy-pet" ~/.gemini/config/plugins/agy-pet
```

### 快速上手
1. 在 Antigravity 右侧辅窗点击 **`+`**，打开 **Pet**（**AGY Pet**）面板；
2. 点击顶栏的 **`悬浮`** 按钮即可弹出透明悬浮宠（弹出后可直接关闭右侧栏，后台会自动保留 `<5ms` 跳转桥接）；
3. 打开 **衣柜** 抽屉即可切换 4 套像素舞台、上传 **1-PNG** 单图动态宠或运行 `/hatch-pet`；**右键点击悬浮宠** 可呼出 macOS 原生 SF Symbols 菜单（隐藏桌宠、全屏自动隐藏、缩放、贴窗/常驻、投喂零食）。

> **环境要求**：Node.js 20+；macOS 首次开启悬浮模式会自动调用系统 `swiftc`（Xcode Command Line Tools）编译原生浮窗；使用 `/hatch-pet` 打包精灵表需 Python 3 + `Pillow`（`pip install pillow`）。

---

## 🏗️ 项目架构

```text
agy-pet/
├── plugin.json                     # 官方插件清单（v0.6.0）
├── hooks.json                      # 只读生命周期 Hooks（SessionStart / PreInvocation / PostToolUse / Stop）
├── hooks/record-event.mjs          # <15ms 零依赖事件记录器 -> PLUGIN_DATA/hook_state.json
├── sidecars/pet/
│   ├── sidecar.json                # 官方侧边辅窗 Web UI 配置
│   ├── main.mjs                    # 本地服务：1-PNG 上传删除、Codex 扫描、多会话提醒、SSE 桥接、旧数据迁移
│   └── public/                     # HiDPI Canvas 引擎、4 套像素舞台、1-PNG 与 Codex v1/v2 渲染器、快捷回复浮层
├── native/macos/PetOverlay.swift   # macOS 原生 NSPanel + WKWebView + 全屏自动隐藏 + 状态栏恢复 + 中文 IME 桥接
├── skills/hatch-pet/               # /hatch-pet AI 孵宠技能与 Pillow 透明精灵表打包脚本
├── scripts/floating-pet.mjs        # 独立命令行悬浮宠启动器
└── test/smoke.mjs                  # Hook 合约 + HTTP/鉴权 + 1-PNG 端到端 + 焦点桥接冒烟测试
```

---

## 🧪 本地测试

```bash
node test/smoke.mjs
```

---

## 📄 开源协议

[MIT](./LICENSE) © RZRZ-Q
