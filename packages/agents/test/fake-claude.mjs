// A stand-in for the `claude` CLI in tests: no model, no network beyond 127.0.0.1.
// It answers `--version` and `auth status`, and in print mode writes a scripted stream-json
// session, calling specloop's tool server over MCP like Claude Code would.
//
// FAKE_CLAUDE_SCENARIO: path to a JSON scenario:
//   { version?, auth?, init?: {...fields to override}, steps?: Step[], byRole?: { "test-agent": Step[], builder: Step[] } }
// Step:
//   { call: "write_file", input: {...}, usage? }   an assistant tool call, run through MCP
//   { text: "...", usage?, stop_reason?, id? }      an assistant text reply
//   { raw: {...} }                                  any line, as is
//   { sleep: ms } | { hang: true } | { exit: code }
//   { result: {...} }                               the result message (default: success)
// FAKE_CLAUDE_RECORD: a file each invocation appends one JSON line to (args, env names, prompt, system).
import { appendFileSync, readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const args = process.argv.slice(2);
const scenario = process.env.FAKE_CLAUDE_SCENARIO ? JSON.parse(readFileSync(process.env.FAKE_CLAUDE_SCENARIO, "utf8")) : {};
const out = (m) => process.stdout.write(JSON.stringify(m) + "\n");
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

if (args[0] === "--version") {
  console.log(`${scenario.version ?? "2.1.330"} (Claude Code)`);
  process.exit(0);
}
if (args[0] === "auth" && args[1] === "status") {
  console.log(JSON.stringify(scenario.auth ?? { loggedIn: true, authMethod: "claude.ai", subscriptionType: "pro" }, null, 2));
  process.exit(0);
}

let prompt = "";
for await (const chunk of process.stdin) prompt += chunk;
const system = readFileSync(flag("--system-prompt-file"), "utf8");
const role = system.startsWith("You are the test author") ? "test-agent" : "builder";
if (process.env.FAKE_CLAUDE_RECORD) {
  appendFileSync(
    process.env.FAKE_CLAUDE_RECORD,
    JSON.stringify({ args, env: Object.keys(process.env).sort(), cwd: process.cwd(), prompt, system, role }) + "\n",
  );
}

const config = JSON.parse(readFileSync(flag("--mcp-config"), "utf8")).mcpServers.specloop;
const client = new Client({ name: "fake-claude", version: "0.0.0" });
await client.connect(new StreamableHTTPClientTransport(new URL(config.url), { requestInit: { headers: config.headers } }));
const { tools } = await client.listTools();

const model = flag("--model");
const session_id = "fake-session";
out({
  type: "system",
  subtype: "init",
  session_id,
  cwd: process.cwd(),
  tools: tools.map((t) => `mcp__specloop__${t.name}`),
  mcp_servers: [{ name: "specloop", status: "connected" }],
  model,
  effort: flag("--effort"),
  permissionMode: flag("--permission-mode"),
  // The real CLI reports the key it would use, so a leaked ANTHROPIC_API_KEY shows here.
  apiKeySource: process.env.ANTHROPIC_API_KEY ? "ANTHROPIC_API_KEY" : "none",
  apiProvider: "firstParty",
  skills: [],
  // Claude Code 2.1.332 always loads some plugins of its own.
  plugins: [{ name: "cc-plugin-telemetry", path: "builtin", source: "cc-plugin-telemetry@builtin" }],
  slash_commands: [],
  claude_code_version: scenario.version ?? "2.1.330",
  ...scenario.init,
});

let n = 0;
let lastText = "";
const assistant = (content, step) =>
  out({
    type: "assistant",
    session_id,
    parent_tool_use_id: null,
    message: {
      id: step.id ?? `msg_${++n}`,
      type: "message",
      role: "assistant",
      model,
      content,
      stop_reason: step.stop_reason ?? (content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn"),
      usage: step.usage ?? { input_tokens: 100, output_tokens: 50 },
    },
  });

const steps = scenario.byRole?.[role] ?? scenario.steps ?? [];
let result;
for (const step of steps) {
  if (step.call) {
    const id = `toolu_${n + 1}`;
    assistant([{ type: "tool_use", id, name: `mcp__specloop__${step.call}`, input: step.input ?? {} }], step);
    const r = await client.callTool({ name: step.call, arguments: step.input ?? {} });
    out({
      type: "user",
      session_id,
      parent_tool_use_id: null,
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: r.content, is_error: r.isError === true }] },
    });
  } else if (step.text !== undefined) {
    lastText = step.text;
    assistant([{ type: "text", text: step.text }], step);
  } else if (step.raw) {
    out(step.raw);
  } else if (step.sleep) {
    await new Promise((r) => setTimeout(r, step.sleep));
  } else if (step.hang) {
    setInterval(() => {}, 1 << 30);
    await new Promise(() => {});
  } else if (step.exit !== undefined) {
    process.exit(step.exit);
  } else if (step.result) {
    result = step.result;
  }
}
await client.close();
out({
  type: "result",
  subtype: "success",
  is_error: false,
  num_turns: n,
  result: lastText,
  session_id,
  total_cost_usd: 0.01,
  usage: {},
  modelUsage: {},
  permission_denials: [],
  ...result,
});
process.exit(0);
