# Keel 接口说明

页面上的读写都通过 Next.js server actions（`lib/actions/*`），不对外开放。对外的 HTTP 接口只有下面几个，都在 `app/api/` 下。除了 `/api/health`，每个接口要么需要登录会话，要么需要 `CRON_SECRET`。

| 接口 | 方法 | 认证 | 调用方 |
|---|---|---|---|
| `/api/quotes` | GET | 登录会话 | 页面上的报价轮询 |
| `/api/quotes/stream` | GET（SSE） | 登录会话 | 页面上的实时价 |
| `/api/ledger/ibkr-sync` | POST | `CRON_SECRET` | 路由器 crontab（`scripts/ibkr-sync.sh`） |
| `/api/market/sync-bars` | POST | `CRON_SECRET` | 路由器 crontab（`scripts/sync-bars.sh`） |
| `/api/behavior/watch-session` | POST | 登录会话 | 看盘页离开时的 `navigator.sendBeacon` |
| `/api/health` | GET | 无 | Docker `HEALTHCHECK` |
| `/api/auth/*` | — | — | Better Auth 自己的登录接口 |

## GET `/api/quotes?symbols=QQQI,SCHD`

一次取一组代码的报价（Finnhub，走共享缓存）。

- **参数**：`symbols` 是逗号分隔的代码列表。代码会转成大写，只保留 `[A-Z0-9.:-]{1,20}` 格式，去重后最多 50 个。
- **限流**：按代码个数计，每个用户每分钟 300 个，超过返回 429。
- **返回**：`{ "<代码>": { "c": 现价, "d": 涨跌, "dp": 涨跌%, "pc": 前收, ... } }`，响应头 `Cache-Control: private, max-age=5`。
- **未登录**：返回 401。

## GET `/api/quotes/stream?symbols=QQQI`

Tiingo IEX WebSocket 的实时价，以 Server-Sent Events 推给页面。服务端只开一条上游连接，按需订阅。

- **推送频率**：每个页面最多每秒一个事件，每 20 秒发一次心跳。
- **事件内容**：`{ "<代码>": { "c": 价格, "t": 时间戳, ... } }`。
- **204**：没有 Tiingo key，或没有可推送的美股代码。浏览器的 EventSource 收到后不会重连，页面继续用 `/api/quotes` 轮询。
- **限流**：每个用户每分钟最多建 60 次连接。

## POST `/api/ledger/ibkr-sync`

IBKR Flex 每日拉取：对每个连了 IBKR 的用户，拉最近 30 天的 Flex Query，写入账本和对账单（含 Open Positions 的 `markPrice`）。

- **认证**：请求头 `x-cron-secret: <CRON_SECRET>` 或 `Authorization: Bearer <CRON_SECRET>`。没配置 `CRON_SECRET` 时一律返回 401。
- **返回**：`{ "ok": true, "users": 1, "synced": 1, "added": 3, "errors": [] }`，只有计数，没有用户 id 和令牌。出错时返回 500 和 `{ "ok": false, "error": "failed" }`。

## POST `/api/market/sync-bars`

日线补齐：把持仓、篮子和自选里的代码的 `market_daily_bars` 补到最新，每次最多 20 个 Tiingo 请求。

- **认证**：同上。
- **返回**：只有计数和失败原因，例如 `{ "ok": true, "tracked": 12, "behind": 3, "added": 3, "updated": 0, "failed": 0, "remaining": 0, "requests": 3, "failures": {} }`。提前结束时多一个 `stoppedBy`，说明原因：额度、单次上限或 key 无效。

## POST `/api/behavior/watch-session`

记录一段看盘时间（`/market` 或个股页的看盘视图），写入 `behavior_events`（类型 `watch_session`），只在本应用内使用。

- **请求**：`Content-Type: application/json`，否则返回 415。正文最多 1 KB：`{ "path": "/market", "startedAt": <毫秒时间戳>, "seconds": <整数> }`。
- **校验**：时长和开始时间不合理时返回 400。
- **限流**：每个用户每小时 120 次。
- **返回**：成功是 204；未登录是 401。

## GET `/api/health`

不查数据库，也不调任何数据源，固定返回 `200 ok`，供 Docker `HEALTHCHECK` 使用。

## 数据和密钥

- **集合**：
  - 账本：`ledger_fills`、`ledger_cash_flows`、`ledger_imports`、`ledger_statements`、`ledger_action_rules`
  - IBKR 连接：`ibkr_connections`（令牌加密存储）
  - 日线：`market_daily_bars`
  - 策略版本：`policy_versions`
  - 行为和复盘协议快照：`behavior_events`
  - 操作记录：`audit_events`
  - 加密的 API key：`user_secrets`
  - 限流计数：`rate_limits`
  - 其他：`user_prefs`，以及 Better Auth 的 `user`、`session`、`account`
- **密钥**：用户在 Profile 保存的 Tiingo / Alpha Vantage key 和 IBKR 令牌，用 AES-256-GCM 在 `SECRETS_ENCRYPTION_KEY` 下加密（见 `lib/secrets/`），从不发给浏览器，也不写进日志。
