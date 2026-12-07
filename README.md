# Anchor Log (Obsidian Plugin)

低摩擦的每日关键行为时间戳记录与基础趋势插件，专为 **Obsidian 桌面端 + 移动端（Android / iOS）** 以及 **AI Agent 事后读取分析** 设计。

## 核心特性

- **极低摩擦打卡**：可固定（Pin）在独立标签页中（例如紧挨 Thino）；固定位置按钮网格一键记时间戳，无弹窗阻断；打卡后底部浮现轻量修正条（`-5分` / `-15分` / `备注或改时` / `撤销`）。
- **跨午夜 & 跨时区 / 夏令时安全**：
  - 底层始终保存带本地偏移的真实绝对时间戳（如 `2026-12-08T00:35:10+08:00`）与系统 IANA 时区（如 `Asia/Shanghai`、`America/New_York`）。
  - 可配置逻辑日换日时间（默认 `04:00`），凌晨上床自动归入前一日并按 `24+h` 连续绘图，不断崖、均值准确。
  - 时间趋势图严格按记录当时的**当地挂钟时间**绘图（换国家/换时区回看历史记录不漂移）；配对耗时按真实物理毫秒差计算（跨夏令时调表、跨洋飞行同样准确）。
- **面向官方 Obsidian Sync 优化的数据存储**：
  - 数据与配置全部存为 Vault 内 `.md` 文件（默认 `_DATA/behavior-log/`），**天然支持官方 Obsidian Sync 默认同步与行级自动合并（`diff-match-patch`）**。
  - 即使你为了保持手机简洁而**关闭了 Obsidian 插件同步**，事件定义与说明仍通过 `_DATA/behavior-log/config.md` 在双端自动同步，同时供 AI Agent 直接阅读理解你的口径。
- **克制够用的内置图表**：
  - 单事件时间点趋势（支持多事件切换 `末次 / 首次 / 全部`、均值参考线、缺失日自然断开）；
  - 配对耗时趋势（如 `洗澡开始 → 洗完吹干`、`到图书馆 → 离开图书馆`、`上床 → 次日起床`）；
  - 日内全事件水平时间轴（手机竖屏也能一眼扫出作息漂移与链式顺延）。
- **自定义事件 & 稳定 ID**：可自由新增、排序、改名、写定义说明（供 Agent 参考）、归档旧事件；改名不会改变底层 `id`，归档不会删除历史数据。

---

## 安装与更新（推荐通过 BRAT，无需开启 Obsidian 插件同步）

本仓库配置了 GitHub Actions 自动构建发布，每次打版本 tag 会自动生成包含 `main.js`、`manifest.json`、`styles.css` 的 GitHub Release。

1. 在电脑端和手机端 Obsidian 的 **社区插件市场** 各自安装并启用 **BRAT**（`Obsidian42 - BRAT`）。
2. 打开 BRAT 设置 → **Add Beta plugin**，填入仓库地址：
   ```text
   Wendyl42/obsidian-anchor-log
   ```
3. 安装完成后，在 **第三方插件** 中启用 **Anchor Log**。
4. 点击左侧栏锚点图标（或命令面板执行 `打开 Anchor Log 面板`），在手机端右键/菜单将该标签页 **固定（Pin）** 即可。
5. （可选）如果不想让 `_DATA/` 出现在快速切换（`Cmd+O`）和关系图谱中，可在 Obsidian `设置 → 文件与链接 → 忽略的文件` 中添加 `_DATA/`（注意：不要加入 `Sync → 排除的文件夹`）。

---

## 数据存储格式（供 AI Agent 读取）

默认位于 Vault 下的 `_DATA/behavior-log/`：

### 1. `_DATA/behavior-log/config.md`
包含可读的事件定义表格和插件读写的 `json` 代码块（`dayCutoffHour`、`events`、`pairs`）。

### 2. `_DATA/behavior-log/YYYY-MM.md`
按逻辑日所属月份切分，正文中的 `jsonl` 代码块每行一条独立 JSON 记录：

```jsonl
{"id":"evt_m4k8p2_a9f1","kind":"event","ts":"2026-12-07T08:32:10+08:00","tz":"Asia/Shanghai","day":"2026-12-07","event":"wake_up","note":"","backfilled":false}
{"id":"evt_m4k8z9_c3d2","kind":"event","ts":"2026-12-08T00:35:00+08:00","tz":"Asia/Shanghai","day":"2026-12-07","event":"bedtime","note":"刷完手机关灯","backfilled":false}
{"id":"day_2026-12-07","kind":"day_note","day":"2026-12-07","note":"停药第二天，早醒有点痒","updated":"2026-12-07T23:50:00+08:00"}
```

- `ts`：带本地偏移的真实绝对时间；
- `tz`：记录时的系统 IANA 时区；
- `day`：归属逻辑日（`YYYY-MM-DD`）；
- `event`：对应 `config.md` 中的稳定 `id`；
- `backfilled`：是否为事后补记或手动回溯修改过时间。

---

## 开发与发版

```bash
npm install
npm test        # 使用 Node 22 原生 TS 运行单元测试
npm run build   # TypeScript 类型检查 + esbuild 打包 main.js
```

发布新版本（供 BRAT 拉取）：更新 `manifest.json` / `package.json` / `versions.json` 版本号并推送与版本号一致的 tag（例如 `0.1.0`），GitHub Actions 会自动构建并发布 Release。
