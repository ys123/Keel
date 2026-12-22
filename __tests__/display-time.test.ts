// Display time zone (Profile → 偏好 → 显示时区): every time on screen is shown in one configurable zone.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { displayDay, isTimeZone, timeZoneLabel, whenFormat } from '@/lib/display-time';
import { marketOpenAt } from '@/lib/order-settings';

vi.mock('server-only', () => ({}));

describe('display time zone', () => {
    afterEach(() => { vi.unstubAllEnvs(); });

    it('accepts IANA zones and rejects anything else', () => {
        for (const ok of ['UTC', 'Asia/Singapore', 'America/New_York', 'Europe/London']) expect(isTimeZone(ok)).toBe(true);
        for (const bad of ['', 'Mars/Olympus', '+08:00', '-12', '    ', 'x'.repeat(65), null, 8, undefined]) expect(isTimeZone(bad)).toBe(false);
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

    it('moves the local deadline to the next date without shifting the session key', () => {
        expect(marketOpenAt('2026-12-21', 'Australia/Sydney')).toEqual({ date: '2026-12-22', time: '01:30', summer: false });
        expect(marketOpenAt('2026-07-01', 'Australia/Sydney')).toEqual({ date: '2026-07-01', time: '23:30', summer: true });
        expect(marketOpenAt('2026-12-21', 'Asia/Kathmandu').time).toBe('20:15');
        expect(marketOpenAt('2026-12-21', 'America/New_York').time).toBe('09:30');
    });

    it('uses local midnight for a timestamp, including offsets across a year boundary', () => {
        const at = '2026-12-31T16:00:00Z';
        expect(displayDay(at, 'Asia/Shanghai')).toBe('2027-01-01');
        expect(displayDay(Date.parse(at) - 1, 'Asia/Shanghai')).toBe('2026-12-31');
        expect(displayDay(new Date(at), 'America/New_York')).toBe('2026-12-31');
    });

    it('without a saved zone: DISPLAY_TIMEZONE when valid, else UTC', async () => {
        const { defaultTimeZone } = await import('@/lib/display-time.server');
        vi.stubEnv('DISPLAY_TIMEZONE', '');
        expect(defaultTimeZone()).toBe('UTC');
        vi.stubEnv('DISPLAY_TIMEZONE', 'Asia/Tokyo');
        expect(defaultTimeZone()).toBe('Asia/Tokyo');
        vi.stubEnv('DISPLAY_TIMEZONE', 'nonsense');
        expect(defaultTimeZone()).toBe('UTC');
    });

    // TimeZoneCard lists it as one of the common choices
    it('no component hard-codes a display zone any more', async () => {
        const { execSync } = await import('node:child_process');
        const hits = execSync("grep -rln --exclude=TimeZoneCard.tsx \"Asia/Singapore\" app components lib i18n messages || true", { encoding: 'utf8' }).trim();
        expect(hits).toBe('');
    });
});
