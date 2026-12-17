import React from 'react';
import Markdown, { type Components, type ExtraProps } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { BookOpen, Calculator, CandlestickChart, FileText, LayoutDashboard, LineChart, Search, Star, UserRound, type LucideIcon } from 'lucide-react';
import SectionHead from '@/components/guide/SectionHead';
import IconCard from '@/components/guide/IconCard';
import StatusTable, { StatusBadge, badgeOf } from '@/components/guide/StatusTable';
import { headingsOf, splitAnchor, splitKicker } from '@/lib/guide-parse';

// R53: docs/USER_GUIDE.md rendered with the upstream API docs page's pieces. No raw HTML (react-markdown drops it),
// so the file can only produce these elements:
//   ##          → SectionHead ("Kicker | Title {#anchor}")
//   ###         → a heading with its anchor
//   table       → StatusTable (cells starting 存 / 不存 become badges)
//   ol          → the numbered flow list (round step numbers)
//   > 注意 …    → a callout card (also "> Note")
//   a list whose every item starts with a link to "#…" and names a route in `code` → the IconCard grid (功能一览)

type Hast = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: Hast[] };

const textOf = (n: Hast | undefined): string => (!n ? '' : n.type === 'text' ? n.value ?? '' : (n.children ?? []).map(textOf).join(''));
const elements = (n: Hast | undefined) => (n?.children ?? []).filter((c) => c.type === 'element');

const ROUTE_ICONS: Record<string, LucideIcon> = {
    '/dashboard': LayoutDashboard, '/watchlist': Star, '/plan': Calculator, '/ledger': BookOpen, '/performance': LineChart,
    '/market': CandlestickChart, '/stocks': Search, '/profile': UserRound, '/guide': FileText,
};
const iconFor = (route: string) => ROUTE_ICONS[`/${route.split('/')[1] ?? ''}`] ?? FileText;

/** The IconCard items of a list, or null when it is an ordinary list. */
function cardItems(ul: Hast): { href: string; title: string; route: string; body: string }[] | null {
    const items = elements(ul).filter((li) => li.tagName === 'li');
    if (!items.length) return null;
    const out = [];
    for (const li of items) {
        const flat: Hast[] = [];
        const walk = (n: Hast) => { for (const c of n.children ?? []) { if (c.type === 'element' && c.tagName === 'p') walk(c); else flat.push(c); } };
        walk(li);
        const first = flat.find((c) => c.type === 'element' || (c.type === 'text' && (c.value ?? '').trim()));
        const href = first?.tagName === 'a' ? String(first.properties?.href ?? '') : '';
        const code = flat.find((c) => c.tagName === 'code');
        const route = textOf(code);
        if (!href.startsWith('#') || !route.startsWith('/')) return null;
        const body = flat.filter((c) => c !== first && c !== code).map(textOf).join('').replace(/^[\s·:：—-]+/, '').trim();
        out.push({ href, title: textOf(first), route, body });
    }
    return out;
}

