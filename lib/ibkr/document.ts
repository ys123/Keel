// Activity Flex is an attribute-only format. Validate the entire envelope before
// looking for economic rows. In particular a prefix containing valid deposits
// is not a complete report. No DTD, external entities or nested documents.
export function flexDocument(input: string): string | null {
    const xml = input.trim().replace(/^<\?xml\s+[^?]*\?>/, '').replace(/<!--[\s\S]*?-->/g, '');
    const stack: string[] = [];
    let count = 0, declared: number | undefined, root = false, wrapper = false;
    const token = /\s*<(\/?)([A-Za-z_][\w:.-]*)/y;
    const attr = /\s+([\w:.-]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y;
    const end = /\s*(\/?)>/y;
    for (let i = 0; i < xml.length;) {
        token.lastIndex = i;
        const match = token.exec(xml);
        if (!match) return xml.slice(i).trim() ? null : finish();
        const [, close, name] = match;
        i = token.lastIndex;
        const seen = new Set<string>();
        if (!close) {
            for (;;) {
                attr.lastIndex = i;
                const a = attr.exec(xml);
                if (!a) break;
                if (seen.has(a[1])) return null;
                seen.add(a[1]);
                if (name === 'FlexStatements' && a[1] === 'count') {
                    if (!/^\d+$/.test(a[2] ?? a[3])) return null;
                    declared = Number(a[2] ?? a[3]);
                }
                i = attr.lastIndex;
            }
        }
        end.lastIndex = i;
        const tail = end.exec(xml);
        if (!tail) return null;
        i = end.lastIndex;
        if (close) {
            if (tail[1] || stack.pop() !== name) return null;
            continue;
        }
        const parent = stack.at(-1);
        if (!parent) {
            if (root || name !== 'FlexQueryResponse') return null;
            root = true;
        } else if (name === 'FlexStatements') {
            if (parent !== 'FlexQueryResponse' || wrapper || count) return null;
            wrapper = true;
        } else if (name === 'FlexStatement') {
            if (parent !== (wrapper ? 'FlexStatements' : 'FlexQueryResponse') || tail[1]) return null;
            count++;
        } else if (name === 'FlexQueryResponse' || !stack.includes('FlexStatement')) return null;
        if (stack.length >= 32) return null;
        if (!tail[1]) stack.push(name);
    }
    return finish();

    function finish() {
        return !stack.length && count > 0 && (declared === undefined || count === declared) ? xml : null;
    }
}
