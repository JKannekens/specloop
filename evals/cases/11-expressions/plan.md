# Implementation Plan: Formula Evaluator

## Technical Context

- Language: TypeScript (ES modules), Node 22
- Testing: vitest
- No runtime dependencies

## Public interface

`src/index.ts` exports exactly:

```ts
export class ExpressionError extends Error {
  readonly position: number;
}

export function evaluate(formula: string, variables?: Record<string, number>): number;
```

Tests import them with `import { evaluate, ExpressionError } from "../src/index.js";`

## Approach

1. Tokenize into numbers, names, operators and an end token, each with its start index.
2. Recursive descent, one function per precedence level:
   - sum: product (("+" | "-") product)*
   - product: negation (("*" | "/") negation)*
   - negation: "-" negation | power
   - power: atom ("^" negation)?
   - atom: number | name | "(" sum ")"
3. Compute values while parsing. After the top-level sum, the next token must be the end.
