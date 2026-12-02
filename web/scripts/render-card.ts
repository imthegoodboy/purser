import { chromium } from "playwright-core";
import { pathToFileURL } from "node:url";
const b = await chromium.launch({ channel: "msedge", headless: true });
const p = await (await b.newContext({ viewport: { width: 1920, height: 1080 } })).newPage();
await p.goto(pathToFileURL(process.argv[2]).href, { waitUntil: "networkidle" });
await p.waitForTimeout(800);
await p.screenshot({ path: process.argv[3] });
await b.close();
console.log("rendered", process.argv[3]);
