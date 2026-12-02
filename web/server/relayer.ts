/**
 * The Purser relayer: takes the hash of a QoreX-signed native transaction
 * whose memo commits to a payee policy (or to the approval / decline of an
 * agent's request), fetches the transaction from the chain itself and submits
 * it to the contract (`setPolicy`, `approve`, `decline`), paying the EVM gas
 * (QoreX cannot sign EVM transactions).
 *
 * Trust model: the relayer is not trusted. It never sees the owner's keys and
 * cannot forge or alter a policy: the contract parses the raw transaction,
 * checks that its memo commits to exactly these (owner, agent, version,
 * validUntil, payees), and verifies the owner's ML-DSA-87 signature with the
 * pqcKeyStatus / pqcVerify precompiles. The worst a faulty relayer can do is
 * not relay, and anyone can relay the same transaction instead.
 *
 * Blast radius of the relayer key: its EVM window is scoped to the QoreGuard
 * contract only (`allowedTargets`), with a capped value and expiry.
 */
import { evmWindowCost, evmWindowStatus } from "@qorechain/evm";
import { deriveUnifiedAccount, openEvmWindowMsg, validateMnemonic, type UnifiedAccount } from "@qorechain/sdk";
import {
  BaseError,
  ContractFunctionRevertedError,
  createWalletClient,
  getAddress,
  http,
  isAddress,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { qorToEvm } from "../src/lib/address";
import { publicClient, qorechainDiana, waitForNativeTx } from "../src/lib/chain";
import { GUARD, LIMITS, MEMO, NETWORK } from "../src/lib/config";
import { decodeHybridTx } from "../src/lib/hybridTx";
import { broadcastNative } from "./native";

// ───────────────────────────── types ─────────────────────────────

export interface PayeeRuleJson {
  payee: string;
  dailyCap: string;
  label: string;
}

export interface TermsJson {
  validUntil?: string;
  relayBy?: string;
  agentDailyCap?: string;
  budget?: string;
  maxPaymentsPerDay?: string | number;
  approvalAbove?: string;
}

export interface RelayInput {
  kind?: string;
  owner?: string;
  agent?: string;
  /** v2 policy terms; `validUntil` at top level is accepted as a shorthand. */
  terms?: TermsJson;
  validUntil?: string;
  payees?: PayeeRuleJson[];
  /** approve / decline */
  requestId?: string;
  txHash?: string;
}

export interface RelayOutput {
  status: "set" | "already-set" | "approved" | "declined" | "already-answered";
  kind?: "policy" | "approve" | "decline";
  requestId?: string;
  owner: Address;
  agent: Address;
  version?: string;
  nativeTx: string;
  evmTx?: Hex;
  evmBlock?: string;
}

export class RelayError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface PayeeRule {
  payee: Address;
  dailyCap: bigint;
  label: string;
}

// ──────────────────────────── settings ────────────────────────────

/** Upper bound for one relay transaction; setPolicy with 16 payees and a ~5 KB tx stays well below. */
const MAX_RELAY_GAS = 6_000_000n;
/** Gas a typical relay is budgeted at when sizing the window. */
const BUDGET_GAS_PER_TX = 3_000_000n;
/** Window sizing: one window lasts up to 17,280 blocks (~7 h) or 100 relays. */
const WINDOW_BLOCKS = 17_280n;
const WINDOW_TXS = 100n;
const WINDOW_MIN_BLOCKS_LEFT = 30n;
const MAX_UINT128 = (1n << 128n) - 1n;
const MAX_UINT64 = (1n << 64n) - 1n;
const MAX_UINT32 = (1n << 32n) - 1n;
/** Abuse limits (stateless, so they hold across serverless instances). */
const POLICY_COOLDOWN_S = 60n;
const MAX_AGENTS_PER_OWNER = 8;
const MIN_RELAYER_BALANCE_UQOR = 1_000_000n;
const ZERO_HASH = `0x${"0".repeat(64)}`;

const utf8 = new TextEncoder();

// ───────────────────────────── helpers ─────────────────────────────

function parseAddress(v: unknown, what: string): Address {
  if (typeof v !== "string" || !isAddress(v, { strict: false })) throw new RelayError(400, "BAD_INPUT", `${what} must be a 0x address.`);
  return getAddress(v);
}

/** Check everything the contract would refuse, so the caller gets a precise answer before any gas is spent. */
function parseInput(input: RelayInput) {
  if (!input || typeof input !== "object") throw new RelayError(400, "BAD_INPUT", "The request body must be a JSON object.");
  if (input.kind !== undefined && input.kind !== "policy") throw new RelayError(400, "BAD_KIND", "parseInput handles policies only.");

  const hash = String(input.txHash ?? "").replace(/^0x/i, "").toUpperCase();
  if (!/^[0-9A-F]{64}$/.test(hash)) throw new RelayError(400, "BAD_TX_HASH", "txHash must be a 32-byte hex hash.");

  const owner = parseAddress(input.owner, "owner");
  const agent = parseAddress(input.agent, "agent");
  if (owner === agent) throw new RelayError(422, "AGENT_IS_OWNER", "The agent must be a different account from the owner.");
  if (/^0x0{40}$/i.test(agent)) throw new RelayError(422, "BAD_AGENT", "The agent address cannot be zero.");

  const t = input.terms ?? {};
  const num = (v: unknown, what: string, max: bigint, dflt?: bigint): bigint => {
    if ((v === undefined || v === "") && dflt !== undefined) return dflt;
    const s = typeof v === "number" ? String(v) : v;
    if (typeof s !== "string" || !/^\d{1,39}$/.test(s)) throw new RelayError(400, "BAD_INPUT", `${what} must be a decimal string.`);
    const n = BigInt(s);
    if (n > max) throw new RelayError(400, "BAD_INPUT", `${what} is out of range.`);
    return n;
  };
  const validUntil = num(t.validUntil ?? input.validUntil, "validUntil", MAX_UINT64);
  const terms = {
    validUntil,
    relayBy: num(t.relayBy, "relayBy", MAX_UINT64, 0n),
    agentDailyCap: num(t.agentDailyCap, "agentDailyCap", MAX_UINT128, 0n),
    budget: num(t.budget, "budget", MAX_UINT128, 0n),
    maxPaymentsPerDay: Number(num(t.maxPaymentsPerDay, "maxPaymentsPerDay", MAX_UINT32, 0n)),
    approvalAbove: num(t.approvalAbove, "approvalAbove", MAX_UINT128, 0n),
  };
  if (terms.relayBy === 0n) throw new RelayError(400, "BAD_INPUT", "terms.relayBy (the relay deadline the owner signed) is required.");

  if (!Array.isArray(input.payees)) throw new RelayError(400, "BAD_INPUT", "payees must be a list.");
  if (input.payees.length > LIMITS.maxPayees) {
    throw new RelayError(422, "TOO_MANY_PAYEES", `A policy can name at most ${LIMITS.maxPayees} payees.`);
  }
  const seen = new Set<string>();
  const payees: PayeeRule[] = input.payees.map((p, i) => {
    const n = `Payee ${i + 1}`;
    if (!p || typeof p !== "object") throw new RelayError(400, "BAD_INPUT", `${n} is not an object.`);
    const payee = parseAddress(p.payee, `${n}'s address`);
    if (/^0x0{40}$/i.test(payee)) throw new RelayError(422, "ZERO_PAYEE", `${n}'s address cannot be zero.`);
    if (payee === owner) throw new RelayError(422, "PAYEE_IS_OWNER", `${n} is the owner's own address.`);
    if (payee === agent) throw new RelayError(422, "PAYEE_IS_AGENT", `${n} is the agent itself.`);
    if (seen.has(payee)) throw new RelayError(422, "DUPLICATE_PAYEE", `${n} appears twice in the policy.`);
    seen.add(payee);
    if (typeof p.dailyCap !== "string" || !/^\d{1,39}$/.test(p.dailyCap)) {
      throw new RelayError(400, "BAD_INPUT", `${n}'s dailyCap must be wei as a decimal string.`);
    }
    const dailyCap = BigInt(p.dailyCap);
    if (dailyCap === 0n) throw new RelayError(422, "ZERO_DAILY_CAP", `${n}'s daily cap must be more than zero.`);
    if (dailyCap > MAX_UINT128) throw new RelayError(422, "BAD_INPUT", `${n}'s daily cap is out of range.`);
    if (typeof p.label !== "string") throw new RelayError(400, "BAD_INPUT", `${n}'s label must be a string.`);
    const bytes = utf8.encode(p.label).length;
    if (bytes < 1 || bytes > LIMITS.maxLabelBytes) {
      throw new RelayError(422, "BAD_LABEL", `${n}'s label must be 1 to ${LIMITS.maxLabelBytes} bytes.`);
    }
    return { payee, dailyCap, label: p.label };
  });

  return { hash, owner, agent, validUntil, terms, payees };
}

const ERRORS: Record<string, [number, string]> = {
  CallerNotOwner: [403, "The signed transaction was not sent by the policy's owner."],
  BadLabelLength: [422, `Every payee needs a label of 1 to ${LIMITS.maxLabelBytes} bytes.`],
  PayeeIsGuard: [422, "A payee cannot be the QoreGuard contract itself."],
  DuplicatePqcSignature: [422, "This transaction carries more than one ML-DSA-87 signature."],
  UnsupportedKeyAlgorithm: [403, "The owner's registered key is not an ML-DSA-87 key."],
  InvalidSignatureLength: [422, "This transaction does not carry a valid ML-DSA-87 signature."],
  InvalidNativeChainId: [422, "The signed transaction is for another chain."],
  NotOwner: [403, "The signed transaction was not sent by the policy's owner."],
  OwnerMismatch: [403, "The signed transaction was not sent by the policy's owner."],
  WrongSigner: [403, "The signed transaction was not sent by the policy's owner."],
  ZeroOwner: [422, "The owner address cannot be zero."],
  ZeroAgent: [422, "The agent address cannot be zero."],
  InvalidAgent: [422, "The agent address is not valid."],
  AgentIsOwner: [422, "The agent must be a different account from the owner."],
  ValidUntilInPast: [422, "The policy's end date has already passed."],
  PolicyExpired: [422, "The policy's end date has already passed."],
  InvalidValidUntil: [422, "The policy's end date is not valid."],
  TooManyPayees: [422, `A policy can name at most ${LIMITS.maxPayees} payees.`],
  ZeroPayee: [422, "A payee address cannot be zero."],
  DuplicatePayee: [422, "A payee appears twice in the policy."],
  PayeeIsOwner: [422, "A payee cannot be the owner's own address."],
  ZeroDailyCap: [422, "Every payee needs a daily cap above zero."],
  BadLabel: [422, `Every payee needs a label of 1 to ${LIMITS.maxLabelBytes} bytes.`],
  InvalidLabel: [422, `Every payee needs a label of 1 to ${LIMITS.maxLabelBytes} bytes.`],
  LabelTooLong: [422, `Every payee needs a label of 1 to ${LIMITS.maxLabelBytes} bytes.`],
  EmptyLabel: [422, `Every payee needs a label of 1 to ${LIMITS.maxLabelBytes} bytes.`],
  WrongMemo: [422, "The signed memo does not match this policy (it may have changed since you signed)."],
  MemoMismatch: [422, "The signed memo does not match this policy (it may have changed since you signed)."],
  NativeTxAlreadyUsed: [409, "This signed transaction has already been used for a policy."],
  NativeTxUsed: [409, "This signed transaction has already been used for a policy."],
  PqcKeyNotRegistered: [403, "The owner's account has no registered ML-DSA-87 key on QoreChain."],
  UnexpectedPqcKey: [403, "The owner's registered key is not an ML-DSA-87 key."],
  InvalidPqcSignature: [403, "The owner's ML-DSA-87 signature did not verify against the registered key."],
  MissingPqcSignature: [422, "This transaction does not carry an ML-DSA-87 signature."],
  UnexpectedPqcSignatureLength: [422, "This transaction does not carry a valid ML-DSA-87 signature."],
  UnsupportedPqcAlgorithm: [422, "This transaction does not carry a valid ML-DSA-87 signature."],
  MalformedTx: [422, "The signed transaction could not be read by the contract."],
  WrongChain: [422, "The signed transaction is for another chain."],
  PqcPrecompileUnavailable: [503, "QoreChain's PQC precompiles are not answering. Try again shortly."],
  ProofExpired: [422, "The signed policy was not delivered before its relay deadline (30 minutes). Sign it again."],
  ProofAlreadyUsed: [409, "This signature has already been used."],
  PayeeIsAgent: [422, "A payee cannot be the agent itself."],
  RequestNotPending: [409, "This approval request is no longer pending."],
  RequestExpired: [422, "This approval request has expired."],
  UnknownRequest: [404, "There is no such approval request."],
  NotRequestOwner: [403, "This approval request belongs to another owner."],
};

/** Turn a contract revert into something a person can act on. */
function explainRevert(err: unknown): RelayError {
  if (err instanceof RelayError) return err;
  if (err instanceof BaseError) {
    const revert = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName;
      if (name && ERRORS[name]) return new RelayError(ERRORS[name][0], name, ERRORS[name][1]);
      if (name) return new RelayError(422, name, `The QoreGuard contract refused this policy (${name}).`);
      const reason = revert.reason ?? revert.signature;
      return new RelayError(422, "REVERTED", `The QoreGuard contract refused this policy${reason ? ` (${reason})` : ""}.`);
    }
    return new RelayError(502, "CHAIN_ERROR", err.shortMessage);
  }
  return new RelayError(500, "INTERNAL", err instanceof Error ? err.message : String(err));
}

