import { getRequestConfig } from 'next-intl/server';
import { isLocale } from '@/i18n/config';
import { resolveLocale } from '@/i18n/locale';
import { getDisplayTimeZone } from '@/lib/display-time.server';

export default getRequestConfig(async ({ requestLocale }) => {
    // getTranslations({ locale }) passes one in (emails sent outside a request); otherwise read the cookie
    const requested = await requestLocale;
    const locale = isLocale(requested) ? requested : await resolveLocale();
    return {
        locale,
        // Every date and time on screen is shown in this zone (Profile → 偏好 → 显示时区)
        timeZone: await getDisplayTimeZone(),
        messages: (await import(`../messages/${locale}.json`)).default,
    };
});
