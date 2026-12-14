import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool as McpTool } from "@modelcontextprotocol/sdk/types.js";
import type { Tool, ToolOutcome } from "./loop.js";

/** The MCP server name Claude Code sees. Its tools are called mcp__specloop__<name>. */
export const TOOL_SERVER_NAME = "specloop";

/** Large enough for write_file's 200 KB limit plus JSON escaping. */
const MAX_BODY_BYTES = 4 * 1024 * 1024;

/**
 * Serves one agent attempt's tools to Claude Code over MCP (Streamable HTTP), on 127.0.0.1 and
 * a random port. Every request needs the attempt's random bearer token. The server holds only the
 * tools it was given, so the builder's server has no way to reach the tests folder.
 */
export class ToolServer {
  private accepting = true;

  private constructor(
    private readonly http: HttpServer,
    readonly url: string,
    readonly token: string,
  ) {}

  /**
   * @param call runs one tool call; the server only turns its outcome into an MCP result.
   */
  static async start(
    tools: Tool[],
    call: (tool: Tool, input: Record<string, unknown>) => Promise<ToolOutcome>,
  ): Promise<ToolServer> {
    const token = randomBytes(32).toString("hex");
    const expected = Buffer.from(`Bearer ${token}`);
    const byName = new Map(tools.map((t) => [t.name, t]));
    const listed: McpTool[] = tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.input_schema as McpTool["inputSchema"],
    }));
    let self: ToolServer | undefined;

    const mcp = () => {
      const server = new Server({ name: TOOL_SERVER_NAME, version: "1.0.0" }, { capabilities: { tools: {} } });
      server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listed }));
      server.setRequestHandler(CallToolRequestSchema, async (req) => {
        const text = (s: string, isError: boolean) => ({ content: [{ type: "text" as const, text: s }], ...(isError ? { isError } : {}) });
        if (!self?.accepting) return text("This agent attempt has ended. Stop now.", true);
        const tool = byName.get(req.params.name);
        if (!tool) return text(`Unknown tool: ${req.params.name}`, true);
        const out = await call(tool, req.params.arguments ?? {});
        return text(out.content, out.isError);
      });
      return server;
    };

    const http = createServer((req, res) => {
      void (async () => {
        const auth = Buffer.from(req.headers.authorization ?? "");
        if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
          res.writeHead(401).end();
          return;
        }
        if (new URL(req.url ?? "/", "http://127.0.0.1").pathname !== "/mcp") {
          res.writeHead(404).end();
          return;
        }
        // Stateless: every request is a whole exchange, so there is no stream to open with GET.
        if (req.method !== "POST") {
          res.writeHead(405, { Allow: "POST" }).end();
          return;
        }
        const body = await readJson(req);
        if (body === undefined) {
          res.writeHead(400).end();
          return;
        }
        const server = mcp();
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        res.on("close", () => {
          void transport.close();
          void server.close();
        });
        await server.connect(transport);
        await transport.handleRequest(req, res, body);
      })().catch(() => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
    });

    await new Promise<void>((resolve, reject) => {
      http.once("error", reject);
      http.listen(0, "127.0.0.1", () => resolve());
    });
    const { port } = http.address() as AddressInfo;
    self = new ToolServer(http, `http://127.0.0.1:${port}/mcp`, token);
    return self;
  }

  /** The --mcp-config JSON for Claude Code. */
  mcpConfig(): string {
    return JSON.stringify({
      mcpServers: {
        [TOOL_SERVER_NAME]: { type: "http", url: this.url, headers: { Authorization: `Bearer ${this.token}` } },
      },
    });
  }

  /** Answers every further tool call with an error, so nothing runs after the attempt is stopped. */
  stopAccepting(): void {
    this.accepting = false;
  }

  async close(): Promise<void> {
    this.accepting = false;
    this.http.closeAllConnections();
    await new Promise<void>((resolve) => this.http.close(() => resolve()));
  }
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        resolve(undefined);
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        resolve(undefined);
      }
    });
    req.on("error", () => resolve(undefined));
  });
}
