// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import zh from '@/messages/zh.json';
import en from '@/messages/en.json';
import SchwabCredentials from '@/components/profile/SchwabCredentials';

const actions = vi.hoisted(() => ({ saveSchwabCredentials: vi.fn(), deleteSchwabCredentials: vi.fn() }));
vi.mock('@/lib/actions/schwab.actions', () => actions);
vi.mock('sonner', () => ({ toast: { success: vi.fn(), dismiss: vi.fn() } }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('isSecureContext', true);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
});

const empty = { state: 'empty' } as const;
const saved = { state: 'saved', updatedAt: '2027-01-01T00:00:00Z' } as const;
const render = (props: ComponentProps<typeof SchwabCredentials>, english = false) => act(async () => {
    root.render(<NextIntlClientProvider locale={english ? 'en' : 'zh'} messages={english ? en : zh} timeZone="UTC">
        <SchwabCredentials {...props} />
    </NextIntlClientProvider>);
});
const input = (id: string) => host.querySelector<HTMLInputElement>('#' + id)!;
const click = (text: string) => act(async () => {
    [...host.querySelectorAll('button')].find(b => b.textContent === text)!.click();
});
const fill = () => {
    input('schwab-app-key').value = 'demo-key';
    input('schwab-app-secret').value = 'demo-secret';
    input('keel-confirm').value = 'demo-password';
};
const submit = () => act(async () => {
    host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
});

it.each(['no-password', 'no-master-key'] as const)('does not collect values when blocked by %s', async blocked => {
    await render({ status: empty, blocked });
    expect(host.querySelector('input')).toBeNull();
    expect(host.textContent).toContain(zh.SchwabApp[blocked]);
});

it('blocks insecure contexts and offers no edits while storage is unavailable', async () => {
    await render({ status: { state: 'unavailable' } });
    expect(host.textContent).toContain(zh.SchwabApp.unavailable);
    expect(host.querySelector('form')).toBeNull();
    vi.stubGlobal('isSecureContext', false);
    await render({ status: saved });
    expect(host.textContent).toContain(zh.SchwabApp.insecure);
    expect(host.querySelector('input,button')).toBeNull();
});

it('keeps secrets out of HTML and clears the password on refusal or network failure', async () => {
    await render({ status: empty }, true);
    expect(host.querySelectorAll('input[type=password][required]')).toHaveLength(3);
    fill();
    expect(host.innerHTML).not.toContain('demo-secret');
    actions.saveSchwabCredentials.mockResolvedValueOnce({ ok: false, error: 'wrong-password' })
        .mockRejectedValueOnce(Error('private message')).mockResolvedValueOnce({ ok: true });
    await submit();
    expect(host.textContent).toContain(en.SchwabApp['wrong-password']);
    expect(input('keel-confirm').value).toBe('');
    input('keel-confirm').value = 'retry';
    await submit();
    expect(host.textContent).toContain(en.SchwabApp.failed);
    expect(host.textContent).not.toContain('private message');
    expect(input('keel-confirm').value).toBe('');
    fill();
    await submit();
    expect(actions.saveSchwabCredentials).toHaveBeenLastCalledWith({
        appKey: 'demo-key', appSecret: 'demo-secret', currentPassword: 'demo-password',
    });
    for (const field of host.querySelectorAll('input')) expect(field.value).toBe('');
});

it('clears drafts on cancel, disables repeat submits and closes replacement on success', async () => {
    await render({ status: saved, updated: '10:22' });
    expect(host.textContent).toContain('10:22');
    await click('更换凭据');
    fill();
    await click('取消');
    await click('更换凭据');
    for (const field of host.querySelectorAll('input')) expect(field.value).toBe('');
    fill();
    let finish!: (result: { ok: true }) => void;
    actions.saveSchwabCredentials.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await submit();
    expect(host.querySelector('fieldset')!.disabled).toBe(true);
    await submit();
    expect(actions.saveSchwabCredentials).toHaveBeenCalledTimes(1);
    await act(async () => finish({ ok: true }));
    expect(host.querySelector('input')).toBeNull();
});

it('permits password-confirmed removal of unreadable credentials without a master key', async () => {
    await render({ status: { state: 'unreadable' }, blocked: 'no-master-key' });
    expect(host.textContent).not.toContain('更换凭据');
    await click('删除凭据');
    await click('取消');
    expect(actions.deleteSchwabCredentials).not.toHaveBeenCalled();
    await click('删除凭据');
    expect(host.querySelectorAll('input')).toHaveLength(1);
    input('keel-confirm').value = 'delete-password';
    actions.deleteSchwabCredentials.mockResolvedValueOnce({ ok: true });
    await submit();
    expect(actions.deleteSchwabCredentials).toHaveBeenCalledWith('delete-password');
    expect(actions.saveSchwabCredentials).not.toHaveBeenCalled();
});
