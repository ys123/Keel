<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/assets/images/keel-logo-dark.svg">
    <img src="public/assets/images/keel-logo-light.svg" alt="Keel" width="240">
  </picture>
</p>

<p align="center"><b>每周买一笔，让定投不被行情带偏。</b><br>自己部署的定投记账、下单和复盘工具</p>

<p align="center"><a href="README.md">English</a> · <b>中文</b></p>

---

**Keel 适合这样的人**：每月发工资后，分几周固定买同一篮子 ETF（再加少量个股），想把账记清、每次下单不靠感觉，过一段时间还想知道“我这套规则到底有没有比直接买更好”。

它是一个网页应用，用 Docker 部署在你自己的服务器、NAS 或任何小主机上，一个人用，建议只在内网或 VPN 里访问。目前支持嘉信国际账户（CSV 导入）和盈透 IBKR（每天自动拉取 Flex 报表）。

<p align="center">
  <img src="public/guide/watch-single.webp" alt="Keel 看盘页：QQQI 一年税后总回报、均线、布林带、回撤、RSI 和 MACD" width="820">
  <br><sub>看盘页，QQQI 一年的税后总回报（演示数据）</sub>
</p>

## 一周怎么用

1. **买入日打开“本周下单”**。Keel 按前一天收盘价和你定好的规则，算出这周的限价和股数，复制成一行就能粘进券商下单。
2. **成交后对账**。嘉信导入 CSV，IBKR 第二天自动拉取。现金和持仓对不上时，Keel 会提示，而且在对上之前不再给出下单数字。
3. **到复盘日看结果**。规则是事先写下的，复盘问题和样本量也是事先登记的，Keel 用同一套口径回答：分周买和一次买完相比、按规则限价和每天均价相比，到底差多少。

## 功能

- **记账**：多个账户分开记，持仓按最近一个完整交易日的收盘价估值。回报看**税后**总回报，按实际到账的分红和预扣税算（非美国居民 30% 预扣时尤其有用）。
- **下单卡**：限价和股数由确定性代码算出，金额一律用美分整数，实时价只作参考。账本太久没更新时不出数字。
- **复盘**：XIRR、周期均价、现金闲置天数、成交质量，以及“如果当时换个规则会怎样”的影子对照。
- **规则有版本**：改篮子、权重或个股上限要写理由，并经过 7 天冷静期才生效。
- **看盘**：总回报 / 税后总回报图、对比和比值、指标图层、画线、多图和季节性。看盘页刻意不放下单信息。
- **界面**：简体中文为主，可切换英文。

**刻意不做**：价格预测、择时信号、卖出按钮、自动下单、提醒和推送。Keel 只帮你按自己的规则执行和检验，不替你判断该不该买。

<p align="center">
  <img src="public/assets/images/life-kline.webp" alt="把人生画成一张 K 线图：出生、高考、毕业、28 岁、结婚买车买房、有了孩子、60 岁、孩子结婚、80 岁，一辈子平盘收场" width="720">
  <br><sub>人生的 K 线也是有涨有跌。Keel 不猜下一根往哪走，只帮你每周按计划买一笔、把账记清。</sub>
</p>

## 部署

需要 Docker 和 Docker Compose。预构建镜像 `ghcr.io/ys123/keel` 只有 `linux/arm64`；在 x86 机器上请用仓库里的 Dockerfile 自己构建。

```sh
git clone https://github.com/ys123/keel.git && cd keel
cp .env.example .env    # 每个变量都有注释，必填的见下
docker compose up -d --build
```

`.env` 里必填的几项：

- `MONGO_ROOT_PASSWORD`，以及用它拼成的 `MONGODB_URI=mongodb://root:<密码>@mongodb:27017/openstock?authSource=admin`（用 compose 自带的 MongoDB 时）
- `BETTER_AUTH_SECRET`（`openssl rand -hex 32`）和 `BETTER_AUTH_URL`（你访问应用的地址）
- `SECRETS_ENCRYPTION_KEY`（`openssl rand -base64 32`），用来加密你在页面上保存的 API key 和券商令牌

首次注册请在内网操作。启动前在 `.env` 中设置 `DISABLE_SIGNUP=false`，打开 `http://<主机地址>:3000` 创建账号，再改回 `DISABLE_SIGNUP=true` 并执行 `docker compose up -d` 关闭注册。arm64 设备想直接拉镜像，把 `docker-compose.yml` 里 `openstock` 下的 `build:` 换成 `image: ghcr.io/ys123/keel:latest`，再 `docker compose pull && docker compose up -d`。

