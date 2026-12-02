/**
 * The agent side of QoreGuard: what the MCP server does with its two keys.
 *   session key  ed25519, linked to the owner's account by x/abstractaccount
 *   identity     hybrid account (ML-DSA-87 registered): relays, pays gas, signs intents
 */
import { ed25519 } from "@noble/curves/ed25519";
import {
  buildPhantomExecuteEvm,
  decodeAuthenticatorExecutions,
  fetchAuthNonce,
  fetchAuthenticators,
  fetchPqcStatus,
  fetchSpendingRules,
  resolveEvmAuthDigestVersion,
  signAuthenticatorLinkEd25519,
  type UnifiedAccount,
} from "@qorechain/sdk";
import { messagePqSignBytes, pqSign } from "@qorechain/qoresign";
import { bytesToHex, decodeErrorResult, encodeFunctionData, hexToBytes, isHex, keccak256, type Address, type Hex } from "viem";
import { toEvm, toQor } from "./address.ts";
import { GAS_PRICE_UQOR, txUrl, type Network } from "./config.ts";
import { Guard, QOREGUARD_ABI, publicClient, type Note, type PaymentIntent } from "./guard.ts";
import { broadcast, ChainRefusal, hybridVerified, TxPending, waitForTx } from "./native.ts";
import { balanceUqor } from "./rest.ts";
import { sessionExecutions } from "./activity.ts";
import { formatQor, uqorToWei, weiToUqor } from "./units.ts";

export interface AgentKeys {
  /** 32-byte ed25519 secret key (the session key). */
  sessionKey: Uint8Array;
  /** The agent's hybrid identity account. */
  identity: UnifiedAccount;
}

export const RULE_ID = "qoreguard";
export const MAX_PURPOSE_BYTES = 140;
export const MAX_NOTE_BYTES = 280;
/** EVM gas for `pay`/`postNote`: two precompile calls (~320k) plus storage. */
const EXEC_GAS = 1_200_000;
/** The envelope must provision at least the signed EVM gas limit, plus the hybrid tx overhead. */
const ENVELOPE_GAS = EXEC_GAS + 600_000;
const INTENT_TTL_SECONDS = 15 * 60;

export function sessionPublicKey(keys: Pick<AgentKeys, "sessionKey">): Uint8Array {
  return ed25519.getPublicKey(keys.sessionKey);
}

function sessionWallet(keys: AgentKeys) {
  const publicKey = sessionPublicKey(keys);
  return {
    publicKey,
    async signMessage(message: Uint8Array) {
      return { signature: ed25519.sign(message, keys.sessionKey) };
    },
  };
}

// ---------------------------------------------------------------- link code

export interface LinkCode {
  v: 1;
  owner: string;
  agent: string;
  agentEvm: Address;
  pubkey: string;
  proof: string;
  label: string;
}

const b64url = {
  encode: (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
  decode: (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))),
};

/** What the owner pastes into the dashboard: the session key, its possession proof for this owner, and the agent identity. */
export function makeLinkCode(net: Pick<Network, "chainId">, keys: AgentKeys, owner: string, label: string): string {
  const ownerQor = toQor(owner);
  const proof = signAuthenticatorLinkEd25519({ chainId: net.chainId, account: ownerQor, privateKey: keys.sessionKey }) as any;
  const code: LinkCode = {
    v: 1,
    owner: ownerQor,
    agent: keys.identity.cosmos,
    agentEvm: toEvm(keys.identity.cosmos),
    pubkey: bytesToHex(proof.pubkey).slice(2),
    proof: bytesToHex(proof.possessionProof).slice(2),
    label: label.slice(0, 64),
  };
  return "qg1:" + b64url.encode(JSON.stringify(code));
}

export function parseLinkCode(code: string): LinkCode {
  const s = code.trim();
  if (!s.startsWith("qg1:")) throw new Error("not a QoreGuard link code (it starts with qg1:)");
  let v: LinkCode;
  try {
    v = JSON.parse(b64url.decode(s.slice(4)));
  } catch {
    throw new Error("the link code is damaged: copy it again");
  }
  if (v.v !== 1 || !/^[0-9a-f]{64}$/.test(v.pubkey) || !/^[0-9a-f]+$/.test(v.proof)) throw new Error("the link code is damaged: copy it again");
  v.owner = toQor(v.owner);
  v.agent = toQor(v.agent);
  v.agentEvm = toEvm(v.agent);
  return v;
}

