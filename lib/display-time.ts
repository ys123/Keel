// Test report BUG-18: times on screen are Singapore time everywhere (where the user lives; order times are already
// given in it), not the time zone of whichever browser or server formats them (the Docker server runs in UTC, so a
// server-rendered "last pull" read 8 hours early).
export const DISPLAY_TZ = 'Asia/Singapore';

/** "Dec 15, 05:00"-style date and time in Singapore time */
export const WHEN_FORMAT: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: DISPLAY_TZ };