/** Heading children without the trailing `{#anchor}` (inline code and emphasis kept). */
const withoutAnchor = (children: React.ReactNode) =>
    React.Children.map(children, (c) => (typeof c === 'string' ? c.replace(/\s*\{#[a-z0-9-]+\}\s*$/, '') : c));

function components(markdown: string): Components {
    // Headings take their anchors in document order (headingsOf gives fallbacks the same way)
    const queue = headingsOf(markdown);
    const next = () => queue.shift();
    return {
        h2: ({ children }) => {
            const h = next();
            const raw = splitAnchor(React.Children.toArray(children).map((c) => (typeof c === 'string' ? c : '')).join(''));
            const { kicker, title } = splitKicker(raw.text);
            return <SectionHead id={h?.id} kicker={kicker ?? h?.kicker} title={title || h?.title || ''} />;
        },
        h3: ({ children }) => {
            const h = next();
            return (
                <h3 id={h?.id} className="mb-3 mt-10 scroll-mt-6 text-[19px] font-bold tracking-[-0.02em]" data-guide-h3>
                    <a href={`#${h?.id}`} className="hover:text-brand-ink">{withoutAnchor(children)}</a>
                </h3>
            );
        },
        h4: ({ children }) => {
            const h = next();
            return <h4 id={h?.id} className="mb-2 mt-7 scroll-mt-6 text-[16px] font-semibold text-foreground" data-guide-h4>{withoutAnchor(children)}</h4>;
        },
        p: ({ children }) => <p className="my-3 text-[15px] leading-[1.75] text-muted-foreground [&_strong]:text-foreground">{children}</p>,
        a: ({ href, children }) => {
            const external = !!href && /^https?:/.test(href);
            return <a href={href} className="text-brand-ink underline-offset-2 hover:underline" {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>{children}</a>;
        },
        // R80: screenshots in the guide: full width at most, rounded, a click opens the picture itself
        img: ({ src, alt }) => (typeof src === 'string' && src.startsWith('/guide/') ? (
            <a href={src} target="_blank" rel="noopener" className="my-4 block" data-guide-img>
                {/* eslint-disable-next-line @next/next/no-img-element -- a static file under public/guide, shown as is */}
                <img src={src} alt={alt ?? ''} loading="lazy" className="h-auto max-w-full rounded-lg border border-line" />
            </a>
        ) : null),
        code: ({ children }) => <code className="mono rounded bg-hover px-1 py-0.5 text-[0.88em] text-foreground [overflow-wrap:anywhere]">{children}</code>,
        pre: ({ children }) => <pre className="card my-4 overflow-x-auto p-4 text-[13px] [&_code]:bg-transparent [&_code]:p-0">{children}</pre>,
        ul: ({ node, children }: React.ComponentProps<'ul'> & ExtraProps) => {
            const cards = node ? cardItems(node as unknown as Hast) : null;
            if (cards) {
                return (
                    <div className="my-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3" data-feature-grid>
                        {cards.map((c) => (
                            <IconCard key={c.href} icon={iconFor(c.route)} title={c.title} href={c.href} footer={<span className="pill mono">{c.route}</span>}>{c.body}</IconCard>
                        ))}
                    </div>
                );
            }
            return <ul className="my-3 list-disc space-y-1.5 ps-6 text-[15px] leading-[1.7] text-muted-foreground marker:text-faint [&_strong]:text-foreground">{children}</ul>;
        },
        ol: ({ node }: React.ComponentProps<'ol'> & ExtraProps) => {
            const items = elements(node as unknown as Hast).filter((li) => li.tagName === 'li');
            return (
                <div className="hatch my-5">
                    <ol className="card flex flex-col gap-1 p-4" data-flow-list>
                        {items.map((li, i) => (
                            <li key={i} className="flex items-start gap-3 rounded-[10px] px-2 py-2">
                                <span className="mono mt-0.5 grid size-7 flex-none place-items-center rounded-full bg-page text-[12px] text-brand-ink shadow-[inset_0_0_0_1px_var(--line)]">{i + 1}</span>
                                <span className="text-[15px] leading-[1.7] [&_p]:m-0"><GuideInline node={li} /></span>
                            </li>
                        ))}
                    </ol>
                </div>
            );
        },
        blockquote: ({ node, children }: React.ComponentProps<'blockquote'> & ExtraProps) => {
            const text = textOf(node as unknown as Hast).trim();
            const note = /^(注意|Note)/.test(text);
            return (
                <div className={note ? 'my-5 rounded-[12px] border border-brand-ink/30 bg-brand-soft px-4 py-3 text-brand-ink [&_p]:my-1 [&_p]:text-brand-ink' : 'my-4 border-s-2 border-line ps-4'} data-callout={note ? 'note' : undefined}>
                    {children}
                </div>
            );
        },
        table: ({ children }) => <StatusTable>{children}</StatusTable>,
        td: ({ node, children }: React.ComponentProps<'td'> & ExtraProps) => {
            const b = badgeOf(textOf(node as unknown as Hast).trim());
            if (!b) return <td>{children}</td>;
            return <td><StatusBadge stored={b.stored}>{b.badge}</StatusBadge>{b.rest && <span className="ms-2">{b.rest}</span>}</td>;
        },
        hr: () => <hr className="my-10 border-line" />,
    };
}

/** The children of a list item, rendered again as Markdown elements (for the flow list). */
function GuideInline({ node }: { node: Hast }) {
    const render = (n: Hast, k: number): React.ReactNode => {
        if (n.type === 'text') return n.value;
        if (n.type !== 'element') return null;
        const kids = (n.children ?? []).map(render);
        switch (n.tagName) {
            case 'p': return <React.Fragment key={k}>{kids}</React.Fragment>;
            case 'strong': return <strong key={k} className="text-foreground">{kids}</strong>;
            case 'em': return <em key={k}>{kids}</em>;
            case 'code': return <code key={k} className="mono rounded bg-hover px-1 py-0.5 text-[0.88em] text-foreground [overflow-wrap:anywhere]">{kids}</code>;
            case 'a': return <a key={k} href={String(n.properties?.href ?? '')} className="text-brand-ink hover:underline">{kids}</a>;
            case 'ul': return <ul key={k} className="mt-1 list-disc ps-5 text-muted-foreground">{kids}</ul>;
            case 'li': return <li key={k}>{kids}</li>;
            case 'br': return <br key={k} />;
            default: return <React.Fragment key={k}>{kids}</React.Fragment>;
        }
    };
    return <>{(node.children ?? []).map(render)}</>;
}

export default function GuideMarkdown({ markdown }: { markdown: string }) {
    return (
        <div className="guide-body" data-guide-body>
            <Markdown remarkPlugins={[remarkGfm]} components={components(markdown)}>{markdown}</Markdown>
        </div>
    );
}
