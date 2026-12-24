import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { ArrowLeft } from 'lucide-react';
import HtmlLang from '@/components/HtmlLang';
import PageHero from '@/components/guide/PageHero';
import GuideMarkdown from '@/components/guide/GuideMarkdown';
import GuideToc from '@/components/guide/GuideToc';
import { getSession } from '@/lib/better-auth/auth';
import { headingsOf, readGuide, updatedOf, withoutTitle } from '@/lib/guide';
import { getTiingoCredentials } from '@/lib/secrets/api-keys';

// R53: the user guide. Its own page outside the app shell (no sidebar), opened in a new tab from the sidebar link under
// the language switch. The text is docs/USER_GUIDE.md, read on each request: there is no second copy in code.
export const dynamic = 'force-dynamic';

// Test report BUG-19: "X | Keel" like every other page
export const metadata: Metadata = { title: '使用说明 | Keel' };

export default async function GuidePage() {
    const session = await getSession();
    if (!session?.user) redirect('/sign-in');

    const [t, locale, raw, tiingo] = await Promise.all([
        getTranslations('Guide'),
        getLocale(),
        readGuide(),
        getTiingoCredentials().catch(() => null),
    ]);
    const body = withoutTitle(raw).replace(/^> 注意：这份文档[^\n]*\n/m, '');
    // Keep the maintenance notes in the repository, not in the end-user guide.
    const markdown = body.replace(/^## .*\{#dev\}[^\n]*\n[\s\S]*?(?=^## .*\{#decisions\})/m, '');
    const historyStart = markdown.indexOf('## 第 9 部分');
    const afterHistory = markdown.indexOf('## 第 10 部分');
    const mainText = historyStart >= 0 && afterHistory > historyStart ? markdown.slice(0, historyStart) : markdown;
    const history = historyStart >= 0 && afterHistory > historyStart ? markdown.slice(historyStart, afterHistory) : '';
    const tail = history ? markdown.slice(afterHistory) : '';
    const headings = headingsOf(markdown);
    const updated = updatedOf(raw);
    const plan = tiingo?.key ? (tiingo.plan === 'power' ? 'Power' : 'Starter') : '—';

    return (
        <main className="min-h-screen bg-page text-foreground" data-guide-page>
            <HtmlLang locale={locale} />
            <div className="mx-auto max-w-[1180px] px-5 pb-24 md:px-8">
                <div className="flex items-center justify-between pt-5 text-[13px]">
                    <Link href="/dashboard" className="inline-flex items-center gap-1.5 text-faint hover:text-foreground">
                        <ArrowLeft className="size-3.5" />{t('back')}
                    </Link>
                </div>
                <PageHero kicker={t('kicker')} title={t('title')} sub={t('sub')}>
                    <span className="pill is-brand mono" data-guide-version>{t('version', { version: process.env.APP_VERSION ?? '0.0.0', sha: process.env.GIT_SHA ?? 'dev' })}</span>
                    {updated && <span className="pill">{t('updated', { date: updated })}</span>}
                    <span className="pill">{t('plan', { plan })}</span>
                </PageHero>
                {locale === 'en' && <p className="mt-4 text-[14px] text-faint" data-guide-en-note>{t('enNote')}</p>}

                <nav aria-label={t('taskLinks')} className="mt-6 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    {([['flow-first', 'firstTask'], ['flow-month', 'monthlyTask'], ['reconcile', 'reconcileTask'], ['total-return', 'reviewTask']] as const).map(([id, key]) =>
                        <a key={id} href={`#${id}`} className="card border border-line p-3 text-sm text-brand-ink hover:border-brand">{t(key)}</a>)}
                </nav>
                <div className="mt-10 grid gap-10 lg:grid-cols-[minmax(0,1fr)_230px]">
                    <details className="card p-4 lg:hidden" data-guide-toc-mobile>
                        <summary className="cursor-pointer text-[14px] font-semibold">{t('toc')}</summary>
                        <div className="mt-3"><GuideToc headings={headings.filter((h) => h.level === 2)} label={t('toc')} /></div>
                    </details>
                    <article className="min-w-0 max-w-[820px]">
                        <GuideMarkdown markdown={mainText} />
                        {history && <details className="card my-4 p-4" ><summary className="cursor-pointer font-semibold">{t('historyDetails')}</summary><GuideMarkdown markdown={history} /></details>}
                        {tail && <GuideMarkdown markdown={tail} />}
                    </article>
                    <aside className="hidden lg:block">
                        <div className="sticky top-6 max-h-[calc(100vh-3rem)] overflow-y-auto pe-1">
                            <GuideToc headings={headings.filter((h) => h.level <= 3)} label={t('toc')} />
                        </div>
                    </aside>
                </div>
            </div>
        </main>
    );
}