const isNonceError = (e: unknown) => e instanceof Error && /nonce|already known|replacement transaction/i.test(e.message);
const isWindowError = (e: unknown) => e instanceof Error && /window/i.test(e.message);

function guard(): Address {
  if (!GUARD.address) throw new RelayError(503, "NOT_DEPLOYED", "The QoreGuard contract is not deployed yet.");
  return GUARD.address;
}

async function readPolicy(owner: Address, agent: Address) {
  return (await publicClient.readContract({
    address: guard(),
    abi: GUARD.abi,
    functionName: "policyOf",
    args: [owner, agent],
  } as never)) as { version: bigint; validUntil: bigint; updatedAt: bigint; nativeTx: Hex; digest?: Hex };
}

// ───────────────────────────── relayer ─────────────────────────────

export interface Relayer {
  relay(input: RelayInput): Promise<RelayOutput>;
  info(): Promise<RelayerInfo>;
  account(): Promise<UnifiedAccount>;
}

export interface RelayerInfo {
  address: string;
  evmAddress: Address;
  balanceUqor: string;
  window: { live: boolean; remainingTxs: string; remainingBlocks: string; scopedToGuard: boolean };
  guard: Address | null;
  deployed: boolean;
}

export function createRelayer(mnemonic: string): Relayer {
  if (!validateMnemonic(mnemonic)) throw new RelayError(503, "RELAYER_MISCONFIGURED", "RELAYER_MNEMONIC is not a valid BIP-39 mnemonic.");
  const accountP: Promise<UnifiedAccount> = deriveUnifiedAccount(mnemonic, 0);

  // One relay at a time per instance: the native sequence and the EVM nonce
  // are one counter, so window opening and EVM sends must not interleave.
  let queue: Promise<unknown> = Promise.resolve();
  const serialize = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => undefined);
    return run;
  };

  async function wallet() {
    const acc = await accountP;
    return {
      acc,
      client: createWalletClient({
        account: privateKeyToAccount(acc.privateKey as Hex),
        chain: qorechainDiana,
        transport: http(NETWORK.evmRpc, { retryCount: 2, timeout: 15_000 }),
      }),
    };
  }

  /**
   * Make sure the relayer's window is live, scoped to QoreGuard, and has room
   * for a transaction costing `txCost` uqor; otherwise open a new one sized at
   * `budget` uqor.
   */
  async function ensureWindow(acc: UnifiedAccount, target: Address, txCost: bigint, budget: bigint, force = false): Promise<void> {
    const w = await evmWindowStatus({ rest: NETWORK.rest, address: acc.cosmos });
    const scoped = !w.nativeOnly && w.allowedTargets.map((a) => a.toLowerCase()).includes(target.toLowerCase());
    const usable =
      w.found && w.live && scoped && w.remainingTxs >= 1n && w.remainingBlocks >= WINDOW_MIN_BLOCKS_LEFT && w.remainingValue >= txCost;
    if (usable && !force) return;

    const res = await broadcastNative(acc, [
      openEvmWindowMsg({
        sender: acc.cosmos,
        blocks: WINDOW_BLOCKS,
        maxTxs: WINDOW_TXS,
        maxValue: budget > txCost ? budget : txCost,
        allowedTargets: [target],
      }),
    ]);
    if (res.code !== 0) throw new RelayError(503, "WINDOW_OPEN_FAILED", `Could not open the relayer's EVM window (code ${res.code}).`);

    // Wait until the chain reports the new window live.
    const until = Date.now() + 15_000;
    for (;;) {
      const now = await evmWindowStatus({ rest: NETWORK.rest, address: acc.cosmos });
      if (now.live && now.openedHeight !== w.openedHeight) return;
      if (Date.now() > until) throw new RelayError(503, "WINDOW_NOT_LIVE", "The relayer's EVM window did not open in time.");
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  /** The owner's signed native transaction, fetched from the chain (never from the client) and checked. */
  async function fetchOwnerTx(hash: string, owner: Address, memoPrefix: string, what: string) {
    // Quick existence check first: a made-up hash must not hold a function for long.
    let native;
    try {
      native = await waitForNativeTx(hash, 3_000).catch(() => waitForNativeTx(hash, 9_000));
    } catch {
      throw new RelayError(404, "NATIVE_TX_NOT_FOUND", "QoreChain has not indexed this transaction yet. Try again in a few seconds.");
    }
    if (native.code !== 0) throw new RelayError(422, "NATIVE_TX_FAILED", `The QoreChain transaction failed (code ${native.code}).`);
    let d;
    try {
      d = decodeHybridTx(native.txRaw, NETWORK.nativeChainId);
    } catch {
      throw new RelayError(422, "MALFORMED_TX", "The transaction could not be decoded.");
    }
    if (d.txHash !== hash) throw new RelayError(422, "HASH_MISMATCH", "The transaction's bytes do not hash to the requested hash.");
    if (!d.pqcSignature) throw new RelayError(422, "NOT_HYBRID", "This transaction carries no ML-DSA-87 signature.");
    if (d.messageType !== "/cosmos.bank.v1beta1.MsgSend" || !d.sender) throw new RelayError(422, "UNEXPECTED_MESSAGE", `A Purser ${what} is carried by a QOR transfer to yourself.`);
    let sender: Address;
    try {
      sender = qorToEvm(d.sender);
    } catch {
      throw new RelayError(422, "UNEXPECTED_MESSAGE", "The transaction's sender is not a qor1 account.");
    }
    if (sender !== owner) throw new RelayError(403, "NOT_OWNER", "The signed transaction was not sent by the owner.");
    if (!d.memo.startsWith(memoPrefix)) throw new RelayError(422, "WRONG_KIND", `This transaction is not a Purser ${what} (its memo does not match).`);
    return d;
  }

  async function relayerFunded(acc: UnifiedAccount) {
    const r = await fetch(`${NETWORK.rest}/cosmos/bank/v1beta1/balances/${acc.cosmos}/by_denom?denom=${NETWORK.denom}`, { signal: AbortSignal.timeout(8_000) })
      .then((x) => x.json() as Promise<{ balance?: { amount?: string } }>)
      .catch(() => null);
    if (r && BigInt(r.balance?.amount ?? "0") < MIN_RELAYER_BALANCE_UQOR) throw new RelayError(503, "RELAYER_LOW_FUNDS", "The relayer is low on funds. Anyone can relay this transaction instead (see the docs).");
  }

  /** Simulate, then send through the relayer's scoped window, one at a time. */
  async function send(call: { address: Address; abi: unknown; functionName: string; args: readonly unknown[] }, already: () => Promise<boolean>) {
    const { acc, client } = await wallet();
    await relayerFunded(acc);
    try {
      await publicClient.simulateContract({ account: client.account, ...call } as never);
    } catch (err) {
      throw explainRevert(err);
    }
    return serialize(async () => {
      if (await already()) return null;
      let estimated: bigint;
      try {
        estimated = await publicClient.estimateContractGas({ account: client.account, ...call } as never);
      } catch (err) {
        throw explainRevert(err);
      }
      const gas = (estimated * 13n) / 10n;
      if (gas > MAX_RELAY_GAS) throw new RelayError(422, "TOO_EXPENSIVE", "This needs more gas than the relayer allows.");
      const fees = await publicClient.estimateFeesPerGas();
      const txCost = evmWindowCost({ gas, maxFeePerGas: fees.maxFeePerGas });
      const budget = evmWindowCost({ gas: BUDGET_GAS_PER_TX, maxFeePerGas: fees.maxFeePerGas }) * WINDOW_TXS;
      let forceWindow = false;
      for (let attempt = 1; ; attempt++) {
        try {
          await ensureWindow(acc, call.address, txCost, budget, forceWindow);
          const evmTx = await client.writeContract({ ...call, gas, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas } as never);
          const receipt = await publicClient.waitForTransactionReceipt({ hash: evmTx, timeout: 25_000 });
          if (receipt.status !== "success") throw new RelayError(502, "REVERTED", `The transaction reverted (${evmTx}).`);
          return { evmTx, evmBlock: receipt.blockNumber.toString() };
        } catch (err) {
          if (err instanceof RelayError || attempt >= 3) throw explainRevert(err);
          if (isWindowError(err)) forceWindow = true;
          else if (!isNonceError(err)) throw explainRevert(err);
          await new Promise((r) => setTimeout(r, 1500 * attempt));
        }
      }
    });
  }

  async function relayPolicy(input: RelayInput): Promise<RelayOutput> {
    const { hash, owner, agent, terms, payees } = parseInput(input);
    const address = guard();
    const d = await fetchOwnerTx(hash, owner, MEMO.policy, "policy");
    const base = { kind: "policy" as const, owner, agent, nativeTx: hash };

    // Idempotent: the current version already carries exactly this signed policy.
    const current = await readPolicy(owner, agent);
    const digestOf = (version: bigint) =>
      publicClient.readContract({ address, abi: GUARD.abi, functionName: "policyDigest", args: [owner, agent, version, terms, payees] } as never) as Promise<Hex>;
    if (current.version > 0n && current.digest && current.digest.toLowerCase() === (await digestOf(current.version)).toLowerCase()) {
      return { status: "already-set", ...base, version: current.version.toString() };
    }
    const now = BigInt(Math.floor(Date.now() / 1000));
    if (terms.validUntil <= now) throw new RelayError(422, "VALID_UNTIL_IN_PAST", "The policy's end date has already passed.");
    if (terms.relayBy < now) throw new RelayError(422, "ProofExpired", ERRORS.ProofExpired[1]);
    if (current.version > 0n && current.updatedAt + POLICY_COOLDOWN_S > now) {
      throw new RelayError(429, "TOO_SOON", "This agent's policy changed less than a minute ago. Try again shortly.");
    }
    if (current.version === 0n) {
      const agents = (await publicClient.readContract({ address, abi: GUARD.abi, functionName: "agentsOf", args: [owner] } as never)) as readonly Address[];
      if (agents.length >= MAX_AGENTS_PER_OWNER) throw new RelayError(422, "TOO_MANY_AGENTS", `The relayer serves at most ${MAX_AGENTS_PER_OWNER} agents per owner. Relay it yourself for more.`);
    }
    const expected = (await publicClient.readContract({ address, abi: GUARD.abi, functionName: "policyMemo", args: [owner, agent, terms, payees] } as never)) as string;
    if (d.memo !== expected) throw new RelayError(422, "WRONG_MEMO", "The signed memo does not match this policy (it may have changed since you signed).");

    const hex = (b: Uint8Array) => `0x${Buffer.from(b).toString("hex")}` as Hex;
    const sent = await send(
      { address, abi: GUARD.abi, functionName: "setPolicy", args: [owner, agent, terms, payees, hex(d.body), hex(d.authInfo), hex(d.classicalSig)] },
      async () => {
        const p = await readPolicy(owner, agent);
        return !!p.digest && p.version > current.version;
      },
    );
    const after = await readPolicy(owner, agent).catch(() => undefined);
    if (!sent) return { status: "already-set", ...base, version: after?.version.toString() };
    return { status: "set", ...base, version: after?.version.toString(), ...sent };
  }

  async function relayAnswer(input: RelayInput, approve: boolean): Promise<RelayOutput> {
    const hash = String(input.txHash ?? "").replace(/^0x/i, "").toUpperCase();
    if (!/^[0-9A-F]{64}$/.test(hash)) throw new RelayError(400, "BAD_TX_HASH", "txHash must be a 32-byte hex hash.");
    const owner = parseAddress(input.owner, "owner");
    const id = String(input.requestId ?? "");
    if (!/^0x[0-9a-fA-F]{64}$/.test(id)) throw new RelayError(400, "BAD_INPUT", "requestId must be a 32-byte hex id.");
    const address = guard();
    const memo = (await publicClient.readContract({ address, abi: GUARD.abi, functionName: approve ? "approveMemo" : "declineMemo", args: [id] } as never)) as string;
    const d = await fetchOwnerTx(hash, owner, memo, approve ? "approval" : "decline");
    if (d.memo !== memo) throw new RelayError(422, "WRONG_MEMO", "The signed memo does not match this request.");
    const status = async () => Number(((await publicClient.readContract({ address, abi: GUARD.abi, functionName: "requestOf", args: [id] } as never)) as readonly unknown[])[1]);
    const base = { kind: approve ? ("approve" as const) : ("decline" as const), owner, agent: owner, requestId: id, nativeTx: hash };
    if ((await status()) !== 1) return { status: "already-answered", ...base };
    const hex = (b: Uint8Array) => `0x${Buffer.from(b).toString("hex")}` as Hex;
    const sent = await send(
      { address, abi: GUARD.abi, functionName: approve ? "approve" : "decline", args: [owner, id, hex(d.body), hex(d.authInfo), hex(d.classicalSig)] },
      async () => (await status()) !== 1,
    );
    if (!sent) return { status: "already-answered", ...base };
    return { status: approve ? "approved" : "declined", ...base, ...sent };
  }

  async function relay(input: RelayInput): Promise<RelayOutput> {
    if (!input || typeof input !== "object") throw new RelayError(400, "BAD_INPUT", "The request body must be a JSON object.");
    if (input.kind === "approve") return relayAnswer(input, true);
    if (input.kind === "decline") return relayAnswer(input, false);
    if (input.kind !== undefined && input.kind !== "policy") throw new RelayError(400, "BAD_KIND", "kind must be policy, approve or decline.");
    return relayPolicy(input);
  }
  async function info(): Promise<RelayerInfo> {
    const acc = await accountP;
    const [w, balance] = await Promise.all([
      evmWindowStatus({ rest: NETWORK.rest, address: acc.cosmos }),
      fetch(`${NETWORK.rest}/cosmos/bank/v1beta1/balances/${acc.cosmos}/by_denom?denom=${NETWORK.denom}`, {
        signal: AbortSignal.timeout(10_000),
      }).then((r) => r.json() as Promise<{ balance?: { amount?: string } }>),
    ]);
    const target = GUARD.address?.toLowerCase();
    return {
      address: acc.cosmos,
      evmAddress: getAddress(acc.evm),
      balanceUqor: balance.balance?.amount ?? "0",
      window: {
        live: w.live,
        remainingTxs: w.remainingTxs.toString(),
        remainingBlocks: w.remainingBlocks.toString(),
        scopedToGuard: Boolean(target) && w.allowedTargets.map((a) => a.toLowerCase()).includes(target!),
      },
      guard: GUARD.address,
      deployed: GUARD.address !== null,
    };
  }

  return { relay, info, account: () => accountP };
}

let shared: Relayer | undefined;

/** The process-wide relayer, configured from RELAYER_MNEMONIC (never logged). */
export function getRelayer(): Relayer {
  if (!shared) {
    const mnemonic = process.env.RELAYER_MNEMONIC?.trim();
    if (!mnemonic) throw new RelayError(503, "RELAYER_NOT_CONFIGURED", "The relayer is not configured on this server.");
    shared = createRelayer(mnemonic);
  }
  return shared;
}

export const ZERO_BYTES32 = ZERO_HASH as Hex;
