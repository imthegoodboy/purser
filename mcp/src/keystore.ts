/**
 * The agent's keys on disk: ~/.purser/agent.json (PURSER_HOME overrides).
 * Testnet only. The file holds the ed25519 session key and the mnemonic of the
 * agent identity (a hybrid account that only ever holds gas money).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { deriveUnifiedAccount, generateMnemonic } from "@qorechain/sdk";
import { toQor, type AgentKeys } from "@purser/core";

export interface AgentFile {
  v: 1;
  network: "qorechain-diana";
  label: string;
  owner: string | null;
  sessionKey: string;
  identityMnemonic: string;
  createdAt: string;
}

/** ~/.purser, or the QoreGuard-era ~/.qoreguard when only that one exists. */
export const home = () => {
  const env = process.env.PURSER_HOME ?? process.env.QOREGUARD_HOME;
  if (env) return env;
  const now = join(homedir(), ".purser");
  const legacy = join(homedir(), ".qoreguard");
  return !existsSync(now) && existsSync(legacy) ? legacy : now;
};
export const agentPath = () => join(home(), "agent.json");

export function hasAgent(): boolean {
  return existsSync(agentPath());
}

export function readAgentFile(): AgentFile {
  if (!hasAgent()) throw new Error(`no agent keys at ${agentPath()}: run "purser init --owner <your qor1 address>" first`);
  const f = JSON.parse(readFileSync(agentPath(), "utf8")) as AgentFile;
  if (f.v !== 1 || !/^[0-9a-f]{64}$/.test(f.sessionKey) || !f.identityMnemonic) throw new Error(`${agentPath()} is damaged`);
  return f;
}

/** Write to a temporary file and rename it over the old one: a crash never leaves half a key file. */
function writeAgentFile(f: AgentFile, opts: { create?: boolean } = {}) {
  mkdirSync(home(), { recursive: true, mode: 0o700 });
  const tmp = `${agentPath()}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(f, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  if (opts.create && existsSync(agentPath())) {
    unlinkSync(tmp);
    throw new Error(`${agentPath()} already exists; refusing to overwrite agent keys`);
  }
  renameSync(tmp, agentPath());
  try {
    chmodSync(agentPath(), 0o600);
  } catch {
    // Windows: the file inherits the user profile's ACL.
  }
}

export function createAgent(owner: string | null, label: string): AgentFile {
  if (hasAgent()) throw new Error(`${agentPath()} already exists; refusing to overwrite agent keys`);
  const f: AgentFile = {
    v: 1,
    network: "qorechain-diana",
    label: label.slice(0, 64),
    owner: owner ? toQor(owner) : null,
    sessionKey: randomBytes(32).toString("hex"),
    identityMnemonic: generateMnemonic(256),
    createdAt: new Date().toISOString(),
  };
  writeAgentFile(f, { create: true });
  return f;
}

export function setOwner(owner: string) {
  const f = readAgentFile();
  f.owner = toQor(owner);
  writeAgentFile(f);
}

export async function loadKeys(f = readAgentFile()): Promise<AgentKeys> {
  return {
    sessionKey: Uint8Array.from(Buffer.from(f.sessionKey, "hex")),
    identity: await deriveUnifiedAccount(f.identityMnemonic, 0),
  };
}
