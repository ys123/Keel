'use client';

import Link from "next/link";
import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { BookOpen, Calculator, CandlestickChart, LayoutDashboard, LineChart, LogOut, Search, Star } from "lucide-react";
import { openSearch } from "@/components/SearchCommand";
import LanguageSwitcher from "@/components/LanguageSwitcher";
import { signOut } from "@/lib/actions/auth.actions";
import { cn } from "@/lib/utils";

// Pre-R20 layout (search button, places, Watching list), with the watch page last so it sits right above Watching.
export const NAV = [
    { href: '/dashboard', icon: LayoutDashboard, label: 'overview' },
    { href: '/watchlist', icon: Star, label: 'watchlist' },
    { href: '/plan', icon: Calculator, label: 'calculator' },
    { href: '/ledger', icon: BookOpen, label: 'ledger' },
    { href: '/performance', icon: LineChart, label: 'performance' },
    { href: '/market', icon: CandlestickChart, label: 'market' },
] as const;

type SidebarProps = {
    user: User;
    watchlist: { symbol: string; company: string }[];
};

const Sidebar = ({ user, watchlist }: SidebarProps) => {
    const t = useTranslations('Sidebar');
    const pathname = usePathname();
    const router = useRouter();

    const handleSignOut = async () => {
        await signOut();
        router.push('/sign-in');
    };

    return (
        <aside className="sidebar">
            <Link href="/dashboard" className="px-2 pt-1 pb-2" aria-label={t('homeAria')}>
                <Image src="/assets/images/logo.png" alt="OpenStock" width={150} height={38} priority />
            </Link>

            <button type="button" onClick={openSearch} className="side-cta" aria-label={t('searchStocks')} aria-keyshortcuts="Meta+K Control+K">
                <Search className="size-4" strokeWidth={2.5} />
                <span className="flex-1 text-start">{t('searchStocks')}</span>
                <kbd className="kbd bg-on-brand/10">⌘K</kbd>
            </button>

            <nav className="flex flex-col gap-0.5">
                {NAV.map(({ href, icon: Icon, label }) => (
                    <Link key={href} href={href} aria-label={href === '/watchlist' ? t('watchlistAria', { count: watchlist.length }) : undefined} className={cn('side-item', pathname === href && 'is-active')}>
                        <Icon />
                        {href === '/watchlist' ? (
                            <>
                                <span className="flex-1">{t(label)}</span>
                                <span className="num text-xs text-faint">{watchlist.length}</span>
                            </>
                        ) : t(label)}
                    </Link>
                ))}
            </nav>

            <div className="flex min-h-0 flex-col gap-1">
                <p className="side-label shrink-0">{t('watching')}</p>
                {watchlist.length === 0 ? (
                    <p className="px-2.5 text-[12.5px] text-faint">{t('watchingEmpty')}</p>
                ) : (
                    // 2026-12-16 (user): tighter rows, so more of a long watchlist fits (h-8 + 2px gap → h-7, no gap)
                    <ul className="scrollbar-hide-default flex min-h-0 flex-col overflow-y-auto">
                        {watchlist.map(({ symbol, company }) => (
                            <li key={symbol}>
                                <Link
                                    href={`/stocks/${symbol}`}
                                    title={company}
                                    className={cn('side-item h-7 font-medium', pathname === `/stocks/${symbol}` && 'is-active')}
                                >
                                    <span className="mono min-w-14 max-w-24 shrink-0 truncate text-[12.5px] font-semibold text-foreground">{symbol}</span>
                                    {company !== symbol && <span dir="auto" className="truncate text-[12.5px] text-faint">{company}</span>}
                                </Link>
                            </li>
                        ))}
                    </ul>
                )}
            </div>

            <div className="mt-auto flex flex-col gap-0.5">
                <LanguageSwitcher />
                {/* R53: where upstream kept its Help / API docs links; opens the guide in a new tab (drop target and
                    rel to open it in this tab instead) */}
                <a href="/guide" target="_blank" rel="noopener" className="side-item h-8" data-guide-link>
                    <BookOpen />
                    <span className="flex-1">{t('guide')}</span>
                </a>
            </div>

            <div className="flex items-center gap-2.5 border-t border-line pt-3 px-1">
                <Link href="/profile" className={cn('-m-1 flex min-w-0 flex-1 items-center gap-2.5 rounded-[10px] p-1 transition-colors hover:bg-white/5', pathname === '/profile' && 'bg-white/5')}>
                    <span className="grid size-8 flex-none place-items-center rounded-full bg-brand-soft text-[13px] font-bold text-brand-ink">
                        {user.name?.[0]?.toUpperCase() ?? '?'}
                    </span>
                    <span className="min-w-0 flex-1">
                        <span dir="auto" className="block truncate text-[13px] font-semibold text-foreground">{user.name}</span>
                        <span dir="auto" className="block truncate text-[12px] text-faint">{user.email}</span>
                    </span>
                </Link>
                <button type="button" onClick={handleSignOut} className="icon-btn" title={t('signOut')} aria-label={t('signOut')}>
                    <LogOut />
                </button>
            </div>
        </aside>
    );
};

export default Sidebar;
