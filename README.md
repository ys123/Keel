<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/assets/images/keel-logo-dark.svg">
    <img src="public/assets/images/keel-logo-light.svg" alt="Keel" width="240">
  </picture>
</p>

<p align="center"><b>中文</b> | <a href="README.en.md">English</a></p>

# Keel

**龙骨让船不被风浪带偏。Keel 让定投不被行情带偏：每周固定买一笔，把账记清、把单下对、把规则有没有用量出来。**

Keel 是一个自用的定投工具：自己部署在家里路由器的 Docker 里，只在内网访问。它管两个账户：嘉信国际账户买 ETF，IBKR 账户买个股。每周它给出一张下单卡，告诉你这周用什么限价买几股；成交后用券商报表对账入账；到复盘日再用事先定好的口径，算出这套规则到底有没有比“直接买”更好。

它做三件事：

- **记账**：嘉信 CSV 导入、IBKR Flex 每日拉取，两个账户分开记。持仓按最近一个完整交易日收盘价估值，回报看税后总回报（按实际到账的分配和预扣算）。
- **下单**：按前收和规则算出限价和股数，实时价只作提示。账本太久没更新、或现金对不上时，不给出数字。
- **复盘**：XIRR、周期均价 vs 逐日均价、分周 vs 一次买完、现金闲置天数、影子信号。规则改动要过版本和冷静期，复盘问题和样本量事先登记。

它刻意不做：价格预测、择时建议、卖出按钮、自动下单、提醒推送。所有数字都由确定性代码算，金额用美分整数。

> 不是券商，也不构成投资建议。行情可能有延迟。

**完整的使用说明在 [`docs/USER_GUIDE.md`](docs/USER_GUIDE.md)**（应用里侧栏“使用说明”打开 `/guide`，显示的就是这个文件）：每个页面为什么要有、怎么用、操作顺序、公式、数据存储规则、用户做过的决定、版本记录和未来规划。**每个 PR 都要同步更新它**：改了哪个功能就改对应章节，并在“版本记录”加一行，PR 描述里写明改了哪几节（见 `.github/pull_request_template.md`）。改了本 README 时，英文版 [`README.en.md`](README.en.md) 一起改。

