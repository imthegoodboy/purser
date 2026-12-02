/**
 * QoreX, the QoreChain wallet. QoreGuard asks it for native transactions
 * only (`window.qorex.native.signAndBroadcast`): QoreX shows them, adds the
 * hybrid secp256k1 + ML-DSA-87 signature and broadcasts. QoreGuard never sees
 * a key, and QoreX cannot sign EVM transactions, so everything the owner does
 * is a native message.
 */
import { getQorexNative, hasCapability, qorexSignAndBroadcast, type QorexShieldState } from "@qorechain/qorex-types";
import type { Address } from "viem";
import { qorToEvm } from "./address";
import { LIMITS, NETWORK } from "./config";
import { byteLength } from "./format";
import { concatBytes, lenField } from "./protobuf";

export class WalletError extends Error {
  constructor(
    readonly code:
      | "NOT_INSTALLED"
      | "OUTDATED"
      | "REJECTED"
      | "WRONG_NETWORK"
      | "LOCKED"
      | "INSUFFICIENT_FUNDS"
      | "UNSUPPORTED_MESSAGE"
      | "TX_FAILED"
      | "NOT_SHIELDED"
      | "WRONG_ACCOUNT"
      | "UNKNOWN",
    message: string,
  ) {
    super(message);
  }
}

/** QoreX injects its provider shortly after the page starts; wait a moment for it. */
export async function waitForQorex(timeoutMs = 2000): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (getQorexNative()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return Boolean(getQorexNative());
}

function provider() {
  const native = getQorexNative();
  if (!native) throw new WalletError("NOT_INSTALLED", "QoreX is not installed in this browser.");
  return native;
}

/** Map whatever QoreX threw to something a person can act on. */
export function toWalletError(err: unknown): WalletError {
  if (err instanceof WalletError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  if (/reject|denied|cancel|declin/i.test(msg)) return new WalletError("REJECTED", "You cancelled the request in QoreX.");
  if (/unsupported chain|unrecognized chain|chain id|mismatch|network/i.test(msg)) {
    return new WalletError("WRONG_NETWORK", "QoreX is on another network. Switch it to QoreChain Testnet and try again.");
  }
  if (/locked|unlock/i.test(msg)) return new WalletError("LOCKED", "Unlock QoreX and try again.");
  if (/insufficient|funds|balance/i.test(msg)) {
    return new WalletError("INSUFFICIENT_FUNDS", "Your wallet needs a little test QOR for the network fee.");
  }
  if (/type ?url|message type|cannot display|not display|unknown message|unsupported message|not allowed/i.test(msg)) {
    return new WalletError("UNSUPPORTED_MESSAGE", "This QoreX version cannot show this kind of transaction, so it refused to sign it.");
  }
  if (/not yet supported|not supported/i.test(msg)) {
    return new WalletError("OUTDATED", "This QoreX version cannot sign dApp transactions. Update QoreX and try again.");
  }
  return new WalletError("UNKNOWN", msg || "QoreX returned an unexpected error.");
}

export interface WalletAccount {
  /** qor1… */
  address: string;
  /** The same 20 bytes, as the EVM and the QoreGuard contract see them. */
  evm: Address;
}

/** Ask QoreX to connect this site (shows a prompt the first time). */
export async function connectQorex(): Promise<WalletAccount> {
  const native = provider();
  try {
    await native.enable(NETWORK.nativeChainId);
    const key = await native.getKey(NETWORK.nativeChainId);
    return { address: key.bech32Address, evm: qorToEvm(key.bech32Address) };
  } catch (err) {
    throw toWalletError(err);
  }
}

/** The active account; call before each action, since QoreX emits no change events. */
export async function currentAccount(): Promise<WalletAccount> {
  const native = provider();
  try {
    const key = await native.getKey(NETWORK.nativeChainId);
    return { address: key.bech32Address, evm: qorToEvm(key.bech32Address) };
  } catch (err) {
    throw toWalletError(err);
  }
}

export interface EncodedMessage {
  typeUrl: string;
  value: Uint8Array;
}

export interface Broadcast {
  txHash: string;
  shield: QorexShieldState | string;
}

/**
 * Have QoreX sign and broadcast native messages. Refuses a result that went
 * out without the ML-DSA-87 layer: QoreGuard's whole point is that the owner's
 * instructions are post-quantum signed.
 */
export async function signAndBroadcast(messages: EncodedMessage[], memo: string, gasLimit: number): Promise<Broadcast> {
  const native = provider();
  if (!hasCapability(native, "signAndBroadcast")) {
    throw new WalletError("OUTDATED", "This QoreX version cannot sign dApp transactions. Update QoreX and try again.");
  }
  if (byteLength(memo) > LIMITS.maxMemoBytes) throw new WalletError("UNKNOWN", `The memo is longer than ${LIMITS.maxMemoBytes} bytes.`);
  let res;
  try {
    res = await qorexSignAndBroadcast({ chainId: NETWORK.nativeChainId, messages, memo, gasLimit });
  } catch (err) {
    throw toWalletError(err);
  }
  if (res.code !== 0) {
    throw new WalletError(
      res.code === 5 ? "INSUFFICIENT_FUNDS" : "TX_FAILED",
      res.code === 5 ? "Your wallet needs a little test QOR for the network fee." : `QoreChain rejected the transaction (code ${res.code}).`,
    );
  }
  if (res.shield === "downgraded" || res.shield === "classical") {
    throw new WalletError(
      "NOT_SHIELDED",
      "QoreX reported that this transaction went out without its post-quantum signature, so QoreGuard will not use it.",
    );
  }
  return { txHash: res.txHash.replace(/^0x/i, "").toUpperCase(), shield: res.shield };
}

/** protobuf cosmos.bank.v1beta1.MsgSend { from, to, amount: [{ denom, amount }] } */
export function selfTransferMessage(address: string, uqor = 1n): EncodedMessage {
  const coin = concatBytes([lenField(1, NETWORK.denom), lenField(2, uqor.toString())]);
  return {
    typeUrl: "/cosmos.bank.v1beta1.MsgSend",
    value: concatBytes([lenField(1, address), lenField(2, address), lenField(3, coin)]),
  };
}

/** A 1 uqor transfer to yourself that carries a signed memo (messages and policies). */
export const signMemo = (address: string, memo: string) => signAndBroadcast([selfTransferMessage(address)], memo, 300_000);

let sdk: Promise<typeof import("@qorechain/sdk")> | undefined;
/** The QoreChain SDK is large: load it only when a page needs it. */
export const loadSdk = () => (sdk ??= import("@qorechain/sdk"));

/** Encode SDK-built messages (`{ typeUrl, value: object }`) to protobuf for QoreX. */
export async function encodeMessages(msgs: ReadonlyArray<{ typeUrl: string; value: unknown }>): Promise<EncodedMessage[]> {
  const { qorechainRegistry } = await loadSdk();
  const registry = qorechainRegistry();
  return msgs.map((m) => ({ typeUrl: m.typeUrl, value: registry.encode({ typeUrl: m.typeUrl, value: m.value as never }) }));
}

/** Check, right before signing, that QoreX is still on the account the page shows. */
export async function assertAccount(expected: string): Promise<void> {
  const now = await currentAccount();
  if (now.address !== expected) {
    throw new WalletError("WRONG_ACCOUNT", `QoreX switched to ${now.address}. Reload the page to continue with that account.`);
  }
}
