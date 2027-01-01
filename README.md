<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/assets/images/keel-logo-dark.svg">
    <img src="public/assets/images/keel-logo-light.svg" alt="Keel" width="240">
  </picture>
</p>

<p align="center"><b>One buy a week, and a plan that doesn't drift with the market.</b><br>Self-hosted bookkeeping, order sizing and review for dollar-cost averaging</p>

<p align="center"><b>English</b> · <a href="README.zh.md">中文</a></p>

---

**Keel is for you if** you get paid monthly, split that money into a few weekly buys of the same ETF basket (plus a handful of stocks), and want clean books, orders that don't depend on gut feel, and, after a while, an honest answer to "did my rules actually beat just buying?"

It's a single-user web app you deploy with Docker on your own server, NAS or any small box, best kept on your LAN or behind a VPN. Today it supports Charles Schwab International (CSV import) and Interactive Brokers (daily automatic Flex statement pulls).

<p align="center">
  <img src="public/guide/watch-single-en.webp" alt="Keel watch page: one year of QQQI after-tax total return with moving average, Bollinger bands, drawdown, RSI and MACD" width="820">
  <br><sub>The watch page: one year of QQQI after-tax total return (demo data, English UI)</sub>
</p>

## A week with Keel

1. **On buy day, open "This week's order".** Keel takes the previous close and the rules you set, works out this week's limit price and share count, and gives you a single line to paste into your broker.
2. **Reconcile after the fill.** Import the Schwab CSV; IBKR is pulled automatically the next day. If cash or positions don't match, Keel says so, and it won't produce order numbers again until they do.
3. **Check the results on review day.** The rules were written down in advance, and so were the review questions and sample sizes. Keel answers them with the same metrics every time: how splitting into weekly buys compared with buying all at once, and how the rule-based limit compared with the daily average price.

## Features

- **Bookkeeping**: separate ledgers per account, with holdings valued at the last full trading day's close. Returns are shown as **after-tax** total return, based on the distributions and withholding that actually reached the account (especially useful if you're a non-US investor with 30% withholding).
- **Order card**: limit price and share count come from deterministic code, money is stored as integer cents, and the live price is only a reference. If the ledger is stale, no numbers are shown.
- **Review**: XIRR, cycle average price, idle-cash days, fill quality, and "shadow" comparisons of what a different rule would have done.
- **Versioned rules**: changing the basket, weights or per-stock cap requires a written reason and a 7-day cooling-off period before it takes effect.
- **Watch page**: total return and after-tax total return charts, comparisons and ratios, indicator layers, drawing tools, multi-chart grids and seasonality. The watch page deliberately shows no order information.
- **Language**: the UI defaults to Simplified Chinese and can be switched to English.

**Deliberately left out**: price prediction, market-timing signals, a sell button, automatic order placement, alerts and push notifications. Keel helps you follow and test your own rules; it doesn't decide for you whether to buy.

<p align="center">
  <img src="public/assets/images/life-kline-en.webp" alt="A life drawn as a candlestick chart: birth, college entrance exam, graduation, age 28, marriage, buying a car and a home, having a child, age 60, the child's wedding, age 80, ending flat" width="720">
  <br><sub>A lifetime of ups and downs, ending right where it started. Keel helps you stick to your weekly plan and keep the books straight.</sub>
</p>

## Deployment

You need Docker and Docker Compose. The prebuilt image `ghcr.io/ys123/keel` is `linux/arm64` only; on x86, build from the Dockerfile in the repo.

```sh
git clone https://github.com/ys123/keel.git && cd keel
cp .env.example .env    # every variable is commented; required ones below
docker compose up -d --build
```

Required in `.env`:

- `MONGO_ROOT_PASSWORD`, and `MONGODB_URI=mongodb://root:<password>@mongodb:27017/openstock?authSource=admin` built from it (when using the MongoDB bundled in the compose file)
- `BETTER_AUTH_SECRET` (`openssl rand -hex 32`) and `BETTER_AUTH_URL` (the address you open the app at)
- `SECRETS_ENCRYPTION_KEY` (`openssl rand -base64 32`), which encrypts the API keys and broker tokens you save in the app

For first registration on a private network, set `DISABLE_SIGNUP=false` in `.env` before starting the app. Create your account at `http://<host>:3000`, set `DISABLE_SIGNUP=true` again and run `docker compose up -d` to close registration. To pull the prebuilt image on an arm64 device instead, replace `build:` under `openstock` in `docker-compose.yml` with `image: ghcr.io/ys123/keel:latest`, then run `docker compose pull && docker compose up -d`.

