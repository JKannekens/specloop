const UNITS = [
  ["d", 86400],
  ["h", 3600],
  ["m", 60],
  ["s", 1],
] as const;

const PATTERN = /^(?:(\d+)d)? *(?:(\d+)h)? *(?:(\d+)m)? *(?:(\d+)s)?$/;

export function parseDuration(text: string): number {
  const t = text.trim();
  const m = PATTERN.exec(t);
  if (t === "" || !m) throw new SyntaxError(`Not a duration: "${text}"`);
  return UNITS.reduce((sum, [, secs], i) => sum + Number(m[i + 1] ?? 0) * secs, 0);
}

export function formatDuration(seconds: number): string {
  if (!Number.isInteger(seconds) || seconds < 0) throw new RangeError(`Not a whole number of seconds: ${seconds}`);
  if (seconds === 0) return "0s";
  const parts: string[] = [];
  let rest = seconds;
  for (const [unit, secs] of UNITS) {
    const n = Math.floor(rest / secs);
    rest -= n * secs;
    if (n > 0) parts.push(`${n}${unit}`);
  }
  return parts.join(" ");
}
