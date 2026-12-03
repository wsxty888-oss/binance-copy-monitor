# 币安跟单信号监控（Binance Copy-Trading Signal Monitor）

盯着某个币安跟单交易员的**最新操作记录**，他一开仓/平仓，就把结构化信号打到控制台、写进 `signals.jsonl`，并推送到微信（Server酱）。纯本地 Node.js 脚本，**无需登录币安、无需 API Key**。

只做信号采集与提示，**不自动下单**。

```
🔔 新信号: 2026/9/2 04:09:31  开多 XAU  均价=4339.32 数量=69.124 价值=299950.93USDT
```

## 原理

币安跟单页面用的是几个 `friendly` 端点，不需要鉴权：

- `POST /bapi/futures/v1/friendly/future/copy-trade/lead-portfolio/order-history` —— 交易员的完整操作记录
- `POST .../lead-portfolio/detail`、`.../position-history` —— 他的本金、杠杆、持仓历史（用于按比例给跟单建议）

脚本按固定间隔轮询第一条，把比基线更新的订单转成信号。`www.binance.com` 和 `accounts.binance.com` 是两套独立的 CDN 限流桶，代码里交替请求，相当于把频率摊薄一半；频率仍然过高会收到 `HTTP 429`，脚本会自动暂停一段时间，避免续上惩罚窗口。

## 环境要求

- Node.js 18+（用了内置 `fetch` 无关，但依赖 `undici`）
- `npm i undici`
- 能访问 `binance.com`；国内直连不稳时配一个本地代理（见下方 `proxy` 配置）

## 快速开始

```bash
git clone <本仓库地址>
cd binance-copy-monitor
npm i undici

cp config.example.json config.json   # Windows: copy config.example.json config.json
# 编辑 config.json：填 leadId，需要微信推送再填 serverchanKey
node monitor.js
```

首次运行会**以当前最新订单为基线**，不会把历史几千条当成新信号；之后只输出新出现的操作。想重设基线，删掉 `monitor_state.json` 再启动。

## 配置

环境变量优先于 `config.json`，`config.json` 不存在也能跑（除 `leadId` 必填）。

| `config.json` 键 | 环境变量 | 默认 | 说明 |
|---|---|---|---|
| `leadId` | `LEAD_ID` | 无（必填） | 被跟交易员的 portfolioId，跟单页面 URL 里 `portfolioId=` 后面那串数字 |
| `proxy` | `PROXY` | 空 = 直连 | 本地代理地址，例如 `http://127.0.0.1:7890` |
| `interval` | `INTERVAL` | `30000` | 轮询间隔（毫秒），别低于 5000，容易触发限流 |
| `serverchanKey` | `SERVERCHAN_KEY` | 空 | Server酱 SendKey，留空则只写日志不推送 |
| `notifyEnabled` | — | `true` | 关掉微信推送 |
| `recoEnabled` | — | `true` | 是否附带按比例跟单建议 |
| `myCapital` | `MY_CAPITAL` | `100` | 你的本金（USDT），用于算建议仓位 |

## 微信推送（Server酱）

1. 手机微信打开 https://sct.ftqq.com/ 扫码登录，页面会给一个 `SCT` 开头的 **SendKey**
2. 填到 `config.json` 的 `serverchanKey`，或设环境变量 `SERVERCHAN_KEY`
3. 测试：`node notify.js --test`

免费版每天 5 条额度；推送失败不影响监控本身。

## 信号格式

`signals.jsonl` 每行一条 JSON：

| 字段 | 含义 |
|---|---|
| `time` / `timeText` | 下单时间戳 / 本地时间文本 |
| `symbol` / `fullSymbol` | 币种（去掉 USDT 后缀）/ 原始交易对 |
| `action` | `开多` `平多` `开空` `平空` `买入` `卖出` |
| `price` | 成交均价 |
| `qty` | 数量 |
| `value` | 名义价值（USDT） |
| `pnl` | 平仓已实现盈亏，开仓为 0 |
| `lagText` | 补推延迟标注（限流/断线恢复后才会出现） |

## 无人值守

| 文件 | 作用 |
|---|---|
| `watchdog.vbs` | 计划任务调它：`monitor.js` 没在跑就隐藏拉起；进程在但 `monitor.heartbeat` 超过 5 分钟没更新，判定卡死 → `taskkill` 后重启 |
| `watchdog.js` / `watchdog.ps1` | 上面那个的 Node / PowerShell 版本，任选其一挂计划任务 |
| `start_hidden.cmd` | 无窗口启动，日志写 `monitor.log` |
| `auto_start.vbs` | 开机自启（放进启动文件夹的快捷方式指向它） |
| `start.bat` | 前台启动，看实时输出用 |

存活判断看 `monitor.heartbeat`（每轮轮询都写），不看日志——没有新单时日志本来就不动。

## 常见问题

- **`ECONNREFUSED` / `fetch failed`**：代理没开或 `proxy` 填错
- **`API code 11012005` / `HTTP 429`**：请求太频繁，调大 `interval`
- **一直没输出**：交易员本来就没新操作，正常
- **启动就退出**：多半是没填 `leadId`，或已有实例持有 `monitor.lock`

## 风险声明

加密货币合约（尤其高杠杆）风险极高。本工具只做信号采集与提示，不构成任何投资建议，也不代下单；因使用本工具产生的任何损失由使用者自负。

## 许可证

[MIT](LICENSE) © 2026 风谷长青（[wsxty888-oss](https://github.com/wsxty888-oss)）
