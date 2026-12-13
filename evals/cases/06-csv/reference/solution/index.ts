export class CsvError extends Error {
  constructor(
    message: string,
    readonly line: number,
  ) {
    super(`${message} (line ${line})`);
    this.name = "CsvError";
  }
}

export function parseCsv(text: string, delimiter = ","): string[][] {
  if (delimiter.length !== 1 || delimiter === '"' || delimiter === "\r" || delimiter === "\n") {
    throw new RangeError(`Invalid delimiter: ${JSON.stringify(delimiter)}`);
  }
  // Length of the line break at j: 1 for "\n", 2 for "\r\n", 0 if none.
  const breakAt = (j: number) => (text[j] === "\n" ? 1 : text[j] === "\r" && text[j + 1] === "\n" ? 2 : 0);
  const rows: string[][] = [];
  if (text === "") return rows;
  let row: string[] = [];
  let line = 1;
  let i = 0;
  for (;;) {
    let field = "";
    const fieldLine = line;
    if (text[i] === '"') {
      i++;
      for (;;) {
        if (i >= text.length) throw new CsvError("Quoted field is never closed", fieldLine);
        const ch = text[i]!;
        if (ch === '"') {
          if (text[i + 1] === '"') {
            field += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        if (ch === "\n") line++;
        field += ch;
        i++;
      }
      if (i < text.length && text[i] !== delimiter && breakAt(i) === 0) {
        throw new CsvError("Unexpected text after a closing quote", fieldLine);
      }
    } else {
      while (i < text.length && text[i] !== delimiter && breakAt(i) === 0) field += text[i++];
    }
    row.push(field);
    if (i >= text.length) {
      rows.push(row);
      break;
    }
    if (text[i] === delimiter) {
      i++;
      continue;
    }
    i += breakAt(i);
    line++;
    rows.push(row);
    row = [];
    if (i >= text.length) break;
  }
  return rows;
}
