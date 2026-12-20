# 通用消息封装插件

Chrome MV3 扩展：把浏览器标签页的视频控制能力以**统一 JSON 协议**暴露给本机应用（`ws://127.0.0.1:17890`），并通过**域名白名单 + 每域名方法开关**精确控制权限。

## 安装

1. Chrome 地址栏打开 `chrome://extensions/`
2. 开启「开发者模式」
3. 点「加载已解压的扩展程序」，选择本目录
4. 点工具栏图标 → 添加允许生效的网站（如 `bilibili.com`），子域名自动包含；展开「方法」可单独禁用某个方法

> 连接方式：后台先 `fetch http://127.0.0.1:17890/health` 探测本地程序是否在运行，成功后才建立 WebSocket。本地程序未启动时探测失败是静默的，不会在 `chrome://extensions` 产生「WebSocket 连接被拒」错误；本地程序启动后 1.5 秒内自动连接。

## 统一 JSON 协议

所有消息均为 UTF-8 JSON，基础字段：

```json
{ "v": 1, "type": "hello | tabs | result | cmd", "...": "..." }
```

### 插件 → 应用

| type | 字段 | 说明 |
| --- | --- | --- |
| `hello` | `extensionId`, `version`, `protocol`, `methods` | 连接建立后的能力声明 |
| `tabs` | `tabs: [{id,title,url,host,enabled,active}]` | 标签页列表（自动推送） |
| `result` | `reqId`, `ok`, `data` 或 `error` | 对 `cmd` 的响应 |

### 应用 → 插件

```json
{ "v": 1, "type": "cmd", "reqId": "唯一ID", "method": "方法名", "params": {} }
```

### 方法清单

| method | params | 返回 data | 说明 |
| --- | --- | --- | --- |
| `ping` | — | `{pong:true, protocol}` | 连通性检测 |
| `tabs.list` | — | `{tabs:[...]}` | 主动拉取标签 |
| `method.list` | — | `{methods:[...]}` | 方法清单 |
| `domain.rules.get` | — | `{domains, rules, methods}` | 读取权限配置 |
| `domain.rules.set` | `{domains:[...], rules:{...}}` | `{domains, rules}` | 写入权限配置 |
| `video.toggle` | `{tabId}` | `{state,currentTime,duration}` | 播放/暂停切换 |
| `video.play` | `{tabId}` | 同上 | 播放 |
| `video.pause` | `{tabId}` | 同上 | 暂停 |
| `video.seek` | `{tabId, delta}` | 同上 | 相对跳转（秒） |
| `video.state` | `{tabId}` | 同上 | 读取状态 |

### 权限模型

- **域名白名单**：`domains` 数组，如 `["bilibili.com"]`；`www.bilibili.com`、`live.bilibili.com` 自动包含。
- **方法开关**：`rules` 对象，如 `{ "bilibili.com": { "video.seek": false } }`；未配置的方法默认允许。
- 未启用域名的 `video.*` 命令会被拒绝，返回 `result{ok:false, error:"domain_disabled"}`；被单独禁用的方法返回 `error:"method_disabled"`。

## 文件结构

```
manifest.json   MV3 清单
protocol.js     统一协议与权限工具（background / options 共用）
background.js   WebSocket 客户端、命令分发、权限校验、标签推送
content.js      页面内 <video> 操作（只响应 background 转发）
options.html    选项页 UI
options.css     样式
options.js      域名/方法配置逻辑
icons/          图标
```
