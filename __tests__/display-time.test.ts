// Display time zone (Profile → 偏好 → 显示时区): every time on screen is shown in one configurable zone.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isTimeZone, timeZoneLabel, whenFormat } from '@/lib/display-time';
import { marketOpenAt } from '@/lib/order-settings';

vi.mock('server-only', () => ({}));

describe('display time zone', () => {
    afterEach(() => { delete process.env.DISPLAY_TIMEZONE; });

    it('accepts IANA zones and rejects anything else', () => {
        for (const ok of ['UTC', 'Asia/Singapore', 'America/New_York', 'Europe/London']) expect(isTimeZone(ok)).toBe(true);
        for (const bad of ['', 'Mars/Olympus', 'x'.repeat(65), null, 8, undefined]) expect(isTimeZone(bad)).toBe(false);
    });

    it('formats the same instant in the chosen zone', () => {
        const at = new Date('2026-12-11T01:00:00Z');
        expect(at.toLocaleString('en-GB', whenFormat('UTC'))).toContain(' 1:00');
        expect(at.toLocaleString('en-GB', whenFormat('Asia/Singapore'))).toContain(' 9:00');
        expect(at.toLocaleString('en-GB', whenFormat('America/Los_Angeles'))).toContain('17:00');
    });

    it('names the zone in the viewer\'s language and falls back to the id', () => {
        expect(timeZoneLabel('en', 'America/Los_Angeles')).toBe('Pacific Time');
        expect(timeZoneLabel('zh-CN', 'Asia/Singapore')).toContain('新加坡');
        expect(timeZoneLabel('en', 'Not/AZone')).toBe('Not/AZone');
    });

    it('the order deadline follows the chosen zone', () => {
        expect(marketOpenAt('2026-12-09', 'America/Los_Angeles')).toEqual({ date: '2026-12-09', time: '06:30', summer: false });
        expect(marketOpenAt('2026-12-09', 'UTC')).toEqual({ date: '2026-12-09', time: '14:30', summer: false });
    });

    it('without a saved zone: DISPLAY_TIMEZONE when valid, else UTC', async () => {
        const { defaultTimeZone } = await import('@/lib/display-time.server');
        expect(defaultTimeZone()).toBe('UTC');
        process.env.DISPLAY_TIMEZONE = 'Asia/Tokyo';
        expect(defaultTimeZone()).toBe('Asia/Tokyo');
        process.env.DISPLAY_TIMEZONE = 'nonsense';
        expect(defaultTimeZone()).toBe('UTC');
    });

    // TimeZoneCard lists it as one of the common choices
    it('no component hard-codes a display zone any more', async () => {
        const { execSync } = await import('node:child_process');
        const hits = execSync("grep -rln --exclude=TimeZoneCard.tsx \"Asia/Singapore\" app components lib i18n messages || true", { encoding: 'utf8' }).trim();
        expect(hits).toBe('');
    });
});
