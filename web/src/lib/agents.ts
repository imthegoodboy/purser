/**
 * The owner console's view of its agents: the session keys linked on the
 * owner's account (x/abstractaccount) joined with the QoreGuard contract's
 * per-agent policies. Everything comes from the chain.
 */
import { getAddress, type Address, type Hex } from "viem";
import { GUARD, LIMITS, NETWORK, SELECTORS } from "./config";
import { LEGACY_PROTOCOL } from "./contract";
import { evmToQor, qorToEvm } from "./address";
import { searchTxs } from "./chain";
import { nowUnix } from "./format";
import { base64ToBytes } from "./hybridTx";
import { agentsOf, isDeployed, payeesOf, policyOf, type PayeeRule, type Policy } from "./guard";
import { parseAuthenticatorLabel } from "./linkCode";
import { loadSdk } from "./qorex";

export interface SessionKey {
  scheme: string;
  pubkeyHex: string;
  permissions: string[];
  expiryUnix: number;
  createdAtUnix: number;
  revoked: boolean;
  label: string;
  /** The agent identity named in the label (qg:0x…), if any. */
  agent?: Address;
  name: string;
}

export interface ChainRule {
  id: string;
  enabled: boolean;
  /** uqor */
  perTxLimit: bigint;
  /** uqor */
  dailyLimit: bigint;
  allowedDenoms: string[];
  allowedEvmCalls: string[];
}

export type AgentStatus = "active" | "expired" | "revoked" | "policy-expired" | "no-policy" | "no-key";

export interface AgentView {
  /** The agent identity (what the contract calls `agent`); undefined for a key we cannot attribute. */
  agent?: Address;
  name: string;
  keys: SessionKey[];
  /** The key that is live now, if any. */
  activeKey?: SessionKey;
  policy?: Policy;
  payees: Array<PayeeRule & { spentToday: bigint }>;
  status: AgentStatus;
  /** Things the owner should know about how tightly this key is bound. */
  warnings: string[];
}

export interface OwnerChainState {
  keys: SessionKey[];
  rules: ChainRule[];
  /** The rule that bounds agent keys: the chain applies the first enabled account-wide rule. */
  activeRule?: ChainRule;
  /** Whether the first enabled rule is QoreGuard's. */
  guardRuleFirst: boolean;
}

export async function fetchOwnerChainState(owner: string): Promise<OwnerChainState> {
  const { fetchAuthenticators, fetchSpendingRules } = await loadSdk();
  // An account that never linked a key has no abstract-account record: the node answers 404 "not found".
  const none = (err: unknown) => {
    if (/HTTP 404|not found/i.test(String((err as Error)?.message ?? err))) return null;
    throw err;
  };
  const [authsOrNull, rulesOrNull] = await Promise.all([
    fetchAuthenticators({ rest: NETWORK.rest, address: owner }).catch(none),
    fetchSpendingRules({ rest: NETWORK.rest, address: owner }).catch(none),
  ]);
  const auths = authsOrNull ?? [];
  const rules = rulesOrNull ?? { rules: [], authenticatorRules: [] };
  const keys: SessionKey[] = auths.map((a) => {
    const parsed = parseAuthenticatorLabel(a.label);
    return {
      scheme: a.scheme,
      pubkeyHex: a.pubkeyHex.toLowerCase(),
      permissions: a.permissions,
      expiryUnix: Number(a.expiryUnix),
      createdAtUnix: Number(a.createdAtUnix),
      revoked: a.revoked,
      label: a.label,
      agent: parsed.agent,
      name: parsed.name,
    };
  });
  const chainRules: ChainRule[] = rules.rules.map((r) => ({
    id: r.id,
    enabled: r.enabled,
    perTxLimit: BigInt(r.perTxLimit),
    dailyLimit: BigInt(r.dailyLimit),
    allowedDenoms: r.allowedDenoms,
    allowedEvmCalls: r.allowedEvmCalls,
  }));
  const activeRule = chainRules.find((r) => r.enabled);
  return { keys, rules: chainRules, activeRule, guardRuleFirst: activeRule?.id === LIMITS.ruleId || activeRule?.id === LEGACY_PROTOCOL.ruleId };
}

export const isKeyLive = (k: SessionKey, now = nowUnix()) => !k.revoked && k.expiryUnix > now;

/** What the key and the rule allow beyond QoreGuard, said plainly. */
function keyWarnings(key: SessionKey | undefined, rule: ChainRule | undefined): string[] {
  const out: string[] = [];
  if (!key) return out;
  if (key.permissions.includes("send") || key.permissions.includes("all")) {
    out.push("This key also has the “send” permission: it can transfer QOR directly, outside the Purser contract (still within the chain limits).");
  }
  if (!rule) {
    out.push("No spending rule bounds this key.");
  } else if (GUARD.address) {
    const allowed = new Set([`${GUARD.address}/${SELECTORS.pay}`.toLowerCase(), `${GUARD.address}/${SELECTORS.postNote}`.toLowerCase()]);
    const calls = rule.allowedEvmCalls.map((c) => c.toLowerCase());
    if (calls.length === 0) out.push("The spending rule allows calls to any contract: this key is not restricted to Purser (it is still bounded by the chain limits).");
    else if (calls.some((c) => !allowed.has(c))) out.push("The spending rule allows EVM calls other than Purser’s pay and postNote.");
  }
  return out;
}

