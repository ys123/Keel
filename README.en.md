<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/assets/images/keel-logo-dark.svg">
    <img src="public/assets/images/keel-logo-light.svg" alt="Keel" width="240">
  </picture>
</p>

<p align="center"><a href="README.md">中文</a> | <b>English</b></p>

# Keel

**A keel keeps a boat on course in rough water. Keel keeps a dollar-cost averaging plan on course when the market gets noisy: one fixed buy a week, clean books, correct orders, and a measured answer to whether the rules actually help.**

Keel is a personal DCA tool. It runs in Docker on a home router and is only reachable from the LAN. It manages two accounts: a Charles Schwab International account for ETFs and an IBKR account for individual stocks. Each week it produces an order card that tells you what limit price to use and how many shares to buy. Once the order fills, you reconcile it against the broker's statement and it goes into the ledger. On review day, it uses metrics fixed in advance to work out whether the rules really did better than just buying.

It does three things:

- **Bookkeeping**: Schwab CSV import and a daily IBKR Flex pull, with the two accounts kept separate. Holdings are valued at the close of the last full trading day, and returns are shown as after-tax total return (based on the distributions and withholding that actually hit the account).
- **Orders**: limit price and share count are calculated from the previous close and the rules; the live price is only shown for reference. If the ledger is stale or the cash doesn't reconcile, it refuses to give you numbers.
- **Review**: XIRR, cycle average price vs. daily average price, split-weekly vs. lump-sum, days of idle cash, and shadow signals. Rule changes go through versioning and a cooling-off period, and the review questions and sample sizes are registered up front.

What it deliberately does not do: price prediction, market-timing advice, a sell button, automatic order placement, or alerts and push notifications. Every number comes from deterministic code, and money is stored as integer cents.

> Keel is not a broker and nothing here is investment advice. Market data may be delayed.

**The full user guide lives in [`docs/USER_GUIDE.md`](docs/USER_GUIDE.md)** (in Chinese; in the app, the "使用说明" link in the sidebar opens `/guide`, which renders this same file). It covers why each page exists and how to use it, the order of operations, formulas, data storage rules, decisions the owner has made, the changelog and the roadmap. **Every PR must update it**: edit the section for whatever feature changed, add a line to the changelog ("版本记录"), and list the sections you touched in the PR description (see `.github/pull_request_template.md`). When you change the Chinese [`README.md`](README.md), update this English version in the same PR.

