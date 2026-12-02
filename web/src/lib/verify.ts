/**
 * Independent verification of a QoreGuard payment or note, in the browser,
 * from raw chain data:
 *
 *   1. find the call: from a QoreChain transaction (MsgExecuteEVM calldata),
 *      an EVM transaction (its input), or an intent id (the Paid event);
 *   2. the contract recorded it (intentUsed / the note's event);
 *   3. the agent's registered ML-DSA-87 key (pqcKeyStatus precompile);
 *   4. the agent's signature over the QoreSign bytes
 *      "qorechain-msg-v1|<chain>|<intentMessage>" checked here with FIPS 204
 *      code, and again by QoreChain's pqcVerify precompile.
 */
import { bytesToHex, decodeFunctionData, getAddress, hexToBytes, parseEventLogs, toBytes, type Address, type Hex } from "viem";
import { guardCallsIn } from "./activity";
import { fetchRestTx, MAX_LOG_RANGE, pqcKeyStatus, pqcVerifyOnChain, publicClient, searchTxs, type RestTx } from "./chain";
import { GUARD, NETWORK } from "./config";
import { errorText } from "./format";
import { guardAddress, intentUsed } from "./guard";

export type CheckState = "pass" | "fail" | "note";
export interface Check {
  key: string;
  state: CheckState;
  title: string;
  detail: string;
}

export interface Intent {
  owner: Address;
  agent: Address;
  payee: Address;
  amount: bigint;
  ref: Hex;
  deadline: bigint;
  salt: bigint;
  purpose: string;
}

export interface NoteArgs {
  owner: Address;
  agent: Address;
  salt: bigint;
  text: string;
}

export interface Found {
  kind: "pay" | "postNote";
  intent?: Intent;
  note?: NoteArgs;
  signature: Hex;
  /** Where it came from. */
  nativeTx?: string;
  evmTx?: Hex;
  time?: Date;
  /** The chain refused the execution (code-0 tx, success=false). */
  refusedReason?: string;
}

export interface Verification {
  found?: Found;
  id?: Hex;
  checks: Check[];
  ok: boolean;
  /** The exact QoreSign text the agent signed, when the contract could compute it. */
  signedText?: string;
  /** Recorded by the contract but the calldata (and so the signature) could not be fetched. */
  recordOnly?: { owner: Address; payee: Address; agent: Address; amount: bigint; purpose: string; ref: Hex; evmTx: Hex };
}

let pqcModule: Promise<typeof import("@qorechain/pqc")> | undefined;
/** ML-DSA-87 code is large: load it only when someone verifies. */
export const loadPqc = () => (pqcModule ??= import("@qorechain/pqc"));

export class VerifyError extends Error {}

/** The QoreSign bytes the agent's ML-DSA-87 key signs for `data`. */
export const qoreSignBytes = (data: string) => toBytes(`qorechain-msg-v1|${NETWORK.nativeChainId}|${data}`);

function fromCall(functionName: string, args: readonly unknown[], extra: Partial<Found>): Found | undefined {
  if (functionName === "pay") {
    const i = args[0] as Intent;
    return { kind: "pay", intent: { ...i, owner: getAddress(i.owner), agent: getAddress(i.agent), payee: getAddress(i.payee) }, signature: args[1] as Hex, ...extra };
  }
  if (functionName === "postNote") {
    const n = args[0] as NoteArgs;
    return { kind: "postNote", note: { ...n, owner: getAddress(n.owner), agent: getAddress(n.agent) }, signature: args[1] as Hex, ...extra };
  }
  return undefined;
}

const failureReason = (t: RestTx) =>
  t.events.find((e) => e.type === "abstractaccount_execution_failed")?.attributes.find((a) => a.key === "reason")?.value;

async function fromNativeTx(hash: string): Promise<Found | undefined> {
  const t = await fetchRestTx(hash).catch(() => undefined);
  if (!t) return undefined;
  const call = guardCallsIn(t)[0];
  if (!call) throw new VerifyError("This QoreChain transaction does not call the Purser contract.");
  return fromCall(call.functionName, call.args, { nativeTx: t.txhash.toUpperCase(), time: new Date(t.timestamp), refusedReason: failureReason(t) });
}

async function fromEvmTx(hash: Hex): Promise<Found | undefined> {
  const tx = await publicClient.getTransaction({ hash }).catch(() => undefined);
  if (!tx) return undefined;
  if (!tx.to || getAddress(tx.to) !== guardAddress()) throw new VerifyError("This EVM transaction does not call the Purser contract.");
  const { functionName, args } = decodeFunctionData({ abi: GUARD.abi, data: tx.input } as never) as { functionName: string; args: readonly unknown[] };
  const found = fromCall(functionName, args, { evmTx: hash });
  if (!found) throw new VerifyError(`This transaction calls ${functionName}, not a payment or a note.`);
  return found;
}