// ---------------------------------------------------------------- status

export type SessionState = "active" | "not-linked" | "revoked" | "expired";

export interface GuardStatus {
  owner: { address: string; evm: Address; balanceUqor: bigint };
  agent: { address: string; evm: Address; gasUqor: bigint; pqcRegistered: boolean };
  session: {
    state: SessionState;
    pubkey: string;
    permissions: string[];
    expiresAt: number | null;
    executions: bigint;
  };
  chainRule: { perTxUqor: bigint; dailyUqor: bigint; allowedEvmCalls: string[] } | null;
  policy: {
    version: bigint;
    validUntil: number;
    expired: boolean;
    payees: { address: Address; label: string; dailyCapUqor: bigint; spentTodayUqor: bigint; leftTodayUqor: bigint }[];
  } | null;
  /** Paid through QoreGuard from this owner today (UTC), across all agents. */
  spentTodayUqor: bigint;
  /** Paid through QoreGuard today (UTC) by this agent. */
  agentSpentTodayUqor: bigint;
  /** Successful session-key spends from the owner's account that did NOT go through QoreGuard (recent history). */
  unguarded: { count: number; totalUqor: bigint; latest?: { txHash: string; to: string; amountUqor: bigint; time: string } };
  problems: string[];
  /** Things the owner should know that do not stop the agent. */
  alerts: string[];
}

export class QoreGuardAgent {
  readonly guard: Guard;
  readonly ownerQor: string;
  readonly ownerEvm: Address;

  constructor(
    readonly net: Network,
    guardAddress: Address,
    readonly keys: AgentKeys,
    owner: string,
  ) {
    this.guard = new Guard(net, guardAddress);
    this.ownerQor = toQor(owner);
    this.ownerEvm = toEvm(owner);
  }

  get agentEvm(): Address {
    return toEvm(this.keys.identity.cosmos);
  }

  get sessionPubkeyHex(): string {
    return bytesToHex(sessionPublicKey(this.keys)).slice(2);
  }

