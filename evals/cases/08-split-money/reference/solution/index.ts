export function allocate(totalCents: number, weights: number[]): number[] {
  if (!Number.isInteger(totalCents)) throw new RangeError(`Total must be whole cents: ${totalCents}`);
  if (weights.length === 0 || weights.some((w) => !Number.isInteger(w) || w < 0)) {
    throw new RangeError("Weights must be whole numbers of zero or more");
  }
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum === 0) throw new RangeError("At least one weight must be positive");
  if (totalCents < 0) return allocate(-totalCents, weights).map((c) => (c === 0 ? 0 : -c));

  const parts = weights.map((w) => Math.floor((totalCents * w) / sum));
  const order = weights.map((w, i) => ({ i, r: (totalCents * w) % sum }));
  order.sort((a, b) => b.r - a.r || a.i - b.i);
  let left = totalCents - parts.reduce((a, b) => a + b, 0);
  for (const { i } of order) {
    if (left === 0) break;
    parts[i]!++;
    left--;
  }
  return parts;
}

export function splitEvenly(totalCents: number, people: number): number[] {
  if (!Number.isInteger(people) || people < 1) throw new RangeError(`Invalid number of people: ${people}`);
  return allocate(totalCents, Array.from({ length: people }, () => 1));
}
