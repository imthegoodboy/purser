import { bech32 } from "@scure/base";
import { bytesToHex, getAddress, hexToBytes, isAddress, type Address } from "viem";

/** qor1… (bech32) and 0x… are the same 20 bytes on QoreChain. */
export function toEvm(addr: string): Address {
  const a = addr.trim();
  if (isAddress(a, { strict: false })) return getAddress(a);
  if (/^qor1[02-9ac-hj-np-z]{38}$/.test(a)) {
    const { prefix, words } = bech32.decode(a as `qor1${string}`);
    if (prefix !== "qor") throw new Error(`not a QoreChain address: ${a}`);
    const bytes = bech32.fromWords(words);
    if (bytes.length !== 20) throw new Error(`not a 20-byte address: ${a}`);
    return getAddress(bytesToHex(Uint8Array.from(bytes)));
  }
  throw new Error(`not a QoreChain address (qor1… or 0x…): ${a}`);
}

export function toQor(addr: string): string {
  const evm = toEvm(addr);
  return bech32.encode("qor", bech32.toWords(hexToBytes(evm)));
}

export const sameAddress = (a: string, b: string) => {
  try {
    return toEvm(a) === toEvm(b);
  } catch {
    return false;
  }
};
