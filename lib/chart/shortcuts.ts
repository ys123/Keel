// R68/R80: every keyboard shortcut of the watch page, in one list. The handler (components/chart/WatchWorkspace.tsx)
// and the shortcut sheet (R80) both read it, so a key can't work without being listed or be listed without working.
// Keys are KeyboardEvent.key values. None fires while typing in an input, textarea, select or editable element.

export type ShortcutGroup = 'modes' | 'drawing' | 'grid' | 'other';
export type ShortcutAction =
    | 'mode:single' | 'mode:compare' | 'mode:grid' | 'mode:gallery'
    | 'fullscreen' | 'escape' | 'delete' | 'pagePrev' | 'pageNext' | 'pageFirst' | 'pageLast' | 'measure' | 'dataWindow' | 'help';

export type Shortcut = { keys: string[]; label: string; action: ShortcutAction; group: ShortcutGroup };

export const SHORTCUTS: Shortcut[] = [
    { keys: ['1'], label: '1', action: 'mode:single', group: 'modes' },
    { keys: ['2'], label: '2', action: 'mode:compare', group: 'modes' },
    { keys: ['3'], label: '3', action: 'mode:grid', group: 'modes' },
    { keys: ['4'], label: '4', action: 'mode:gallery', group: 'modes' },
    { keys: ['f', 'F'], label: 'F', action: 'fullscreen', group: 'other' },
    { keys: ['Escape'], label: 'Esc', action: 'escape', group: 'other' },
    // R70: removes the selected drawing (Esc also cancels a line half drawn)
    { keys: ['Delete', 'Backspace'], label: 'Delete', action: 'delete', group: 'drawing' },
    // R79: the measure tool on / off, the data window on / off
    { keys: ['m', 'M'], label: 'M', action: 'measure', group: 'drawing' },
    { keys: ['d', 'D'], label: 'D', action: 'dataWindow', group: 'other' },
    // R73: the grid's pages (only while the grid is shown)
    { keys: ['ArrowLeft'], label: '←', action: 'pagePrev', group: 'grid' },
    { keys: ['ArrowRight'], label: '→', action: 'pageNext', group: 'grid' },
    { keys: ['Home'], label: 'Home', action: 'pageFirst', group: 'grid' },
    { keys: ['End'], label: 'End', action: 'pageLast', group: 'grid' },
    // R80: this list as a sheet (the keyboard button at the toolbar's end does the same)
    { keys: ['?'], label: '?', action: 'help', group: 'other' },
];

export const SHORTCUT_GROUPS: ShortcutGroup[] = ['modes', 'drawing', 'grid', 'other'];

/** Whether a key press belongs to the page and not to a field being typed in. */
export function isTyping(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    if (!el || typeof el.tagName !== 'string') return false;
    const tag = el.tagName.toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable === true;
}

/** The action a key press asks for, or null (no such key, a modifier held, or typing in a field). */
export function shortcutFor(e: Pick<KeyboardEvent, 'key' | 'target' | 'ctrlKey' | 'metaKey' | 'altKey'>): ShortcutAction | null {
    if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return null;
    return SHORTCUTS.find((s) => s.keys.includes(e.key))?.action ?? null;
}
