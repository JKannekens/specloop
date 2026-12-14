/**
 * Summarize one eval run directory into markdown: pass rates with confidence intervals, false
 * passes, test-agent quality, and measured cost and time.
 *
 *   tsx src/summarize.ts <flow>/<variant> [--out FILE]
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { Scores } from "./grade.js";
import type { ApiUsage } from "./record.js";

/** $ per million tokens. Cache reads are 0.1× input, cache writes 1.25× input. */
const PRICES: Record<string, { in: number; out: number }> = {
  "claude-opus-5-5": { in: 4, out: 20 },
  "claude-sonnet-5-5": { in: 2, out: 10 },
  "claude-haiku-5-5": { in: 0.1, out: 0.5 },
  scripted: { in: 0, out: 0 },
};

interface Row {
  prompt_id: string;
  rep: number;
  tags: string[];
  model?: string;
  usage: ApiUsage;
  latency_s: number;
  grade: Scores;
  specloop_status: string;
  iterations: number;
  tool_calls: number;
  /** Missing on rows from before the claude-code backend: those ran on the API. */
  backend?: "api" | "claude-code";
}

interface ErrorRow {
  prompt_id: string;
  rep: number;
  failure_class: string;
  error: string;
  model?: string;
  usage?: ApiUsage;
}

export function costUsd(model: string | undefined, u: ApiUsage | undefined): number {
  if (!u) return 0;
  const p = PRICES[model ?? ""];
  if (!p) throw new Error(`No price for model ${model}: add it to PRICES in src/summarize.ts`);
  return (
    (u.input_tokens * p.in +
      u.output_tokens * p.out +
      u.cache_read_input_tokens * p.in * 0.1 +
      u.cache_creation_input_tokens * p.in * 1.25) /
    1e6
  );
}

const readJsonl = <T>(p: string): T[] =>
  existsSync(p)
    ? readFileSync(p, "utf8")
        .split("\n")
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l) as T)
    : [];

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2) : NaN;
};

/**
 * 95% Wilson score interval for a pass rate, counting each case as one trial (reps of one case are
 * not independent, so they don't add trials). Unlike a bootstrap it stays honest at 0% and 100%:
 * 15 of 15 cases passing gives about 80–100%, not 100–100%.
 */
