/**
 * Owner actions. In the dashboard the owner signs the payee policy and
 * messages in the QoreX wallet. Current QoreX builds refuse spending-rule
 * messages from websites, so linking, limits and revoking run here, signed by
 * an OwnerSigner (a QoreX-layout or SDK account) on the command line.
 */
import { linkAuthenticatorMsgs, parseSpendingRules, revokeAuthenticatorMsg, type UnifiedAccount } from "@qorechain/sdk";
import type { EncodeObject } from "@cosmjs/proto-signing";
import { decodeTxRaw } from "@qorechain/qoresign";
import { bytesToHex, hexToBytes, type Address, type Hex } from "viem";
import { toEvm, toQor } from "./address.ts";
import type { Network } from "./config.ts";
import { QOREGUARD_ABI, Guard, type PayeeRule } from "./guard.ts";
import { sendContractTx } from "./evm.ts";
import { ChainRefusal, sendMsg, waitForTx } from "./native.ts";
import { OWNER_MESSAGE_PREFIX, rawTx } from "./messages.ts";
import { getJson } from "./rest.ts";
import { RULE_ID, type LinkCode } from "./agent.ts";
import type { OwnerSigner } from "./signer.ts";

export interface LinkLimits {
  perTxUqor: bigint;
  dailyUqor: bigint;
  hours: number;
}

export interface Selectors {
  pay: Hex;
  postNote: Hex;
}

function checkLimits(perTxUqor: bigint, dailyUqor: bigint) {
  if (perTxUqor <= 0n || dailyUqor <= 0n) throw new Error("limits must be more than 0");
  if (perTxUqor > dailyUqor) throw new Error("the per-payment limit cannot exceed the daily limit");
}

/** Purser's spending rule: value caps, uqor only, contract calls only to pay/postNote. */
export function purserRule(perTxUqor: bigint, dailyUqor: bigint, guard: Address, selectors: Selectors) {
  checkLimits(perTxUqor, dailyUqor);
  const g = guard.toLowerCase();
  return {
    id: RULE_ID,
    enabled: true,
    perTxLimit: perTxUqor.toString(),
    dailyLimit: dailyUqor.toString(),
    allowedDenoms: ["uqor"],
    allowedEvmCalls: [`${g}/${selectors.pay}`, `${g}/${selectors.postNote}`],
  };
}

/**
 * The account's rules with Purser's first. MsgUpdateSpendingRules replaces
 * the whole set and the chain applies the first enabled rule, so other rules
 * are kept, after ours.
 */
async function rulesWithOurs(net: Network, owner: string, ours: ReturnType<typeof purserRule>) {
  // A transient REST error must not read as "no rules": the update replaces the
  // whole set, so it would delete the owner's other rules. Only 404 means none.
  const body = await getJson(net, `/qorechain/abstractaccount/v1/accounts/${owner}/spending_rules`, { retries: 3 });
  const current = body ? parseSpendingRules(body) : null;
  const others = (current?.rules ?? [])
    .filter((r) => r.id !== RULE_ID && r.id !== "qoreguard")
    .map((r) => ({
      id: r.id,
      enabled: r.enabled,
      perTxLimit: r.perTxLimit.toString(),
      dailyLimit: r.dailyLimit.toString(),
      allowedDenoms: r.allowedDenoms,
      allowedEvmCalls: r.allowedEvmCalls,
      denomLimits: r.denomLimits,
    }));
  return [ours, ...others];
}

/** The messages that link an agent's session key (any signer: QoreX or SDK). */
export async function linkMessages(net: Network, code: LinkCode, limits: LinkLimits, guard: Address, selectors: Selectors): Promise<EncodeObject[]> {
  if (!(limits.hours > 0 && limits.hours <= 720)) throw new Error("expiry must be 1 to 720 hours");
  const rules = await rulesWithOurs(net, code.owner, purserRule(limits.perTxUqor, limits.dailyUqor, guard, selectors));
  return linkAuthenticatorMsgs({
    owner: code.owner,
    chainId: net.chainId,
    scheme: "ed25519",
    pubkey: hexToBytes(`0x${code.pubkey}`),
    possessionProof: hexToBytes(`0x${code.proof}`),
    permissions: ["evm"],
    expiryUnix: Math.floor(Date.now() / 1000) + Math.round(limits.hours * 3600),
    // "purser:0x<agent> <name>": lets the dashboard tie the session key to its agent identity.
    label: `purser:${code.agentEvm} ${code.label || "Purser agent"}`.slice(0, 64),
    spendingRules: rules as any,
  }) as EncodeObject[];
}

