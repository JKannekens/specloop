export interface Slot {
  start: string;
  end: string;
}

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

function toMinutes(t: string): number {
  const m = TIME.exec(t);
  if (!m) throw new RangeError(`Not an HH:MM time: ${JSON.stringify(t)}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

function toTime(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}

function range(s: Slot): [number, number] {
  const a = toMinutes(s.start);
  const b = toMinutes(s.end);
  if (b <= a) throw new RangeError(`End is not after start: ${s.start} to ${s.end}`);
  return [a, b];
}

export function freeSlots(meetings: Slot[], workingHours: Slot, minMinutes = 1): Slot[] {
  if (!Number.isInteger(minMinutes) || minMinutes < 1) throw new RangeError(`Invalid minimum: ${minMinutes}`);
  const [open, close] = range(workingHours);
  const blocks = meetings.map(range).sort((a, b) => a[0] - b[0]);
  const out: Slot[] = [];
  const add = (a: number, b: number) => {
    if (b - a >= minMinutes) out.push({ start: toTime(a), end: toTime(b) });
  };
  let cursor = open;
  for (const [start, end] of blocks) {
    if (start > cursor) add(cursor, Math.min(start, close));
    cursor = Math.max(cursor, end);
    if (cursor >= close) break;
  }
  add(cursor, close);
  return out;
}
