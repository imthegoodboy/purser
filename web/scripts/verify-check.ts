/** verify-check.ts - run the /verify page's checks from Node against live payments of an owner. */
import { qorToEvm } from "../src/lib/address";
import { resolvePaymentTxs } from "../src/lib/activity";
import { recentPayments } from "../src/lib/guard";
import { verifyInput } from "../src/lib/verify";

const owner = process.argv[2] ?? "qor1h5d6nx4gkqjg99mmsw7urlgq02aec3552x5894";
const payments = await recentPayments(qorToEvm(owner), 0n, 3n);
const txs = await resolvePaymentTxs(owner, payments);
for (const p of payments.slice(0, 2)) {
  for (const q of [txs[p.intentId.toLowerCase()], p.intentId].filter(Boolean) as string[]) {
    const t0 = Date.now();
    const v = await verifyInput(q);
    console.log(`${q} ok=${v.ok} ${Date.now() - t0}ms`);
    for (const c of v.checks) console.log(`   ${c.state.padEnd(4)} ${c.title}`);
  }
}
