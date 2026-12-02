import { fileURLToPath } from "node:url";
/**
 * Talks to the bundled server over stdio with the official MCP client, the way
 * Claude Code does. Needs `pnpm build` first and network access to the testnet.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const BIN = fileURLToPath(new URL("../dist/purser.mjs", import.meta.url));

async function connect(env: Record<string, string> = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [BIN, "mcp"],
    env: { ...(process.env as Record<string, string>), PURSER_HOME: mkdtempSync(join(tmpdir(), "qg-")), ...env },
    stderr: "pipe",
  });
  const client = new Client({ name: "purser-test", version: "0.0.0" });
  await client.connect(transport);
  return client;
}

test("lists the Purser tools with schemas and instructions", async () => {
  const client = await connect();
  try {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      "check_transaction",
      "fetch_paid",
      "guard_status",
      "list_payees",
      "list_payments",
      "pay",
      "read_owner_messages",
      "request_approval",
      "send_note",
      "sign_message",
      "verify_message",
    ]);
    const pay = tools.find((t) => t.name === "pay")!;
    assert.deepEqual([...(pay.inputSchema.required ?? [])].sort(), ["amount_qor", "payee", "purpose"]);
    assert.equal(pay.annotations?.destructiveHint, true);
    assert.match(client.getInstructions() ?? "", /read_owner_messages/);
  } finally {
    await client.close();
  }
});

test("explains a real hybrid-signed testnet transaction", async () => {
  const client = await connect();
  try {
    const r: any = await client.callTool({ name: "check_transaction", arguments: { hash: "4DC00A81B818FE903134017E950051713237795EAF29D1F1F55640481F16F48C" } });
    assert.equal(r.isError, undefined);
    assert.match(r.content[0].text, /ML-DSA-87, verified by QoreChain/);
  } finally {
    await client.close();
  }
});

test("without agent keys, wallet tools fail with a clear next step", async () => {
  const client = await connect();
  try {
    const r: any = await client.callTool({ name: "guard_status", arguments: {} });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /purser init/);
  } finally {
    await client.close();
  }
});

test("rejects malformed arguments before doing anything", async () => {
  const client = await connect();
  try {
    const r: any = await client.callTool({ name: "pay", arguments: { payee: "x", amount_qor: "-1", purpose: "test" } });
    assert.equal(r.isError, true);
  } finally {
    await client.close();
  }
});

test("serves the same tools over Streamable HTTP, localhost only", async () => {
  const { spawn } = await import("node:child_process");
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const port = 40000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [BIN, "mcp", "--http", "--port", String(port)], {
    env: { ...(process.env as Record<string, string>), PURSER_HOME: mkdtempSync(join(tmpdir(), "pr-")) },
    stdio: ["ignore", "ignore", "pipe"],
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("server did not start")), 15000);
      child.stderr!.on("data", (d) => /on http:/.test(String(d)) && (clearTimeout(t), resolve()));
    });
    const client = new Client({ name: "purser-http-test", version: "0.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
    const { tools } = await client.listTools();
    assert.ok(tools.some((t) => t.name === "pay") && tools.some((t) => t.name === "request_approval"));
    const r: any = await client.callTool({ name: "check_transaction", arguments: { hash: "4DC00A81B818FE903134017E950051713237795EAF29D1F1F55640481F16F48C" } });
    assert.match(r.content[0].text, /ML-DSA-87, verified by QoreChain/);
    await client.close();
    // A forged Host header (DNS rebinding) is refused.
    const bad = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", headers: { host: "evil.example", "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" });
    assert.notEqual(bad.status, 200);
  } finally {
    child.kill();
  }
});
