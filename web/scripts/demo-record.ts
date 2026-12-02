/**
 * demo-record.ts - record the demo video's scenes from the live site.
 *
 * The browser scenes use production (qoreguard.vercel.app) against the live
 * QoreChain testnet; the owner wallet is @qorechain/qorex-wallet-mock (real
 * hybrid secp256k1 + ML-DSA-87 signing). The terminal scenes replay real
 * command output (demo/terminal.html). Frames come from the browser's
 * screencast; demo/assemble.py edits them into the film.
 *
 *   pnpm exec tsx scripts/demo-record.ts [scene…]
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createQorexMock } from "@qorechain/qorex-wallet-mock";
import {
  createClient,
  deriveNativeAccount,
  derivePqcCanonical,
  deriveUnifiedAccount,
  directSignerFromPrivateKey,
  ensurePqcRegistered,
  generateMnemonic,
  signAuthenticatorLinkEd25519,
} from "@qorechain/sdk";
import { chromium, type Browser, type BrowserContext, type CDPSession, type Locator, type Page } from "playwright-core";
import { bytesToHex } from "viem";
import { broadcastNative, sendMsg } from "../server/native";
import { waitForNativeTx } from "../src/lib/chain";
import { NETWORK } from "../src/lib/config";

const BASE = process.env.DEMO_BASE ?? "https://qoreguard.vercel.app";
const DEMO = resolve("..", "demo");
const OUT = join(DEMO, "out", "frames");
const VIEW = { width: 1600, height: 900 };
const SCALE = 1.2; // 1920 x 1080 device pixels
const DEV_OWNER = "qor1h5d6nx4gkqjg99mmsw7urlgq02aec3552x5894";
const PAID_TX = "3AA38011CB522582947F6C5A196BCF26AA5770848DDC8569455214C43A8E365F";
const WEATHER = "0xcec2f97d60b5D47d21287CD0B568b40d2f0751Ee";
const DATA_MARKET = "0x0decdA590de1005b417970057386Cde36383D78E";

const env = Object.fromEntries(
  readFileSync(".env", "utf8")
    .split(/\r?\n/)
    .filter((l) => /^[A-Z0-9_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim().replace(/^"(.*)"$/, "$1")]),
);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── a visible pointer, since headless browsers draw none ────────────────
const CURSOR = `
(() => {
  const add = () => {
    if (document.getElementById("demo-cursor") || !document.documentElement) return;
    const c = document.createElement("div");
    c.id = "demo-cursor";
    c.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24"><path d="M4 2l15 10-7 1.3L8.6 20z" fill="#151b30" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    Object.assign(c.style, { position: "fixed", left: "0px", top: "0px", zIndex: 2147483647, pointerEvents: "none",
      transform: "translate(-3px,-2px)", filter: "drop-shadow(0 2px 3px rgba(0,0,0,.25))" });
    document.documentElement.appendChild(c);
    const s = window.__cursor || { x: innerWidth * 0.62, y: innerHeight * 0.55 };
    window.__cursor = s;
    c.style.left = s.x + "px"; c.style.top = s.y + "px";
  };
  window.__cursorMove = (x, y, ms) => new Promise((done) => {
    add();
    const c = document.getElementById("demo-cursor");
    const s = window.__cursor; const x0 = s.x, y0 = s.y; const t0 = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - t0) / ms); const e = k < 0.5 ? 2*k*k : 1 - Math.pow(-2*k + 2, 2) / 2;
      s.x = x0 + (x - x0) * e; s.y = y0 + (y - y0) * e;
      c.style.left = s.x + "px"; c.style.top = s.y + "px";
      k < 1 ? requestAnimationFrame(step) : done();
    };
    requestAnimationFrame(step);
  });
  window.__cursorClick = () => {
    const s = window.__cursor; const r = document.createElement("div");
    Object.assign(r.style, { position: "fixed", left: (s.x - 18) + "px", top: (s.y - 18) + "px", width: "36px", height: "36px",
      borderRadius: "50%", border: "2px solid #5b3fc4", zIndex: 2147483646, pointerEvents: "none",
      transition: "transform 450ms ease, opacity 450ms ease", transform: "scale(.4)", opacity: "1" });
    document.documentElement.appendChild(r);
    requestAnimationFrame(() => { r.style.transform = "scale(1.4)"; r.style.opacity = "0"; });
    setTimeout(() => r.remove(), 500);
  };
  window.__smoothScroll = (to, ms) => new Promise((done) => {
    const y0 = scrollY; const t0 = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - t0) / ms); const e = k < 0.5 ? 4*k*k*k : 1 - Math.pow(-2*k + 2, 3) / 2;
      scrollTo(0, y0 + (to - y0) * e);
      k < 1 ? requestAnimationFrame(step) : done();
    };
    requestAnimationFrame(step);
  });
  document.addEventListener("DOMContentLoaded", add);
})();
`;

declare global {
  interface Window {
    __cursorMove(x: number, y: number, ms: number): Promise<void>;
    __cursorClick(): void;
    __smoothScroll(to: number, ms: number): Promise<void>;
    __done?: boolean;
  }
}

async function point(page: Page, target: Locator, ms = 700) {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  if (!box) throw new Error("target not visible");
  await page.evaluate(([x, y, t]) => window.__cursorMove(x, y, t), [box.x + box.width / 2, box.y + box.height / 2, ms] as const);
}
async function click(page: Page, target: Locator, ms = 700) {
  await point(page, target, ms);
  await sleep(120);
  await page.evaluate(() => window.__cursorClick());
  await target.click();
}
async function type(page: Page, target: Locator, text: string, delay = 34) {
  await click(page, target);
  await target.fill("");
  await target.pressSequentially(text, { delay });
}
async function scrollToEl(page: Page, selector: string, offset = 90, ms = 1400) {
  await page.evaluate(
    ([sel, off, t]) => {
      const el = document.querySelector(sel as string) as HTMLElement | null;
      if (!el) return Promise.resolve();
      return window.__smoothScroll(el.getBoundingClientRect().top + scrollY - (off as number), t as number);
    },
    [selector, offset, ms] as const,
  );
}

// ── screencast recorder ─────────────────────────────────────────────────
class Recorder {
  private session?: CDPSession;
  private frames: Array<{ file: string; t: number }> = [];
  private marks: Array<{ start: number; end?: number }> = [];
  private dir = "";
  private n = 0;
  private t0 = 0;
  constructor(private page: Page) {}
  async start(scene: string) {
    this.dir = join(OUT, scene);
    rmSync(this.dir, { recursive: true, force: true });
    mkdirSync(this.dir, { recursive: true });
    this.frames = [];
    this.marks = [];
    this.n = 0;
    this.t0 = Date.now() / 1000;
    this.session = await this.page.context().newCDPSession(this.page);
    this.session.on("Page.screencastFrame", (f) => {
      const file = `${String(this.n++).padStart(5, "0")}.jpg`;
      writeFileSync(join(this.dir, file), Buffer.from(f.data, "base64"));
      this.frames.push({ file, t: f.metadata.timestamp ?? Date.now() / 1000 });
      void this.session?.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => undefined);
    });
    await this.session.send("Page.startScreencast", { format: "jpeg", quality: 90, maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 });
    await this.page.evaluate(() => window.scrollBy(0, 0));
  }
  fastStart() {
    this.marks.push({ start: Date.now() / 1000 });
  }
  fastEnd() {
    const m = this.marks[this.marks.length - 1];
    if (m && m.end === undefined) m.end = Date.now() / 1000;
  }
  async stop() {
    const end = Date.now() / 1000;
    await this.session?.send("Page.stopScreencast").catch(() => undefined);
    await this.session?.detach().catch(() => undefined);
    writeFileSync(join(this.dir, "meta.json"), JSON.stringify({ start: this.t0, end, frames: this.frames, fast: this.marks }, null, 1));
    console.log(`  recorded ${this.frames.length} frames, ${(end - this.t0).toFixed(1)}s`);
  }
}

async function context(browser: Browser, mnemonic?: string): Promise<BrowserContext> {
  const ctx = await browser.newContext({ viewport: VIEW, deviceScaleFactor: SCALE });
  if (mnemonic) await ctx.addInitScript({ content: createQorexMock({ profile: "current", mnemonic }).initScript() });
  await ctx.addInitScript({ content: CURSOR });
  return ctx;
}

const scenes: Record<string, (browser: Browser) => Promise<void>> = {
  async cards(browser) {
    const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await ctx.newPage();
    for (const card of ["intro", "outro"]) {
      await page.goto(`${pathToFileURL(join(DEMO, "card.html")).href}?card=${card}`, { waitUntil: "networkidle" });
      await sleep(600);
      await page.screenshot({ path: join(DEMO, "out", `card-${card}.png`) });
    }
    await ctx.close();
    console.log("  cards rendered");
  },

  async landing(browser) {
    const page = await (await context(browser)).newPage();
    const rec = new Recorder(page);
    await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
    await page.evaluate(() => window.__cursorMove(innerWidth * 0.72, innerHeight * 0.78, 10));
    await rec.start("landing");
    await sleep(4200);
    await point(page, page.getByRole("link", { name: "Open the console" }).first(), 900);
    await sleep(1600);
    await scrollToEl(page, ".section.alt", 10, 1800);
    await sleep(5200);
    await scrollToEl(page, "#how", 10, 1600);
    await sleep(7600);
    await scrollToEl(page, ".stats", 220, 1700);
    await sleep(4200);
    await rec.stop();
  },

  async agent(browser) {
    await terminalScene(browser, "agent", 1.45);
  },

  async refused(browser) {
    await terminalScene(browser, "refused", 1.5);
  },

  async console(browser) {
    const page = await (await context(browser)).newPage();
    const rec = new Recorder(page);
    await page.goto(`${BASE}/app?address=${DEV_OWNER}`, { waitUntil: "networkidle" });
    await page.locator(".agent-card").first().waitFor({ timeout: 60_000 });
    await sleep(2500);
    await rec.start("console");
    await sleep(2600);
    await scrollToEl(page, "#agents-title", 70, 1500);
    await sleep(3600);
    await scrollToEl(page, ".agent-card:nth-of-type(2), .agent-card", 70, 1200);
    await sleep(1500);
    await page.evaluate(() => {
      const els = Array.from(document.querySelectorAll("h2, h3"));
      const act = els.find((e) => /activity/i.test(e.textContent ?? "")) as HTMLElement | undefined;
      return act ? window.__smoothScroll(act.getBoundingClientRect().top + scrollY - 70, 1500) : undefined;
    });
    await sleep(4200);
    await rec.stop();
  },

  async policy(browser) {
    // Off camera: a fresh owner whose agent is already linked with a first payee.
    if (!env.RELAYER_MNEMONIC) throw new Error("RELAYER_MNEMONIC missing from .env");
    const funder = await deriveUnifiedAccount(env.RELAYER_MNEMONIC, 0);
    const mnemonic = generateMnemonic();
    const owner = await deriveNativeAccount(mnemonic);
    const fund = await broadcastNative(funder, [sendMsg(funder.cosmos, owner.address, 1_200_000n)]);
    assert.equal(fund.code, 0, "funding refused");
    await waitForNativeTx(fund.txHash);
    const signer = await directSignerFromPrivateKey(owner.privateKey, "qor");
    const pqcKeypair = derivePqcCanonical(owner.address, mnemonic);
    const tx = await createClient().connectTx(signer, { pqcKeypair });
    await ensurePqcRegistered(tx, { pqcKeypair, rest: NETWORK.rest, fee: { amount: [{ denom: "uqor", amount: "60000" }], gas: "600000" } });
    const sessionKey = randomBytes(32);
    const identity = await deriveUnifiedAccount(generateMnemonic(), 0);
    const proof = signAuthenticatorLinkEd25519({ chainId: NETWORK.nativeChainId, account: owner.address, privateKey: sessionKey });
    const code =
      "qg1:" +
      Buffer.from(
        JSON.stringify({ v: 1, owner: owner.address, agent: identity.cosmos, agentEvm: identity.evm, pubkey: bytesToHex(proof.pubkey).slice(2), proof: bytesToHex(proof.possessionProof).slice(2), label: "Travel assistant" }),
        "utf8",
      ).toString("base64url");
    console.log(`  owner ${owner.address}, agent ${identity.cosmos}`);

    const page = await (await context(browser, mnemonic)).newPage();
    await page.goto(`${BASE}/app`);
    await page.getByRole("button", { name: "Connect QoreX" }).last().click();
    await page.getByText("No agents linked to this account yet").waitFor({ timeout: 60_000 });
    await page.goto(`${BASE}/app/link`);
    await page.fill("#link-code", code);
    await page.getByText("Valid: the agent holds this key").waitFor({ timeout: 30_000 });
    await page.fill("#per-tx", "1");
    await page.fill("#daily", "3");
    await page.fill("#hours", "72");
    await page.getByRole("button", { name: "Link agent in QoreX" }).click();
    await page.getByText("Travel assistant is linked.").waitFor({ timeout: 120_000 });
    await page.getByLabel("Payee 1 address").fill(WEATHER);
    await page.getByLabel("Payee 1 name").fill("weather-api");
    await page.getByLabel("Payee 1 daily cap in QOR").fill("1");
    await page.getByRole("button", { name: "Sign policy in QoreX" }).click();
    await page.getByText("Policy saved").waitFor({ timeout: 180_000 });
    console.log("  agent linked, first policy saved (off camera)");

    // On camera: add a payee, sign the new policy in QoreX, message the agent.
    await page.goto(`${BASE}/app/agent/${identity.evm}`, { waitUntil: "networkidle" });
    await page.getByLabel("Payee 1 address").waitFor({ timeout: 60_000 });
    await sleep(2500);
    const rec = new Recorder(page);
    await rec.start("policy");
    await sleep(1500);
    await click(page, page.getByRole("button", { name: "Add payee" }));
    await sleep(300);
    await type(page, page.getByLabel("Payee 2 address"), DATA_MARKET, 14);
    await type(page, page.getByLabel("Payee 2 name"), "data-market", 50);
    await type(page, page.getByLabel("Payee 2 daily cap in QOR"), "0.5", 90);
    await sleep(900);
    await click(page, page.getByRole("button", { name: "Sign policy in QoreX" }));
    rec.fastStart();
    await page.getByText("Policy saved").waitFor({ timeout: 180_000 });
    rec.fastEnd();
    await sleep(2600);
    await type(page, page.locator("#message"), "Book nothing over 0.5 QOR without asking me first.", 30);
    await sleep(500);
    await click(page, page.getByRole("button", { name: "Sign and send" }));
    rec.fastStart();
    await page.getByText("Sent and verified by the chain.").waitFor({ timeout: 120_000 });
    rec.fastEnd();
    await sleep(2800);
    await rec.stop();
  },

  async verify(browser) {
    const page = await (await context(browser)).newPage();
    const rec = new Recorder(page);
    await page.goto(`${BASE}/verify`, { waitUntil: "networkidle" });
    await sleep(1200);
    await rec.start("verify");
    await sleep(1200);
    await type(page, page.locator("#verify-input"), PAID_TX, 12);
    await sleep(400);
    await click(page, page.getByRole("button", { name: "Verify", exact: true }));
    rec.fastStart();
    await page.locator("ul.checks").waitFor({ timeout: 90_000 });
    rec.fastEnd();
    await sleep(1200);
    await scrollToEl(page, "ul.checks", 160, 1200);
    await sleep(4200);
    await rec.stop();
  },
};

async function terminalScene(browser: Browser, scene: string, slow: number) {
  const page = await (await context(browser)).newPage();
  await page.goto(`${pathToFileURL(join(DEMO, "terminal.html")).href}?scene=${scene}&slow=999`, { waitUntil: "networkidle" });
  await sleep(500);
  const rec = new Recorder(page);
  await page.goto(`${pathToFileURL(join(DEMO, "terminal.html")).href}?scene=${scene}&slow=${slow}`, { waitUntil: "networkidle" });
  await rec.start(scene);
  await page.waitForFunction(() => window.__done === true, undefined, { timeout: 120_000, polling: 200 });
  await sleep(1500);
  await rec.stop();
}

async function main() {
  const wanted = process.argv.slice(2);
  const order = wanted.length ? wanted : ["cards", "landing", "agent", "refused", "console", "verify", "policy"];
  mkdirSync(join(DEMO, "out"), { recursive: true });
  console.log(`Recording ${order.join(", ")} against ${BASE}`);
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    for (const s of order) {
      console.log(`scene: ${s}`);
      await scenes[s](browser);
    }
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error("demo recording failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
