// XIRR (R37, requirements §10): the rate r with Σ CF_k / (1 + r)^((t_k − t_0) / 365) = 0, as Excel's XIRR solves it.
// Newton's method from 10% first; if it doesn't settle inside −99% … +1000%, bisection on that interval. Money in
// integer cents; dates YYYY-MM-DD. null when there are fewer than 2 flows or not both directions (no rate exists).

export type Flow = { date: string; cents: number };

export const XIRR_MIN = -0.99;
export const XIRR_MAX = 10;
const DAY_MS = 86_400_000;

const yearsFrom = (t0: number, date: string) => (Date.parse(`${date}T00:00:00Z`) - t0) / DAY_MS / 365;

export function xirr(flows: readonly Flow[]): number | null {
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
