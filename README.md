# Sticky notes / 便签

一个 DeepSeek Harness 插件：左侧边栏「待办看板」下方新增「便签」入口，提供自由摆放的便签墙，数据只存在本机，插件之间互不共享。

## 功能

- **便签墙**：自由摆放的便签，拖动边框可调整大小（宽 160–480px，高 90–600px，高 0 表示随内容自适应）；6 种纸色；8px 吸附的拖拽定位（画布 0–4000，滚动外扩）；双击空白处新建并就地编辑；自动保存（600ms 防抖，关闭即落库）；删除确认。
- **编辑**：标题（200 字）+ 正文（4000 字）+ 纸色；行内与对话框两种编辑方式；`#0012` 全局编号，删除不复用，便于引用。
- **Agent 工具 `sticky_note`**：让 agent 直接列出、搜索、读取、创建、追加、修改、删除便签；支持按编号（如 `#0007`）引用。
- 中英文界面；颜色全部使用 DSH 主题令牌，`prefers-color-scheme` 明暗自动适配。

## 安装

已发布到本机 profile 时无需操作；否则：

```
plugin_manager install_bundle {"target": "/Users/sznb/Desktop/项目/DSH插件/dsh-sticky-notes"}
```

本地开发：在 profile 的 `package.json` 里加 `"@local/sticky-notes": "link:/Users/sznb/Desktop/项目/DSH插件/dsh-sticky-notes"`，放进 `dsh.profile.bundles`，然后重启 DSH。

> 改了 `client.js` 需要刷新页面让 bundle 重新加载；仅同步 locale 等元数据时刷新即可。

## 数据

- 存储域 `notes`（版本 1），文件 `$DSH_HOME/storages/notes.json`。
- 表 `notes`：`{ id, no, title, body, color, x, y, z, w, h, createdAt, updatedAt }`；`w` 为宽（默认 240），`h` 为固定高（0 表示自适应）。
- 全局 `{ nextNo }` 保存编号高水位，删除不回收编号。

## HTTP API

前缀 `/dsh-notes/api`（同源校验，请求体上限 256 KiB，响应 `cache-control: no-store`）：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/state` | `{ notes, nextNo }` |
| POST | `/notes` | 新建：`{ title?, body?, color?, x?, y? }`，返回 `{ note }` |
| GET | `/notes/:ref` | `:ref` 为 `#12`/`12`（按编号）或 id |
| PATCH | `/notes/:ref` | 更新 `title/body/color/x/y/z/w/h`；坐标夹在 0–4000，宽夹在 160–480，高夹在 90–600（0 表示自适应） |
| DELETE | `/notes/:ref` | 删除 |

## 工具 `sticky_note`

参数 `{ action, number?, query?, title?, body?, text?, color?, x?, y? }`：

`list`、`get`、`search`（`query` 必填）、`create`、`append`（`text` 必填）、`update`、`delete`；输出 `{ ok, text }`。

## 开发校验

```
node --check index.js
node --check client.js
```

Host 半边可用假 `ctx`（storageDomain/tools/webServer）直接测路由与工具；Client 半边可在 jsdom 里用 `window.__ModuleLoader__.load` 捕获模块后挂真组件测交互。

## 已知限制

- 不支持云同步；不做富文本/图片；v1 不做提醒（DSH 已有定时任务）。
- 缩放只支持右边缘、下边缘和右下角三种把手（热区 4px / 16px）；不做整卡等比缩放。沿边缘垂直方向以外拖动会自动转为移动卡片，避免误触缩放。坐标上限 4000，超界自动夹取。
- 与待办看板不互通（各插件功能独立）。