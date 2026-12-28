<p align="center">
  <a href="http://nestjs.com/" target="blank"><img src="https://nestjs.com/img/logo-small.svg" width="200" alt="Nest Logo" /></a>
</p>

[circleci-image]: https://img.shields.io/circleci/build/github/nestjs/nest/master?token=abc123def456
[circleci-url]: https://circleci.com/gh/nestjs/nest

  <p align="center">A progressive <a href="http://nodejs.org" target="_blank">Node.js</a> framework for building efficient and scalable server-side applications.</p>
    <p align="center">
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/v/@nestjs/core.svg" alt="NPM Version" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/l/@nestjs/core.svg" alt="Package License" /></a>
<a href="https://www.npmjs.com/~nestjscore" target="_blank"><img src="https://img.shields.io/npm/dm/@nestjs/common.svg" alt="NPM Downloads" /></a>
<a href="https://circleci.com/gh/nestjs/nest" target="_blank"><img src="https://img.shields.io/circleci/build/github/nestjs/nest/master" alt="CircleCI" /></a>
<a href="https://coveralls.io/github/nestjs/nest?branch=master" target="_blank"><img src="https://coveralls.io/repos/github/nestjs/nest/badge.svg?branch=master#9" alt="Coverage" /></a>
<a href="https://discord.gg/G7Qnnhy" target="_blank"><img src="https://img.shields.io/badge/discord-online-brightgreen.svg" alt="Discord"/></a>
<a href="https://opencollective.com/nest#backer" target="_blank"><img src="https://opencollective.com/nest/backers/badge.svg" alt="Backers on Open Collective" /></a>
<a href="https://opencollective.com/nest#sponsor" target="_blank"><img src="https://opencollective.com/nest/sponsors/badge.svg" alt="Sponsors on Open Collective" /></a>
  <a href="https://paypal.me/kamilmysliwiec" target="_blank"><img src="https://img.shields.io/badge/Donate-PayPal-ff3f59.svg"/></a>
    <a href="https://opencollective.com/nest#sponsor"  target="_blank"><img src="https://img.shields.io/badge/Support%20us-Open%20Collective-41B883.svg" alt="Support us"></a>
  <a href="https://twitter.com/nestframework" target="_blank"><img src="https://img.shields.io/twitter/follow/nestframework.svg?style=social&label=Follow"></a>