**Background**: the project started as a fork of [Open-Dev-Society/OpenStock](https://github.com/Open-Dev-Society/OpenStock). The market-terminal, marketing and sponsorship parts were then removed, leaving only what supports the weekly DCA routine. It has since been detached from the fork network, is maintained independently and no longer merges upstream. The app UI, `package.json` and the image name (`ghcr.io/ys123/keel`) have all been renamed to Keel. To avoid disturbing the existing deployment and data on the router, the container names, database name and `.env` variable names are still `openstock`. See the [last section](#license) for license and attribution.

## Contents

1. [Pages](#pages)
2. [Deployment (router Docker)](#deploy)
3. [Scheduled jobs (two crontab entries)](#cron)
4. [Backups and restore drills](#backups)
5. [Data sources and quotas](#data)
6. [Security](#security)
7. [Development and testing](#dev)
8. [Credits and license](#license)

## Pages <a name="pages"></a>

| Page | What it does |
|---|---|
| **Overview** `/dashboard` | Next buy date, this week's order card, month calendar, total return on holdings |
| **This week's order** `/plan` | The order card: limit price and share count are calculated from the previous close and the rules (`lib/order-calc.ts`); the live price is only a hint. If no Schwab CSV has been imported for more than 35 days, or the total committed exceeds ledger cash, no limit price or share count is shown |
| **Ledger** `/ledger` | Schwab (CSV import, manual entry) and IBKR (daily Flex pull) are kept as separate accounts. Holdings are valued at the last full trading day's close and shown as total return. The reconciliation card shows the last 12 reconciliations and the statement end-of-period price check |
| **Review** `/performance` | Review protocol (the questions to be answered on 2027-06-07, sample size and minimum detectable difference), each cycle (cycle average vs. daily average, split-weekly vs. lump-sum, idle cash), each year (XIRR, actual withholding), shadow signals, strategy versions, behavior metrics |
| **Watch** `/market` | Comparison charts and intraday 5-minute bars for the basket ETFs. No order card, limit prices or alerts |
| **Stock page** `/stocks/<ticker>` | Tickers in the plan get the decision view: after-tax total return as the main line, with your own buys, cost basis, ex-dividend dates and this week's limit marked. Other tickers only get the watch view |
| **Watchlist** `/watchlist` | Tickers you follow; the sidebar's "关注中" (Watching) list shows them |
| **User guide** `/guide` | The link below the language switcher in the sidebar; opens in a new tab and shows [`docs/USER_GUIDE.md`](docs/USER_GUIDE.md) |
| **Profile** | DCA settings (versioned, with a cooling-off period), funding day, broker connections (IBKR token, last reconciliation), API keys (stored encrypted), withholding rate, focus mode |

The UI defaults to Simplified Chinese and can be switched to English.

## Deployment (router Docker) <a name="deploy"></a>

The target is a NanoPi R5S (arm64, OpenWrt). The compose directory is `/mnt/nvme0n1p1/openstock`, with two containers: `openstock` and `openstock-mongodb`.

1. **Prepare `.env`.** Copy it from [`.env.example`](.env.example); every variable is commented. The ones you'll usually touch:

   | Variable | Purpose |
   |---|---|
   | `MONGODB_URI`, `MONGO_ROOT_PASSWORD` | Bundled MongoDB: `mongodb://root:<password>@mongodb:27017/openstock?authSource=admin` |
   | `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` | Login sessions (`openssl rand -hex 32`) and the app URL |
   | `SECRETS_ENCRYPTION_KEY` | Encrypts the API keys and IBKR token saved in Profile (`openssl rand -base64 32`). Keep it separately; it is not part of the backups |
   | `FINNHUB_API_KEY` | Ticker search, company profiles, fallback quotes |
   | `TIINGO_API_KEY`, `TIINGO_PLAN` | Daily bars, distributions, live prices; `starter` or `power` (you can also enter your own key and pick a plan under Profile → API keys) |
   | `CRON_SECRET` | Used by the two scheduled jobs when calling the API (`openssl rand -hex 24`) |
   | `OWNER_EMAIL`, `DISABLE_SIGNUP` | Instance owner; sign-up can be turned off once your own account exists |
   | `OPENSTOCK_MEM_LIMIT`, `MONGO_MEM_LIMIT`, `MONGO_CACHE_GB` | Memory caps for the two containers (default 512m / 512m) and the MongoDB cache (default 0.25 GB). Once Tiingo Power has stored a few thousand tickers, raising `MONGO_CACHE_GB` to 0.5–1 and `MONGO_MEM_LIMIT` to 1–1.5g is recommended (the NanoPi R5S has 4 GB of RAM); the defaults stay as they are |
   | `TIINGO_MAX_STORED` | Power only: the maximum number of tickers whose daily bars are stored. Default 6,000, range 30–20,000 |

2. **Use the prebuilt image.** On every push to `strip-marketing`, GitHub Actions runs type checking, lint, tests and the build; only when all of them pass does it build the `linux/arm64` image and publish it as `ghcr.io/ys123/keel` (tags `latest`, `strip-marketing`, `sha-<commit>`). In `docker-compose.yml`, replace `build:` under `openstock` with:
   ```yaml
       image: ghcr.io/ys123/keel:latest
   ```
   Then:
   ```sh
   docker compose pull && docker compose up -d
   ```
   The image is a Next.js standalone build, runs as the `node` user and has a `HEALTHCHECK` (`/api/health`, which doesn't touch the database). For a private package, run `docker login ghcr.io` first. The same image is also pushed under the pre-rename name `ghcr.io/ys123/openstock` (`latest`, `strip-marketing`, `sha-<commit>`, same digest), so deployments whose compose file hasn't been changed keep updating; new deployments should use `ghcr.io/ys123/keel`. To check which version the router is running: `docker inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' openstock`, or look at the short hash at the top of `/guide`.

   > The rename only changed the image name. The compose directory, service names, container names (`openstock`, `openstock-mongodb`), the `openstock` database name and the `.env` variable names (such as `OPENSTOCK_MEM_LIMIT`) are **unchanged**, so the commands below still work and existing data needs no migration.

3. **Check the Tiingo key**: Profile → API keys → Tiingo → Test connection. Or from the command line:
   ```sh
   read -rs K && docker exec -e TIINGO_API_KEY="$K" openstock node scripts/check-tiingo.mjs; unset K
   ```

4. **Verify total return** (reads the database only, no Tiingo calls): compares R27 pre-tax total return with the change in Tiingo `adjClose` over the last 1 year, 3 years and the full range, and exits with code 1 if any gap exceeds 0.1 percentage points:
   ```sh
   docker exec openstock node scripts/check-total-return.mjs QQQI
   ```

5. **Backtest the limit markup window** (R55, reads the database only, no Tiingo calls): for each ticker, compares windows of 60 / 120 / 250 / 500 trading days (same-day fill rate, fill price vs. open, week-to-week change in markup) and picks one by a fixed rule (QQQ uses the last 10 years, other tickers use all stored history):
   ```sh
   docker exec openstock node scripts/markup-window-check.mjs QQQI QQQ
   ```

## Scheduled jobs (two crontab entries) <a name="cron"></a>

Both scripts are POSIX sh, run under OpenWrt's BusyBox and don't depend on anything else in `scripts/`. `CRON_SECRET` is read from the `.env` in the compose directory, so it never appears on the command line or in crontab. Copy the scripts next to the compose directory, add two lines with `crontab -e` (on OpenWrt, `/etc/crontabs/root`), then run `/etc/init.d/cron restart`. Times are in the router's time zone; the example below is Singapore time, so subtract 8 hours if the router runs on UTC.

```sh
# Daily IBKR Flex pull (after the US close)
0 9 * * * /mnt/nvme0n1p1/openstock/scripts/ibkr-sync.sh >> /mnt/nvme0n1p1/openstock/backups/ibkr-sync.log 2>&1
# Daily bar catch-up for every stored ticker (rules in docs/USER_GUIDE.md#data-storage)
# 09:30 Singapore = 20:30 ET (winter) / 21:30 ET (summer): Tiingo says most daily bars are ready by 17:30 EST, and exchange corrections can arrive as late as 20:00 EST
30 9 * * * /mnt/nvme0n1p1/openstock/scripts/sync-bars.sh >> /mnt/nvme0n1p1/openstock/backups/sync-bars.log 2>&1
```

- **IBKR**: in Client Portal, create an Activity Flex Query in XML format with five sections (Trades, Cash Transactions, Open Positions, Cash Report, Corporate Actions) and the period set to Last 30 Calendar Days. Then enable Flex Web Service and get a token. Enter the token, Query ID and expiry date under Profile → Broker connections → IBKR; saving asks for your password.
  - Each pull fetches the last 30 days and skips records already in the ledger. If it meets a Cash Transactions type the ledger hasn't seen before, that batch is held until you classify it in `/ledger`.
  - Historical data: export XML per year from Client Portal and upload it under `/ledger` → IBKR.
  - The Overview warns you 14 days before the token expires.
- **Daily bar catch-up**: updates every stored ticker. Which tickers get stored follows just two rules: **on Power, everything you've looked up is stored** (tickers opened on a stock page, compared on /market or picked in search, plus the watchlist, holdings and the basket; kept up to date, with a safety cap of 6,000 by default, adjustable via `TIINGO_MAX_STORED`); **on Starter, holdings and the basket are always stored and only watchlist tickers beyond that** (30 in total at most, first added, first stored). Starter makes at most 20 Tiingo requests per run, Power at most as many as the storage cap, and whatever is left waits for the next run. The list of stored tickers and the reason for each ticker's last failure are shown under Profile → Data sources.

## Backups and restore drills <a name="backups"></a>

`scripts/backup-mongo.sh` backs up the whole MongoDB with `mongodump --archive --gzip` to `backups/<date>.archive.gz` and keeps the most recent 30.

- If a `schwab-csv/` directory exists, the original Schwab CSVs are copied into `backups/csv/` as well.
- If `BACKUP_REMOTE=user@host:/path` is set, another copy goes there via rsync.
- `.env` and `SECRETS_ENCRYPTION_KEY` are not in the backups and must be stored separately. Without that key, a restored database needs all API keys and tokens entered again.

```sh
0 3 * * * /mnt/nvme0n1p1/openstock/scripts/backup-mongo.sh >> /mnt/nvme0n1p1/openstock/backups/backup.log 2>&1
```

**Restore drill**: run one after the first backup, and again every so often.
```sh
/mnt/nvme0n1p1/openstock/scripts/restore-check.sh /mnt/nvme0n1p1/openstock/backups/$(date +%F).archive.gz
```
It restores the backup into a scratch database, `openstock_restore`, without touching the live one, compares the document count and SHA-256 of each ledger collection, prints `ledger matches`, and then drops the scratch database.

**Actual restore**: stop the app first, then run
```sh
docker exec -i openstock-mongodb sh -c 'mongorestore --archive --gzip --drop -u root -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin' < backups/<date>.archive.gz
```
Start the app again and check the reconciliation card in `/ledger` against the latest Schwab statement.

## Data sources and quotas <a name="data"></a>

| Source | Used for | Quota and approach |
|---|---|---|
| **Tiingo** (primary) | Daily bars (with `adjClose`, `divCash`, `splitFactor`), distributions, IEX WebSocket live prices, intraday 5-minute bars | Daily bars are stored in `market_daily_bars` (which tickers: see the two rules under "Daily bar catch-up" above). Each ticker is backfilled 10 years first, then only the increment is fetched each trading day. On the Starter plan the app caps itself at 40 requests an hour and 200 a day; on Power it caps at 80% per `lib/tiingo-plan.ts`. The server keeps a single upstream WebSocket connection and relays it to browsers over SSE |
| **Finnhub** (fallback) | Ticker search, company profiles, `/quote` fallback quotes, earnings dates | A free key allows 60 calls a minute, and responses are cached. Several keys can be rotated |
| **Alpha Vantage** | ETF holdings weights (`ETF_PROFILE`, at most once a week per ETF), annual income statements for stocks | 25 calls a day. Its dividend yield is unreliable and is not used anywhere |

Holdings and total return are always computed at **the close of the last full trading day**; the live price is for reference only. After-tax total return uses the distributions actually received in the ledger (including NRA Tax Adj corrections) wherever they exist, and falls back to the withholding rate set in Profile only for periods with no ledger data.

## Security <a name="security"></a>

- **Secrets stay on the server**: API keys and the IBKR token saved in Profile are encrypted with AES-256-GCM before going into MongoDB, and the page only ever shows the last four characters. Saving, replacing and deleting them all require your password and write an audit log entry (without the secret itself).
- **Nothing sensitive in logs**: logs contain no keys, tokens or connection strings, and the scheduled-job endpoints only return counts.
- **Access control**: every page requires login. Login, sign-up, password changes and IBKR actions are rate-limited. `DISABLE_SIGNUP=true` turns off sign-up.
- **Image**: runs as a non-root user, ships no dev dependencies, and the container has a memory cap.
- **Data**: real Schwab statements and ledger data live only on the router and never go into git. Tests and screenshots use synthetic data.

## Development and testing <a name="dev"></a>

You need Node.js 22 and a MongoDB instance.

```bash
npm ci
cp .env.example .env         # fill in at least MONGODB_URI and BETTER_AUTH_SECRET
npm run dev                  # http://localhost:3000
```

| Command | What it does |
|---|---|
| `npx tsc --noEmit`, `npm run lint` | Type checking and lint (the build fails on them too) |
| `npx vitest run` | Unit and integration tests (integration tests use `mongodb-memory-server-core`; if the download isn't reachable, point `MONGOMS_SYSTEM_BINARY` at a local mongod) |
| `npm run test:coverage` | Coverage |
| `npm run build`, `npm start` | Production build and start |
| `npm run e2e:screens` | Builds and starts the app, seeds demo data into an in-memory MongoDB, and takes screenshots at 375, 1280 and 1440 px widths into `screens/`. Fails on horizontal scrolling, console errors, external chart requests, or any order information showing up on the watch page |
| `node scripts/check-env.mjs` | Checks `.env` |

API reference: [API_DOCS.md](API_DOCS.md). Every PR runs type checking, lint, tests and the build via `.github/workflows/ci.yml`.

## Credits and license <a name="license"></a>

- Originally based on [Open-Dev-Society/OpenStock](https://github.com/Open-Dev-Society/OpenStock) (AGPL-3.0). Many thanks to the original authors and community.
- License: [AGPL-3.0](LICENSE). If you modify, redistribute or deploy it as a network service, you must publish the source code under the same license and keep the original authors' attribution. The in-app source code link is at the bottom of Profile.
- Charts are drawn with TradingView's [Lightweight Charts](https://github.com/tradingview/lightweight-charts) (Apache-2.0); see [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES).
- Data comes from [Tiingo](https://www.tiingo.com), [Finnhub](https://finnhub.io) and [Alpha Vantage](https://www.alphavantage.co).
- Also built with Next.js, React, Tailwind CSS, shadcn/ui, Radix UI, Better Auth, MongoDB and next-intl.
