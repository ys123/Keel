#!/usr/bin/env node
// Read-only look inside an IBKR Activity Flex XML, to see why reconciliation disagrees (README §14 观察).
//   node scripts/ibkr-statement-debug.mjs <file.xml>
// Prints, per FlexStatement: account (masked), period, Open Positions (symbol, position, levelOfDetail, markPrice) and
// the Cash Report rows; then the trades per symbol (count, net quantity, first and last date). Account ids are masked
// (U12****67); the file holds no token. Nothing is written anywhere.
import { readFileSync } from 'node:fs';

const path = process.argv[2];
if (!path) {
    console.error('usage: node scripts/ibkr-statement-debug.mjs <file.xml>');
    process.exit(2);
}
const xml = readFileSync(path, 'utf8');
const ATTR = `\\s+[\\w:.-]+\\s*=\\s*(?:"[^"]*"|'[^']*')`;
const attrsOf = (s) => Object.fromEntries([...s.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((a) => [a[1], a[2] ?? a[3] ?? '']));
const elements = (body, name) => [...body.matchAll(new RegExp(`<${name}((?:${ATTR})*)\\s*\\/?>`, 'g'))].map((m) => attrsOf(m[1] ?? ''));
const mask = (id) => (id && id.length > 4 ? `${id.slice(0, 3)}****${id.slice(-2)}` : id ? '****' : '-');

const blocks = [...xml.matchAll(new RegExp(`<FlexStatement((?:${ATTR})*)\\s*>([\\s\\S]*?)<\\/FlexStatement>`, 'g'))].map((m) => ({ attrs: attrsOf(m[1] ?? ''), body: m[2] ?? '' }));
console.log(`${blocks.length} FlexStatement block(s)`);
if (blocks.length > 1) console.log('(several statements: only the latest of each account is the period end; older OpenStock versions added them all up)');

for (const [i, b] of blocks.entries()) {
    const a = b.attrs;
    console.log(`\n#${i + 1} account ${mask(a.accountId)}  ${a.fromDate ?? '?'} → ${a.toDate ?? '?'}  period=${a.period ?? '?'}`);
    const pos = elements(b.body, 'OpenPosition');
    if (!pos.length) console.log('  OpenPosition: none');
    for (const p of pos) console.log(`  OpenPosition ${String(p.symbol).padEnd(8)} position=${p.position} levelOfDetail=${p.levelOfDetail ?? '-'} markPrice=${p.markPrice ?? '-'} account=${mask(p.accountId)}`);
    const cash = elements(b.body, 'CashReportCurrency');
    if (!cash.length) console.log('  CashReportCurrency: none');
    for (const c of cash) console.log(`  CashReportCurrency ${String(c.currency).padEnd(12)} endingCash=${c.endingCash ?? '-'} levelOfDetail=${c.levelOfDetail ?? '-'}`);
}

const trades = elements(xml, 'Trade');
const bySymbol = new Map();
for (const t of trades) {
    const k = `${t.symbol} (${t.levelOfDetail ?? '-'})`;
    const s = bySymbol.get(k) ?? { n: 0, qty: 0, first: '9', last: '0' };
    const q = Number(t.quantity) || 0;
    s.n++;
    s.qty += (String(t.buySell).toUpperCase().startsWith('SELL') ? -Math.abs(q) : Math.abs(q));
    const d = String(t.tradeDate ?? t.dateTime ?? '').slice(0, 8);
    if (d && d < s.first) s.first = d;
    if (d && d > s.last) s.last = d;
    bySymbol.set(k, s);
}
console.log(`\nTrades: ${trades.length} row(s)`);
for (const [k, s] of [...bySymbol].sort()) console.log(`  ${k.padEnd(24)} rows=${s.n} net=${Math.round(s.qty * 1e6) / 1e6} ${s.first} → ${s.last}`);
const ca = elements(xml, 'CorporateAction');
if (ca.length) console.log(`Corporate actions: ${ca.length} (${[...new Set(ca.map((c) => c.symbol))].join(', ')})`);