/** Search the Paid / NotePosted event with this id, newest blocks first. */
async function findEvent(id: Hex, maxWindows = 40) {
  const address = guardAddress();
  let to = await publicClient.getBlockNumber();
  for (let i = 0; i < maxWindows && to >= GUARD.deployBlock; i++) {
    const from = to - MAX_LOG_RANGE > GUARD.deployBlock ? to - MAX_LOG_RANGE : GUARD.deployBlock;
    const logs = await publicClient.getLogs({ address, fromBlock: from, toBlock: to });
    const parsed = parseEventLogs({ abi: GUARD.abi, logs, eventName: ["Paid", "NotePosted"] } as never) as unknown as Array<{
      eventName: "Paid" | "NotePosted";
      args: Record<string, unknown>;
      transactionHash: Hex;
    }>;
    const hit = parsed.find((l) => String(l.args.intentId ?? l.args.noteId).toLowerCase() === id.toLowerCase());
    if (hit) return hit;
    to = from - 1n;
  }
  return undefined;
}

/**
 * Find a payment or note by id among the latest QoreGuard executions on the
 * chain (MsgExecuteEVM calldata; the EVM RPC does not return logs for them),
 * asking the contract for each call's id.
 */
async function findInRecentExecutions(id: Hex): Promise<Found | undefined> {
  const address = guardAddress();
  const { txs } = await searchTxs("message.action='/qorechain.abstractaccount.v1.MsgExecuteEVM'", 100);
  const calls = txs.filter((t) => t.code === 0).flatMap((t) => guardCallsIn(t).map((c) => ({ c, t })));
  const ids = await Promise.all(
    calls.map(({ c }) =>
      (publicClient.readContract({ address, abi: GUARD.abi, functionName: c.functionName === "pay" ? "intentId" : "noteId", args: [c.args[0]] } as never) as Promise<Hex>).catch(
        () => undefined,
      ),
    ),
  );
  const i = ids.findIndex((x) => x?.toLowerCase() === id.toLowerCase());
  if (i < 0) return undefined;
  const { c, t } = calls[i];
  return fromCall(c.functionName, c.args, { nativeTx: t.txhash.toUpperCase(), time: new Date(t.timestamp), refusedReason: failureReason(t) });
}

/** Find what `input` names and run every check. */
export async function verifyInput(input: string): Promise<Verification> {
  const s = input.trim();
  const hex = (s.startsWith("0x") || s.startsWith("0X") ? s.slice(2) : s).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new VerifyError("Paste a 32-byte hex value: a transaction hash or a payment (intent) id.");
  const h = `0x${hex}` as Hex;
  guardAddress();

  // The same 32 bytes could be a QoreChain tx, an EVM tx or an intent id: try all three.
  const [native, evm, used] = await Promise.all([
    fromNativeTx(hex).catch((e) => (e instanceof VerifyError ? e : undefined)),
    fromEvmTx(h).catch((e) => (e instanceof VerifyError ? e : undefined)),
    intentUsed(h).catch(() => false),
  ]);
  let found = native instanceof VerifyError ? undefined : native;
  found ??= evm instanceof VerifyError ? undefined : evm;
  // An id (payment or note): look among the latest executions first, then in event logs.
  if (!found) found = await findInRecentExecutions(h).catch(() => undefined);

  if (!found && used) {
    const ev = await findEvent(h);
    if (ev) {
      const viaTx = await fromEvmTx(ev.transactionHash).catch(() => undefined);
      if (viaTx) found = viaTx;
      else if (ev.eventName === "Paid") {
        const a = ev.args as { owner: Address; payee: Address; agent: Address; amount: bigint; purpose: string; ref: Hex };
        return {
          id: h,
          ok: true,
          recordOnly: { owner: getAddress(a.owner), payee: getAddress(a.payee), agent: getAddress(a.agent), amount: a.amount, purpose: a.purpose, ref: a.ref, evmTx: ev.transactionHash },
          checks: [
            { key: "recorded", state: "pass", title: "Recorded by the contract", detail: "The contract marks this payment id as used, and its Paid event names the parties below." },
            {
              key: "sig",
              state: "note",
              title: "Signature not re-checked here",
              detail: "The node did not return the transaction’s calldata. Paste the QoreChain transaction hash of the payment to re-verify the agent’s ML-DSA-87 signature.",
            },
          ],
        };
      }
    }
    if (!found) {
      return {
        id: h,
        ok: true,
        checks: [
          { key: "recorded", state: "pass", title: "Recorded by the contract", detail: "The contract marks this payment id as used." },
          { key: "sig", state: "note", title: "Transaction not found", detail: "It is not among the latest Purser transactions. Paste its QoreChain transaction hash (the console links it) to re-verify the agent’s signature." },
        ],
      };
    }
  }
  if (!found) {
    const reason = [native, evm].find((x) => x instanceof VerifyError) as VerifyError | undefined;
    throw new VerifyError(reason?.message ?? "No Purser payment, note or transaction matches this value on QoreChain testnet.");
  }
  return runChecks(found);
}

