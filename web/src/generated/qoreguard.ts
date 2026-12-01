/**
 * The QoreGuard deployment the dashboard talks to. The contract is not
 * deployed yet: `address` is null and every page says so. The deploy script
 * overwrites this file with the real address, block and ABI.
 */
import { QOREGUARD_ABI as abi } from "../lib/abi";

export const QOREGUARD = { address: null as `0x${string}` | null, deployBlock: 0, chainId: 9800, abi } as const;