  async status(): Promise<GuardStatus> {
    const now = Math.floor(Date.now() / 1000);
    const [ownerBal, gasBal, pqc, auths, rules, nonce, policy, payees, recent, execs] = await Promise.all([
      balanceUqor(this.net, this.ownerQor),
      balanceUqor(this.net, this.keys.identity.cosmos),
      fetchPqcStatus({ rest: this.net.rest, address: this.keys.identity.cosmos }).catch(() => null),
      fetchAuthenticators({ rest: this.net.rest, address: this.ownerQor }).catch(() => []),
      fetchSpendingRules({ rest: this.net.rest, address: this.ownerQor }).catch(() => null),
      fetchAuthNonce({ rest: this.net.rest, address: this.ownerQor, pubkey: sessionPublicKey(this.keys) }).catch(() => null),
      this.guard.policyOf(this.ownerEvm, this.agentEvm).catch(() => null),
      this.guard.payeesOf(this.ownerEvm, this.agentEvm).catch(() => []),
      this.guard.recentPayments(this.ownerEvm, 0, 50).catch(() => []),
      sessionExecutions(this.net, this.ownerQor, this.guard.address, 50).catch(() => []),
    ]);
    // Spends outside QoreGuard by keys that can still act (linked, not revoked, not expired).
    const liveKeys = new Set(auths.filter((a) => !a.revoked && Number(a.expiryUnix) > now).map((a) => a.pubkeyHex.toLowerCase()));
    const outside = execs.filter((e) => !e.guarded && e.success && e.amountUqor > 0n && liveKeys.has(e.pubkey.toLowerCase()));

    const me = auths.find((a) => a.pubkeyHex.toLowerCase() === this.sessionPubkeyHex);
    const expiresAt = me ? Number(me.expiryUnix) : null;
    const state: SessionState = !me ? "not-linked" : me.revoked ? "revoked" : expiresAt !== null && expiresAt <= now ? "expired" : "active";
    const rule = rules?.rules.find((r) => r.enabled) ?? null;

    const dayStart = BigInt(now - (now % 86400));
    const today = recent.filter((p) => p.at >= dayStart);
    const spentToday = today.reduce((s, p) => s + weiToUqorFloor(p.amount), 0n);
    const agentSpentToday = today.filter((p) => p.agent.toLowerCase() === this.agentEvm.toLowerCase()).reduce((s, p) => s + weiToUqorFloor(p.amount), 0n);

    const policyView =
      policy && policy.version > 0n
        ? {
            version: policy.version,
            validUntil: Number(policy.validUntil),
            expired: Number(policy.validUntil) < now,
            payees: payees.map(({ rule: r, spentToday: s }) => {
              const cap = weiToUqorFloor(r.dailyCap);
              const spent = weiToUqorFloor(s);
              return { address: r.payee, label: r.label, dailyCapUqor: cap, spentTodayUqor: spent, leftTodayUqor: cap > spent ? cap - spent : 0n };
            }),
          }
        : null;

    const problems: string[] = [];
    const alertsEarly: string[] = [];
    if (state === "not-linked") problems.push("The owner has not linked this agent yet: give them the link code (qoreguard link-code).");
    if (state === "revoked") problems.push("The owner revoked this agent. It can no longer spend.");
    if (state === "expired") problems.push("The agent's session key expired. Ask the owner to link it again.");
    if (me && !me.permissions.includes("evm") && !me.permissions.includes("all")) problems.push('The session key lacks the "evm" permission QoreGuard uses.');
    if (!rule) problems.push("The owner's account has no enabled spending rule.");
    if (!policyView) problems.push("The owner has not set a payee policy for this agent yet.");
    else if (policyView.expired) problems.push("The owner's payee policy for this agent has expired.");
    else if (!policyView.payees.length) problems.push("The owner's policy allows no payees (the agent is frozen).");
    if (!pqc?.registered) problems.push("The agent identity has no ML-DSA-87 key registered yet (qoreguard register).");
    const alerts: string[] = [...alertsEarly];
    if (outside.length)
      alerts.push(`${outside.length} recent transfer(s) by a still-active session key did not go through QoreGuard (${formatQor(outside.reduce((s, e) => s + e.amountUqor, 0n))}). If the owner did not expect them, they should revoke the key.`);
    const perAction = BigInt(Math.ceil(ENVELOPE_GAS * GAS_PRICE_UQOR));
    if (gasBal < perAction) problems.push(`The agent identity has only ${formatQor(gasBal)} for fees, less than one action (~${formatQor(perAction)}); send it some testnet QOR.`);
    else if (gasBal < perAction * 5n) alertsEarly.push(`Fees are running low: about ${gasBal / perAction} actions left (${formatQor(gasBal)}).`);

    return {
      owner: { address: this.ownerQor, evm: this.ownerEvm, balanceUqor: ownerBal },
      agent: { address: this.keys.identity.cosmos, evm: this.agentEvm, gasUqor: gasBal, pqcRegistered: !!pqc?.registered },
      session: { state, pubkey: this.sessionPubkeyHex, permissions: me?.permissions ?? [], expiresAt, executions: nonce?.nonce ?? 0n },
      chainRule: rule ? { perTxUqor: rule.perTxLimit, dailyUqor: rule.dailyLimit, allowedEvmCalls: rule.allowedEvmCalls } : null,
      policy: policyView,
      spentTodayUqor: spentToday,
      agentSpentTodayUqor: agentSpentToday,
      unguarded: {
        count: outside.length,
        totalUqor: outside.reduce((s, e) => s + e.amountUqor, 0n),
        latest: outside[0] ? { txHash: outside[0].txHash, to: outside[0].to, amountUqor: outside[0].amountUqor, time: outside[0].time } : undefined,
      },
      problems,
      alerts,
    };
  }

  /** Resolve a payee given as qor1…, 0x… or a policy label. */
  async resolvePayee(payee: string): Promise<Address> {
    try {
      return toEvm(payee);
    } catch {
      const rows = await this.guard.payeesOf(this.ownerEvm, this.agentEvm);
      const hit = rows.filter((r) => r.rule.label.toLowerCase() === payee.trim().toLowerCase());
      if (hit.length === 1) return hit[0].rule.payee;
      throw new Error(`"${payee}" is not an address or the label of an allowed payee (${rows.map((r) => r.rule.label).join(", ") || "none"})`);
    }
  }

