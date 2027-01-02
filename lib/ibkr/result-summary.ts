// How an IBKR import result is reported: an upload is not a pull, and added / already-present / unbooked are three
// separate counts (the unbooked rows themselves are listed under the controls with their reasons).
export type IbkrResultCounts = { added: number; skipped: number; warnings: readonly string[] };

export function ibkrResultMessage(mode: 'pull' | 'upload', r: IbkrResultCounts) {
    const count = r.warnings.length;
    const key = count > 0
        ? (mode === 'upload' ? 'uploadPartial' : 'pullPartial')
        : (mode === 'upload' ? 'uploaded' : 'pulled');
    return { key, values: { added: r.added, skipped: r.skipped, count } } as const;
}