function wilsonCI(perCase: number[], z = 1.96): [number, number] {
  const n = perCase.length;
  if (n === 0) return [NaN, NaN];
  const p = mean(perCase);
  const denom = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

const pct = (x: number) => (Number.isNaN(x) ? "–" : `${Math.round(x * 100)}%`);
const usd = (x: number) => `$${x.toFixed(2)}`;
const secs = (x: number) => (x >= 90 ? `${(x / 60).toFixed(1)} min` : `${Math.round(x)} s`);
const ktok = (x: number) => (x >= 1e6 ? `${(x / 1e6).toFixed(2)}M` : `${Math.round(x / 1000)}k`);

export function summarize(dir: string): string {
  const rows = readJsonl<Row>(join(dir, "results.jsonl"));
  const errors = readJsonl<ErrorRow>(join(dir, "errors.jsonl"));
  // A later success supersedes earlier error rows for the same (case, rep).
  const scored = new Set(rows.map((r) => `${r.prompt_id}\0${r.rep}`));
  const openErrors = errors.filter((e) => !scored.has(`${e.prompt_id}\0${e.rep}`));
  if (!rows.length) return "No results yet.\n";

  for (const r of rows) {
    for (const k of ["input_tokens", "output_tokens"] as const) {
      if (!(r.usage?.[k] > 0) && r.model !== "scripted") throw new Error(`${r.prompt_id} rep ${r.rep}: usage.${k} missing`);
    }
  }

  const models = [...new Set(rows.map((r) => r.model ?? "unknown"))];
  const cases = [...new Set(rows.map((r) => r.prompt_id))].sort();
  const tierOf = new Map(rows.map((r) => [r.prompt_id, r.tags[0] ?? "?"]));
  const tiers = ["easy", "medium", "hard"].filter((t) => [...tierOf.values()].includes(t));
  const reps = Math.max(...rows.map((r) => r.rep)) + 1;
  const cost = (r: Row) => costUsd(r.model, r.usage);
  const errorSpend = errors.reduce((s, e) => s + costUsd(e.model ?? models[0], e.usage), 0);

  const byCase = (sel: Row[], f: (r: Row) => number) => {
    const ids = [...new Set(sel.map((r) => r.prompt_id))];
    return ids.map((id) => mean(sel.filter((r) => r.prompt_id === id).map(f)));
  };
  const groups: [string, Row[]][] = [["All", rows], ...tiers.map((t) => [t[0]!.toUpperCase() + t.slice(1), rows.filter((r) => tierOf.get(r.prompt_id) === t)] as [string, Row[]])];

  const metric = (label: string, f: (r: Row) => number, withCI = false) =>
    `| ${label} | ${groups
      .map(([, sel]) => {
        const m = mean(byCase(sel, f));
        if (!withCI) return pct(m);
        const [lo, hi] = wilsonCI(byCase(sel, f));
        return `**${pct(m)}** (${pct(lo)}–${pct(hi)})`;
      })
      .join(" | ")} |`;
  const perRun = (label: string, f: (r: Row) => number, fmt: (x: number) => string, agg = median) =>
    `| ${label} | ${groups.map(([, sel]) => fmt(agg(sel.map(f)))).join(" | ")} |`;

  const specloopPasses = rows.filter((r) => r.grade.specloop_pass === 1);
  const falsePasses = specloopPasses.filter((r) => r.grade.ref_pass === 0);
  const specloopFails = rows.filter((r) => r.grade.specloop_pass === 0);
  const falseFails = specloopFails.filter((r) => r.grade.ref_pass === 1);
  const totalCost = rows.reduce((s, r) => s + cost(r), 0) + errorSpend;

  const out: string[] = [];
  out.push(`Model: ${models.join(", ")}. ${cases.length} cases × ${reps} rep${reps === 1 ? "" : "s"} = ${rows.length} scored runs` +
    (openErrors.length ? `, ${openErrors.length} failed to run (${[...new Set(openErrors.map((e) => e.failure_class))].join(", ")})` : "") + ".");
  if (rows.some((r) => r.backend === "claude-code")) {
    out.push("");
    out.push(
      "Ran in Claude Code on a Claude subscription (`--backend claude-code`). Costs are what the tokens would cost at API list " +
        "prices, not what was billed, and they price cache writes as 5-minute writes, where Claude Code writes 1-hour ones (2× instead of 1.25×). " +
        "Compare with an API variant only for that reason.",
    );
  }
  out.push("");
  out.push(`| | ${groups.map(([g, sel]) => `${g} (${new Set(sel.map((r) => r.prompt_id)).size})`).join(" | ")} |`);
  out.push(`|---|${groups.map(() => "---").join("|")}|`);
  out.push(metric("Hidden reference tests all pass", (r) => r.grade.ref_pass, true));
  out.push(metric("specloop reports PASSED", (r) => r.grade.specloop_pass));
  out.push(metric("False pass (of all runs)", (r) => r.grade.false_pass));
  out.push(metric("Acceptance reference tests pass", (r) => r.grade.ref_acc));
  out.push(metric("Reference tests passed", (r) => r.grade.ref_frac));
  out.push(metric("Test agent's tests valid", (r) => r.grade.test_valid));
  out.push(metric("Mutants caught", (r) => r.grade.mutation));
  out.push(metric("Exports documented (constitution II)", (r) => r.grade.const_docs));
  out.push(metric("Test files quote their clause (constitution III)", (r) => r.grade.const_quote));
  out.push(perRun("Cost per run (median)", cost, usd));
  out.push(perRun("Time per run (median)", (r) => r.latency_s, secs));
  out.push(perRun("Tokens per run (median, in + out)", (r) => r.usage.input_tokens + r.usage.cache_read_input_tokens + r.usage.cache_creation_input_tokens + r.usage.output_tokens, ktok));
  out.push(perRun("Builder iterations (mean)", (r) => r.iterations, (x) => x.toFixed(1), mean));
  out.push("");
  const refusals = rows.filter((r) => r.specloop_status === "agent-stopped").length;
  out.push(`Ranges in brackets are 95% Wilson intervals, counting each case as one trial. ` +
    (refusals ? `${refusals} run(s) stopped on a model refusal and count as failures. ` : "") +
    `Of ${specloopPasses.length} runs specloop reported PASSED, ${falsePasses.length} failed hidden reference tests (false passes). ` +
    `Of ${specloopFails.length} runs it did not pass, ${falseFails.length} had code that passes every reference test (false fails). ` +
    `Total spend ${usd(totalCost)}` + (errorSpend > 0 ? `, including ${usd(errorSpend)} on runs that failed` : "") + ".");
  out.push("");
  out.push("| Case | Tier | Ref pass | specloop | False pass | Ref tests | Tests valid | Mutants | Docs (II) | Quotes (III) | Cost | Time |");
  out.push("|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const id of cases) {
    const sel = rows.filter((r) => r.prompt_id === id);
    const frac = (f: (r: Row) => number) => `${sel.filter((r) => f(r) === 1).length}/${sel.length}`;
    out.push(
      `| ${id} | ${tierOf.get(id)} | ${frac((r) => r.grade.ref_pass)} | ${frac((r) => r.grade.specloop_pass)} | ${frac((r) => r.grade.false_pass)} | ` +
        `${pct(mean(sel.map((r) => r.grade.ref_frac)))} | ${pct(mean(sel.map((r) => r.grade.test_valid)))} | ${pct(mean(sel.map((r) => r.grade.mutation)))} | ` +
        `${pct(mean(sel.map((r) => r.grade.const_docs)))} | ${pct(mean(sel.map((r) => r.grade.const_quote)))} | ` +
        `${usd(median(sel.map(cost)))} | ${secs(median(sel.map((r) => r.latency_s)))} |`,
    );
  }
  return out.join("\n") + "\n";
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [dir, flag, file] = process.argv.slice(2);
  if (!dir) {
    console.error("usage: tsx src/summarize.ts <flow>/<variant> [--out FILE]");
    process.exit(2);
  }
  const md = summarize(dir);
  if (flag === "--out" && file) writeFileSync(file, md);
  else process.stdout.write(md);
}
