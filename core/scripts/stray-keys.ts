import { fetchAuthenticators } from "@qorechain/sdk";
import { sessionExecutions, networkFromEnv, guardAddress } from "../src/index.ts";
const net = networkFromEnv();
const o = process.argv[2];
const [ex, au] = await Promise.all([sessionExecutions(net, o, guardAddress(), 50), fetchAuthenticators({ rest: net.rest, address: o })]);
const live = new Set(au.filter((a) => !a.revoked && Number(a.expiryUnix) > Date.now() / 1000).map((a) => a.pubkeyHex.toLowerCase()));
console.log([...new Set(ex.filter((e) => !e.guarded && e.success && e.amountUqor > 0n && live.has(e.pubkey.toLowerCase())).map((e) => e.pubkey))].join(","));
