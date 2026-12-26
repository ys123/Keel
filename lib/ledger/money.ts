// Money is integer cents everywhere in the ledger. Share quantities are plain numbers, rounded to 6 decimals when
// added up so that 0.1 + 0.2 style float noise never shows up as a holdings difference.

// "$1,234.56", "-$500.00", "($5.00)", "-1234.5", "" -> cents or null. Anything else (text, more than two decimals)
// is null, so a column that isn't money is never read as money.
export function parseCents(raw: string | undefined | null): number | null {
    if (typeof raw !== 'string') return null;
    const text = raw.trim();
    const parens = /^\(.*\)$/.test(text);
    const value = parens ? text.slice(1, -1).trim() : text;
    const match = /^(-\$?|\$-?|\$?)(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2}))?$/.exec(value);
    if (!match || (parens && match[1].includes('-'))) return null;
    const cents = Number(match[2].replace(/,/g, '')) * 100 + Number((match[3] ?? '').padEnd(2, '0'));
    if (!Number.isSafeInteger(cents)) return null;
    return parens || match[1].includes('-') ? -cents : cents;
}

// "8.25", "1,000", "-3" -> number; "" or text -> null
export function parseQty(raw: string | undefined | null): number | null {
    if (raw?.includes(',') && !/^-?\$?\d{1,3}(,\d{3})+(\.\d+)?$/.test(raw.trim())) return null;
    const s = (raw ?? '').trim().replace(/,/g, '');
    if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
    return Number(s);
}

// "$49.7512" -> 49.7512 (a price can have more than two decimals)
export function parsePrice(raw: string | undefined | null): number | null {
    if (raw?.includes(',') && !/^-?\$?\d{1,3}(,\d{3})+(\.\d+)?$/.test(raw.trim())) return null;
    const s = (raw ?? '').trim().replace(/^\$/, '').replace(/,/g, '');
    if (!/^\d+(\.\d+)?$/.test(s)) return null;
    return Number(s);
}

export const roundQty = (q: number) => Math.round(q * 1e6) / 1e6;

export const formatCents = (cents: number) =>
    `${cents < 0 ? '-' : ''}$${(Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
