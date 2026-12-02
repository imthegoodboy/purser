/**
 * Purser MCP over Streamable HTTP, for clients and agent frameworks that
 * connect to an MCP server by URL instead of starting it (stdio).
 *
 *   purser mcp --http [--port 3333] [--host 127.0.0.1]
 *
 * Stateless: every POST /mcp gets a fresh server bound to the same agent.
 * Bound to localhost by default with DNS-rebinding protection; binding to any
 * other interface requires PURSER_MCP_TOKEN (sent as "Authorization: Bearer …").
 */
import { createServer, type IncomingMessage } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { buildServer, createContext } from "./server.ts";
import { VERSION } from "./version.ts";

const MAX_BODY = 1_000_000;

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined);
      } catch {
        reject(new Error("request body is not JSON"));
      }
    });
    req.on("error", reject);
  });
}

const sameSecret = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export async function runHttp(opts: { port: number; host: string; token?: string }) {
  const local = opts.host === "127.0.0.1" || opts.host === "localhost" || opts.host === "::1";
  if (!local && !opts.token) throw new Error("set PURSER_MCP_TOKEN to serve MCP beyond localhost");
  const ctx = createContext();
  const allowedHosts = local ? [`127.0.0.1:${opts.port}`, `localhost:${opts.port}`, `[::1]:${opts.port}`] : undefined;

  const http = createServer(async (req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    if (path === "/health") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true, name: "purser", version: VERSION }));
      return;
    }
    if (path !== "/mcp") {
      res.writeHead(404).end();
      return;
    }
    if (opts.token && !sameSecret(String(req.headers.authorization ?? ""), `Bearer ${opts.token}`)) {
      res.writeHead(401, { "www-authenticate": "Bearer" }).end();
      return;
    }
    if (req.method !== "POST") {
      // Stateless server: no session to stream to or delete.
      res.writeHead(405, { allow: "POST" }).end();
      return;
    }
    try {
      const body = await readJson(req);
      const server = buildServer(ctx);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
        enableDnsRebindingProtection: local,
        allowedHosts,
      });
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (e) {
      if (!res.headersSent) res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32700, message: (e as Error).message }, id: null }));
    }
  });
  await new Promise<void>((resolve) => http.listen(opts.port, opts.host, resolve));
  console.error(`purser MCP server ${VERSION} on http://${opts.host}:${opts.port}/mcp (qorechain-diana testnet)`);
  return http;
}
