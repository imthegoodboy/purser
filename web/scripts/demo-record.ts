/**
 * demo-record.ts - record the demo video's scenes from the live site.
 *
 * The browser scenes use production (purser-wallet.vercel.app) and the live
 * demo account on the QoreChain testnet, read-only: every payment, approval
 * and message on screen is a real transaction from the Purser v2 runs
 * (docs/AGENT_RUN.md). The terminal scenes replay those runs
 * (demo/terminal.html). Frames come from the browser's screencast;
 * demo/assemble.py edits them into the film.
 *
 *   pnpm exec tsx scripts/demo-record.ts [scene...]
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, type Browser, type BrowserContext, type CDPSession, type Locator, type Page } from "playwright-core";

const BASE = process.env.DEMO_BASE ?? "https://purser-wallet.vercel.app";
const DEMO = resolve("..", "demo");
const OUT = join(DEMO, "out", "frames");
const VIEW = { width: 1600, height: 900 };
const SCALE = 1.2; // 1920 x 1080 device pixels
const DEMO_OWNER = "qor1h5d6nx4gkqjg99mmsw7urlgq02aec3552x5894";
/** Session 2 of docs/AGENT_RUN.md: the approved 0.8 QOR payment. */
const PAID_TX = "53DBC31480967F520D6A65B241FC875089838D3A619E17607A204AE1EE112408";
const view = (path: string) => `${BASE}${path}?address=${DEMO_OWNER}`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// A visible pointer, since headless browsers draw none.
const CURSOR = `
(() => {
  const add = () => {
    if (document.getElementById("demo-cursor") || !document.documentElement) return;
    const c = document.createElement("div");
    c.id = "demo-cursor";
    c.innerHTML = '<svg width="26" height="26" viewBox="0 0 24 24"><path d="M4 2l15 10-7 1.3L8.6 20z" fill="#0f1d33" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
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
      borderRadius: "50%", border: "2px solid #1d6fe8", zIndex: 2147483646, pointerEvents: "none",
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
/** Smooth-scroll so the first element matching `selector` (or containing `text`) sits `offset` px from the top. */
async function scrollToEl(page: Page, selector: string, offset = 90, ms = 1400, text?: string) {
  await page.evaluate(
    ([sel, off, t, txt]) => {
      const all = Array.from(document.querySelectorAll(sel as string)) as HTMLElement[];
      const el = txt ? all.find((e) => (e.textContent ?? "").includes(txt as string)) : all[0];
      if (!el) return Promise.resolve();
      return window.__smoothScroll(el.getBoundingClientRect().top + scrollY - (off as number), t as number);
    },
    [selector, offset, ms, text ?? ""] as const,
  );
}

/** Smooth-scroll so the visible text `text` sits `offset` px from the top. */
async function scrollToText(page: Page, text: string, offset = 90, ms = 1400) {
  const box = await page.getByText(text, { exact: true }).first().boundingBox();
  if (!box) throw new Error(`"${text}" not on the page`);
  await page.evaluate(([y, t]) => window.__smoothScroll(scrollY + y, t), [box.y - offset, ms] as const);
}

// Screencast recorder.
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

async function context(browser: Browser): Promise<BrowserContext> {
  const ctx = await browser.newContext({ viewport: VIEW, deviceScaleFactor: SCALE });
  await ctx.addInitScript({ content: CURSOR });
  return ctx;
}

/** Open a page and wait until `text` shows, so the recording starts on loaded data. */
async function open(page: Page, url: string, text: string) {
  await page.goto(url, { waitUntil: "networkidle" });
  await page.getByText(text).first().waitFor({ timeout: 60_000 });
  await sleep(1800);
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
    await open(page, `${BASE}/`, "A wallet your AI agent can use");
    await page.evaluate(() => window.__cursorMove(innerWidth * 0.72, innerHeight * 0.78, 10));
    await rec.start("landing");
    await sleep(3600);
    await point(page, page.getByRole("link", { name: "Open dashboard" }).first(), 900);
    await sleep(1600);
    await scrollToText(page, "Agents need to pay for things. Handing them a key is the wrong answer.", 60, 1800);
    await sleep(5200);
    await scrollToEl(page, "#locks", 10, 1600);
    await sleep(7000);
    await scrollToEl(page, ".stats-band", 220, 1700);
    await sleep(4200);
    await rec.stop();
  },

  async agent(browser) {
    await terminalScene(browser, "agent", 1.45);
  },

  async refused(browser) {
    await terminalScene(browser, "refused", 1.3);
  },

  async approvals(browser) {
    const page = await (await context(browser)).newPage();
    const rec = new Recorder(page);
    await open(page, view("/app/approvals"), "0.8 QOR to weather-api");
    await page.evaluate(() => window.__cursorMove(innerWidth * 0.7, innerHeight * 0.3, 10));
    await rec.start("approvals");
    await sleep(2400);
    await scrollToText(page, "History", 70, 1500);
    await sleep(800);
    await point(page, page.getByText("0.8 QOR to weather-api").first(), 900);
    await sleep(2600);
    await point(page, page.getByText("Paid", { exact: true }).first(), 800);
    await sleep(2600);
    await scrollToText(page, "How approvals work", 330, 1500);
    await sleep(6200);
    await rec.stop();
  },

  async console(browser) {
    const page = await (await context(browser)).newPage();
    const rec = new Recorder(page);
    await open(page, view("/app"), "Recent payments");
    await page.evaluate(() => window.__cursorMove(innerWidth * 0.6, innerHeight * 0.5, 10));
    await rec.start("console");
    await sleep(2600);
    await scrollToText(page, "Recent payments", 70, 1400);
    await sleep(1200);
    const first = page.locator("a.row-item[href*='/app/payments/']").first();
    await click(page, first, 900);
    rec.fastStart();
    await page.getByText("Verified by QoreChain").first().waitFor({ timeout: 60_000 });
    rec.fastEnd();
    await sleep(1800);
    await scrollToText(page, "Signatures", 70, 1400);
    await sleep(3400);
    await rec.stop();
  },

  async verify(browser) {
    const page = await (await context(browser)).newPage();
    const rec = new Recorder(page);
    await open(page, `${BASE}/app/verify`, "What is checked");
    await rec.start("verify");
    await sleep(900);
    await type(page, page.locator("#verify-input"), PAID_TX, 8);
    await sleep(300);
    await click(page, page.getByRole("button", { name: "Verify", exact: true }));
    rec.fastStart();
    await page.getByText(/Every check passed|Some checks failed/).first().waitFor({ timeout: 90_000 });
    rec.fastEnd();
    await sleep(1000);
    await scrollToEl(page, "ul.checks", 160, 1200);
    await sleep(3600);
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
  const order = wanted.length ? wanted : ["cards", "landing", "agent", "refused", "approvals", "console", "verify"];
  mkdirSync(join(DEMO, "out"), { recursive: true });
  console.log(`Recording ${order.join(", ")} against ${BASE}`);
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    for (const s of order) {
      console.log(`scene: ${s}`);
      if (!scenes[s]) throw new Error(`unknown scene ${s}`);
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
