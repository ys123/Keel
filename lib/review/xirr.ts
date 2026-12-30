// XIRR (R37, requirements §10): the rate r with Σ CF_k / (1 + r)^((t_k − t_0) / 365) = 0, as Excel's XIRR solves it.
// Newton's method from 10% first; if it doesn't settle inside −99% … +1000%, bisection on that interval. Money in
// integer cents; dates YYYY-MM-DD. null when there are fewer than 2 flows or not both directions (no rate exists).

export type Flow = { date: string; cents: number };

export const XIRR_MIN = -0.99;
export const XIRR_MAX = 10;
const DAY_MS = 86_400_000;

const yearsFrom = (t0: number, date: string) => (Date.parse(`${date}T00:00:00Z`) - t0) / DAY_MS / 365;

export function xirr(flows: readonly Flow[]): number | null {
    if (flows.some(f => !Number.isFinite(f.cents) || !Number.isFinite(Date.parse(f.date)))) return null;
    // Equal and opposite same-day flows have zero NPV for every rate.
    const net = new Map<string, number>();
    for (const f of flows) if (Number.isFinite(f.cents)) net.set(f.date, (net.get(f.date) ?? 0) + f.cents);
    const list = Array.from(net, ([date, cents]) => ({ date, cents })).filter(f => f.cents !== 0);
    if (list.length < 2 || !list.some((f) => f.cents > 0) || !list.some((f) => f.cents < 0)) return null;
    const t0 = Math.min(...list.map((f) => Date.parse(`${f.date}T00:00:00Z`)));
    const pts = list.map((f) => ({ y: yearsFrom(t0, f.date), c: f.cents / 100 }));
    const npv = (r: number) => pts.reduce((s, p) => s + p.c / (1 + r) ** p.y, 0);
    const dnpv = (r: number) => pts.reduce((s, p) => s - (p.y * p.c) / (1 + r) ** (p.y + 1), 0);
    const scale = pts.reduce((s, p) => s + Math.abs(p.c), 0);

    list.sort((a, b) => a.date.localeCompare(b.date));
    const turns = list.slice(1).filter((f, i) => Math.sign(f.cents) !== Math.sign(list[i].cents)).length;
    if (turns > 1) {
        // Interval bounds in log(1+r). Each discounted term and its derivative are
        // monotone. Discard intervals excluding zero and prove simple crossings
        // before accepting a rate. Tangencies and unresolved intervals fail closed.
        let remaining = 2048;
        const roots: number[] = [];
        const visit = (a: number, b: number, depth: number): boolean => {
            if (--remaining < 0 || depth > 48) return false;
            let min = 0, max = 0, dlo = 0, dhi = 0, left = 0, right = 0;
            for (const p of pts) {
                const u = p.c * Math.exp(-a * p.y), v = p.c * Math.exp(-b * p.y);
                left += u; right += v;
                min += Math.min(u, v); max += Math.max(u, v);
                dlo -= p.y * Math.max(u, v); dhi -= p.y * Math.min(u, v);
            }
            if (![min,max,dlo,dhi].every(Number.isFinite)) return false;
            if (min > 0 || max < 0) return true;
            const mid = (a + b) / 2;
            if (dlo <= 0 && dhi >= 0) return visit(a,mid,depth+1) && visit(mid,b,depth+1);
            if (left * right > 0) return true;
            if (!left && a !== Math.log1p(XIRR_MIN)) return true;
            for (let i = 0; i < 60; i++) {
                const x = (a + b) / 2;
                if (left * npv(Math.expm1(x)) <= 0) b = x;
                else a = x;
            }
            roots.push(Math.expm1((a+b)/2));
            return roots.length === 1;
        };
        return visit(Math.log1p(XIRR_MIN), Math.log1p(XIRR_MAX), 0) && roots.length === 1 ? roots[0] : null;
    }

    let r = 0.1;
    for (let i = 0; i < 100; i++) {
        const f = npv(r);
        if (Math.abs(f) < 1e-10 * scale) return r >= XIRR_MIN && r <= XIRR_MAX ? r : bisect();
        const d = dnpv(r);
        if (!Number.isFinite(d) || d === 0) break;
        const next = r - f / d;
        if (!Number.isFinite(next) || next <= -1) break;
        if (Math.abs(next - r) < 1e-12) return next >= XIRR_MIN && next <= XIRR_MAX ? next : bisect();
        r = next;
    }
    return bisect();

    function bisect(): number | null {
        let lo = XIRR_MIN;
        let hi = XIRR_MAX;
        let flo = npv(lo);
        const fhi = npv(hi);
        if (!Number.isFinite(flo) || !Number.isFinite(fhi) || flo * fhi > 0) return null;
        for (let i = 0; i < 300; i++) {
            const mid = (lo + hi) / 2;
            const fm = npv(mid);
            if (flo * fm <= 0) hi = mid;
            else { lo = mid; flo = fm; }
            if (hi - lo < 1e-14) break;
        }
        return (lo + hi) / 2;
    }
}