function statusOf(key: SessionKey | undefined, allKeys: SessionKey[], policy: Policy | undefined, now: number): AgentStatus {
  if (!key) {
    if (allKeys.some((k) => k.revoked)) return "revoked";
    if (allKeys.length > 0) return "expired";
    return "no-key";
  }
  if (!policy || policy.version === 0n) return "no-policy";
  if (Number(policy.validUntil) < now) return "policy-expired";
  return "active";
}

/**
 * Which agent identity relayed each session key's executions (MsgExecuteEVM /
 * MsgExecuteCosmos run as the owner): the agent identity pays the gas for its
 * own key, so this ties keys linked without a qg:0x… label to their agent.
 * Found in the owner's recent transactions (the value they move makes the
 * owner a message sender).
 */
export async function keyRelayers(ownerQor: string): Promise<Record<string, Address>> {
  const { txs } = await searchTxs(`message.sender='${ownerQor}'`, 100);
  const out: Record<string, Address> = {};
  for (const t of txs) {
    for (const m of t.tx.body.messages) {
      if (!/MsgExecute(EVM|Cosmos)$/.test(m["@type"]) || m.account !== ownerQor || typeof m.pubkey !== "string" || typeof m.relayer !== "string") continue;
      const hex = Array.from(base64ToBytes(m.pubkey), (b) => b.toString(16).padStart(2, "0")).join("");
      try {
        out[hex] ??= qorToEvm(m.relayer);
      } catch {
        // not a qor1 relayer
      }
    }
  }
  return out;
}

/**
 * Join the session keys with the contract's agents. One card per agent
 * identity (newest key first), plus one card per key that names no agent.
 */
export async function buildAgentViews(owner: Address, chainState: OwnerChainState): Promise<AgentView[]> {
  const now = nowUnix();
  const [contractAgents, relayers] = await Promise.all([
    isDeployed() ? agentsOf(owner) : Promise.resolve([] as Address[]),
    keyRelayers(evmToQor(owner)).catch(() => ({}) as Record<string, Address>),
  ]);
  // A key whose label names no agent is attributed to the identity that relayed its executions.
  const state = { ...chainState, keys: chainState.keys.map((k) => (k.agent || !relayers[k.pubkeyHex] ? k : { ...k, agent: relayers[k.pubkeyHex] })) };
  const ids = new Map<string, Address>();
  for (const a of contractAgents) ids.set(a.toLowerCase(), a);
  for (const k of state.keys) if (k.agent) ids.set(k.agent.toLowerCase(), k.agent);

  const views = await Promise.all(
    [...ids.values()].map(async (agent): Promise<AgentView> => {
      const keys = state.keys.filter((k) => k.agent && getAddress(k.agent) === agent).sort((a, b) => b.createdAtUnix - a.createdAtUnix);
      const activeKey = keys.find((k) => isKeyLive(k, now));
      const [policy, payees] = isDeployed()
        ? await Promise.all([policyOf(owner, agent), payeesOf(owner, agent)])
        : [undefined, []];
      const name = keys.find((k) => k.name)?.name ?? "";
      return {
        agent,
        name,
        keys,
        activeKey,
        policy: policy && policy.version > 0n ? policy : undefined,
        payees,
        status: statusOf(activeKey, keys, policy, now),
        warnings: keyWarnings(activeKey, state.activeRule),
      };
    }),
  );

  const orphanKeys = state.keys.filter((k) => !k.agent);
  for (const k of orphanKeys) {
    views.push({
      name: k.label || "Unnamed key",
      keys: [k],
      activeKey: isKeyLive(k, now) ? k : undefined,
      payees: [],
      status: k.revoked ? "revoked" : k.expiryUnix <= now ? "expired" : "no-policy",
      warnings: keyWarnings(isKeyLive(k, now) ? k : undefined, state.activeRule),
    });
  }

  const rank: Record<AgentStatus, number> = { active: 0, "no-policy": 1, "policy-expired": 2, "no-key": 3, expired: 4, revoked: 5 };
  return views.sort((a, b) => rank[a.status] - rank[b.status]);
}

export const STATUS_TEXT: Record<AgentStatus, string> = {
  active: "Active",
  expired: "Key expired",
  revoked: "Revoked",
  "policy-expired": "Policy expired",
  "no-policy": "No payee policy",
  "no-key": "No session key",
};

export const STATUS_TONE: Record<AgentStatus, "ok" | "warn" | "bad" | "neutral"> = {
  active: "ok",
  "no-policy": "warn",
  "policy-expired": "warn",
  "no-key": "neutral",
  expired: "bad",
  revoked: "bad",
};

/** Bytes of an ed25519 key from its hex. */
export const keyBytes = (hex: string) => Uint8Array.from((hex.replace(/^0x/, "").match(/../g) ?? []).map((b) => parseInt(b, 16)));

export type { Hex };