async function sendOrThrow(owner: OwnerSigner, messages: readonly EncodeObject[], memo: string, what: string) {
  const res = await owner.send(messages, memo);
  if (res.code !== 0) throw new ChainRefusal(`${what} refused (code ${res.code}): ${res.rawLog ?? ""}`, res.code, undefined, res.txHash);
  return res.txHash;
}

export async function linkAgent(net: Network, owner: OwnerSigner, code: LinkCode, limits: LinkLimits, guard: Address, selectors: Selectors) {
  if (toQor(code.owner) !== owner.address) throw new Error(`this link code was made for ${code.owner}, not ${owner.address}`);
  return sendOrThrow(owner, await linkMessages(net, code, limits, guard, selectors), "purser: link agent", "link");
}

/** Change the chain caps for every agent key on the account, without relinking. */
export async function updateLimits(net: Network, owner: OwnerSigner, perTxUqor: bigint, dailyUqor: bigint, guard: Address, selectors: Selectors) {
  const rules = await rulesWithOurs(net, owner.address, purserRule(perTxUqor, dailyUqor, guard, selectors));
  const msg: EncodeObject = {
    typeUrl: "/qorechain.abstractaccount.v1.MsgUpdateSpendingRules",
    value: { owner: owner.address, accountAddress: owner.address, rules },
  };
  return sendOrThrow(owner, [msg], "purser: update limits", "limit update");
}

export async function revokeAgent(net: Network, owner: OwnerSigner, sessionPubkeyHex: string) {
  const pubkey = hexToBytes(`0x${sessionPubkeyHex.replace(/^0x/, "")}`);
  return sendOrThrow(owner, [revokeAuthenticatorMsg({ owner: owner.address, scheme: "ed25519", pubkey } as any)], "purser: revoke agent", "revoke");
}

export async function messageAgent(net: Network, owner: OwnerSigner, text: string) {
  const memo = OWNER_MESSAGE_PREFIX + text.trim();
  if (!text.trim()) throw new Error("the message is empty");
  if (new TextEncoder().encode(memo).length > 256) throw new Error(`message too long: at most ${256 - OWNER_MESSAGE_PREFIX.length} bytes`);
  return sendOrThrow(owner, [sendMsg(owner.address, owner.address, 1n)], memo, "message");
}

/** Split a TxRaw into the three fields `setPolicy` takes. */
export function splitTxRaw(raw: Uint8Array): { body: Hex; authInfo: Hex; classicalSig: Hex } {
  const t = decodeTxRaw(raw) as any;
  const sig: Uint8Array = t.signatures?.[0];
  if (!t.bodyBytes || !t.authInfoBytes || !sig) throw new Error("not a single-signer transaction");
  return { body: bytesToHex(t.bodyBytes), authInfo: bytesToHex(t.authInfoBytes), classicalSig: bytesToHex(sig) };
}

/**
 * The owner signs the policy memo (hybrid, ML-DSA-87) as a 1 uqor
 * self-transfer; a relayer (any hybrid account with gas, e.g. the agent
 * identity) submits the signed transaction to `setPolicy`.
 */
export async function setPolicy(
  net: Network,
  owner: OwnerSigner,
  relayer: UnifiedAccount,
  guardAddress: Address,
  agent: string,
  validUntil: bigint,
  payees: PayeeRule[],
) {
  const guard = new Guard(net, guardAddress);
  const agentEvm = toEvm(agent);
  const ownerEvm = toEvm(owner.address);
  const memo = await guard.policyMemo(ownerEvm, agentEvm, validUntil, payees);
  const nativeTx = await sendOrThrow(owner, [sendMsg(owner.address, owner.address, 1n)], memo, "policy signature");
  await waitForTx(net, nativeTx);
  const raw = await rawTx(net, nativeTx);
  if (!raw) throw new Error(`could not fetch the signed transaction ${nativeTx}`);
  const { body, authInfo, classicalSig } = splitTxRaw(raw);
  const evm = await sendContractTx(net, relayer, {
    address: guardAddress,
    abi: QOREGUARD_ABI,
    functionName: "setPolicy",
    args: [ownerEvm, agentEvm, validUntil, payees, body, authInfo, classicalSig],
  });
  return { nativeTx, evmTx: evm.hash, gasUsed: evm.gasUsed };
}