> compose 里的服务名、数据库名和部分环境变量还叫 `openstock`，这是改名前的名字，保留下来是为了已有部署不用迁移数据。

### 需要的 API key

| 数据源 | 用途 | 必需？ |
|---|---|---|
| [Tiingo](https://www.tiingo.com) | 日线、分红、实时价（主数据源） | 是，免费的 Starter 计划就够用 |
| [Finnhub](https://finnhub.io) | 代码搜索、公司资料、备用报价 | 建议，免费 key 即可 |
| [Alpha Vantage](https://www.alphavantage.co) | ETF 持仓权重、个股财报 | 可选 |

以上行情数据源的 key 可以写在 `.env`，也可以登录后在 Profile → API keys 里填（加密保存，页面上只显示后四位）。

### 嘉信 Trader API 凭据（可选）

在「个人资料 → 券商接入 → 嘉信理财」填写同一个应用的 App Key 和 App Secret，输入 **Keel 登录密码** 确认。保存、更换或删除均需验证密码。请使用 HTTPS 或同机的 localhost / 127.0.0.1。通过内网 IP 访问时也要用 HTTPS，可由反向代理提供，并将 `BETTER_AUTH_URL` 配成实际访问地址。

每个 Keel 用户保存一对凭据。服务器用现有的 `SECRETS_ENCRYPTION_KEY` 加密后写入 MongoDB 的 `schwab_connections`，页面只显示状态和更新时间。请单独保管主密钥，已有部署请勿重新生成。此版本只管理凭据，尚未实现 Schwab OAuth、自动同步或交易。CSV 导入不依赖凭据，删除凭据会保留账本记录。

### 定时任务和备份

`scripts/` 里有四个 POSIX sh 脚本，不依赖仓库里的其他文件，可以单独拷到主机上用 cron 调用：

| 脚本 | 作用 | 建议时间 |
|---|---|---|
| `ibkr-sync.sh` | 拉取 IBKR Flex 报表入账 | 每天美股收盘后 |
| `sync-bars.sh` | 补齐所有已存代码的日线 | 每天美东 20:00 之后 |
| `backup-mongo.sh` | 备份整个 MongoDB，保留最近 30 份 | 每天 |
| `restore-check.sh` | 把备份恢复到临时库，逐个核对账本集合 | 第一次备份后，以后定期 |

用环境变量告诉脚本你的部署在哪：`ENV_FILE`（`.env` 的路径）、`BACKUP_DIR`（备份目录）、`MONGO_CONTAINER`（MongoDB 容器名，用仓库自带的 `docker-compose.yml` 时是 `mongodb`），每个脚本开头都列了可设的变量和默认值。`CRON_SECRET` 从 `.env` 读，不会出现在命令行和 crontab 里。`.env` 和 `SECRETS_ENCRYPTION_KEY` 不在备份里，请单独保管。

IBKR 的 Flex Query 怎么建、令牌填在哪，见使用说明的[账本一节](docs/USER_GUIDE.md#page-ledger)。

## 文档

- [使用说明](docs/USER_GUIDE.md)：每个页面怎么用、操作顺序、公式、数据存储规则和版本记录。应用侧栏的“使用说明”打开的就是它。
- [接口说明](API_DOCS.md)：对外的几个 HTTP 接口。
- [市场支持](MARKET_SUPPORT.md)：哪些市场有图表和报价（目前只有美股有日线）。
- [参与开发](CONTRIBUTING.md)：本地开发、测试命令和 PR 规则。

## 安全

- API key 和券商令牌用 AES-256-GCM 加密存储，只在服务端使用；保存、更换、删除都要输密码并留下操作记录。
- 所有页面都要登录，登录和 IBKR 相关操作有限流。日志里不写密钥、令牌和连接串。
- 镜像以非 root 用户运行，不含开发依赖，容器有内存上限。真实的账本数据只存在你自己的机器上。

## 许可和致谢

Keel 最初 fork 自 [Open-Dev-Society/OpenStock](https://github.com/Open-Dev-Society/OpenStock)，在此感谢原作者和社区。之后它去掉了行情终端和营销部分，只留下围绕每周定投的功能，现在独立维护。

- 许可：[AGPL-3.0](LICENSE)。修改、再分发或以网络服务形式部署时，需要以同样的许可公开源代码并保留原作者署名。
- 图表：TradingView [Lightweight Charts](https://github.com/tradingview/lightweight-charts)（Apache-2.0），见 [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES)。
- 数据：Tiingo、Finnhub、Alpha Vantage。

> Keel 不是券商，也不构成投资建议。行情数据可能有延迟。
