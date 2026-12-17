"""R75 reference: monthly seasonality from a semicolon CSV (datetime;open;high;low;close;volume).

Month return = last close of the month / last close of the previous month - 1. The first month is the base; the last
month is dropped when the data stops before the month's last weekday (holidays ignored; the fixture ends 2026-12-03). Prints month, mean, median, up, n.
Usage: python3 -I scripts/reference/seasonality.py __tests__/fixtures/QQQ.csv
"""
import calendar, csv, datetime, statistics, sys

rows = list(csv.DictReader(open(sys.argv[1]), delimiter=';'))
rows.sort(key=lambda r: r['datetime'])
ends = {}
for r in rows:
    ends[r['datetime'][:7]] = float(r['close'])
months = sorted(ends)
last = datetime.date.fromisoformat(rows[-1]['datetime'])
end = datetime.date(last.year, last.month, calendar.monthrange(last.year, last.month)[1])
while end.weekday() > 4:
    end -= datetime.timedelta(days=1)
if last < end:
    months = months[:-1]
rets = [(m, ends[m] / ends[p] - 1) for p, m in zip(months, months[1:])]
print('span', months[0], months[-1], 'samples', len(rets))
for k in range(1, 13):
    xs = [x for m, x in rets if int(m[5:]) == k]
    print(k, f"{statistics.mean(xs):.10f}", f"{statistics.median(xs):.10f}", sum(x > 0 for x in xs), len(xs))