</p>
  <!--[![Backers on Open Collective](https://opencollective.com/nest/backers/badge.svg)](https://opencollective.com/nest#backer)
  [![Sponsors on Open Collective](https://opencollective.com/nest/sponsors/badge.svg)](https://opencollective.com/nest#sponsor)-->

## Description

[Nest](https://github.com/nestjs/nest) framework TypeScript starter repository.

## Installation

```bash
$ npm install
```

## Running the app

For local development, set `KITE_API_KEY`, `KITE_API_SECRET`, `DATABASE_URL`,
`MARKET_DATA_WATCHLIST`, `MARKET_DATA_STALE_SECONDS`, and `DALALOS_API_KEY`
in `.env`; see
`.env.example`. The database URL shown there is for the local Docker Compose
configuration only. Never commit or share credentials.

Start the database from the repository root and apply the migration:

```bash
docker compose -f infra/docker/compose.yaml up -d database
docker compose -f infra/docker/compose.yaml exec -T database \
  psql -v ON_ERROR_STOP=1 -U trading -d trading \
  < apps/backend/migrations/001_market_ticks.sql
docker compose -f infra/docker/compose.yaml exec -T database \
  psql -v ON_ERROR_STOP=1 -U trading -d trading \
  < apps/backend/migrations/002_fundamental_reports.sql
docker compose -f infra/docker/compose.yaml exec -T database \
  psql -v ON_ERROR_STOP=1 -U trading -d trading \
```

Alternatively, apply every pending migration (the files are idempotent and
tracked in `schema_migrations`) using `DATABASE_URL` from `.env`:

```bash
npm run migrate
```

Trading-pipeline settings (all optional except `DATABASE_URL`):
`TRADING_MODE` (`paper` by default; `live` also requires `CONFIRM_LIVE=yes`),
`LOG_LEVEL` and `EVENT_SPILL_DIR` (local fallback file for events while the
database is unreachable). Design and milestones: [docs/modules.md](../../docs/modules.md). Setup, daily use and reading results: [docs/user-manual.md](../../docs/user-manual.md).

### Monthly swing rule (paper only)

Separate from intraday, with its own switch, tables and money: [docs/swing.md](../../docs/swing.md).
`npm run swing:list` shows the ranking; `npm run swing:test` runs past months; `SWING_MODE=on` and `npm run swing` keep the paper account.

### Fundamental analysis

Create a DalalOS API key in its dashboard and set `DALALOS_API_KEY` locally;
do not commit it. The backend uses DalalOS REST for annual financials and the
company report, and its MCP endpoint for shareholding. REST and MCP may consume
separate credits. Query one NSE symbol, ISIN, or BSE code:

```bash
curl 'http://127.0.0.1:3000/fundamental-analysis/TCS'
```

Reports are stored in PostgreSQL for 24 hours and fetched again on the first
request after expiry. A refresh failure returns an error rather than serving an
expired report. The response retains provider freshness and source information;
report cache expiry does not guarantee that the underlying provider data is
current. DalalOS price data is end-of-day, not live. Review DalalOS licensing
and `exchange_prices` restrictions before redistributing any returned data.

The preliminary `preliminary-1` score is out of 100: 25 points each for
positive annual revenue growth, positive annual net-income growth, positive
annual net margin, and disclosed zero promoter pledge. Growth and margin must
refer to the same annual period. The score is unavailable if an input is
missing, the relevant source is stale, or the company is not identified as a
general business. The response exposes each rule and its input. This
experimental score is not a trading eligibility decision or investment advice.
Financial-sector-specific scoring and user-defined rules are not implemented.

Register `http://127.0.0.1:3000/kite/callback` as the Kite app's redirect URL.
Start the backend from this directory and open `http://127.0.0.1:3000/kite/login`
to authenticate. The backend listens on localhost only, and the session is
kept in memory; authenticate again after restarting or when the session expires.
Successful login starts collection for the configured comma-separated watchlist
(default `NSE:TCS`) independently of viewers. The default freshness threshold
is 60 seconds; it can be adjusted with `MARKET_DATA_STALE_SECONDS`.

Market-data fetching is read-only. After login, fetch the latest reported price:

```bash
curl 'http://127.0.0.1:3000/market-data/ltp?instrument=NSE%3ATCS'
```

`fetchedAt` is the application's retrieval time, not an exchange timestamp.
The reported last price may be stale, including outside market hours. This
endpoint is a snapshot, not a streaming feed, and is not suitable for trading
or stop-loss monitoring.
If Kite reports that the session has expired or been invalidated, the endpoint
returns HTTP 401; visit `/kite/login` to authenticate again. Starting a new
login preserves an existing session until the new login succeeds.

After login, view the persisted stream with:

```bash
curl -N 'http://127.0.0.1:3000/market-data/stream?instrument=NSE%3ATCS'
```

The stream emits status, freshness and persisted tick events. Closing a viewer
does not stop collection. `GET /market-data/status` shows the current status
and watchlist. The `live` flag is true only while connected and after every
watchlist instrument has a recently persisted tick with a recent exchange
timestamp. This is a feed-health indicator, not a trading authorization.
The `lastGap` field reports the last disconnection detected in the current
collection session and when fresh ticks from all instruments returned; it is
kept in memory, reset on a new login or restart, and does not record every gap.
An inactive instrument may prevent recovery from being reported. The backend
requests Kite's full mode to obtain exchange
timestamps; packets without one have a null timestamp and freshness is unknown.
Tick events include the actual packet mode, quote/OHLC, cumulative volume,
buy/sell quantities, last-trade time, open interest and five-level depth when
available. Missing fields are null; index and lower-mode packets do not contain
stock depth or volume. These fields are stored in the `market_data` JSON column;
older rows have null there.
`stale` warns when no recent tick or exchange timestamp is available within the
threshold; it does not prove a feed failure and is expected for inactive
instruments or outside market hours. A `connected` status means only that the
WebSocket opened, not that subscription or quote freshness is guaranteed.

Disconnections trigger bounded retries and re-subscription. Rapid connection
flapping counts toward the retry limit. If storage fails or
the bounded write buffer fills, collection stops and reports `storage_failed`;
restart it by signing in again after resolving the issue. Gaps during
disconnection or storage failure are not replayed. This initial feed is not
suitable for trading or risk monitoring.

### Intraday candle chart

See the [market candles guide](./src/market-data/README.md) for calculation
details and limitations.

After login, open [the local chart](http://127.0.0.1:3000/chart/). Select an
instrument from the active watchlist and a 5-minute or 15-minute timeframe.
The chart refreshes from persisted ticks while the feed is running; closing
the chart does not stop collection. `GET /market-data/candles?instrument=NSE%3ATCS&timeframe=5m`
returns the same data as JSON.

Candles are calculated on demand from today's locally recorded ticks with
exchange timestamps, between 09:15 and 15:30 IST. Fifteen-minute candles
aggregate the observed five-minute candles. They are not stored separately,
and no historical Kite candles are fetched. A candle is marked closed after
its interval plus a 1.5-second grace period, but can change if late ticks are
recorded. Missing intervals are not filled with synthetic prices. A late start,
feed gap, missing timestamp or incomplete local history can make OHLC and volume
incomplete; `volumeComplete` only identifies missing or reset cumulative-volume
values among the observed ticks and does not guarantee gap-free data. The chart
is for observation, not trading or risk decisions.

```bash
# development
$ npm run start

# watch mode
$ npm run start:dev

# production mode
$ npm run start:prod
```

## Test

Run all checks before completing backend changes:

```bash
npm run check
```

```bash
# check lint without changing files
$ npm run lint:check

# unit tests
$ npm run test

# e2e tests
$ npm run test:e2e

# test coverage
$ npm run test:cov
```

## Support

Nest is an MIT-licensed open source project. It can grow thanks to the sponsors and support by the amazing backers. If you'd like to join them, please [read more here](https://docs.nestjs.com/support).

## Stay in touch

- Author - [Kamil Myśliwiec](https://kamilmysliwiec.com)
- Website - [https://nestjs.com](https://nestjs.com/)
- Twitter - [@nestframework](https://twitter.com/nestframework)

## License

Nest is [MIT licensed](LICENSE).
