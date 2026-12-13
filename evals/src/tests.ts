import type { VitestReport } from "@specloop/core";
import { typescriptVitest, type Toolchain } from "@specloop/agents";
import { Sandbox, type Executor } from "@specloop/sandbox";

export interface TestOutcome {
  file: string;
  name: string;
  status: "passed" | "failed" | "skipped";
  failure?: string;
}

export interface TestRun {
  /** False when no report was produced (timeout, crash): every test should count as failed. */
  reported: boolean;
  timedOut: boolean;
  tests: TestOutcome[];
  /** Test files that failed to load, with the error. */
  loadErrors: { file: string; message: string }[];
  output?: string;
}

const short = (s: string) => s.split("\n").filter((l) => !/^\s+at\s/.test(l)).slice(0, 4).join("\n").slice(0, 600);

/** Run the given files (src/… and tests/…) with the toolchain's verify command in a fresh sandbox. */
export async function runTests(
  executor: Executor,
  files: Record<string, string>,
  toolchain: Toolchain = typescriptVitest,
  timeoutMs = 180_000,
): Promise<TestRun> {
  const sb = await Sandbox.create(executor, "specloop-eval-");
  try {
    for (const [path, content] of Object.entries({ ...toolchain.seed, ...files })) await sb.workspace.write(path, content);
    const r = await sb.exec(toolchain.verify.command, timeoutMs);
    const raw = await sb.workspace.read(toolchain.verify.reportFile).catch(() => undefined);
    if (!raw) return { reported: false, timedOut: r.timedOut, tests: [], loadErrors: [], output: (r.stderr || r.stdout).slice(0, 2000) };
    const report = JSON.parse(raw) as VitestReport;
    const tests: TestOutcome[] = [];
    const loadErrors: TestRun["loadErrors"] = [];
    for (const f of report.testResults) {
      const file = f.name.slice(f.name.lastIndexOf("/tests/") + 1);
      if (f.assertionResults.length === 0 && f.status === "failed") loadErrors.push({ file, message: short(f.message ?? "") });
      for (const a of f.assertionResults) {
        const status = a.status === "passed" ? "passed" : a.status === "failed" ? "failed" : "skipped";
        tests.push({
          file,
          name: a.fullName,
          status,
          ...(status === "failed" ? { failure: short((a.failureMessages ?? []).join("\n")) } : {}),
        });
      }
    }
    return { reported: true, timedOut: r.timedOut, tests, loadErrors };
  } finally {
    await sb.dispose();
  }
}
