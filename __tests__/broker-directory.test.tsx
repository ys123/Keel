// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import { FileUp } from 'lucide-react';
import BrokerDirectory from '@/components/profile/BrokerDirectory';
import zh from '@/messages/zh.json';
import en from '@/messages/en.json';

const nav = vi.hoisted(() => ({ choose: vi.fn(), account: '' }));
vi.mock('@/components/profile/ProfileTabs', () => ({ useProfileSwitch: () => nav }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
    nav.choose.mockReset();
    nav.account = '';
    history.replaceState(null, '', '/profile?tab=broker');
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

const groups = [{ label: 'Alpha', methods: [
    { anchor: 'files', label: 'CSV', icon: FileUp, targets: [{ name: '重复', id: 'a' }, { name: '重复', id: 'b' }],
        render: (id?: string) => <input data-target={id} /> },
    { anchor: 'keys', aliases: ['old'], label: 'API', icon: FileUp, render: () => <input type="password" /> },
] }];
const mount = (items: ComponentProps<typeof BrokerDirectory>['groups'] = groups, lang: 'zh' | 'en' = 'zh') =>
    act(async () => root.render(<NextIntlClientProvider locale={lang} messages={lang === 'zh' ? zh : en} timeZone="UTC">
        <BrokerDirectory groups={items} initial="files" />
    </NextIntlClientProvider>));
const button = (id: string) => host.querySelector<HTMLButtonElement>(`[data-method="${id}"]`)!;
const select = (id: string) => act(() => {
    const el = host.querySelector('select')!;
    el.value = id;
    el.dispatchEvent(new Event('change', { bubbles: true }));
});
const search = (text: string) => act(() => {
    const field = host.querySelector('input[type=search]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
});

it('does not guess the destination, distinguishes identical names and discards the old draft', async () => {
    await mount();
    expect(host.querySelector('[data-target]')).toBeNull();
    expect(host.querySelector('select')?.textContent).toContain('重复 · b');
    select('a');
    host.querySelector<HTMLInputElement>('[data-target=a]')!.value = 'temporary';
    select('b');
    expect(nav.choose).toHaveBeenLastCalledWith('b', 'data-in-b');
    expect(host.querySelector<HTMLInputElement>('[data-target=b]')!.value).toBe('');
    expect(host.querySelector('[data-target=a]')).toBeNull();
});
it('keeps only the selected form mounted and clears credentials across methods', async () => {
    await mount();
    act(() => button('keys').click());
    host.querySelector<HTMLInputElement>('[type=password]')!.value = 'discard';
    act(() => button('files').click());
    expect(host.querySelector('input[type=password]')).toBeNull();
    act(() => button('keys').click());
    expect(host.querySelector<HTMLInputElement>('input[type=password]')!.value).toBe('');
});
it('opens a legacy alias, then follows an explicit target and browser history', async () => {
    history.replaceState(null, '', '#old');
    await mount();
    expect(button('keys').getAttribute('aria-current')).toBe('true');
    for (const [id, event] of [['a', 'hashchange'], ['b', 'popstate']]) {
        history.replaceState(null, '', '#data-in-' + id);
        act(() => { window.dispatchEvent(new Event(event)); });
        expect(host.querySelector('[data-target]')?.getAttribute('data-target')).toBe(id);
    }
});
it.each(['#data-in-archived', '#data-in-%ff', '#deleted-method', ''])('blocks fallback for stale links %s', async hash => {
    nav.account = 'archived';
    history.replaceState(null, '', '/profile?tab=broker' + hash);
    await mount();
    expect(host.querySelector('[role=alert]')).toBeTruthy();
    expect(host.querySelector('select')).toBeNull();
    act(() => button('files').click());
    expect(host.querySelector('select')).toBeTruthy();
});
it('preserves a selected portfolio, filters by its name and recovers from no matches', async () => {
    nav.account = 'b';
    await mount();
    search(' 重复   csv ');
    expect(host.querySelectorAll('[data-method]')).toHaveLength(1);
    search('nothing');
    expect(host.querySelector('[role=status]')).toBeTruthy();
    expect(host.querySelector('[data-target=b]')).toBeTruthy();
    search('');
    expect(host.querySelectorAll('[data-method]')).toHaveLength(2);
});
it('finds the last of 400 methods across 50 brokers without mounting inactive forms', async () => {
    const render = vi.fn(() => <form />);
    await mount(Array.from({ length: 50 }, (_, i) => ({
        label: 'Broker' + i, methods: Array.from({ length: 8 }, (_, j) => ({
            anchor: i + '-' + j, label: 'Method' + j, icon: FileUp, render,
        })),
    })), 'en');
    expect(host.querySelectorAll('[data-method]')).toHaveLength(400);
    expect(host.querySelectorAll('form')).toHaveLength(1);
    search('method7 BROKER49');
    expect(host.querySelectorAll('[data-method]')).toHaveLength(1);
    act(() => button('49-7').click());
    expect(nav.choose).toHaveBeenLastCalledWith('', '49-7');
    expect(host.querySelectorAll('form')).toHaveLength(1);
});