> The compose service, the database and some environment variables are still named `openstock`. That's the project's former name, kept so existing deployments don't have to migrate data.

### API keys

| Source | Used for | Required? |
|---|---|---|
| [Tiingo](https://www.tiingo.com) | Daily bars, distributions, live prices (primary source) | Yes; the free Starter plan is enough |
| [Finnhub](https://finnhub.io) | Ticker search, company profiles, fallback quotes | Recommended; a free key works |
| [Alpha Vantage](https://www.alphavantage.co) | ETF holdings weights, company financials | Optional |

These market data keys can go in `.env`, or you can enter them after signing in under Profile → API keys (stored encrypted; only the last four characters are ever shown).

### Optional Schwab Trader API credentials

Open Profile → Broker connection → Charles Schwab. Enter the App Key and App Secret from the same app. Your **Keel password** is required to save, replace or delete them. Use HTTPS, including on a LAN, or localhost / 127.0.0.1 on the same computer. If a reverse proxy handles HTTPS, set `BETTER_AUTH_URL` to the address you use in the browser.

Keel encrypts one pair per user with the existing `SECRETS_ENCRYPTION_KEY` before writing to `schwab_connections` in MongoDB. Keep the master key separately and preserve it across deployments. The page shows only status and update time. OAuth, automatic Schwab sync and trading are not implemented. CSV import works independently and deleting the pair leaves ledger data intact.

### Scheduled jobs and backups

`scripts/` has four standalone POSIX sh scripts; copy them to the host and call them from cron:

| Script | What it does | Suggested schedule |
|---|---|---|
| `ibkr-sync.sh` | Pulls the IBKR Flex statement into the ledger | Daily, after the US close |
| `sync-bars.sh` | Fetches new daily bars for every stored ticker | Daily, after 20:00 US Eastern |
| `backup-mongo.sh` | Backs up the whole MongoDB, keeping the latest 30 | Daily |
| `restore-check.sh` | Restores a backup into a scratch database and checks every ledger collection | After the first backup, then periodically |

Tell the scripts where your deployment lives with environment variables: `ENV_FILE` (path to `.env`), `BACKUP_DIR` (backup directory) and `MONGO_CONTAINER` (the MongoDB container, `mongodb` with the repo's own `docker-compose.yml`). Each script lists its settings and defaults at the top. `CRON_SECRET` is read from `.env`, so it never appears on a command line or in crontab. `.env` and `SECRETS_ENCRYPTION_KEY` are not part of the backups; keep them somewhere safe.

How to create the IBKR Flex Query and where the token goes is covered in the [ledger section](docs/USER_GUIDE.md#page-ledger) of the user guide.

## Documentation

- [User guide](docs/USER_GUIDE.md) (Chinese): how each page works, the order of operations, formulas, data storage rules and the changelog. The "使用说明" link in the app's sidebar opens the same file.
- [API reference](API_DOCS.md) (Chinese): the few external HTTP endpoints.
- [Market support](MARKET_SUPPORT.md): which markets get charts and quotes (currently only US listings have daily bars).
- [Contributing](CONTRIBUTING.md): local development, test commands and PR rules.

## Security

- API keys and broker tokens are encrypted with AES-256-GCM and used only on the server. Saving, replacing or deleting one requires your password and leaves an audit log entry.
- Every page requires login, and login and IBKR actions are rate-limited. Logs never contain keys, tokens or connection strings.
- The image runs as a non-root user with no dev dependencies, and containers have memory caps. Your real ledger data stays on your own machine.

## License and credits

Keel began as a fork of [Open-Dev-Society/OpenStock](https://github.com/Open-Dev-Society/OpenStock); many thanks to its authors and community. The market terminal and marketing parts were later removed, leaving only what supports a weekly DCA routine, and the project is now maintained independently.

- License: [AGPL-3.0](LICENSE). If you modify it, redistribute it or run it as a network service, you must publish the source under the same license and keep the original authors' attribution.
- Charts: TradingView [Lightweight Charts](https://github.com/tradingview/lightweight-charts) (Apache-2.0); see [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES).
- Data: Tiingo, Finnhub, Alpha Vantage.

> Keel is not a broker and nothing here is investment advice. Market data may be delayed.
