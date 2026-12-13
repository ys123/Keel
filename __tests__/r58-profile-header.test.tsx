// @vitest-environment happy-dom
import { act } from 'react';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import zh from '@/messages/zh.json';

const nav = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
const actions = vi.hoisted(() => ({ updateProfile: vi.fn(async () => ({ success: true })) }));
vi.mock('next/navigation', () => ({ useRouter: () => nav }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/lib/actions/profile.actions', () => actions);

import ProfileHeader from '@/components/profile/ProfileHeader';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const render = (ui: React.ReactNode) => act(() => root.render(<NextIntlClientProvider locale="zh" messages={zh}>{ui}</NextIntlClientProvider>));
const pencil = () => host.querySelector<HTMLButtonElement>('button[aria-label="编辑名字"]');
const input = () => host.querySelector<HTMLInputElement>('input');
const type = (value: string) => act(() => {
    const el = input()!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
});
const key = (k: string) => act(() => { input()!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); });
const submit = () => act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });

beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    actions.updateProfile.mockClear();
    nav.refresh.mockClear();
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

describe('R58 edit the name in place (B219)', () => {
    it('pencil → input with the current name and focus', async () => {
        await render(<ProfileHeader name="Yang Shen" email="a@b.c" />);
        expect(input()).toBeNull();
        await act(() => { pencil()!.click(); });
        expect(input()!.value).toBe('Yang Shen');
        expect(document.activeElement).toBe(input());
    });

    it('Enter saves through updateProfile and refreshes', async () => {
        await render(<ProfileHeader name="Yang Shen" email="a@b.c" />);
        await act(() => { pencil()!.click(); });
        await type('Rupert');
        await submit(); // Enter in a one-input form submits it
        expect(actions.updateProfile).toHaveBeenCalledWith({ name: 'Rupert' });
        expect(nav.refresh).toHaveBeenCalled();
        expect(input()).toBeNull();
        expect(host.querySelector('h1')!.textContent).toContain('Rupert');
        expect(host.textContent).toContain('R'); // avatar letter follows
    });

    it('Esc puts the old name back', async () => {
        await render(<ProfileHeader name="Yang Shen" email="a@b.c" />);
        await act(() => { pencil()!.click(); });
        await type('Somebody');
        await key('Escape');
        expect(input()).toBeNull();
        expect(host.querySelector('h1')!.textContent).toContain('Yang Shen');
        expect(actions.updateProfile).not.toHaveBeenCalled();
    });

    it('fewer than 2 characters: not sent, error shown, still editing', async () => {
        await render(<ProfileHeader name="Yang Shen" email="a@b.c" />);
        await act(() => { pencil()!.click(); });
        await type(' Y ');
        await submit();
        expect(actions.updateProfile).not.toHaveBeenCalled();
        expect(host.querySelector('[role="alert"]')!.textContent).toBe('至少 2 个字符');
        expect(input()).not.toBeNull();
    });

    it('a failed save stays in edit mode with the error', async () => {
        actions.updateProfile.mockResolvedValueOnce({ success: false, error: '保存失败了' } as never);
        await render(<ProfileHeader name="Yang Shen" email="a@b.c" />);
        await act(() => { pencil()!.click(); });
        await type('Rupert');
        await submit();
        expect(input()).not.toBeNull();
        expect(host.querySelector('[role="alert"]')!.textContent).toBe('保存失败了');
    });
});

describe('R58 the details card is gone (B220)', () => {
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
        const p = join(dir, f);
        return statSync(p).isDirectory() ? walk(p) : /\.(tsx?|mjs)$/.test(f) ? [p] : [];
    });
    it('no ProfileForm, no 基本信息 title', () => {
        const hits = [...walk('app'), ...walk('components'), ...walk('lib')].filter((f) => /\bProfileForm\b(?!'|")/.test(readFileSync(f, 'utf8').replace(/useTranslations\('ProfileForm'\)/g, '')));
        expect(hits).toEqual([]);
        expect(JSON.stringify(zh.ProfilePage)).not.toContain('基本信息');
    });
});
