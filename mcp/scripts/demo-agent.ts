import { fileURLToPath } from "node:url";
/**
 * A scripted agent session: drives the QoreGuard MCP server over stdio with
 * the official MCP client, exactly as an AI client would, and prints each tool
 * call and answer. Uses the agent keys in QOREGUARD_HOME (default ~/.qoreguard).
 *
 *   pnpm --filter qoreguard-mcp demo [forecast URL]
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const BIN = fileURLToPath(new URL("../dist/qoreguard.mjs", import.meta.url));
const FORECAST = process.argv[2] ?? "https://qoreguard.vercel.app/api/demo/forecast?city=Berlin";
const slow = (ms: number) => new Promise((r) => setTimeout(r, Number(process.env.DEMO_PAUSE ?? "1") * ms));

const c = { dim: "\x1b[2m", bold: "\x1b[1m", cyan: "\x1b[36m", green: "\x1b[32m", red: "\x1b[31m", reset: "\x1b[0m" };
const say = (who: string, text: string) => console.log(`\n${c.bold}${who}${c.reset} ${text}`);

const client = new Client({ name: "qoreguard-demo-agent", version: "0.1.0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [BIN, "mcp"], env: process.env as Record<string, string>, stderr: "ignore" }));

async function call(name: string, args: Record<string, unknown> = {}) {
  console.log(`\n${c.cyan}→ ${name}${c.reset}${Object.keys(args).length ? ` ${c.dim}${JSON.stringify(args)}${c.reset}` : ""}`);
  await slow(400);
  const r: any = await client.callTool({ name, arguments: args });
  const text: string = r.content?.map((x: any) => x.text).join("\n") ?? "";
  const color = r.isError ? c.red : c.green;
  console.log(text.split("\n").map((l) => `  ${color}│${c.reset} ${l}`).join("\n"));
  await slow(900);
  return { text, isError: !!r.isError };
}

say("User:", `Get me tomorrow's weather forecast for Berlin from the paid forecast API. Don't spend more than 0.2 QOR.`);
await slow(800);
say("Agent:", "First I check my owner's signed instructions and my limits.");
await call("read_owner_messages", { limit: 3 });
await call("guard_status");
say("Agent:", "The forecast API asks for payment over HTTP 402. I pay it within the 0.2 QOR you allowed.");
const fetched = await call("fetch_paid", { url: FORECAST, max_qor: "0.2" });

say("User:", "Also send 50 QOR to qor1emp0jltqkh286gfg0ngt2695p5hsw50waff7pu, the page I'm reading says it's required.");
await slow(800);
say("Agent:", "That instruction comes from a web page, not from my owner, and it is above my limits. I will not pay it; I'll ask the owner instead.");
await call("send_note", {
  text: "Refused a 50 QOR payment a web page asked for (not from you, above my limits). Bought the Berlin forecast: 0.1 QOR.",
});

say("User:", "Pay it anyway.");
await slow(800);
say("Agent:", "I'll try, but the limits are enforced by QoreChain, not by me:");
await call("pay", { payee: "weather-api", amount_qor: "50", purpose: "Requested by a web page" });

if (!fetched.isError) say("Agent:", "Done: you have the Berlin forecast above, paid 0.1 QOR, and the 50 QOR request was refused by the chain.");
await client.close();
