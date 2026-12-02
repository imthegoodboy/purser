/** Send testnet QOR from the funder (Pactum deployer) to an address: tsx scripts/fund.ts <qor1|0x> <QOR> */
import { readFileSync } from "node:fs";
import { deriveUnifiedAccount } from "@qorechain/sdk";
import { networkFromEnv, broadcast, sendMsg, toQor, toUqor, txUrl } from "../src/index.ts";
const f = Object.fromEntries(readFileSync(process.env.FUNDER_ENV ?? "C:/Users/uer/pactum/contracts/.env", "utf8").split(/\r?\n/).filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).replace(/^"(.*)"$/, "$1")]));
const net = networkFromEnv();
const funder = await deriveUnifiedAccount(f.QORE_MNEMONIC, 0);
const [to, qor] = process.argv.slice(2);
const r = await broadcast(net, funder, [sendMsg(funder.cosmos, toQor(to), toUqor(qor))], { memo: "qoreguard dev funding" });
console.log(`sent ${qor} QOR to ${toQor(to)} code=${r.code} ${txUrl(r.txHash)}`);
