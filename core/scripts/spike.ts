/**
 * Live checks on qorechain-diana for the QoreGuard design. Never prints key material.
 *   pnpm spike keys|fund|register|link|pay|evm|sign|status
 */
import { existsSync, readFileSync, appendFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519";
import {
  deriveUnifiedAccount,
  generateMnemonic,
  signAuthenticatorLinkEd25519,
  linkAuthenticatorMsgs,
  buildPhantomExecuteCosmos,
  buildPhantomExecuteEvm,
  resolveEvmAuthDigestVersion,
  fetchAuthNonce,
  fetchSpendingRules,
  fetchAuthenticators,
  decodeAuthenticatorExecutions,
  fetchPqcStatus,
} from "@qorechain/sdk";
import { signMessage, verifyMessage, messagePqSignBytes, classicalKeyFromPrivate, fromBase64 } from "@qorechain/qoresign";
import { createPublicClient, http, parseAbi, toHex } from "viem";
import { networkFromEnv, PRECOMPILES, txUrl } from "../src/config.ts";
import { balanceUqor } from "../src/rest.ts";
import { broadcast, ensurePqcKey, sendMsg, waitForTx, hybridVerified } from "../src/native.ts";
import { toUqor, formatQor, uqorToWei } from "../src/units.ts";

const net = networkFromEnv();
const ENV = new URL("../.env", import.meta.url);

function readEnvFile(path: string | URL): Record<string, string> {
  if (!existsSync(path)) return {};
  return Object.fromEntries(
    readFileSync(path, "utf8")
      .split(/\r?\n/)
      .filter((l) => /^[A-Z0-9_]+=/.test(l))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).replace(/^"(.*)"$/, "$1")]),
  );
}
const env = () => readEnvFile(ENV);

async function accounts() {
  const e = env();
  if (!e.OWNER_MNEMONIC) throw new Error("run: pnpm spike keys");
  const [owner, gas, merchant] = await Promise.all([
    deriveUnifiedAccount(e.OWNER_MNEMONIC, 0),
    deriveUnifiedAccount(e.GAS_MNEMONIC, 0),
    deriveUnifiedAccount(e.MERCHANT_MNEMONIC, 0),
  ]);
  const sk = Uint8Array.from(Buffer.from(e.AGENT_ED25519_KEY, "hex"));
  const pk = ed25519.getPublicKey(sk);
  const wallet = { publicKey: pk, async signMessage(m: Uint8Array) { return { signature: ed25519.sign(m, sk) }; } };
  return { owner, gas, merchant, agent: { sk, pk, wallet } };
}

