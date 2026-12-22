// Times on screen are shown in one time zone everywhere (test report BUG-18), not in the time zone of whichever
// browser or server formats them (the Docker server runs in UTC, so a server-rendered "last pull" read hours off).
// Which zone is a Profile setting (Profile → 偏好 → 显示时区); with none saved, DISPLAY_TIMEZONE from .env, else UTC.
// The zone reaches every component through next-intl (i18n/request.ts): useTimeZone() in components, getTimeZone()
// on the server.

export const FALLBACK_TIME_ZONE = 'UTC';

/** An IANA time zone this runtime knows, e.g. "Europe/Berlin", "America/New_York", "UTC". */
export function isTimeZone(tz: unknown): tz is string {
    if (typeof tz !== 'string' || tz.length > 64 || !/^[A-Za-z][A-Za-z0-9_+./-]*$/.test(tz)) return false;
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: tz });
        return true;
    } catch {
        return false;
    }
}

// Only for instants, never for ledger dates or NYSE session keys. Keep an ISO date for
// the application's existing date-only formatters, including on either side of midnight.
export function displayDay(instant: string | number | Date, timeZone: string): string {
    const parts = new Intl.DateTimeFormat('en', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
        .formatToParts(new Date(instant));
    const { year, month, day } = Object.fromEntries(parts.map(p => [p.type, p.value]));
    return `${year}-${month}-${day}`;
}

/** "Dec 15, 05:00"-style date and time in `timeZone` */
export function whenFormat(timeZone: string): Intl.DateTimeFormatOptions {
    return { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone };
}

/** The zone's name for labels: "新加坡标准时间", "Pacific Time", "GMT+00:00". */
export function timeZoneLabel(locale: string, timeZone: string): string {
    try {
        const part = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: 'longGeneric' }).formatToParts(new Date())
            .find((p) => p.type === 'timeZoneName');
        return part?.value ?? timeZone;
    } catch {
        return timeZone;
    }
}
