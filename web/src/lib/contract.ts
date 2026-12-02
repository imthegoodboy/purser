/**
 * The one place that imports the generated deployment. When contract v2
 * lands, the generated module becomes ../generated/purser (exporting PURSER):
 * change the import path below and nothing else.
 */
import * as G from "../generated/qoreguard";

type Mod = typeof G;
type Deployment = Mod extends { PURSER: infer P } ? P : Mod extends { QOREGUARD: infer Q } ? Q : never;
const all = G as unknown as Record<string, unknown>;

/** The deployed contract: address (null until deployed), deploy block, ABI. */
export const DEPLOYED = (all.PURSER ?? all.QOREGUARD) as Deployment;
/** Selectors exported by the deploy script, if present (computed from the ABI otherwise). */
export const EXPORTED_SELECTORS = all as { PAY_SELECTOR?: `0x${string}`; POSTNOTE_SELECTOR?: `0x${string}` };

type AbiItem = { type: string; name?: string; inputs?: ReadonlyArray<{ type: string; name?: string; components?: ReadonlyArray<{ name?: string }> }> };
const abi = DEPLOYED.abi as unknown as readonly AbiItem[];
export const abiInputs = (name: string) => abi.find((i) => i.type === "function" && i.name === name)?.inputs ?? [];
export const abiHas = (name: string) => abi.some((i) => i.type === "function" && i.name === name);

/** Contract v2 (Purser): policyMemo / setPolicy take PolicyTerms instead of a bare validUntil. */
export const IS_V2 = abiInputs("policyMemo")[2]?.type === "tuple";
/** The PolicyTerms fields this deployment knows (v2 adds maxPaymentsPerDay and approvalAbove later in the series). */
export const TERM_FIELDS = new Set((abiInputs("policyMemo")[2]?.components ?? []).map((c) => c.name ?? ""));
/** Post-quantum approvals for large payments (recentRequests / requestOf / approveMemo). */
export const HAS_APPROVALS = abiHas("recentRequests") && abiHas("requestOf");

/**
 * Strings shared with the MCP server and the chain. Messages, labels, link
 * codes and the rule id are Purser's; the policy memo is computed by the
 * deployed contract (QoreGuard v1 or Purser v2). Old QoreGuard strings are
 * still recognised when reading.
 */
export const PROTOCOL = {
  msg: "purser:msg:",
  policy: IS_V2 ? "purser:v1:policy:" : "qoreguard:v1:policy:",
  label: "purser:",
  linkPrefix: "pr1:",
  ruleId: "purser",
  approve: "purser:v1:approve:",
  decline: "purser:v1:decline:",
};

/** Every Purser deployment (v1 was QoreGuard): executions that call any of them went through Purser. */
export const PURSER_CONTRACTS = [
  "0xa279d4c67483cc04497e9a88834c9af7614f91d5", // v1 (QoreGuard)
  "0x4e7ef853b02dc7b8ce4656f51ff5397b22e66637", // v2
];

export const LEGACY_PROTOCOL = { msg: "qoreguard:msg:", label: "qg:", linkPrefix: "qg1:", ruleId: "qoreguard" } as const;
/** Memo prefixes the dashboard reads as owner → agent messages. */
export const MESSAGE_PREFIXES = [...new Set([PROTOCOL.msg, "purser:msg:", LEGACY_PROTOCOL.msg])];
/** Link-code prefixes the dashboard accepts. */
export const LINK_PREFIXES = [...new Set([PROTOCOL.linkPrefix, "pr1:", LEGACY_PROTOCOL.linkPrefix])];
/** Session-key label prefixes that name an agent identity. */
export const LABEL_PREFIXES = [...new Set([PROTOCOL.label, "purser:", LEGACY_PROTOCOL.label])];

export const BRAND = {
  name: "Purser",
  tagline: "A post-quantum wallet for AI agents",
  repo: "https://github.com/imthegoodboy/purser",
  site: "https://purser-wallet.vercel.app",
  mcpName: "purser",
  cli: "node mcp/dist/purser.mjs",
  homeEnv: "PURSER_HOME",
  ownerMnemonicEnv: "PURSER_OWNER_MNEMONIC",
} as const;
