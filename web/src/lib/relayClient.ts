/**
 * The browser side of /api/relay. The relayer reads the owner's signed
 * transaction from QoreChain itself; the page only names it and states the
 * policy the memo commits to (which the contract re-derives and checks).
 */
import type { Address, Hex } from "viem";
import type { PayeeRule, PolicyTerms } from "./guard";

export interface PolicyRelayInput {
  owner: Address;
  agent: Address;
  terms: PolicyTerms;
  payees: readonly PayeeRule[];
  txHash: string;
}

export interface RelayResult {
  status: "set" | "already-set";
  owner: Address;
  agent: Address;
  version?: string;
  nativeTx: string;
  evmTx?: Hex;
  evmBlock?: string;
}

export class RelayError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly httpStatus: number,
  ) {
    super(message);
  }
  /** Worth retrying without changing anything. */
  get transient(): boolean {
    return this.httpStatus >= 500 || this.httpStatus === 429 || this.code === "NATIVE_TX_NOT_FOUND" || this.code === "NETWORK";
  }
}

/** The body for POST /api/relay: `terms` for v2 relayers, `validUntil` top-level for v1 ones. */
export const policyJson = (p: Omit<PolicyRelayInput, "txHash">) => ({
  owner: p.owner,
  agent: p.agent,
  validUntil: p.terms.validUntil.toString(),
  terms: {
    validUntil: p.terms.validUntil.toString(),
    relayBy: p.terms.relayBy.toString(),
    agentDailyCap: p.terms.agentDailyCap.toString(),
    budget: p.terms.budget.toString(),
    maxPaymentsPerDay: p.terms.maxPaymentsPerDay.toString(),
    approvalAbove: p.terms.approvalAbove.toString(),
  },
  payees: p.payees.map((x) => ({ payee: x.payee, dailyCap: x.dailyCap.toString(), label: x.label })),
});

/** Ask the relayer to submit setPolicy; retries transient failures (a retry finds an already-set policy). */
export async function relayPolicy(input: PolicyRelayInput, attempts = 4): Promise<RelayResult> {
  let last: RelayError | undefined;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch("/api/relay", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "policy", ...policyJson(input), txHash: input.txHash }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) return body as RelayResult;
      last = new RelayError(body.error ?? "HTTP", body.message ?? `The relayer answered HTTP ${res.status}.`, res.status);
    } catch {
      last = new RelayError("NETWORK", "Cannot reach the Purser relayer.", 0);
    }
    if (!last.transient) throw last;
    await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
  }
  throw last!;
}

export interface DecisionResult {
  status: string;
  requestId: Hex;
  evmTx?: Hex;
}

/** Ask the relayer to submit the owner's signed approval or decline of a payment request. */
export async function relayDecision(kind: "approve" | "decline", owner: Address, requestId: Hex, txHash: string, attempts = 4): Promise<DecisionResult> {
  let last: RelayError | undefined;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch("/api/relay", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind, owner, requestId, txHash }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) return { status: body.status ?? "ok", requestId, evmTx: body.evmTx };
      last = new RelayError(body.error ?? "HTTP", body.message ?? `The relayer answered HTTP ${res.status}.`, res.status);
    } catch {
      last = new RelayError("NETWORK", "Cannot reach the Purser relayer.", 0);
    }
    if (!last.transient) throw last;
    await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
  }
  throw last!;
}

export interface RelayerHealth {
  ok: boolean;
  error?: string;
  message?: string;
  relayer?: { address: string; evmAddress: Address; balanceUqor: string; window: { live: boolean; remainingTxs: string; scopedToGuard: boolean } };
}

export async function relayerHealth(): Promise<RelayerHealth> {
  try {
    const res = await fetch("/api/health");
    return (await res.json()) as RelayerHealth;
  } catch {
    return { ok: false, message: "Cannot reach the Purser relayer." };
  }
}