export async function runChecks(found: Found): Promise<Verification> {
  const checks: Check[] = [];
  const address = guardAddress();
  const agent = (found.intent ?? found.note)!.agent;
  const isPay = found.kind === "pay";

  if (found.refusedReason) {
    checks.push({ key: "chain", state: "fail", title: "Refused by QoreChain", detail: `The chain refused this execution: ${found.refusedReason}. Nothing moved.` });
  }

  // The id and the exact text the agent signed, computed by the contract itself.
  let id: Hex | undefined;
  let data: string | undefined;
  try {
    const fn = isPay ? ["intentId", "intentMessage"] : ["noteId", "noteMessage"];
    const arg = isPay ? found.intent : found.note;
    [id, data] = await Promise.all([
      publicClient.readContract({ address, abi: GUARD.abi, functionName: fn[0], args: [arg] } as never) as Promise<Hex>,
      publicClient.readContract({ address, abi: GUARD.abi, functionName: fn[1], args: [arg] } as never) as Promise<string>,
    ]);
  } catch (err) {
    checks.push({ key: "id", state: "fail", title: "Contract unavailable", detail: errorText(err) });
  }

  if (id && isPay) {
    const used = await intentUsed(id).catch(() => undefined);
    checks.push(
      used
        ? { key: "recorded", state: "pass", title: "Recorded by the contract", detail: `Payment id ${id.slice(0, 18)}… is marked as paid.` }
        : { key: "recorded", state: found.refusedReason ? "note" : "fail", title: "Not recorded", detail: "The contract has no payment with this id." },
    );
  } else if (id) {
    checks.push({ key: "recorded", state: "pass", title: "Note id computed by the contract", detail: `Note id ${id.slice(0, 18)}…` });
  }

  const sig = hexToBytes(found.signature);
  const key = await pqcKeyStatus(agent).catch(() => undefined);
  if (!key || !key.registered) {
    checks.push({ key: "key", state: "fail", title: "Agent key not registered", detail: "The agent identity has no ML-DSA-87 key on QoreChain." });
  } else {
    const pub = hexToBytes(key.publicKey);
    checks.push({
      key: "key",
      state: key.algorithmId === 1 && pub.length === 2592 ? "pass" : "fail",
      title: "Agent’s ML-DSA-87 key on chain",
      detail: `Read from the pqcKeyStatus precompile: algorithm ${key.algorithmId}, ${pub.length.toLocaleString()}-byte public key.`,
    });
    if (data) {
      const msg = qoreSignBytes(data);
      const { mldsa87 } = await loadPqc();
      let local = false;
      try {
        local = mldsa87.verify(pub, msg, sig);
      } catch {
        local = false;
      }
      checks.push(
        local
          ? {
              key: "local",
              state: "pass",
              title: "Verified in your browser",
              detail: `ML-DSA-87 (FIPS 204): the ${sig.length.toLocaleString()}-byte signature over “qorechain-msg-v1|${NETWORK.nativeChainId}|${data}” is valid.`,
            }
          : { key: "local", state: "fail", title: "Signature invalid", detail: "The agent’s ML-DSA-87 signature does not verify against its registered key." },
      );
      try {
        const onChain = await pqcVerifyOnChain(key.publicKey, found.signature, bytesToHex(msg));
        checks.push(
          onChain
            ? { key: "precompile", state: "pass", title: "Verified by QoreChain", detail: "The pqcVerify precompile (0x…0a01) accepted the same signature, just now." }
            : { key: "precompile", state: "fail", title: "Rejected by QoreChain", detail: "The pqcVerify precompile did not accept this signature." },
        );
      } catch (err) {
        checks.push({ key: "precompile", state: "note", title: "Precompile check unavailable", detail: errorText(err) });
      }
    }
  }

  return {
    found,
    id,
    checks,
    ok: checks.length > 0 && checks.every((c) => c.state !== "fail"),
    signedText: data ? `qorechain-msg-v1|${NETWORK.nativeChainId}|${data}` : undefined,
  };
}
