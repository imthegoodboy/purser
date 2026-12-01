import type { Address } from "viem";

/**
 * The QoreGuard contract on qorechain-diana. Set when the contract is
 * deployed (contracts/scripts/deploy.ts); QOREGUARD_ADDRESS overrides it.
 */
export const DEPLOYED_GUARD: Address | null = null;

export function guardAddress(env: Record<string, string | undefined> = globalThis.process?.env ?? {}): Address | null {
  const v = env.QOREGUARD_ADDRESS?.trim();
  if (v && /^0x[0-9a-fA-F]{40}$/.test(v)) return v as Address;
  return DEPLOYED_GUARD;
}
