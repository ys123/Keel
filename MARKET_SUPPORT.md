# Market support

What Keel can show depends on its data sources: Finnhub (free plan) for search, profiles and quotes, and Tiingo for daily bars (US listings only). Charts are drawn by the app from the stored Tiingo bars, so only US listings have one (R28, December 2026).

| Market | Chart (Tiingo daily bars) | Our quotes, watchlist prices, alerts (Finnhub free) |
|---|---|---|
| 🇺🇸 United States (NYSE, Nasdaq, NYSE Arca, Cboe) | End of day | Yes |
| Crypto (Binance pairs, e.g. `BINANCE:BTCUSDT`) | No | Yes |
| Everywhere else (London, Tokyo, Hong Kong, India, Germany, ...) | No: the stock page shows "no daily bars" | No |

## What that means in the app

- **Stock pages:** symbols Finnhub can price get the full header (price, day range, market cap). Others show the symbol and its exchange without a price. The chart needs Tiingo daily bars; without them the page says so and shows nothing in its place.
- **Alerts:** paused (nothing checks prices).
- **Search:** Finnhub search returns listings worldwide; a listing outside the US opens a page without a price or chart.

## Adding a market

A chart for another market needs a daily-bar source that covers it, stored the same way as `market_daily_bars`. Prices on the watchlist need a Finnhub plan that covers the exchange.
