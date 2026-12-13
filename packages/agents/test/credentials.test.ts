import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ClaudeLLM, claudeCredentialSource } from "../src/index.js";

const VARS = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_PROFILE", "ANTHROPIC_CONFIG_DIR", "ANTHROPIC_BASE_URL"];
let saved: Record<string, string | undefined>;
let dir: string;
let server: Server | undefined;

beforeEach(async () => {
  saved = Object.fromEntries(VARS.map((k) => [k, process.env[k]]));
  VARS.forEach((k) => delete process.env[k]);
  dir = await mkdtemp(join(tmpdir(), "specloop-ant-"));
  process.env.ANTHROPIC_CONFIG_DIR = dir;
});
afterEach(async () => {
  for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
  await rm(dir, { recursive: true, force: true });
});

/** What `ant auth login` leaves behind: a profile config plus its OAuth credentials. */
async function fakeAntLogin(baseUrl: string) {
  await mkdir(join(dir, "configs"), { recursive: true });
  await mkdir(join(dir, "credentials"), { recursive: true });
  await writeFile(
    join(dir, "configs", "default.json"),
    JSON.stringify({ version: "1.0", base_url: baseUrl, workspace_id: "wrkspc_test", authentication: { type: "user_oauth" } }),
  );
  await writeFile(
    join(dir, "credentials", "default.json"),
    JSON.stringify({ version: "1.0", type: "oauth_token", access_token: "tok-from-ant-login", expires_at: Math.floor(Date.now() / 1000) + 3600 }),
    { mode: 0o600 }, // like the real CLI: the SDK refuses credentials others can read
  );
}

/** A local stand-in for the Messages API that records request headers and streams a tiny reply. */
async function fakeApi(): Promise<{ url: string; headers: IncomingHttpHeaders[] }> {
  const headers: IncomingHttpHeaders[] = [];
  server = createServer((req, res) => {
    headers.push(req.headers);
    req.resume();
    req.on("end", () => {
      const send = (event: string, data: object) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      res.writeHead(200, { "content-type": "text/event-stream" });
      send("message_start", {
        type: "message_start",
        message: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 0, cache_read_input_tokens: 300, cache_creation_input_tokens: 40 } },
      });
      send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
      send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } });
      send("content_block_stop", { type: "content_block_stop", index: 0 });
      send("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
      send("message_stop", { type: "message_stop" });
      res.end();
    });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
  return { url: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, headers };
}

/**
 * A login whose access token has expired, plus a stand-in for the API whose token endpoint rotates
 * refresh tokens the way the real one does: each refresh token works once.
 */
