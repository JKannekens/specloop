export class CycleError extends Error {
  constructor(readonly cycle: string[]) {
    super(`Dependency cycle: ${cycle.join(" -> ")}`);
    this.name = "CycleError";
  }
}

export class MissingDependencyError extends Error {
  constructor(
    readonly task: string,
    readonly dependency: string,
  ) {
    super(`${task} depends on ${dependency}, which is not a task`);
    this.name = "MissingDependencyError";
  }
}

const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function graph(tasks: Record<string, string[]>): Map<string, string[]> {
  const g = new Map<string, string[]>();
  for (const name of Object.keys(tasks).sort(byCodeUnit)) g.set(name, [...new Set(tasks[name])].sort(byCodeUnit));
  for (const [name, deps] of g) {
    const missing = deps.find((d) => !g.has(d));
    if (missing !== undefined) throw new MissingDependencyError(name, missing);
  }
  const state = new Map<string, "visiting" | "done">();
  const stack: string[] = [];
  const visit = (n: string) => {
    if (state.get(n) === "done") return;
    if (state.get(n) === "visiting") {
      const cycle = stack.slice(stack.indexOf(n));
      const start = cycle.indexOf([...cycle].sort(byCodeUnit)[0]!);
      const rotated = [...cycle.slice(start), ...cycle.slice(0, start)];
      throw new CycleError([...rotated, rotated[0]!]);
    }
    state.set(n, "visiting");
    stack.push(n);
    for (const d of g.get(n)!) visit(d);
    stack.pop();
    state.set(n, "done");
  };
  for (const n of g.keys()) visit(n);
  return g;
}

export function buildOrder(tasks: Record<string, string[]>): string[] {
  const g = graph(tasks);
  const waiting = new Map([...g].map(([n, deps]) => [n, deps.length]));
  const dependents = new Map<string, string[]>([...g.keys()].map((n) => [n, []]));
  for (const [n, deps] of g) for (const d of deps) dependents.get(d)!.push(n);
  const ready = [...g.keys()].filter((n) => waiting.get(n) === 0);
  const order: string[] = [];
  while (ready.length) {
    ready.sort(byCodeUnit);
    const n = ready.shift()!;
    order.push(n);
    for (const m of dependents.get(n)!) {
      const left = waiting.get(m)! - 1;
      waiting.set(m, left);
      if (left === 0) ready.push(m);
    }
  }
  return order;
}

export function buildWaves(tasks: Record<string, string[]>): string[][] {
  const g = graph(tasks);
  const wave = new Map<string, number>();
  const waveOf = (n: string): number => {
    let w = wave.get(n);
    if (w === undefined) {
      const deps = g.get(n)!;
      w = deps.length ? 1 + Math.max(...deps.map(waveOf)) : 0;
      wave.set(n, w);
    }
    return w;
  };
  const waves: string[][] = [];
  for (const n of g.keys()) (waves[waveOf(n)] ??= []).push(n);
  return waves.map((w) => w.sort(byCodeUnit));
}
