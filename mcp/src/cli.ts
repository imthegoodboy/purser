/**
 * qoreguard: the agent's command line and MCP server.
 *
 *   qoreguard init --owner <qor1…> [--label "my agent"]   create the agent's keys
 *   qoreguard whoami                                      addresses and key fingerprints
 *   qoreguard register                                    register the agent identity's ML-DSA-87 key (needs gas)
 *   qoreguard link-code                                   the code the owner pastes into the dashboard
 *   qoreguard status                                      limits, payees, problems
 *   qoreguard pay <payee> <QOR> <purpose…> [--ref 0x…] [--skip-checks]
 *   qoreguard note <text…>                                signed note to the owner
 *   qoreguard messages                                    the owner's signed instructions
 *   qoreguard check <tx hash>                             explain a transaction
 *   qoreguard mcp                                         run the MCP server on stdio
 *
 * Owner commands (testnet; sign with QOREGUARD_OWNER_MNEMONIC, a QoreX or SDK
 * mnemonic). Current QoreX builds refuse spending-rule messages from websites,
 * so linking, limits and revoking run here; policies and messages can also be
 * signed in QoreX from the dashboard.
 *   qoreguard owner keys                                  session keys on the account, alerts
 *   qoreguard owner link <code> --per-tx <QOR> --daily <QOR> [--hours 24]
 *   qoreguard owner limits --per-tx <QOR> --daily <QOR>   change the chain caps
 *   qoreguard owner policy --payee <label>=<address>:<daily QOR> … [--days 7]
 *   qoreguard owner message <text…>
 *   qoreguard owner revoke [--pubkey <hex>]
 */
import { deriveUnifiedAccount, fetchAuthenticators } from "@qorechain/sdk";
import { toFunctionSelector, type Address } from "viem";
import {
  ChainRefusal,
  QOREGUARD_ABI,
  QoreGuardAgent,
  checkTransaction,
  ensurePqcKey,
  formatQor,
  guardAddress,
  linkAgent,
  makeLinkCode,
  ownerFromMnemonic,
  sessionExecutions,
  updateLimits,
  messageAgent,
  networkFromEnv,
  ownerMessages,
  parseLinkCode,
  revokeAgent,
  sessionPublicKey,
  setPolicy,
  toEvm,
  toUqor,
  uqorToWei,
  balanceUqor,
} from "@qoreguard/core";
import { agentPath, createAgent, hasAgent, loadKeys, readAgentFile, setOwner } from "./keystore.ts";
import { messagesText, statusText, txText } from "./format.ts";
import { runStdio } from "./server.ts";
import { VERSION } from "./version.ts";

const net = networkFromEnv();

function flags(argv: string[]) {
  const pos: string[] = [];
  const opt: Record<string, string[]> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const [k, inline] = a.slice(2).split("=", 2);
      const v = inline ?? (argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "true");
      (opt[k] ??= []).push(v);
    } else pos.push(a);
  }
  return { pos, opt, one: (k: string) => opt[k]?.[opt[k].length - 1] };
}

function requireGuard(): Address {
  const a = guardAddress();
  if (!a) throw new Error("the QoreGuard contract address is not configured (set QOREGUARD_ADDRESS)");
  return a;
}

async function agent() {
  const f = readAgentFile();
  if (!f.owner) throw new Error('no owner set: run "qoreguard owner-address <qor1…>"');
  return new QoreGuardAgent(net, requireGuard(), await loadKeys(f), f.owner);
}

/** The owner signer: QoreX layout or SDK layout, whichever matches the agent's owner. */
async function ownerAccount(expected?: string | null) {
  const m = process.env.QOREGUARD_OWNER_MNEMONIC;
  if (!m) throw new Error("set QOREGUARD_OWNER_MNEMONIC to the owner's testnet mnemonic (QoreX or SDK account); it is used only to sign, never stored");
  const kind = process.env.QOREGUARD_OWNER_TYPE === "unified" ? "unified" : process.env.QOREGUARD_OWNER_TYPE === "qorex" ? "qorex" : undefined;
  return ownerFromMnemonic(net, m, { expected: expected ?? (hasAgent() ? readAgentFile().owner : null), kind });
}

export function selectors() {
  return {
    pay: toFunctionSelector(QOREGUARD_ABI.find((x: any) => x.type === "function" && x.name === "pay") as any),
    postNote: toFunctionSelector(QOREGUARD_ABI.find((x: any) => x.type === "function" && x.name === "postNote") as any),
  };
}

