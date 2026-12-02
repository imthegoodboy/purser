/**
 * The owner data the app pages share, as react-query hooks with one cache
 * key each, so the sidebar badge, the overview and the detail pages read the
 * same chain answers.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import type { Address } from "viem";
import { buildAgentViews, fetchOwnerChainState, isKeyLive, type SessionKey } from "./agents";
import { isUnguardedSpend, isRefusedAttempt, sessionExecutions, type SessionExecution } from "./alerts";
import { GUARD } from "./config";
import { paymentCount, paymentsToday, recentNotes, recentPayments, type NoteRecord, type Payment } from "./guard";
import { ownerMessages } from "./messages";
import { recentRequests, type ApprovalRequest } from "./approvals";
import { HAS_APPROVALS } from "./contract";

export interface OwnerRef {
  address: string;
  evm: Address;
}

const deployed = GUARD.address !== null;

export function useChainState(owner?: OwnerRef) {
  return useQuery({
    queryKey: ["owner-chain", owner?.address],
    queryFn: () => fetchOwnerChainState(owner!.address),
    enabled: !!owner,
    refetchInterval: 30_000,
  });
}

export function useAgentViews(owner?: OwnerRef) {
  const chain = useChainState(owner);
  const agents = useQuery({
    queryKey: ["agents", owner?.address, chain.dataUpdatedAt],
    queryFn: () => buildAgentViews(owner!.evm, chain.data!),
    enabled: !!owner && !!chain.data,
    placeholderData: (prev) => prev,
  });
  return { chain, agents };
}

export function useToday(owner?: OwnerRef) {
  return useQuery({
    queryKey: ["today", owner?.address],
    queryFn: () => paymentsToday(owner!.evm),
    enabled: !!owner && deployed,
    refetchInterval: 30_000,
  });
}

export interface AlertItem extends SessionExecution {
  key?: SessionKey;
  /** The key can still act (not revoked, not expired). */
  live: boolean;
}

/** Session-key spends outside QoreGuard, joined with the key that made them. */
export function useAlerts(owner?: OwnerRef) {
  const chain = useChainState(owner);
  const execs = useQuery({
    queryKey: ["alerts", owner?.address],
    queryFn: () => sessionExecutions(owner!.address, 50),
    enabled: !!owner,
    refetchInterval: 30_000,
  });
  const keys = chain.data?.keys ?? [];
  const join = (e: SessionExecution): AlertItem => {
    const key = keys.find((k) => k.pubkeyHex === e.pubkey);
    return { ...e, key, live: !!key && isKeyLive(key) };
  };
  const all = execs.data ?? [];
  const unguarded = all.filter(isUnguardedSpend).map(join);
  const refused = all.filter(isRefusedAttempt).map(join);
  const guarded = all.filter((e) => e.guarded);
  return {
    execs,
    chain,
    unguarded,
    refused,
    guarded,
    /** Unguarded spends by keys that can still act: what the owner should deal with now. */
    active: unguarded.filter((a) => a.live),
  };
}

const PAGE = 50n;
const MAX_PAYMENTS = 1000n;

/** Every payment the contract recorded for the owner (newest first), up to 1,000. */
export function useAllPayments(owner?: OwnerRef) {
  return useQuery({
    queryKey: ["payments-all", owner?.address],
    enabled: !!owner && deployed,
    refetchInterval: 30_000,
    queryFn: async (): Promise<{ total: bigint; payments: Payment[] }> => {
      const total = await paymentCount(owner!.evm);
      const want = total < MAX_PAYMENTS ? total : MAX_PAYMENTS;
      const pages: Promise<Payment[]>[] = [];
      for (let offset = 0n; offset < want; offset += PAGE) pages.push(recentPayments(owner!.evm, offset, PAGE));
      const payments = (await Promise.all(pages)).flat();
      return { total, payments };
    },
  });
}

export function useNotes(owner?: OwnerRef) {
  return useQuery({
    queryKey: ["notes", owner?.address],
    enabled: !!owner && deployed,
    refetchInterval: 30_000,
    queryFn: async (): Promise<NoteRecord[]> => {
      const [a, b] = await Promise.all([recentNotes(owner!.evm, 0n, 50n), recentNotes(owner!.evm, 50n, 50n)]);
      return [...a, ...b];
    },
  });
}

/** Payment requests waiting for (or decided by) the owner; empty until contract v2. */
export function useApprovals(owner?: OwnerRef) {
  const q = useQuery({
    queryKey: ["approvals", owner?.address],
    enabled: !!owner && deployed && HAS_APPROVALS,
    refetchInterval: 15_000,
    queryFn: (): Promise<ApprovalRequest[]> => recentRequests(owner!.evm, 0n, 50n),
  });
  const all = q.data ?? [];
  return { q, all, pending: all.filter((r) => r.status === "pending"), available: deployed && HAS_APPROVALS };
}

export function useMessages(owner?: OwnerRef) {
  return useQuery({
    queryKey: ["messages", owner?.address],
    queryFn: () => ownerMessages(owner!.address),
    enabled: !!owner,
    refetchInterval: 30_000,
  });
}

/** Refresh everything shown for an owner (after a link, policy, message or revoke). */
export function useRefreshOwner(owner?: OwnerRef) {
  const qc = useQueryClient();
  return useCallback(() => {
    for (const k of ["owner-chain", "agents", "today", "alerts", "payments-all", "notes", "messages", "agent", "balance", "approvals"]) {
      void qc.invalidateQueries({ queryKey: [k, owner?.address] });
    }
  }, [qc, owner?.address]);
}
