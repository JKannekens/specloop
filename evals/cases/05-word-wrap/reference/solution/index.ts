export function wrap(text: string, width: number): string {
  if (!Number.isInteger(width) || width < 1) throw new RangeError(`Invalid width: ${width}`);
  return text.split("\n").map((line) => wrapLine(line, width)).join("\n");
}

function wrapLine(line: string, width: number): string {
  const out: string[] = [];
  let current = "";
  for (let word of line.split(" ").filter((w) => w !== "")) {
    if (current && current.length + 1 + word.length <= width) {
      current += " " + word;
      continue;
    }
    if (current) out.push(current);
    while (word.length > width) {
      out.push(word.slice(0, width));
      word = word.slice(width);
    }
    current = word;
  }
  if (current) out.push(current);
  return out.join("\n");
}
