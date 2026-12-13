const TABLE: [number, string][] = [
  [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"],
  [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"],
];

export function toRoman(n: number): string {
  if (!Number.isInteger(n) || n < 1 || n > 3999) throw new RangeError(`Out of range: ${n}`);
  let out = "";
  let rest = n;
  for (const [value, symbol] of TABLE) {
    while (rest >= value) {
      out += symbol;
      rest -= value;
    }
  }
  return out;
}

const STANDARD = /^M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/;
const VALUES: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };

export function fromRoman(text: string): number {
  const up = text.toUpperCase();
  if (up === "" || !STANDARD.test(up)) throw new SyntaxError(`Not a Roman numeral: "${text}"`);
  let total = 0;
  for (let i = 0; i < up.length; i++) {
    const value = VALUES[up[i]!]!;
    const next = i + 1 < up.length ? VALUES[up[i + 1]!]! : 0;
    total += value < next ? -value : value;
  }
  return total;
}