  private signQoreSign(data: string): Hex {
    return bytesToHex(pqSign(this.keys.identity.pqc.secretKey, messagePqSignBytes(this.net.chainId, data)));
  }

  /** One execution at a time per agent: the session key's nonce is a single counter. */
  private execQueue: Promise<unknown> = Promise.resolve();
  private lastNonce: bigint | null = null;

  /**
   * Execute a call on QoreGuard from the owner's account through the session key.
   * `confirm` asks the contract whether the action took effect (intentUsed /
   * noteUsed): after a timeout or an unreadable result, that is the truth.
   */
  private execute(data: Hex, valueWei: bigint, memo: string, confirm: () => Promise<boolean>) {
    const run = this.execQueue.then(() => this.executeOnce(data, valueWei, memo, confirm, 0));
    this.execQueue = run.catch(() => undefined);
    return run;
  }

  private async executeOnce(data: Hex, valueWei: bigint, memo: string, confirm: () => Promise<boolean>, attempt: number): Promise<{ txHash: string; height?: number; pqcVerified: boolean; gasUsed: bigint }> {
    const [fetched, digestVersion] = await Promise.all([
      fetchAuthNonce({ rest: this.net.rest, address: this.ownerQor, pubkey: sessionPublicKey(this.keys) }),
      resolveEvmAuthDigestVersion({ rest: this.net.rest }),
    ]);
    // The REST view can lag one block behind our own last execution.
    const nonce = this.lastNonce !== null && this.lastNonce + 1n > fetched.nonce ? this.lastNonce + 1n : fetched.nonce;
    const msg = await buildPhantomExecuteEvm({
      wallet: sessionWallet(this.keys) as any,
      relayer: this.keys.identity.cosmos,
      chainId: this.net.chainId,
      account: this.ownerQor,
      to: this.guard.address,
      value: valueWei.toString(),
      data: hexToBytes(data),
      gasLimit: EXEC_GAS,
      nonce,
      digestVersion,
    });
    let res;
    try {
      res = await broadcast(this.net, this.keys.identity, [msg], { memo, gas: ENVELOPE_GAS });
    } catch (e) {
      if (e instanceof TxPending) {
        const seen = e.txHash ? await waitForTx(this.net, e.txHash, 30_000) : null;
        if (!seen && !(await confirm().catch(() => false)))
          throw new TxPending(`Submitted${e.txHash ? ` as ${e.txHash}` : ""} but not confirmed yet; it may still land. Check it before trying again (check_transaction / list_payments).`, e.txHash);
        this.lastNonce = nonce;
        return { txHash: e.txHash ?? "", pqcVerified: seen ? hybridVerified(seen.tx_response.events) : false, gasUsed: 0n };
      }
      // Our nonce was taken (another process using the same keys): read it again once.
      if (attempt === 0 && e instanceof ChainRefusal && /replay|nonce|sequence/i.test(e.message) && !/spending limit|permission/i.test(e.message)) {
        this.lastNonce = null;
        return this.executeOnce(data, valueWei, memo, confirm, 1);
      }
      if (!(e instanceof ChainRefusal) && (await confirm().catch(() => false))) return { txHash: "", pqcVerified: false, gasUsed: 0n };
      throw e;
    }
    this.lastNonce = nonce;
    if (res.code !== 0) throw new ChainRefusal(`QoreChain refused the transaction (code ${res.code}): ${res.rawLog ?? ""}`, res.code, undefined, res.txHash);
    const indexed = await waitForTx(this.net, res.txHash, 20_000);
    const events = (indexed?.tx_response?.events ?? res.events) as any[];
    const [x] = decodeAuthenticatorExecutions({ msgResponses: res.msgResponses as any, events: events as any }, [msg]);
    if (!x) {
      // No execution result to read: ask the contract instead of guessing.
      if (await confirm().catch(() => false)) return { txHash: res.txHash, height: res.height, pqcVerified: hybridVerified(events), gasUsed: 0n };
      throw new TxPending(`Included in ${res.txHash}, but the contract does not show it yet. Check it before trying again.`, res.txHash);
    }
    if (!x.success) {
      let reason: string | undefined = decodeRevert(x.ret) ?? x.reason;
      if ((!reason || /execution reverted/i.test(reason)) && x.lane === "evm") {
        // The chain reports only "execution reverted"; the same call as a dry
        // run names the contract's rule (state has not changed: it reverted).
        reason = await this.simulate(data, valueWei).then(
          () => reason,
          (e: Error) => e.message.replace(/^QoreGuard contract would refuse it: /, ""),
        );
      }
      const why = reason ?? x.vmError ?? "execution failed";
      throw new ChainRefusal(/^the QoreGuard/i.test(why) ? why.replace(/^t/, "T") : `QoreChain refused it: ${why}`, undefined, "abstractaccount", res.txHash);
    }
    return { txHash: res.txHash, height: res.height, pqcVerified: hybridVerified(events), gasUsed: x.gasUsed ?? 0n };
  }
  /** Dry-run a call from the owner's address: a revert here costs nothing and names the rule. */
  private async simulate(data: Hex, valueWei: bigint) {
    try {
      await publicClient(this.net).call({ account: this.ownerEvm, to: this.guard.address, data, value: valueWei, gas: BigInt(EXEC_GAS) });
    } catch (e) {
      const why = decodeRevert((e as any)?.data ?? (e as any)?.cause?.data) ?? (e as Error).message.split("\n")[0];
      throw new ChainRefusal(/^the QoreGuard/i.test(why) ? why.replace(/^t/, "T") : `QoreGuard contract would refuse it: ${why}`);
    }
  }

