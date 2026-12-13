function clean(text: string): string {
  return text.replace(/[- ]/g, "").toUpperCase();
}

function validIsbn10(s: string): boolean {
  if (!/^\d{9}[\dX]$/.test(s)) return false;
  let sum = 0;
  for (let i = 0; i < 10; i++) sum += (s[i] === "X" ? 10 : Number(s[i])) * (10 - i);
  return sum % 11 === 0;
}

function check13(first12: string): number {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10;
}

function validIsbn13(s: string): boolean {
  return /^\d{13}$/.test(s) && check13(s.slice(0, 12)) === Number(s[12]);
}

export function isValidIsbn(text: string): boolean {
  const s = clean(text);
  return validIsbn10(s) || validIsbn13(s);
}

export function toIsbn13(isbn10: string): string {
  const s = clean(isbn10);
  if (!validIsbn10(s)) throw new Error(`Not a valid ISBN-10: "${isbn10}"`);
  const first12 = "978" + s.slice(0, 9);
  return first12 + check13(first12);
}
