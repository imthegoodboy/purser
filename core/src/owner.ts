/**
 * Owner actions. In the product the owner signs these in the QoreX wallet
 * (dashboard). These Node versions sign with an SDK account and serve the
 * command line, tests and demos on testnet.
 */
import { linkAuthenticatorMsgs, revokeAuthenticatorMsg, type UnifiedAccount } from "@qorechain/sdk";
import { decodeTxRaw } from "@qorechain/qoresign";
import { bytesToHex, hexToBytes, type Address, type Hex } from "viem";
import { toEvm, toQor } from "./address.ts";
import type { Network } from "./config.ts";
import { QOREGUARD_ABI, Guard, type PayeeRule } from "./guard.ts";
import { sendContractTx } from "./evm.ts";
import { broadcast, ChainRefusal, sendMsg, waitForTx } from "./native.ts";
import { OWNER_MESSAGE_PREFIX, rawTx } from "./messages.ts";
import { RULE_ID, type LinkCode } from "./agent.ts";

export interface LinkLimits {
  perTxUqor: bigint;
  dailyUqor: bigint;
  hours: number;
}

/** The messages that link an agent's session key, for any signer (QoreX or SDK). */
export function linkMessages(net: Pick<Network, "chainId">, code: LinkCode, limits: LinkLimits, guard: Address, selectors: { pay: Hex; postNote: Hex }) {
  if (limits.perTxUqor <= 0n || limits.dailyUqor <= 0n) throw new Error("limits must be more than 0");
  if (limits.perTxUqor > limits.dailyUqor) throw new Error("the per-payment limit cannot exceed the daily limit");
  if (!(limits.hours > 0 && limits.hours <= 720)) throw new Error("expiry must be 1 to 720 hours");
  const g = guard.toLowerCase();
  return linkAuthenticatorMsgs({
    owner: code.owner,
    chainId: net.chainId,
    scheme: "ed25519",
    pubkey: hexToBytes(`0x${code.pubkey}`),
    possessionProof: hexToBytes(`0x${code.proof}`),
    permissions: ["evm"],
    expiryUnix: Math.floor(Date.now() / 1000) + Math.round(limits.hours * 3600),
    // "qg:0x<agent> <name>": lets the dashboard tie the session key to its agent identity.
    label: `qg:${code.agentEvm} ${code.label || "QoreGuard agent"}`.slice(0, 64),
    spendingRule: {
      id: RULE_ID,
      enabled: true,
      perTxLimit: limits.perTxUqor.toString(),
      dailyLimit: limits.dailyUqor.toString(),
      allowedDenoms: ["uqor"],
      allowedEvmCalls: [`${g}/${selectors.pay}`, `${g}/${selectors.postNote}`],
    } as any,
  });
}

export async function linkAgent(net: Network, owner: UnifiedAccount, code: LinkCode, limits: LinkLimits, guard: Address, selectors: { pay: Hex; postNote: Hex }) {
  if (toQor(code.owner) !== owner.cosmos) throw new Error(`this link code was made for ${code.owner}, not ${owner.cosmos}`);
  const res = await broadcast(net, owner, linkMessages(net, code, limits, guard, selectors), { memo: "qoreguard: link agent" });
  if (res.code !== 0) throw new ChainRefusal(`link refused (code ${res.code}): ${res.rawLog}`, res.code);
  return res.txHash;
}

export async function revokeAgent(net: Network, owner: UnifiedAccount, sessionPubkeyHex: string) {
  const res = await broadcast(net, owner, [revokeAuthenticatorMsg({ owner: owner.cosmos, scheme: "ed25519", pubkey: hexToBytes(`0x${sessionPubkeyHex.replace(/^0x/, "")}`) } as any)], { memo: "qoreguard: revoke agent" });
  if (res.code !== 0) throw new ChainRefusal(`revoke refused (code ${res.code}): ${res.rawLog}`, res.code);
  return res.txHash;
}

export async function messageAgent(net: Network, owner: UnifiedAccount, text: string) {
  const memo = OWNER_MESSAGE_PREFIX + text.trim();
  if (new TextEncoder().encode(memo).length > 256) throw new Error(`message too long: at most ${256 - OWNER_MESSAGE_PREFIX.length} bytes`);
  const res = await broadcast(net, owner, [sendMsg(owner.cosmos, owner.cosmos, 1n)], { memo });
  if (res.code !== 0) throw new ChainRefusal(`message refused (code ${res.code}): ${res.rawLog}`, res.code);
  return res.txHash;
}

/** Split a TxRaw into the three fields `setPolicy` takes. */
export function splitTxRaw(raw: Uint8Array): { body: Hex; authInfo: Hex; classicalSig: Hex } {
  const t = decodeTxRaw(raw) as any;
  const sig: Uint8Array = t.signatures?.[0];
  if (!t.bodyBytes || !t.authInfoBytes || !sig) throw new Error("not a single-signer transaction");
  return { body: bytesToHex(t.bodyBytes), authInfo: bytesToHex(t.authInfoBytes), classicalSig: bytesToHex(sig) };
}

/**
 * Owner signs the policy memo (hybrid, ML-DSA-87) as a 1 uqor self-transfer;
 * the relayer submits the signed transaction to `setPolicy`.
 */
export async function setPolicy(
  net: Network,
  owner: UnifiedAccount,
  relayer: UnifiedAccount,
  guardAddress: Address,
  agent: string,
  validUntil: bigint,
  payees: PayeeRule[],
) {
  const guard = new Guard(net, guardAddress);
  const agentEvm = toEvm(agent);
  const ownerEvm = toEvm(owner.cosmos);
  const memo = await guard.policyMemo(ownerEvm, agentEvm, validUntil, payees);
  const signed = await broadcast(net, owner, [sendMsg(owner.cosmos, owner.cosmos, 1n)], { memo });
  if (signed.code !== 0) throw new ChainRefusal(`policy signature refused (code ${signed.code}): ${signed.rawLog}`, signed.code);
  await waitForTx(net, signed.txHash);
  const raw = await rawTx(net, signed.txHash);
  if (!raw) throw new Error(`could not fetch the signed transaction ${signed.txHash}`);
  const { body, authInfo, classicalSig } = splitTxRaw(raw);
  const evm = await sendContractTx(net, relayer, {
    address: guardAddress,
    abi: QOREGUARD_ABI,
    functionName: "setPolicy",
    args: [ownerEvm, agentEvm, validUntil, payees, body, authInfo, classicalSig],
  });
  return { nativeTx: signed.txHash, evmTx: evm.hash, gasUsed: evm.gasUsed };
}
