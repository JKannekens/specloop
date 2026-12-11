import { afterEach, describe, expect, it } from "vitest";
import { DockerExecutor, Sandbox } from "../src/index.js";

// Needs Docker and the runner image: pnpm --filter @specloop/sandbox image
// Runs only when SPECLOOP_DOCKER=1 (set in CI's docker job).
const enabled = process.env.SPECLOOP_DOCKER === "1";

const cleanup: Sandbox[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((s) => s.dispose()));
});
const make = async () => {
  const s = await Sandbox.create(new DockerExecutor());
  cleanup.push(s);
  return s;
};

describe.runIf(enabled)("DockerExecutor (real containers)", () => {
  it("runs vitest on workspace files and writes results back to the host", async () => {
    const s = await make();
    await s.workspace.write("package.json", '{"type":"module"}');
    await s.workspace.write("src/add.ts", "export const add = (a: number, b: number) => a + b;");
    await s.workspace.write(
      "tests/add.test.ts",
      'import { it, expect } from "vitest";\nimport { add } from "../src/add.js";\nit("US1-AS1: adds", () => expect(add(2, 3)).toBe(5));\n',
    );
    const r = await s.exec("npx vitest run tests --reporter=json --outputFile=.specloop/report.json", 120_000);
    expect(r.code, r.stderr).toBe(0);
    const report = JSON.parse(await s.workspace.read(".specloop/report.json"));
    expect(report.numPassedTests).toBe(1);
  }, 150_000);

  it("has no network access", async () => {
    const s = await make();
    const r = await s.exec(
      `node -e "fetch('https://example.com').then(() => process.exit(0), () => process.exit(7))"`,
      60_000,
    );
    expect(r.code).toBe(7);
  }, 90_000);

  it("cannot write outside the workspace", async () => {
    const s = await make();
    const r = await s.exec("touch /etc/evil 2>&1; echo code=$?", 60_000);
    expect(r.stdout).toMatch(/code=[1-9]/);
  }, 90_000);

  it("kills containers that run past the timeout", async () => {
    const s = await make();
    const r = await s.exec("sleep 60", 3_000);
    expect(r.timedOut).toBe(true);
    expect(r.durationMs).toBeLessThan(20_000);
  }, 90_000);
});
