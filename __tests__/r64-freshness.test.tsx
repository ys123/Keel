// @vitest-environment happy-dom
import { act } from 'react';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import zh from '@/messages/zh.json';

vi.mock('next/link', () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));

import { LocalizedDataFreshness, marketOpenNow, pickSource } from '@/components/DataFreshness';
import CronLastRun, { cronRunState } from '@/components/CronLastRun';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const render = (ui: React.ReactNode) => act(() => root.render(<NextIntlClientProvider locale="zh" messages={zh} timeZone="Asia/Singapore">{ui}</NextIntlClientProvider>));
const label = () => host.querySelector('[data-testid="data-freshness"]') as HTMLElement;

// Wednesday 2026-12-09 11:00 New York (open) and 19:00 (closed)
const OPEN = new Date('2026-12-09T16:00:00Z');
const CLOSED = new Date('2026-12-10T00:00:00Z');
const QUOTE_T = Date.parse('2026-12-09T15:58:00Z') / 1000;

beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.useRealTimers();
});

describe('R64 freshness label (B208)', () => {
    it('knows regular hours', () => {
        expect(marketOpenNow(OPEN)).toBe(true);
        expect(marketOpenNow(CLOSED)).toBe(false);
        expect(marketOpenNow(new Date('2026-12-12T16:00:00Z'))).toBe(false); // Saturday
        expect(pickSource({ streaming: true, marketOpen: false })).toBe('close');
    });

    it('stream connected → 实时 · Tiingo IEX', async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: OPEN });
        await render(<LocalizedDataFreshness streaming quoteTime={QUOTE_T} />);
        expect(label().dataset.source).toBe('stream');
        expect(label().textContent).toContain('实时 · Tiingo IEX');
        expect(label().querySelector('.live-dot')).not.toBeNull();
    });

    it('stream down with a Finnhub quote → 截至 … Finnhub', async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: OPEN });
        await render(<LocalizedDataFreshness streaming={false} quoteTime={QUOTE_T} />);
        expect(label().dataset.source).toBe('finnhub');
        expect(label().textContent).toMatch(/^截至 .+（新加坡标准时间）· Finnhub，最多缓存 1 小时/);
    });

    it('after the close → … 收盘价', async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: CLOSED });
        await render(<LocalizedDataFreshness streaming quoteTime={QUOTE_T} />);
        expect(label().dataset.source).toBe('close');
        expect(label().textContent).toMatch(/12月9日 收盘价/);
    });

    it('no quote at all → no time', async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: OPEN });
        await render(<LocalizedDataFreshness />);
        expect(label().textContent).toMatch(/^Finnhub 报价/);
        expect(label().textContent).not.toMatch(/截至|\d{1,2}:\d{2}/);
        vi.setSystemTime(CLOSED);
        await render(<LocalizedDataFreshness quoteTime={0} key="b" />);
        expect(label().textContent).toMatch(/^收盘后/);
    });
});

describe('R64 no "refreshed hourly" left (B209)', () => {
    const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
        const p = join(dir, f);
        return statSync(p).isDirectory() ? files(p) : [p];
    });
    it('messages and components', () => {
        const hits = ['messages/zh.json', 'messages/en.json', ...files('components')]
            .filter((f) => /每小时刷新|refreshed hourly/i.test(readFileSync(f, 'utf8')));
        expect(hits).toEqual([]);
    });
});

describe('R64 crontab last run (B210)', () => {
    const now = Date.parse('2026-12-13T12:00:00Z');
    it('ok within 26 hours, late after, never without a run', () => {
        expect(cronRunState(null, now)).toBe('never');
        expect(cronRunState('2026-12-12T11:00:00Z', now)).toBe('ok');   // 25 h
        expect(cronRunState('2026-12-12T09:59:00Z', now)).toBe('late'); // 26 h 1 min
    });
    it('shows the last time and the warning', async () => {
        vi.useFakeTimers({ toFake: ['Date'], now });
        await render(<CronLastRun at="2026-12-11T01:00:00Z" usual="美股收盘后" />);
        const el = host.querySelector('[data-testid="cron-last-run"]') as HTMLElement;
        expect(el.dataset.state).toBe('late');
        expect(el.textContent).toContain('上次');
        expect(el.textContent).toContain('定时任务：上次 12月11日 9:00（通常每天美股收盘后，由 crontab 触发）'); // BUG-18: in the display time zone (Asia/Singapore here)
        expect(el.querySelector('.text-down')?.textContent).toContain('检查 crontab');
        await render(<CronLastRun at="2026-12-13T01:00:00Z" usual="美股收盘后" />);
        expect(host.querySelector('.text-down')).toBeNull();
    });
    it('a crontab that never ran says so in red, apart from manual pulls (test report BUG-07)', async () => {
        vi.useFakeTimers({ toFake: ['Date'], now });
        await render(<CronLastRun at={undefined} usual="美股收盘后" />);
        const el = host.querySelector('[data-testid="cron-last-run"]') as HTMLElement;
        expect(el.textContent).toContain('定时任务：还没有运行过');
        expect(el.querySelector('.text-down')?.textContent).toContain('手动拉取不算');
    });
});
