/**
 * The link code the QoreGuard MCP server prints (`qoreguard link-code`) and
 * the owner pastes into the dashboard:
 *
 *   qg1:<base64url(JSON { v: 1, owner, agent, agentEvm, pubkey, proof, label })>
 *
 * owner     the owner's qor1 account the agent will spend from
 * agent     the agent's identity account (qor1, ML-DSA-87 registered, pays gas)
 * agentEvm  the same identity as the contract sees it (0x)
 * pubkey    the agent's ed25519 session key (hex, 32 bytes)
 * proof     the session key's possession proof over
 *           authenticatorLinkMessage(chainId, owner, "ed25519", pubkey) (hex)
 * label     a name for the agent, shown in the dashboard
 */
import { getAddress, isAddress, isHex, type Address, type Hex } from "viem";
import { evmToQor, isQorAddress, qorToEvm } from "./address";
import { LINK_PREFIXES, PROTOCOL } from "./contract";
import { byteLength, truncateBytes } from "./format";

/** The prefix the current MCP server prints; LINK_PREFIXES lists every accepted one (old qg1: codes too). */
export const LINK_CODE_PREFIX = PROTOCOL.linkPrefix;
/** Session-key labels on QoreChain hold up to 128 bytes. */
const MAX_LABEL_BYTES = 128;

export interface LinkCode {
  v: 1;
  owner: string;
  agent: string;
  agentEvm: Address;
  pubkey: Hex;
  proof: Hex;
  label: string;
}

export class LinkCodeError extends Error {}

function base64UrlToString(s: string): string {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=");
  let bin: string;
  try {
    bin = atob(b64);
  } catch {
    throw new LinkCodeError("The code is not valid base64url.");
  }
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

const hexOf = (v: unknown, bytes: number, what: string): Hex => {
  const s = typeof v === "string" ? (v.startsWith("0x") ? v : `0x${v}`) : "";
  if (!isHex(s) || (s.length - 2) / 2 !== bytes) throw new LinkCodeError(`${what} must be ${bytes} bytes of hex.`);
  return s.toLowerCase() as Hex;
};

/** Parse and check the shape of a link code. Throws LinkCodeError with a readable reason. */
export function parseLinkCode(input: string): LinkCode {
  const code = input.trim().replace(/\s+/g, "");
  if (!code) throw new LinkCodeError("Paste the link code your agent printed.");
  const prefix = LINK_PREFIXES.find((p) => code.startsWith(p));
  if (!prefix) throw new LinkCodeError(`A Purser link code starts with “${LINK_CODE_PREFIX}”.`);
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(base64UrlToString(code.slice(prefix.length)));
  } catch (err) {
    throw err instanceof LinkCodeError ? err : new LinkCodeError("The code is damaged: it does not decode to JSON. Copy it again in full.");
  }
  if (!json || typeof json !== "object") throw new LinkCodeError("The code is damaged.");
  if (json.v !== 1) throw new LinkCodeError(`This code is version ${String(json.v)}; this dashboard reads version 1. Update the Purser MCP server or the page.`);

  const owner = String(json.owner ?? "").toLowerCase();
  if (!isQorAddress(owner)) throw new LinkCodeError("The code’s owner is not a qor1 address.");
  const agent = String(json.agent ?? "").toLowerCase();
  if (!isQorAddress(agent)) throw new LinkCodeError("The code’s agent identity is not a qor1 address.");
  const agentEvmRaw = String(json.agentEvm ?? "");
  if (!isAddress(agentEvmRaw, { strict: false })) throw new LinkCodeError("The code’s agentEvm is not a 0x address.");
  const agentEvm = getAddress(agentEvmRaw);
  if (qorToEvm(agent) !== agentEvm) throw new LinkCodeError("The agent’s qor1 and 0x addresses in the code are not the same account.");
  if (agent === owner) throw new LinkCodeError("The agent identity must be a separate account from the owner.");
  const pubkey = hexOf(json.pubkey, 32, "The session key");
  const proof = hexOf(json.proof, 64, "The possession proof");
  const label = typeof json.label === "string" ? json.label.trim() : "";
  if (byteLength(label) > MAX_LABEL_BYTES) throw new LinkCodeError(`The agent’s label is longer than ${MAX_LABEL_BYTES} bytes.`);

  return { v: 1, owner, agent, agentEvm, pubkey, proof, label };
}

export { evmToQor };

/**
 * The authenticator label written on chain. It carries the agent identity's
 * 0x address so the dashboard can tell which session key belongs to which
 * agent: "purser:0x<agent> <name>" (v1: "qg:0x…"), at most 128 bytes.
 */
export function authenticatorLabel(agentEvm: Address, name: string): string {
  const head = `${PROTOCOL.label}${agentEvm.toLowerCase()}`;
  const rest = truncateBytes(name.replace(/\s+/g, " ").trim(), MAX_LABEL_BYTES - head.length - 1);
  return rest ? `${head} ${rest}` : head;
}

/** Read an authenticator label back: the agent's 0x address if present, and the display name. */
export function parseAuthenticatorLabel(label: string): { agent?: Address; name: string } {
  const m = /0x[0-9a-fA-F]{40}/.exec(label);
  const agent = m ? getAddress(m[0]) : undefined;
  const name = label
    .replace(/(?:qg|purser):0x[0-9a-fA-F]{40}/, "")
    .replace(/0x[0-9a-fA-F]{40}/, "")
    .trim();
  return { agent, name };
}