const cmds: Record<string, (...a: string[]) => Promise<void>> = {
  async keys() {
    if (env().OWNER_MNEMONIC) return console.log("keys exist");
    appendFileSync(
      ENV,
      [
        "# QoreGuard dev accounts. qorechain-diana TESTNET only.",
        `OWNER_MNEMONIC="${generateMnemonic(256)}"`,
        `GAS_MNEMONIC="${generateMnemonic(256)}"`,
        `MERCHANT_MNEMONIC="${generateMnemonic(256)}"`,
        `AGENT_ED25519_KEY=${randomBytes(32).toString("hex")}`,
        "",
      ].join("\n"),
    );
    await cmds.status();
  },
  async status() {
    const a = await accounts();
    for (const [n, acc] of [["owner", a.owner], ["gas", a.gas], ["merchant", a.merchant]] as const) {
      const st = await fetchPqcStatus({ rest: net.rest, address: acc.cosmos }).catch(() => null);
      console.log(`${n.padEnd(9)} ${acc.cosmos} ${acc.evm} ${formatQor(await balanceUqor(net, acc.cosmos))} pqc=${st?.registered ?? "?"}`);
    }
    console.log(`agent key ed25519 ${Buffer.from(a.agent.pk).toString("hex").slice(0, 16)}...`);
  },
  async fund() {
    const f = readEnvFile(process.env.FUNDER_ENV ?? "C:/Users/uer/pactum/contracts/.env");
    const funder = await deriveUnifiedAccount(f.QORE_MNEMONIC, 0);
    const a = await accounts();
    const targets: [string, bigint][] = [[a.owner.cosmos, toUqor(40)], [a.gas.cosmos, toUqor(10)], [a.merchant.cosmos, toUqor(2)]];
    const msgs = [];
    for (const [to, want] of targets) {
      const have = await balanceUqor(net, to);
      if (have < want / 2n) msgs.push(sendMsg(funder.cosmos, to, want - have));
    }
    if (!msgs.length) return console.log("already funded");
    const r = await broadcast(net, funder, msgs, { memo: "qoreguard dev funding" });
    console.log(`fund code=${r.code} ${txUrl(r.txHash)}`);
  },
  async register() {
    const a = await accounts();
    for (const acc of [a.owner, a.gas, a.merchant]) console.log(acc.cosmos, await ensurePqcKey(net, acc));
  },
  async link(perTx = "2", daily = "5", evmCalls = "") {
    const a = await accounts();
    const proof = signAuthenticatorLinkEd25519({ chainId: net.chainId, account: a.owner.cosmos, privateKey: a.agent.sk });
    const msgs = linkAuthenticatorMsgs({
      owner: a.owner.cosmos,
      chainId: net.chainId,
      ...proof,
      permissions: ["send", "evm"],
      expiryUnix: Math.floor(Date.now() / 1000) + 24 * 3600,
      label: "qoreguard spike agent",
      spendingRule: {
        id: "qoreguard",
        enabled: true,
        perTxLimit: toUqor(perTx).toString(),
        dailyLimit: toUqor(daily).toString(),
        allowedDenoms: ["uqor"],
        ...(evmCalls ? { allowedEvmCalls: evmCalls.split(",") } : {}),
      } as any,
    });
    console.log(msgs.map((m) => m.typeUrl));
    const r = await broadcast(net, a.owner, msgs, { memo: "qoreguard link agent" });
    const t = await waitForTx(net, r.txHash);
    console.log(`link code=${r.code} hybrid=${hybridVerified(t?.tx_response?.events ?? [])} ${txUrl(r.txHash)}`);
    await cmds.rules();
  },
  async rules() {
    const a = await accounts();
    const [rules, auths, nonce] = await Promise.all([
      fetchSpendingRules({ rest: net.rest, address: a.owner.cosmos }),
      fetchAuthenticators({ rest: net.rest, address: a.owner.cosmos }),
      fetchAuthNonce({ rest: net.rest, address: a.owner.cosmos, pubkey: a.agent.pk }),
    ]);
    console.log(JSON.stringify({ rules, auths, nonce }, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
  },
  async pay(qor = "1") {
    const a = await accounts();
    const { nonce } = await fetchAuthNonce({ rest: net.rest, address: a.owner.cosmos, pubkey: a.agent.pk });
    const msg = await buildPhantomExecuteCosmos({ wallet: a.agent.wallet as any, relayer: a.gas.cosmos, chainId: net.chainId, account: a.owner.cosmos, to: a.merchant.cosmos, amount: `${toUqor(qor)}uqor`, nonce });
    try {
      const r = await broadcast(net, a.gas, [msg], { memo: `spike pay ${qor}` });
      const t = await waitForTx(net, r.txHash);
      const ex = decodeAuthenticatorExecutions({ msgResponses: r.msgResponses as any, events: (t?.tx_response?.events ?? r.events) as any }, [msg]);
      console.log(`pay ${qor} code=${r.code} hybrid=${hybridVerified(t?.tx_response?.events ?? [])} exec=${JSON.stringify(ex, (_k, v) => (typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? toHex(v) : v))} ${txUrl(r.txHash)}`);
    } catch (e) {
      console.log(`pay ${qor} REFUSED: ${(e as Error).message.slice(0, 400)}`);
    }
  },
  async evm(qor = "0.5", to = "", data = "0x") {
    const a = await accounts();
    const target = to || a.merchant.evm;
    const { nonce } = await fetchAuthNonce({ rest: net.rest, address: a.owner.cosmos, pubkey: a.agent.pk });
    const digestVersion = await resolveEvmAuthDigestVersion({ rest: net.rest });
    const msg = await buildPhantomExecuteEvm({
      wallet: a.agent.wallet as any,
      relayer: a.gas.cosmos,
      chainId: net.chainId,
      account: a.owner.cosmos,
      to: target,
      value: uqorToWei(toUqor(qor)).toString(),
      data: Buffer.from(data.slice(2), "hex"),
      gasLimit: 300_000,
      nonce,
      digestVersion,
    });
    try {
      const r = await broadcast(net, a.gas, [msg], { memo: `spike evm ${qor}` });
      const t = await waitForTx(net, r.txHash);
      const ex = decodeAuthenticatorExecutions({ msgResponses: r.msgResponses as any, events: (t?.tx_response?.events ?? r.events) as any }, [msg]);
      console.log(`evm ${qor} digest=${digestVersion} code=${r.code} exec=${JSON.stringify(ex, (_k, v) => (typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? toHex(v) : v))} ${txUrl(r.txHash)}`);
    } catch (e) {
      console.log(`evm ${qor} REFUSED: ${(e as Error).message.slice(0, 600)}`);
    }
  },
  async sign(text = "QoreGuard report: paid 1 QOR to merchant for weather API") {
    const a = await accounts();
    const classicalKey = classicalKeyFromPrivate(Buffer.from(a.gas.privateKey.replace(/^0x/, ""), "hex"), "eth_secp256k1");
    const sig = signMessage({ chainId: net.chainId, signer: a.gas.cosmos, data: text, classicalKey, pqKey: a.gas.pqc });
    verifyMessage({ chainId: net.chainId, signer: a.gas.cosmos, data: text, signature: sig, pqPublicKey: a.gas.pqc.publicKey });
    console.log("local verify ok; pq sig bytes", fromBase64(sig.pq!.signature).length);
    const client = createPublicClient({ transport: http(net.evmRpc) });
    const status = await client.readContract({
      address: PRECOMPILES.pqcKeyStatus,
      abi: parseAbi(["function pqcKeyStatus(address) view returns (bool registered, uint8 algorithmId, bytes pubkey)"]),
      functionName: "pqcKeyStatus",
      args: [a.gas.evm as `0x${string}`],
    });
    console.log("pqcKeyStatus", status[0], status[1], (status[2].length - 2) / 2, "bytes");
    const abi = parseAbi(["function pqcVerify(bytes pubkey, bytes signature, bytes message) view returns (bool)"]);
    const args = [status[2], toHex(fromBase64(sig.pq!.signature)), toHex(messagePqSignBytes(net.chainId, text))] as const;
    const ok = await client.readContract({ address: PRECOMPILES.pqcVerify, abi, functionName: "pqcVerify", args });
    const gas = await client.estimateContractGas({ address: PRECOMPILES.pqcVerify, abi, functionName: "pqcVerify", args, account: a.gas.evm as `0x${string}` });
    console.log("pqcVerify on chain:", ok, "gas", gas);
  },
};

const [cmd, ...args] = process.argv.slice(2);
if (!cmds[cmd]) {
  console.log(Object.keys(cmds).join("|"));
  process.exit(1);
}
cmds[cmd](...args).catch((e) => {
  console.error("error:", e?.message ?? e);
  process.exitCode = 1;
});