  async pay(input: { payee: string; amountUqor: bigint; purpose: string; ref?: Hex; skipChecks?: boolean }) {
    const purpose = input.purpose.trim();
    const purposeBytes = new TextEncoder().encode(purpose).length;
    if (!purposeBytes || purposeBytes > MAX_PURPOSE_BYTES) throw new Error(`purpose must be 1 to ${MAX_PURPOSE_BYTES} bytes`);
    if (input.amountUqor <= 0n) throw new Error("amount must be more than 0");
    if (input.ref && !(isHex(input.ref) && input.ref.length === 66)) throw new Error("ref must be a 0x-prefixed 32-byte hex value");
    const payee = await this.resolvePayee(input.payee);

    if (!input.skipChecks) {
      const st = await this.status();
      const blocking = st.problems.filter((p) => !p.startsWith("The agent identity has only"));
      if (st.session.state !== "active" || !st.policy || st.policy.expired) throw new ChainRefusal(blocking.join(" ") || "QoreGuard is not ready to pay.");
      if (st.chainRule && st.chainRule.perTxUqor > 0n && input.amountUqor > st.chainRule.perTxUqor)
        throw new ChainRefusal(`${formatQor(input.amountUqor)} is above the owner's per-payment limit of ${formatQor(st.chainRule.perTxUqor)} (enforced by QoreChain).`);
      const p = st.policy.payees.find((x) => x.address === payee);
      if (!p) throw new ChainRefusal(`${payee} is not on the owner's payee list (${st.policy.payees.map((x) => x.label).join(", ") || "empty"}).`);
      if (input.amountUqor > p.leftTodayUqor)
        throw new ChainRefusal(`Only ${formatQor(p.leftTodayUqor)} of today's ${formatQor(p.dailyCapUqor)} limit for ${p.label} is left.`);
    }

    const intent: PaymentIntent = {
      owner: this.ownerEvm,
      agent: this.agentEvm,
      payee,
      amount: uqorToWei(input.amountUqor),
      ref: input.ref ?? `0x${"00".repeat(32)}`,
      deadline: BigInt(Math.floor(Date.now() / 1000) + INTENT_TTL_SECONDS),
      salt: randomSalt(),
      purpose,
    };
    const [message, intentId] = await Promise.all([this.guard.intentMessage(intent), this.guard.intentId(intent)]);
    const agentSig = this.signQoreSign(message);
    const data = encodeFunctionData({ abi: QOREGUARD_ABI, functionName: "pay", args: [intent, agentSig] });
    if (!input.skipChecks) await this.simulate(data, intent.amount);
    const r = await this.execute(data, intent.amount, `qoreguard pay ${formatQor(input.amountUqor)}`, () => this.guard.intentUsed(intentId));
    return {
      ...r,
      intentId,
      payee,
      amountUqor: input.amountUqor,
      purpose,
      signedMessage: message,
      agentSigHash: keccak256(agentSig),
      explorer: txUrl(r.txHash),
    };
  }

