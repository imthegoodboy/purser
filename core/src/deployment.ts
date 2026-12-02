import type { Address } from "viem";
import { QOREGUARD } from "./generated/qoreguard.ts";

/** The Purser contract on qorechain-diana; PURSER_ADDRESS overrides it. */
export const DEPLOYED_GUARD: Address | null = QOREGUARD.address;
export const DEPLOY_BLOCK = QOREGUARD.deployBlock;

export function guardAddress(env: Record<string, string | undefined> = globalThis.process?.env ?? {}): Address | null {
  const v = (env.PURSER_ADDRESS ?? env.QOREGUARD_ADDRESS)?.trim();
  if (v && /^0x[0-9a-fA-F]{40}$/.test(v)) return v as Address;
  return DEPLOYED_GUARD;
}
