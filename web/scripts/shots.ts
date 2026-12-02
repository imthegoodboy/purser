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
const AGENT = process.env.VIEW_AGENT ?? "0x02cdE80a40e2c3365f550d444CbAe5A643bFa674";
const ONLY = process.env.ONLY?.split(",");

const PAGES: Array<[string, string, string?]> = [
  ["home", "/"],
  ["console", "/app"],
  ["console-view", `/app?address=${OWNER}`, "Agents"],
  ["link", "/app/link"],
  ["agent-view", `/app/agent/${AGENT}?address=${OWNER}`, "Payee policy"],
  ["verify", "/verify"],
  ...(process.env.VERIFY_Q ? ([["verify-result", `/verify?q=${process.env.VERIFY_Q}`, "Every check passed"]] as Array<[string, string, string]>) : []),
  ["mcp", "/mcp"],
  ["notfound", "/nope"],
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
        page.on("console", (m) => m.type() === "error" && !(path.startsWith("/verify") && /Failed to load resource/.test(m.text())) && errors.push(m.text()));
        page.on("pageerror", (e) => errors.push(String(e)));
        await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
        if (waitText) await page.getByText(waitText).first().waitFor({ timeout: 20_000 }).catch(() => undefined);
        // Scroll through so scroll-reveal sections render, then back to the top.
        await page.evaluate(async () => {
          for (let y = 0; y < document.body.scrollHeight; y += 300) {
            window.scrollTo(0, y);
            await new Promise((r) => setTimeout(r, 160));
          }
          window.scrollTo(0, 0);
        });
        await page.waitForTimeout(2000);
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