const commands: Record<string, (argv: string[]) => Promise<void>> = {
  async init(argv) {
    const { one } = flags(argv);
    const owner = one("owner") ?? null;
    if (owner) toEvm(owner);
    const f = createAgent(owner, one("label") ?? "QoreGuard agent");
    const keys = await loadKeys(f);
    console.log(`Agent keys created in ${agentPath()} (testnet only; keep this file private).`);
    console.log(`  agent identity  ${keys.identity.cosmos}`);
    console.log(`  session key     ed25519 ${Buffer.from(sessionPublicKey(keys)).toString("hex").slice(0, 16)}…`);
    console.log(`\nNext:`);
    console.log(`  1. Send ~2 testnet QOR for fees to ${keys.identity.cosmos} (faucet: ${net.faucet})`);
    console.log(`  2. qoreguard register`);
    console.log(`  3. qoreguard link-code   and paste it at https://qoreguard.vercel.app/app/link`);
  },
  async "owner-address"(argv) {
    setOwner(argv[0]);
    console.log(`owner set to ${readAgentFile().owner}`);
  },
  async whoami() {
    const f = readAgentFile();
    const keys = await loadKeys(f);
    console.log(`owner           ${f.owner ?? "(not set)"}`);
    console.log(`agent identity  ${keys.identity.cosmos}  ${keys.identity.evm}`);
    console.log(`session key     ed25519 ${Buffer.from(sessionPublicKey(keys)).toString("hex")}`);
    console.log(`gas balance     ${formatQor(await balanceUqor(net, keys.identity.cosmos))}`);
    console.log(`contract        ${guardAddress() ?? "(not configured)"}`);
  },
  async register() {
    const keys = await loadKeys();
    const r = await ensurePqcKey(net, keys.identity);
    console.log(r === "already" ? `${keys.identity.cosmos}: ML-DSA-87 key already registered` : `${keys.identity.cosmos}: ML-DSA-87 key registered`);
  },
  async "link-code"(argv) {
    const f = readAgentFile();
    const owner = flags(argv).one("owner") ?? f.owner;
    if (!owner) throw new Error("pass --owner <qor1…> or run qoreguard owner-address first");
    console.log(makeLinkCode(net, await loadKeys(f), owner, f.label));
  },
  async status() {
    console.log(statusText(await (await agent()).status()));
  },
  async pay(argv) {
    const { pos, one } = flags(argv);
    const [payee, qor, ...purpose] = pos;
    if (!payee || !qor || !purpose.length) throw new Error("usage: qoreguard pay <payee> <QOR> <purpose…>");
    const r = await (await agent()).pay({ payee, amountUqor: toUqor(qor), purpose: purpose.join(" "), ref: one("ref") as any, skipChecks: one("skip-checks") === "true" });
    console.log(`PAID ${formatQor(r.amountUqor)} to ${r.payee} for "${r.purpose}"`);
    console.log(`  intent ${r.intentId} (ML-DSA-87 signed: "${r.signedMessage}")`);
    console.log(`  ${r.explorer}`);
  },
  async note(argv) {
    const r = await (await agent()).note(argv.join(" "));
    console.log(`note posted ${r.noteId}\n  ${r.explorer}`);
  },
  async messages() {
    const f = readAgentFile();
    if (!f.owner) throw new Error('no owner set: run "qoreguard owner-address <qor1…>"');
    console.log(messagesText(await ownerMessages(net, f.owner, 10)));
  },
  async check(argv) {
    console.log(txText(await checkTransaction(net, argv[0] ?? "", guardAddress())));
  },
  async mcp() {
    await runStdio();
  },
  async owner(argv) {
    const [sub, ...rest] = argv;
    const { pos, opt, one } = flags(rest);
    const code = sub === "link" ? parseLinkCode(pos[0] ?? "") : null;
    const owner = await ownerAccount(one("owner") ?? code?.owner);
    const tx = (h: string) => `https://explore.qore.network/tx/${h}`;
    if (sub === "keys") {
      const now = Date.now() / 1000;
      const [auths, execs] = await Promise.all([fetchAuthenticators({ rest: net.rest, address: owner.address }).catch(() => []), sessionExecutions(net, owner.address, guardAddress(), 100).catch(() => [])]);
      console.log(`session keys on ${owner.address} (${owner.kind === "qorex" ? "QoreX" : "SDK"} account)`);
      if (!auths.length) console.log("  none");
      for (const a of auths) {
        const state = a.revoked ? "revoked" : Number(a.expiryUnix) <= now ? "expired" : "ACTIVE";
        const outside = execs.filter((e) => e.pubkey.toLowerCase() === a.pubkeyHex.toLowerCase() && !e.guarded && e.success && e.amountUqor > 0n);
        console.log(`  ${state.padEnd(7)} ${a.scheme} ${a.pubkeyHex.slice(0, 16)}…  ${a.label || "(no label)"}  expires ${new Date(Number(a.expiryUnix) * 1000).toISOString().slice(0, 16)}Z  may: ${a.permissions.join(",")}`);
        if (outside.length) console.log(`          ! ${outside.length} transfer(s) outside QoreGuard (${formatQor(outside.reduce((s, e) => s + e.amountUqor, 0n))}); revoke it if you did not expect them`);
      }
    } else if (sub === "link") {
      const t = await linkAgent(net, owner, code!, { perTxUqor: toUqor(one("per-tx") ?? "1"), dailyUqor: toUqor(one("daily") ?? "3"), hours: Number(one("hours") ?? "24") }, requireGuard(), selectors());
      console.log(`agent ${code!.agent} linked to ${owner.address}\n  ${tx(t)}`);
    } else if (sub === "limits") {
      const t = await updateLimits(net, owner, toUqor(one("per-tx") ?? ""), toUqor(one("daily") ?? ""), requireGuard(), selectors());
      console.log(`chain limits set: ${one("per-tx")} QOR per payment, ${one("daily")} QOR per day (every agent key on the account)\n  ${tx(t)}`);
    } else if (sub === "policy") {
      const a = hasAgent() ? readAgentFile() : null;
      const keys = a ? await loadKeys(a) : null;
      const agentAddr = one("agent") ?? keys?.identity.cosmos ?? null;
      if (!agentAddr) throw new Error("pass --agent <qor1…>");
      // The relayer only delivers the owner's signed transaction; any hybrid account with gas works.
      const relayer = keys?.identity ?? (owner.kind === "unified" ? await deriveUnifiedAccount(process.env.QOREGUARD_OWNER_MNEMONIC!.trim(), 0) : null);
      if (!relayer) throw new Error("run this on the agent's machine (its identity relays the policy) or sign the policy in QoreX from the dashboard");
      const payees = (opt.payee ?? []).map((s) => {
        const m = s.match(/^([^=]{1,32})=([^:]+):(\d+(?:\.\d{1,6})?)$/);
        if (!m) throw new Error(`--payee must look like label=address:dailyQOR (got "${s}")`);
        return { label: m[1], payee: toEvm(m[2]), dailyCap: uqorToWei(toUqor(m[3])) };
      });
      const validUntil = BigInt(Math.floor(Date.now() / 1000) + Math.round(Number(one("days") ?? "7") * 86400));
      const r = await setPolicy(net, owner, relayer, requireGuard(), agentAddr, validUntil, payees);
      console.log(`policy set: ${payees.length} payee(s), valid until ${new Date(Number(validUntil) * 1000).toISOString()}`);
      console.log(`  owner's ML-DSA-87 signature: ${tx(r.nativeTx)}`);
      console.log(`  verified on chain by setPolicy: ${tx(r.evmTx)} (gas ${r.gasUsed})`);
    } else if (sub === "message") {
      const t = await messageAgent(net, owner, pos.join(" "));
      console.log(`message signed and sent\n  ${tx(t)}`);
    } else if (sub === "revoke") {
      const pub = one("pubkey") ?? Buffer.from(sessionPublicKey(await loadKeys())).toString("hex");
      const t = await revokeAgent(net, owner, pub);
      console.log(`session key ${pub.slice(0, 16)}… revoked\n  ${tx(t)}`);
    } else throw new Error("owner subcommands: keys, link, limits, policy, message, revoke");
  },
};

function help() {
  const doc = `qoreguard ${VERSION} — a post-quantum wallet for AI agents (QoreChain testnet)

  qoreguard init --owner <qor1…> [--label "my agent"]   create the agent's keys
  qoreguard whoami | register | link-code | status
  qoreguard pay <payee> <QOR> <purpose…> [--ref 0x…]
  qoreguard note <text…> | messages | check <tx hash>
  qoreguard mcp                                         run the MCP server (stdio)
  qoreguard owner keys|link|limits|policy|message|revoke   owner commands (QOREGUARD_OWNER_MNEMONIC)`;
  console.log(doc);
}

const [cmd, ...argv] = process.argv.slice(2);
if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") help();
else if (cmd === "--version") console.log(VERSION);
else if (!commands[cmd]) {
  console.error(`unknown command "${cmd}"`);
  help();
  process.exitCode = 1;
} else {
  commands[cmd](argv).catch((e) => {
    const refused = e instanceof ChainRefusal;
    console.error(`${refused ? "REFUSED" : "error"}: ${e?.message ?? e}`);
    if (refused && e.txHash) console.error(`  https://explore.qore.network/tx/${e.txHash}`);
    process.exitCode = 1;
  });
}
