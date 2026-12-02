/**
 * shots.ts - screenshot every page at desktop and phone width in Edge, and
 * fail on horizontal overflow or console errors. Read-only: no wallet.
 *
 *   pnpm dev            (in another terminal)
 *   pnpm shots          SHOTS_DIR=… to choose where the PNGs go
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";

const BASE = process.env.UI_BASE ?? "http://localhost:5173";
const SHOTS = process.env.SHOTS_DIR ?? "ui-shots";
/** A testnet owner with a linked agent key, for read-only console views. */
const OWNER = process.env.VIEW_OWNER ?? "qor1h5d6nx4gkqjg99mmsw7urlgq02aec3552x5894";
const AGENT = process.env.VIEW_AGENT ?? "0x51c8AC7083E9800AF4ECf1b70E44ab10D5bBa7Eb";
const INTENT = process.env.VIEW_INTENT;
const view = (path: string) => `${path}${path.includes("?") ? "&" : "?"}address=${OWNER}`;
const ONLY = process.env.ONLY?.split(",");

const PAGES: Array<[string, string, string?]> = [
  ["home", "/", "Latest agent payment"],
  ["how-it-works", "/how-it-works", "What stops them"],
  ["mcp", "/mcp", "Tools your agent gets"],
  ["notfound", "/nope", "404"],
  ["app-gate", "/app", "Look around first"],
  ["overview", view("/app"), "Recent payments"],
  ["agents", view("/app/agents"), "Allowed payees"],
  ["agent", view(`/app/agent/${AGENT}`), "Payments by this agent"],
  ["link", "/app/link", "Connect your wallet"],
  ["payments", view("/app/payments"), "Export CSV"],
  ...(INTENT ? ([["receipt", view(`/app/payments/${INTENT}`), "Verified by QoreChain"]] as Array<[string, string, string]>) : []),
  ["messages", view("/app/messages"), "Conversation"],
  ["approvals", view("/app/approvals"), "How approvals work"],
  ["alerts", view("/app/alerts"), "Open alerts"],
  ["merchants", "/app/merchants", "Check a payment"],
  ["verify", "/app/verify", "What is checked"],
  ...(process.env.VERIFY_Q ? ([["verify-result", `/app/verify?q=${process.env.VERIFY_Q}`, "Every check passed"]] as Array<[string, string, string]>) : []),
  ["status", "/app/status", "QoreChain testnet endpoints"],
];

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  const problems: string[] = [];
  try {
    for (const [width, height, tag] of [
      [1440, 900, "d"],
      [390, 844, "m"],
    ] as const) {
      const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: tag === "m" ? 2 : 1 });
      for (const [name, path, waitText] of PAGES) {
        if (ONLY && !ONLY.includes(name)) continue;
        const page = await ctx.newPage();
        const errors: string[] = [];
        // /verify tries the input as a QoreChain tx, an EVM tx and an id: the misses log 404/500 resource errors.
        page.on("console", (m) => m.type() === "error" && !(/verify/.test(path) && /Failed to load resource/.test(m.text())) && errors.push(m.text()));
        page.on("pageerror", (e) => errors.push(String(e)));
        await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
        if (waitText) await page.getByText(waitText).first().waitFor({ timeout: 30_000 }).catch(() => problems.push(`${tag} ${path}: "${waitText}" did not appear`));
        await page.waitForTimeout(2500);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        await page.screenshot({ path: join(SHOTS, `${tag}-${name}.png`), fullPage: true });
        if (overflow > 0) problems.push(`${tag} ${path}: horizontal overflow ${overflow}px`);
        for (const e of errors) problems.push(`${tag} ${path}: console error: ${e.slice(0, 300)}`);
        console.log(`${tag} ${name}: overflow ${overflow}px, ${errors.length} console errors`);
        await page.close();
      }
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
  if (problems.length) {
    console.log(`\n${problems.join("\n")}`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
