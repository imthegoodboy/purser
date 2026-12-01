import { existsSync, readFileSync, appendFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { deriveUnifiedAccount, generateMnemonic } from "@qorechain/sdk";
import { networkFromEnv, broadcast, sendMsg, ensurePqcKey, balanceUqor, formatQor, toUqor } from "../src/index.ts";
const read = (p: string) => existsSync(p) ? Object.fromEntries(readFileSync(p, "utf8").split(/\r?\n/).filter(l => /^[A-Z0-9_]+=/.test(l)).map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).replace(/^"(.*)"$/, "$1")])) : {};
const WEB = "C:/Users/uer/qoreguard/web/.env";
const net = networkFromEnv();
let w = read(WEB);
if (!w.RELAYER_MNEMONIC) {
  appendFileSync(WEB, `\n# QoreGuard relayer (testnet only). Never commit.\nRELAYER_MNEMONIC="${generateMnemonic(256)}"\nDEMO_SECRET=${randomBytes(32).toString("hex")}\nDEMO_PAYEE=0xcec2f97d60b5D47d21287CD0B568b40d2f0751Ee\n`);
  w = read(WEB);
}
const relayer = await deriveUnifiedAccount(w.RELAYER_MNEMONIC, 0);
const funder = await deriveUnifiedAccount(read("C:/Users/uer/pactum/contracts/.env").QORE_MNEMONIC, 0);
console.log("funder balance", formatQor(await balanceUqor(net, funder.cosmos)));
if ((await balanceUqor(net, relayer.cosmos)) < toUqor(10)) {
  const r = await broadcast(net, funder, [sendMsg(funder.cosmos, relayer.cosmos, toUqor(25))], { memo: "qoreguard relayer funding" });
  console.log("fund code", r.code, r.txHash);
  await new Promise(r => setTimeout(r, 6000));
}
console.log("relayer", relayer.cosmos, relayer.evm, formatQor(await balanceUqor(net, relayer.cosmos)), await ensurePqcKey(net, relayer));
