export class ExpressionError extends Error {
  constructor(
    message: string,
    readonly position: number,
  ) {
    super(`${message} at position ${position}`);
    this.name = "ExpressionError";
  }
}

type Token =
  | { kind: "num"; value: number; pos: number }
  | { kind: "name"; value: string; pos: number }
  | { kind: "op"; value: string; pos: number }
  | { kind: "end"; pos: number };

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const rest = src.slice(i);
    const num = /^\d+(\.\d+)?/.exec(rest);
    if (num) {
      tokens.push({ kind: "num", value: Number(num[0]), pos: i });
      i += num[0].length;
      continue;
    }
    const name = /^[A-Za-z_]\w*/.exec(rest);
    if (name) {
      tokens.push({ kind: "name", value: name[0], pos: i });
      i += name[0].length;
      continue;
    }
    if ("+-*/^()".includes(ch)) {
      tokens.push({ kind: "op", value: ch, pos: i });
      i++;
      continue;
    }
    throw new ExpressionError(`Unexpected character "${ch}"`, i);
  }
  tokens.push({ kind: "end", pos: src.length });
  return tokens;
}

export function evaluate(formula: string, variables: Record<string, number> = {}): number {
  const tokens = tokenize(formula);
  let i = 0;
  const peek = () => tokens[i]!;
  const isOp = (v: string) => {
    const t = peek();
    return t.kind === "op" && t.value === v;
  };
  const fail = (t: Token): never => {
    if (t.kind === "end") throw new ExpressionError("Unexpected end of formula", t.pos);
    throw new ExpressionError(`Unexpected "${t.value}"`, t.pos);
  };

  function sum(): number {
    let v = product();
    while (isOp("+") || isOp("-")) {
      const op = tokens[i++]!;
      const r = product();
      v = op.kind === "op" && op.value === "+" ? v + r : v - r;
    }
    return v;
  }

  function product(): number {
    let v = negation();
    while (isOp("*") || isOp("/")) {
      const op = tokens[i++]!;
      const r = negation();
      if (op.kind === "op" && op.value === "/") {
        if (r === 0) throw new ExpressionError("Division by zero", op.pos);
        v = v / r;
      } else {
        v = v * r;
      }
    }
    return v;
  }

  function negation(): number {
    if (isOp("-")) {
      i++;
      return -negation();
    }
    return power();
  }

  function power(): number {
    const base = atom();
    if (isOp("^")) {
      i++;
      return base ** negation();
    }
    return base;
  }

  function atom(): number {
    const t = tokens[i++]!;
    if (t.kind === "num") return t.value;
    if (t.kind === "name") {
      if (!Object.hasOwn(variables, t.value)) throw new ExpressionError(`Unknown name "${t.value}"`, t.pos);
      return variables[t.value]!;
    }
    if (t.kind === "op" && t.value === "(") {
      const v = sum();
      if (!isOp(")")) fail(peek());
      i++;
      return v;
    }
    return fail(t);
  }

  const v = sum();
  if (peek().kind !== "end") fail(peek());
  return v;
}