async function expiredLoginWithRotatingTokens(): Promise<{ refreshes: () => number; auth: string[] }> {
  let current = "rt-1";
  let refreshes = 0;
  const auth: string[] = [];
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      if (req.url?.startsWith("/v1/oauth/token")) {
        refreshes++;
        const sent = (JSON.parse(body) as { refresh_token: string }).refresh_token;
        if (sent !== current) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "invalid_grant", error_description: "Refresh token not found or invalid" }));
          return;
        }
        current = `rt-${refreshes + 1}`;
        // Answer slowly so concurrent refreshes overlap, as they do against the real endpoint.
        setTimeout(() => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ access_token: `tok-${refreshes}`, refresh_token: current, expires_in: 3600, token_type: "Bearer" }));
        }, 50);
        return;
      }
      auth.push(String(req.headers.authorization));
      const send = (event: string, data: object) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      res.writeHead(200, { "content-type": "text/event-stream" });
      send("message_start", {
        type: "message_start",
        message: { id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 0 } },
      });
      send("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } });
      send("message_stop", { type: "message_stop" });
      res.end();
    });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
  const url = `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  await mkdir(join(dir, "configs"), { recursive: true });
  await mkdir(join(dir, "credentials"), { recursive: true });
  await writeFile(
    join(dir, "configs", "default.json"),
    JSON.stringify({ version: "1.0", base_url: url, authentication: { type: "user_oauth", client_id: "test-client" } }),
  );
  await writeFile(
    join(dir, "credentials", "default.json"),
    JSON.stringify({ version: "1.0", type: "oauth_token", access_token: "tok-expired", refresh_token: "rt-1", expires_at: Math.floor(Date.now() / 1000) - 60 }),
    { mode: 0o600 },
  );
  return { refreshes: () => refreshes, auth };
}

describe("claudeCredentialSource", () => {
  it("finds nothing when there is no key, token or login", async () => {
    expect(await claudeCredentialSource()).toBeNull();
  });

  it("detects an `ant auth login` profile", async () => {
    await fakeAntLogin("http://127.0.0.1:1");
    expect(await claudeCredentialSource()).toBe("ant-profile");
  });

  it("follows the SDK's precedence: API key, then auth token, then profile", async () => {
    await fakeAntLogin("http://127.0.0.1:1");
    process.env.ANTHROPIC_AUTH_TOKEN = "t";
    expect(await claudeCredentialSource()).toBe("auth-token");
    process.env.ANTHROPIC_API_KEY = "k";
    expect(await claudeCredentialSource()).toBe("api-key");
  });
});

describe("ClaudeLLM", () => {
  it("authenticates with the `ant auth login` token when no API key is set", async () => {
    const api = await fakeApi();
    await fakeAntLogin(api.url);
    const res = await new ClaudeLLM().complete({ system: "s", messages: [{ role: "user", content: "hi" }], tools: [] });

    expect(res.content).toEqual([expect.objectContaining({ type: "text", text: "hi" })]);
    expect(res.stop_reason).toBe("end_turn");
    expect(res.model).toBe("claude-opus-5-5");
    expect(res.usage).toEqual({ input_tokens: 345, output_tokens: 1, cache_read_input_tokens: 300, cache_creation_input_tokens: 40 });
    expect(api.headers).toHaveLength(1);
    expect(api.headers[0]!.authorization).toBe("Bearer tok-from-ant-login");
    expect(api.headers[0]!["anthropic-workspace-id"]).toBe("wrkspc_test");
  });

  it("refreshes an expired login once when several ClaudeLLMs call at the same time", async () => {
    const api = await expiredLoginWithRotatingTokens();
    const req = { system: "s", messages: [{ role: "user" as const, content: "hi" }], tools: [] };
    const results = await Promise.allSettled([1, 2, 3].map(() => new ClaudeLLM().complete(req)));

    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
    expect(api.refreshes()).toBe(1);
    expect(api.auth).toEqual(["Bearer tok-1", "Bearer tok-1", "Bearer tok-1"]);
  });

  it("aborts an in-flight request when the signal fires", async () => {
    let requests = 0;
    let closed!: () => void;
    const disconnected = new Promise<void>((r) => (closed = r));
    // An API that accepts the request and never answers, like a long generation.
    server = createServer((req, res) => {
      requests++;
      req.resume();
      res.on("close", () => closed());
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
    process.env.ANTHROPIC_API_KEY = "sk-test";
    process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const stop = new AbortController();
    const call = new ClaudeLLM().complete({ system: "s", messages: [{ role: "user", content: "hi" }], tools: [] }, { signal: stop.signal });
    await new Promise((r) => setTimeout(r, 100));
    stop.abort();

    await expect(call).rejects.toThrow();
    await disconnected; // the HTTP request was dropped, not left running
    expect(requests).toBe(1); // and not retried
    server.closeAllConnections();
  });

  it("uses ANTHROPIC_API_KEY instead when it is set", async () => {
    const api = await fakeApi();
    await fakeAntLogin(api.url);
    process.env.ANTHROPIC_API_KEY = "sk-test";
    process.env.ANTHROPIC_BASE_URL = api.url;
    await new ClaudeLLM().complete({ system: "s", messages: [{ role: "user", content: "hi" }], tools: [] });
    // SDK 1.20 sends API keys as a bearer token too; the login's token and workspace are not used.
    expect(api.headers[0]!.authorization).toBe("Bearer sk-test");
    expect(api.headers[0]!["anthropic-workspace-id"]).toBeUndefined();
  });
});
