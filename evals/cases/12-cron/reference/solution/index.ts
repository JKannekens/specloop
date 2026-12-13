const MINUTE = 60_000;
const DAY = 86_400_000;
const MAX_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function parseField(text: string, min: number, max: number): number[] {
  const values = new Set<number>();
  for (const item of text.split(",")) {
    const m = /^(?:(\*)|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(item);
    if (!m) throw new SyntaxError(`Invalid cron field item: "${item}"`);
    const [, star, a, b, step] = m;
    if (step !== undefined && !star && b === undefined) throw new SyntaxError(`A step needs * or a range: "${item}"`);
    const lo = star ? min : Number(a);
    const hi = star ? max : b !== undefined ? Number(b) : lo;
    const n = step !== undefined ? Number(step) : 1;
    if (lo < min || hi > max || lo > hi || n < 1) throw new SyntaxError(`Out of range: "${item}"`);
    for (let v = lo; v <= hi; v += n) values.add(v);
  }
  return [...values].sort((x, y) => x - y);
}

export function nextRun(expression: string, after: Date): Date {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) throw new SyntaxError(`Expected 5 fields, got ${fields.length}`);
  const [minF, hourF, domF, monF, dowF] = fields as [string, string, string, string, string];
  const minutes = parseField(minF, 0, 59);
  const hours = parseField(hourF, 0, 23);
  const days = parseField(domF, 1, 31);
  const months = parseField(monF, 1, 12);
  const weekdays = parseField(dowF, 0, 6);
  const domRestricted = domF !== "*";
  const dowRestricted = dowF !== "*";

  if (domRestricted && !dowRestricted && !months.some((m) => days[0]! <= MAX_DAYS[m - 1]!)) {
    throw new RangeError(`"${expression}" never runs`);
  }

  const dayMatches = (d: Date) => {
    const dom = days.includes(d.getUTCDate());
    const dow = weekdays.includes(d.getUTCDay());
    if (domRestricted && dowRestricted) return dom || dow;
    return dom && dow;
  };

  const start = Math.floor(after.getTime() / MINUTE) * MINUTE + MINUTE;
  const first = new Date(start);
  let day = Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), first.getUTCDate());
  for (let n = 0; n < 366 * 30; n++, day += DAY) {
    const d = new Date(day);
    if (!months.includes(d.getUTCMonth() + 1) || !dayMatches(d)) continue;
    for (const h of hours) {
      for (const m of minutes) {
        const t = day + h * 3_600_000 + m * MINUTE;
        if (t >= start) return new Date(t);
      }
    }
  }
  throw new RangeError(`"${expression}" never runs`);
}