**来历**：项目最早 fork 自 [Open-Dev-Society/OpenStock](https://github.com/Open-Dev-Society/OpenStock)，之后删掉了行情终端、营销和赞助部分，只留下围绕每周定投的功能，现已脱离 fork 网络独立维护，不再合并上游。应用界面、`package.json` 和镜像名（`ghcr.io/ys123/keel`）都已改成 Keel；为了不动路由器上已有的部署和数据，容器名、数据库名和 `.env` 变量名仍叫 openstock。许可和署名见[最后一节](#license)。

## 目录

1. [页面一览](#pages)
2. [部署（路由器 Docker）](#deploy)
3. [定时任务（crontab 两条）](#cron)
4. [备份和恢复演练](#backups)
5. [数据源和额度](#data)
6. [安全说明](#security)
7. [开发和测试](#dev)
8. [致谢和许可](#license)

## 页面一览 <a name="pages"></a>

| 页面 | 做什么 |
|---|---|
| **总览** `/dashboard` | 下一个买入日、本周下单卡、月历、持仓总回报 |
| **本周下单** `/plan` | 下单卡：限价和股数按前收和规则算（`lib/order-calc.ts`），实时价只作提示。账本超过 35 天没导入嘉信 CSV、或冻结合计超过账本现金时，不给出限价和股数 |
| **账本** `/ledger` | 嘉信（CSV 导入、手动录入）和 IBKR（Flex 每日拉取）两个账户分开记。持仓按最近一个完整交易日收盘价估值，按总回报显示。对账卡片显示最近 12 次对账记录和报表期末价校验 |
| **复盘** `/performance` | 复盘协议（2027-06-07 要回答的问题、样本量和最小可分辨差）、每个周期（周期均价 vs 逐日均价、分周 vs 一次买完、现金闲置）、每年（XIRR、实际预扣）、影子信号、策略版本、行为指标 |
| **看盘** `/market` | 篮子 ETF 的对比图和盘中 5 分钟线。不显示下单卡、限价和提醒 |
| **个股页** `/stocks/<代码>` | 计划内的代码看决策视图：税后总回报为主线，标出自己的买入、成本、除息日和本周限价；其他代码只有看盘视图 |
| **自选** `/watchlist` | 关注列表；侧栏“关注中”列出它的代码 |
| **使用说明** `/guide` | 侧栏语言切换下面的链接，新标签页打开，内容是 [`docs/USER_GUIDE.md`](docs/USER_GUIDE.md) |
| **Profile** | 定投设置（带版本和冷静期）、到账日、券商连接（IBKR 令牌、最近一次对账）、API keys（加密保存）、预扣率、专注模式 |

界面默认简体中文，也可以切到英文。

## 部署（路由器 Docker）<a name="deploy"></a>

运行环境是 NanoPi R5S（arm64，OpenWrt），compose 目录 `/mnt/nvme0n1p1/openstock`，两个容器：`openstock` 和 `openstock-mongodb`。

1. **准备 `.env`**。从 [`.env.example`](.env.example) 复制，每个变量都有注释。常用的几项：

   | 变量 | 用途 |
   |---|---|
   | `MONGODB_URI`、`MONGO_ROOT_PASSWORD` | 内置 MongoDB：`mongodb://root:<密码>@mongodb:27017/openstock?authSource=admin` |
   | `BETTER_AUTH_SECRET`、`BETTER_AUTH_URL` | 登录会话（`openssl rand -hex 32`）和应用地址 |
   | `SECRETS_ENCRYPTION_KEY` | 加密 Profile 里保存的 API key 和 IBKR 令牌（`openssl rand -base64 32`）。单独保管，不随备份走 |
   | `FINNHUB_API_KEY` | 代码搜索、公司资料、备用报价 |
   | `TIINGO_API_KEY`、`TIINGO_PLAN` | 日线、派息、实时价；`starter` 或 `power`（也可以在 Profile → API keys 里填自己的 key 并选计划） |
   | `CRON_SECRET` | 两条定时任务调用接口时用（`openssl rand -hex 24`） |
   | `OWNER_EMAIL`、`DISABLE_SIGNUP` | 实例所有者；自己的账号建好后可以关闭注册 |
   | `OPENSTOCK_MEM_LIMIT`、`MONGO_MEM_LIMIT`、`MONGO_CACHE_GB` | 两个容器的内存上限（默认 512m / 512m）和 MongoDB 缓存（默认 0.25 GB）。Tiingo Power 存到几千个代码后，建议 `MONGO_CACHE_GB` 调到 0.5–1、`MONGO_MEM_LIMIT` 调到 1–1.5g（NanoPi R5S 4 GB 内存）；默认值不变 |
   | `TIINGO_MAX_STORED` | 只对 Power：最多存多少个代码的日线，默认 6,000，范围 30–20,000 |

2. **用预构建镜像**。每次推送到 `strip-marketing`，GitHub Actions 会先跑类型检查、lint、测试和构建，全部通过后才构建 `linux/arm64` 镜像，发布为 `ghcr.io/ys123/keel`（标签 `latest`、`strip-marketing`、`sha-<提交>`）。`docker-compose.yml` 里 `openstock` 下的 `build:` 换成：
   ```yaml
       image: ghcr.io/ys123/keel:latest
   ```
   然后：
   ```sh
   docker compose pull && docker compose up -d
   ```
   镜像是 Next.js standalone 输出，以 `node` 用户运行，带 `HEALTHCHECK`（`/api/health`，不查数据库）。私有包要先 `docker login ghcr.io`。改名前的名字 `ghcr.io/ys123/openstock` 也会同步推送同一个镜像（`latest`、`strip-marketing`、`sha-<提交>`，同一个 digest），没改 compose 的部署照样能更新；新部署请用 `ghcr.io/ys123/keel`。确认路由器跑的是哪个版本：`docker inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' openstock`，或看 `/guide` 顶部的短哈希。

   > 改名只改了镜像名。compose 目录、服务名、容器名（`openstock`、`openstock-mongodb`）、数据库名 `openstock` 和 `.env` 里的变量名（如 `OPENSTOCK_MEM_LIMIT`）都**保持不变**，下面的命令照旧能用，已有数据不用迁移。

3. **检查 Tiingo key**：Profile → API keys → Tiingo → 测试连接。命令行也可以：
   ```sh
   read -rs K && docker exec -e TIINGO_API_KEY="$K" openstock node scripts/check-tiingo.mjs; unset K
   ```

4. **核对总回报**（只读数据库，不调 Tiingo）：比较 R27 税前总回报和 Tiingo `adjClose` 在最近 1 年、3 年、全部区间的涨幅，差值超过 0.1 个百分点时退出码为 1：
   ```sh
   docker exec openstock node scripts/check-total-return.mjs QQQI
   ```

5. **限价加价窗口回测**（R55，只读数据库，不调 Tiingo）：对每个代码比较 60 / 120 / 250 / 500 个交易日的窗口（当天成交率、成交价对开盘、加价每周变化），并按写死的规则给出该选哪个（QQQ 取最近 10 年，其他代码取全部已存历史）：
   ```sh
   docker exec openstock node scripts/markup-window-check.mjs QQQI QQQ
   ```

## 定时任务（crontab 两条）<a name="cron"></a>

两个脚本都是 POSIX sh，可以在 OpenWrt 的 BusyBox 下运行，不依赖 `scripts/` 里的其他文件。`CRON_SECRET` 从 compose 目录的 `.env` 读，不出现在命令行和 crontab 里。把脚本拷到 compose 目录旁边，`crontab -e`（OpenWrt 是 `/etc/crontabs/root`）加两行，然后 `/etc/init.d/cron restart`。时间按路由器的时区写；下面是新加坡时间，路由器是 UTC 时把小时减 8。

```sh
# IBKR Flex 每日拉取（美股收盘后）
0 9 * * * /mnt/nvme0n1p1/openstock/scripts/ibkr-sync.sh >> /mnt/nvme0n1p1/openstock/backups/ibkr-sync.log 2>&1
# 日线补齐：所有已存代码（规则见 docs/USER_GUIDE.md#data-storage）
# 09:30 新加坡时间 = 美东 20:30（冬令时）/ 21:30（夏令时）：Tiingo 文档说大多数日线 17:30 EST 可用，交易所的更正最晚到 20:00 EST
30 9 * * * /mnt/nvme0n1p1/openstock/scripts/sync-bars.sh >> /mnt/nvme0n1p1/openstock/backups/sync-bars.log 2>&1
```

- **IBKR**：在 Client Portal 建一个 Activity Flex Query，格式 XML，包含 Trades、Cash Transactions、Open Positions、Cash Report、Corporate Actions 五部分，区间选 Last 30 Calendar Days。然后开启 Flex Web Service，拿到令牌。在 Profile → 券商连接 → IBKR 填入令牌、Query ID 和到期日，保存时要输密码。
  - 每次拉取最近 30 天的数据，已经入账的记录跳过。遇到账本没见过的 Cash Transactions 类型时，这一批先停，等你在 `/ledger` 归类后再入账。
  - 历史数据：在 Client Portal 按年导出 XML，在 `/ledger` → IBKR 上传。
  - 令牌到期前 14 天，总览会提示。
- **日线补齐**：更新所有已存代码。存哪些代码只有两条规则：**Power 查过的都存**（个股页、/market 对比、搜索里选中过的，加上自选、持仓、篮子；一直更新，安全上限默认 6,000 个，`TIINGO_MAX_STORED` 可改）；**Starter 持仓和篮子必存，自选的才存**（合计最多 30 个，先加入的先存）。Starter 每次最多 20 个 Tiingo 请求，Power 每次最多等于存储上限，剩下的留给下一次。已存代码列表和每个代码最近一次失败的原因显示在 Profile → 数据来源。

## 备份和恢复演练 <a name="backups"></a>

`scripts/backup-mongo.sh` 用 `mongodump --archive --gzip` 把整个 MongoDB 备份到 `backups/<日期>.archive.gz`，保留最近 30 份。

- 如果有 `schwab-csv/` 目录，原始的嘉信 CSV 会一起拷进 `backups/csv/`。
- 设了 `BACKUP_REMOTE=user@host:/path` 时，再用 rsync 拷一份到那里。
- `.env` 和 `SECRETS_ENCRYPTION_KEY` 不在备份里，要单独保管。没有这个密钥，恢复出来的库需要重新填一遍 API key 和令牌。

```sh
0 3 * * * /mnt/nvme0n1p1/openstock/scripts/backup-mongo.sh >> /mnt/nvme0n1p1/openstock/backups/backup.log 2>&1
```

**恢复演练**：第一次备份后做一次，以后隔一段时间做一次。
```sh
/mnt/nvme0n1p1/openstock/scripts/restore-check.sh /mnt/nvme0n1p1/openstock/backups/$(date +%F).archive.gz
```
它把备份恢复到临时库 `openstock_restore`，不碰正式库，然后逐个比较账本集合的文档数和 SHA-256，打印 `ledger matches` 后删掉临时库。

**真正的恢复**：先停应用，再执行
```sh
docker exec -i openstock-mongodb sh -c 'mongorestore --archive --gzip --drop -u root -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin' < backups/<日期>.archive.gz
```
恢复后启动应用，在 `/ledger` 的对账卡片上和最近一份嘉信报表核对。

## 数据源和额度 <a name="data"></a>

| 数据源 | 用途 | 额度和做法 |
|---|---|---|
| **Tiingo**（主数据源） | 日线（含 `adjClose`、`divCash`、`splitFactor`）、派息、IEX WebSocket 实时价、盘中 5 分钟线 | 日线存在 `market_daily_bars`（存哪些代码见上面“日线补齐”的两条规则）：每个代码先回填 10 年，以后每个交易日只取增量。Starter 计划下应用自己限制在每小时 40 次、每天 200 次；Power 计划按 `lib/tiingo-plan.ts` 的 80% 封顶。WebSocket 在服务端只开一条上游连接，用 SSE 转给浏览器 |
| **Finnhub**（备用） | 代码搜索、公司资料、`/quote` 备用报价、财报日 | 免费 key 每分钟 60 次，响应会缓存。可以填多个 key 轮换 |
| **Alpha Vantage** | ETF 持仓权重（`ETF_PROFILE`，每只每周最多请求一次）、个股年度利润表 | 每天 25 次。它返回的股息率不可靠，任何地方都不用它 |

持仓和总回报一律按**最近一个完整交易日的收盘价**计算，实时价只作参考。税后总回报优先用账本里实际到账的分配（含 NRA Tax Adj 调整），没有账本数据的区间才用 Profile 里设的预扣率。

## 安全说明 <a name="security"></a>

- **密钥只在服务端使用**：Profile 里保存的 API key 和 IBKR 令牌用 AES-256-GCM 加密存进 MongoDB，页面上只显示后四位；保存、更换和删除都要输密码，并写一条操作记录（不含密钥本身）。
- **日志不写敏感内容**：日志里没有密钥、令牌和连接串；定时任务接口的返回只有计数。
- **访问控制**：所有页面都要求登录。登录、注册、改密码和 IBKR 操作都有限流。`DISABLE_SIGNUP=true` 可以关闭注册。
- **镜像**：以非 root 用户运行，不含开发依赖，容器有内存上限。
- **数据**：真实的嘉信报表和账本数据只存在路由器上，不进 git。测试和截图用的都是合成数据。

## 开发和测试 <a name="dev"></a>

需要 Node.js 22 和一个 MongoDB。

```bash
npm ci
cp .env.example .env         # 至少填 MONGODB_URI、BETTER_AUTH_SECRET
npm run dev                  # http://localhost:3000
```

| 命令 | 作用 |
|---|---|
| `npx tsc --noEmit`、`npm run lint` | 类型检查和 lint（构建也会因为它们失败） |
| `npx vitest run` | 单元测试和集成测试（集成测试用 `mongodb-memory-server-core`；拿不到下载时用 `MONGOMS_SYSTEM_BINARY` 指向本地 mongod） |
| `npm run test:coverage` | 覆盖率 |
| `npm run build`、`npm start` | 生产构建和启动 |
| `npm run e2e:screens` | 构建后启动应用，用内存 MongoDB 灌入演示数据，在 375、1280、1440 三种宽度下截图到 `screens/`。出现横向滚动、控制台错误、外部图表请求，或看盘页出现下单信息时，判为失败 |
| `node scripts/check-env.mjs` | 检查 `.env` |

接口说明见 [API_DOCS.md](API_DOCS.md)。每个 PR 都由 `.github/workflows/ci.yml` 跑类型检查、lint、测试和构建。

## 致谢和许可 <a name="license"></a>

- 最初基于 [Open-Dev-Society/OpenStock](https://github.com/Open-Dev-Society/OpenStock)（AGPL-3.0），在此致谢原作者和社区。
- 许可：[AGPL-3.0](LICENSE)。修改、再分发或以网络服务形式部署时，需要以同样的许可公开源代码，并保留原作者署名。应用里的源代码链接在 Profile 底部。
- 图表用 TradingView 的 [Lightweight Charts](https://github.com/tradingview/lightweight-charts)（Apache-2.0）绘制，见 [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES)。
- 数据来自 [Tiingo](https://www.tiingo.com)、[Finnhub](https://finnhub.io) 和 [Alpha Vantage](https://www.alphavantage.co)。
- 还用到了 Next.js、React、Tailwind CSS、shadcn/ui、Radix UI、Better Auth、MongoDB 和 next-intl。
