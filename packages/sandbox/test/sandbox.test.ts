import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DockerExecutor, LocalExecutor, PathEscapeError, Sandbox, Workspace } from "../src/index.js";

const deps = join(__dirname, "..");
const cleanup: Sandbox[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((s) => s.dispose()));
});
const make = async () => {
  const s = await Sandbox.create(new LocalExecutor(deps));
  cleanup.push(s);
  return s;
};

describe("Workspace", () => {
  it("writes, reads and lists files", async () => {
    const { workspace: ws } = await make();
    await ws.write("src/a.ts", "export const a = 1;");
    await ws.write("tests/a.test.ts", "x");
    expect(await ws.read("src/a.ts")).toBe("export const a = 1;");
    expect(await ws.list()).toEqual(["src/a.ts", "tests/a.test.ts"]);
    expect(await ws.list("src")).toEqual(["src/a.ts"]);
  });

  it.each(["../x", "/etc/passwd", "src/../../x", "node_modules/vitest/index.js", ""])(
    "refuses unsafe path %j",
    async (p) => {
      const { workspace: ws } = await make();
      await expect(ws.write(p, "x")).rejects.toBeInstanceOf(PathEscapeError);
    },
  );

  it("refuses to write through a symlink planted by a command", async () => {
    const s = await make();
    await s.exec("mkdir -p src && ln -s /tmp/outside-target src/evil.ts");
    await expect(s.workspace.write("src/evil.ts", "x")).rejects.toBeInstanceOf(PathEscapeError);
    await expect(s.workspace.read("src/evil.ts")).rejects.toBeInstanceOf(PathEscapeError);
  });

  it("refuses every path that goes through a symlinked folder", async () => {
    const s = await make();
    const outside = await make();
    await outside.workspace.write("secret.txt", "x");
    await s.exec(`ln -s '${outside.workspace.root}' docs && mkdir src && ln -s ../docs src/nested`);
    for (const p of ["docs/secret.txt", "src/nested/secret.txt"]) {
      await expect(s.workspace.read(p)).rejects.toBeInstanceOf(PathEscapeError);
      await expect(s.workspace.delete(p)).rejects.toBeInstanceOf(PathEscapeError);
    }
    await expect(s.workspace.write("docs/new.txt", "x")).rejects.toBeInstanceOf(PathEscapeError);
    await expect(s.workspace.write("docs/a/b.txt", "x")).rejects.toBeInstanceOf(PathEscapeError);
    await expect(s.workspace.list("docs")).rejects.toBeInstanceOf(PathEscapeError);
    expect(await s.workspace.list()).toEqual([]);
    expect(await outside.workspace.list()).toEqual(["secret.txt"]);
  });

  it("copies selected files between workspaces", async () => {
    const a = (await make()).workspace;
    const b = (await make()).workspace;
    await a.write("src/x.ts", "1");
    await a.write("tests/x.test.ts", "2");
    expect(await b.copyFrom(a, (f) => f.startsWith("src/"))).toEqual(["src/x.ts"]);
    expect(await b.list()).toEqual(["src/x.ts"]);
  });
});

describe("LocalExecutor", () => {
  it("runs commands in the workspace with a clean environment", async () => {
    process.env.SECRET_FOR_TEST = "leak";
    const s = await make();
    const r = await s.exec('pwd && echo "secret=$SECRET_FOR_TEST"');
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(s.workspace.root);
    expect(r.stdout).toContain("secret=\n");
  });

  it("kills commands that run past the timeout", async () => {
    const s = await make();
    const r = await s.exec("sleep 5", 300);
    expect(r.timedOut).toBe(true);
    expect(r.durationMs).toBeLessThan(3000);
  });

  it("can run vitest from the linked dependencies", async () => {
    const s = await make();
    await s.workspace.write("tests/ok.test.ts", 'import { it, expect } from "vitest"; it("works", () => expect(1).toBe(1));');
    const r = await s.exec("npx vitest run --reporter=dot", 60_000);
    expect(r.code).toBe(0);
  }, 60_000);
});

describe("DockerExecutor", () => {
  it("builds an isolated docker run command", () => {
    const args = new DockerExecutor().buildArgs("/tmp/ws", "npx vitest run", "specloop-abc");
    const joined = args.join(" ");
    expect(joined).toContain("--network none");
    expect(joined).toContain("--memory 1g");
    expect(joined).toContain("--pids-limit 256");
    expect(joined).toContain("--read-only");
    expect(joined).toContain("--cap-drop ALL");
    expect(joined).toContain("-v /tmp/ws:/work:rw");
    expect(args[args.indexOf("--user") + 1]).toMatch(/^\d+:\d+$/);
    expect(args.slice(-3)).toEqual(["sh", "-c", "ln -sfn /deps/node_modules node_modules && npx vitest run"]);
  });

  it("honours overrides", () => {
    const args = new DockerExecutor({ memory: "2g", image: "custom:1" }).buildArgs("/w", "true", "n");
    expect(args).toContain("2g");
    expect(args).toContain("custom:1");
  });
});
