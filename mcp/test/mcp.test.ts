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

const BIN = fileURLToPath(new URL("../dist/qoreguard.mjs", import.meta.url));

async function connect(env: Record<string, string> = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [BIN, "mcp"],
    env: { ...(process.env as Record<string, string>), QOREGUARD_HOME: mkdtempSync(join(tmpdir(), "qg-")), ...env },
    stderr: "pipe",
  });
  const client = new Client({ name: "qoreguard-test", version: "0.0.0" });
  await client.connect(transport);
  return client;
}

test("lists the QoreGuard tools with schemas and instructions", async () => {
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
    assert.match(r.content[0].text, /qoreguard init/);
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
