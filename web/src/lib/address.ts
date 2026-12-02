import { bech32 } from "@scure/base";
import { bytesToHex, getAddress, hexToBytes, isAddress, type Address } from "viem";

const PREFIX = "qor";

/** `qor1…` → the same 20 bytes as a checksummed `0x…` address (how the EVM sees it). */
export function qorToEvm(qor: string): Address {
  const { prefix, words } = bech32.decode(qor as `${string}1${string}`);
  if (prefix !== PREFIX) throw new Error(`expected a ${PREFIX}1… address`);
  const bytes = Uint8Array.from(bech32.fromWords(words));
  if (bytes.length !== 20) throw new Error("expected a 20-byte account address");
  return getAddress(bytesToHex(bytes));
}

export function evmToQor(addr: Address): string {
  return bech32.encode(PREFIX, bech32.toWords(hexToBytes(addr)));
}

export function isQorAddress(s: string): boolean {
  try {
    qorToEvm(s);
    return true;
  } catch {
    return false;
  }
}

/** Accept `qor1…` or `0x…`; return both forms, or undefined if neither parses. */
export function parseParty(input: string): { evm: Address; qor: string } | undefined {
  const s = input.trim();
  if (s.toLowerCase().startsWith(`${PREFIX}1`)) {
    try {
      const evm = qorToEvm(s.toLowerCase());
      return { evm, qor: evmToQor(evm) };
    } catch {
      return undefined;
    }
  }
  if (isAddress(s, { strict: false })) {
    const evm = getAddress(s);
    return { evm, qor: evmToQor(evm) };
  }
  return undefined;
}

export function shortAddress(qor: string, head = 10, tail = 6): string {
  return qor.length <= head + tail + 1 ? qor : `${qor.slice(0, head)}…${qor.slice(-tail)}`;
}

export function shortHash(hash: string, head = 8, tail = 6): string {
  const h = hash.startsWith("0x") ? hash.slice(2) : hash;
  return `${h.slice(0, head)}…${h.slice(-tail)}`.toUpperCase();
}
