# 参与开发 · Contributing

[中文](#zh) · [English](#en)

<a name="zh"></a>

## 本地开发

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
| `node --import tsx scripts/bench-overview.ts` | 30 个代码、10 年日线、500 和 10000 笔模拟交易。预热两次后分别测 20 次历史回放和缓存命中，输出中位数和 P95。 |
| `npm run build`、`npm start` | 生产构建和启动 |
| `npm run e2e:screens` | 构建后启动应用，用内存 MongoDB 灌入演示数据，在 375、1280、1440 三种宽度下截图到 `screens/`。出现横向滚动、控制台错误、外部图表请求，或看盘页出现下单信息时判为失败 |
| `node scripts/guide-screenshots.mjs` | 重新生成使用说明和 README 里的看盘截图（`public/guide/`，演示数据） |
| `node scripts/check-env.mjs` | 检查 `.env` |

## PR 规则

- PR 合进 `strip-marketing`（默认分支）。按 [`.github/pull_request_template.md`](.github/pull_request_template.md) 填写。
- **每个 PR 都要同步更新 [`docs/USER_GUIDE.md`](docs/USER_GUIDE.md)**：改了哪个功能就改对应章节，在“版本记录”加一行，PR 描述里写明改了哪几节。开始迭代前先读其中的“用户做过的决定”。
- 改了 `README.md` 时，`README.zh.md` 在同一个 PR 里一起改，反过来也一样。
- 所有金额用美分整数，所有数字由确定性代码算出。不加价格预测、择时信号、卖出按钮、自动下单、提醒推送（原因见使用说明第 1 部分）。
- 测试和截图只用合成数据，真实的券商报表和账本数据不进 git。

## CI 和镜像

- `.github/workflows/ci.yml`：每个 PR 和每次推送到 `strip-marketing` 都跑类型检查、lint、测试和构建。
- `.github/workflows/docker-image.yml`：CI 在 `strip-marketing` 上通过后，构建 `linux/arm64` 镜像，发布为 `ghcr.io/ys123/keel`（标签 `latest`、`strip-marketing`、`sha-<提交>`）。同一个镜像也推到改名前的 `ghcr.io/ys123/openstock`，没改 compose 的旧部署照样能更新。
- 镜像是 Next.js standalone 输出，以 `node` 用户运行，带 `HEALTHCHECK`（`/api/health`，不查数据库）。查看正在运行的版本：`docker inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' openstock`，或看 `/guide` 顶部的短哈希。

## 维护脚本（只读数据库，不调 Tiingo）

```sh
# 检查 Tiingo key（key 不进命令行历史）
read -rs K && docker exec -e TIINGO_API_KEY="$K" openstock node scripts/check-tiingo.mjs; unset K
# 核对总回报：R27 税前总回报对 Tiingo adjClose，1 年 / 3 年 / 全部区间差超过 0.1 个百分点时退出码为 1
docker exec openstock node scripts/check-total-return.mjs QQQI
# 限价加价窗口回测（R55）：60 / 120 / 250 / 500 个交易日窗口对比
docker exec openstock node scripts/markup-window-check.mjs QQQI QQQ
```

## 名字和来历

项目最早 fork 自 [Open-Dev-Society/OpenStock](https://github.com/Open-Dev-Society/OpenStock)（AGPL-3.0），之后删掉了行情终端、营销和赞助部分，脱离 fork 网络独立维护，不再合并上游，2026-12-16 改名 Keel。应用界面、`package.json`、镜像名和源代码链接都已改成 Keel；为了不动已有部署和数据，下面这些**刻意保留**旧名：compose 目录和服务名（`openstock`）、容器名（`openstock`、`openstock-mongodb`）、数据库名 `openstock`、`.env` 变量名（如 `OPENSTOCK_MEM_LIMIT`）、localStorage 键。

---

<a name="en"></a>

## Local development

You need Node.js 22 and a MongoDB instance.

```bash
npm ci
cp .env.example .env         # at minimum MONGODB_URI and BETTER_AUTH_SECRET
npm run dev                  # http://localhost:3000
```

| Command | What it does |
|---|---|
| `npx tsc --noEmit`, `npm run lint` | Type checking and lint (the build fails on them too) |
| `npx vitest run` | Unit and integration tests (integration tests use `mongodb-memory-server-core`; if its download is blocked, point `MONGOMS_SYSTEM_BINARY` at a local mongod) |
| `npm run test:coverage` | Coverage |
| `node --import tsx scripts/bench-overview.ts` | Replay and cache median and p95 for 30 symbols, ten years and 500 or 10,000 synthetic trades. Two warmups and 20 runs per case. |
| `npm run build`, `npm start` | Production build and start |
| `npm run e2e:screens` | Builds and starts the app, seeds demo data into an in-memory MongoDB and screenshots it at 375, 1280 and 1440 px into `screens/`. Fails on horizontal scrolling, console errors, external chart requests, or order information on the watch page |
| `node scripts/guide-screenshots.mjs` | Regenerates the watch-page screenshots used in the user guide and README (`public/guide/`, demo data) |
| `node scripts/check-env.mjs` | Checks `.env` |

## Pull requests

- Target `strip-marketing` (the default branch) and fill in [`.github/pull_request_template.md`](.github/pull_request_template.md).
- **Every PR updates [`docs/USER_GUIDE.md`](docs/USER_GUIDE.md)** (Chinese): edit the section for the feature you changed, add a row to the changelog ("版本记录"), and list the sections you touched in the PR description. Read "用户做过的决定" (decisions made) before starting.
- If you change `README.md`, change `README.zh.md` in the same PR, and vice versa.
- Money is integer cents and every number comes from deterministic code. No price prediction, timing signals, sell button, auto-trading or push alerts (the user guide, part 1, explains why).
- Tests and screenshots use synthetic data only. Real broker statements and ledger data never go into git.

## CI and images

- `.github/workflows/ci.yml` runs type checking, lint, tests and the build on every PR and every push to `strip-marketing`.
- `.github/workflows/docker-image.yml` builds the `linux/arm64` image once CI passes on `strip-marketing` and publishes it as `ghcr.io/ys123/keel` (tags `latest`, `strip-marketing`, `sha-<commit>`). The same image is also pushed under the pre-rename name `ghcr.io/ys123/openstock`, so older deployments keep updating.
- The image is a Next.js standalone build, runs as `node` and has a `HEALTHCHECK` (`/api/health`, no database access). To see which version is running: `docker inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' openstock`, or the short hash at the top of `/guide`.

## Maintenance scripts (read the database only, no Tiingo calls)

```sh
# Check the Tiingo key (keeps it out of shell history)
read -rs K && docker exec -e TIINGO_API_KEY="$K" openstock node scripts/check-tiingo.mjs; unset K
# Verify total return: R27 pre-tax total return vs. Tiingo adjClose over 1y / 3y / all; exits 1 if any gap exceeds 0.1 pp
docker exec openstock node scripts/check-total-return.mjs QQQI
# Limit markup window backtest (R55): compares 60 / 120 / 250 / 500 trading-day windows
docker exec openstock node scripts/markup-window-check.mjs QQQI QQQ
```

## Name and history

The project started as a fork of [Open-Dev-Society/OpenStock](https://github.com/Open-Dev-Society/OpenStock) (AGPL-3.0). The market terminal, marketing and sponsorship parts were removed, it was detached from the fork network and no longer merges upstream, and on 2026-12-16 it was renamed Keel. The UI, `package.json`, image name and source link all say Keel. To leave existing deployments and data alone, these **deliberately keep the old name**: the compose directory and service name (`openstock`), container names (`openstock`, `openstock-mongodb`), the `openstock` database, `.env` variable names (such as `OPENSTOCK_MEM_LIMIT`) and localStorage keys.
