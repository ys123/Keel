#!/usr/bin/env node
// R55: backtest of the limit markup's look-back window (60 / 120 / 250 / 500 sessions). Read only. On the router:
//
//   docker exec openstock node scripts/markup-window-check.mjs QQQI QQQ
//
// Reads the stored daily bars (market_daily_bars) of each symbol from MONGODB_URI. Without a database (no MONGODB_URI)
// it reads a semicolon CSV instead (`--csv reference/QQQ.csv`, newest first, as in the handoff). QQQ is scored over its
// last 10 years, every other symbol over all its history. Prints one table per symbol and the window the fixed rule
// picks (lib/review/markup-window-check.mjs). Never calls Tiingo, never writes.

import { readFileSync } from 'node:fs';
import { backtestWindows, chooseWindow, formatBacktest, parseArgs, parseSemicolonCsv } from '../lib/review/markup-window-check.mjs';

const { symbols, csv, ok } = parseArgs(process.argv.slice(2));
if (!ok) {
    console.error('usage: node scripts/markup-window-check.mjs <SYMBOL>... [--csv file.csv]   (for example QQQI QQQ)');
    process.exit(2);
}

const tenYearsBefore = (date) => `${Number(date.slice(0, 4)) - 10}${date.slice(4)}`;

function report(symbol, bars) {
    if (bars.length < 62) {
        console.log(`SKIP ${symbol}: ${bars.length} bars, fewer than 62`);
        return null;
    }
    const from = symbol === 'QQQ' ? tenYearsBefore(bars.at(-1).date) : null;
    const rows = backtestWindows(bars, { from });
    for (const line of formatBacktest(symbol, bars, rows)) console.log(line);
    console.log('');
    return chooseWindow(rows);
}

let code = 0;
if (csv) {
    report(symbols[0], parseSemicolonCsv(readFileSync(csv, 'utf8')));
} else {
    const uri = process.env.MONGODB_URI;
    if (!uri) {
        console.error('FAIL no MONGODB_URI in this environment (or pass --csv file.csv)');
        process.exit(1);
    }
    const { MongoClient } = await import('mongodb');
    const client = new MongoClient(uri, { readPreference: 'secondaryPreferred', serverSelectionTimeoutMS: 10_000 });
    try {
        await client.connect();
        for (const symbol of symbols) {
            const bars = await client.db().collection('market_daily_bars')
                .find({ symbol }, { projection: { _id: 0, date: 1, open: 1, high: 1, low: 1, close: 1, divCash: 1, splitFactor: 1 } })
                .sort({ date: 1 }).toArray();
            report(symbol, bars.filter((b) => b.open > 0 && b.low > 0 && b.close > 0));
        }
    } catch (e) {
        // the error message only, never the connection string
        console.log(`FAIL ${e instanceof Error ? e.message.replace(uri, '<MONGODB_URI>') : 'database error'}`);
        code = 1;
    } finally {
        await client.close().catch(() => {});
    }
}
process.exit(code);