  async note(text: string) {
    const t = text.trim();
    const n = new TextEncoder().encode(t).length;
    if (!n || n > MAX_NOTE_BYTES) throw new Error(`a note is 1 to ${MAX_NOTE_BYTES} bytes`);
    const note: Note = { owner: this.ownerEvm, agent: this.agentEvm, salt: randomSalt(), text: t };
    const [message, noteId] = await Promise.all([this.guard.noteMessage(note), this.guard.noteId(note)]);
    const agentSig = this.signQoreSign(message);
    const data = encodeFunctionData({ abi: QOREGUARD_ABI, functionName: "postNote", args: [note, agentSig] });
    await this.simulate(data, 0n);
    const r = await this.execute(data, 0n, "qoreguard note", () => this.guard.noteUsed(noteId));
    return { ...r, noteId, signedMessage: message, explorer: txUrl(r.txHash) };
  }
}

function randomSalt(): bigint {
  const b = crypto.getRandomValues(new Uint8Array(8));
  return BigInt(bytesToHex(b));
}

function weiToUqorFloor(wei: bigint): bigint {
  try {
    return weiToUqor(wei);
  } catch {
    return wei / 1_000_000_000_000n;
  }
}

const q = (wei: unknown) => formatQor(weiToUqorFloor(BigInt(wei as bigint)));

/** QoreGuard's custom errors in plain words. */
function explainGuardError(name: string, a: readonly unknown[]): string {
  switch (name) {
    case "DailyCapExceeded":
      return `the QoreGuard contract refused it: ${a[0]} has ${q(BigInt(a[3] as bigint) > BigInt(a[1] as bigint) ? BigInt(a[3] as bigint) - BigInt(a[1] as bigint) : 0n)} left of its ${q(a[3])} daily limit today (asked ${q(a[2])})`;
    case "PayeeNotAllowed":
      return `the QoreGuard contract refused it: ${a[2]} is not on the owner's payee list`;
    case "NoPolicy":
      return "the QoreGuard contract refused it: the owner has not set a payee policy for this agent";
    case "PolicyExpired":
      return `the QoreGuard contract refused it: the owner's payee policy expired at ${new Date(Number(a[2]) * 1000).toISOString()}`;
    case "IntentExpired":
      return "the QoreGuard contract refused it: the signed payment intent expired";
    case "IntentAlreadyUsed":
      return "the QoreGuard contract refused it: this exact payment was already made";
    case "RefAlreadyPaid":
      return `the QoreGuard contract refused it: invoice ${a[1]} was already paid`;
    case "InvalidPqcSignature":
      return `the QoreGuard contract refused it: the ML-DSA-87 signature of ${a[0]} did not verify`;
    case "PqcKeyNotRegistered":
      return `the QoreGuard contract refused it: ${a[0]} has no ML-DSA-87 key registered on chain`;
    case "CallerNotOwner":
      return "the QoreGuard contract refused it: the intent names another owner";
    case "TransferFailed":
      return `the QoreGuard contract refused it: the payee ${a[0]} did not accept the transfer`;
    default:
      return `the QoreGuard contract refused it: ${name}(${a.map((x) => (typeof x === "bigint" ? x.toString() : String(x))).join(", ")})`;
  }
}

/** Decode revert data from QoreGuard into a readable error, when possible. */
export function decodeRevert(data: unknown): string | undefined {
  const hex = data instanceof Uint8Array ? bytesToHex(data) : typeof data === "string" ? data : undefined;
  if (!hex || hex === "0x" || !isHex(hex)) return undefined;
  try {
    const e = decodeErrorResult({ abi: QOREGUARD_ABI, data: hex as Hex });
    return explainGuardError(e.errorName, (e.args ?? []) as readonly unknown[]);
  } catch {
    return `revert ${hex.slice(0, 10)}`;
  }
}