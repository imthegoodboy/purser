/**
 * Owner signers. A QoreX account is a native (coin type 118) secp256k1 account
 * with the canonical ML-DSA-87 key; SDK "unified" accounts use coin type 60.
 * The same mnemonic gives a different address in each, so the owner commands
 * accept either and pick the one that matches the expected owner.
 */
import type { EncodeObject } from "@cosmjs/proto-signing";
import {
  createClient,
  deriveNativeAccount,
  derivePqcCanonical,
  deriveUnifiedAccount,
  directSignerFromPrivateKey,
  type UnifiedAccount,
} from "@qorechain/sdk";
import { toQor } from "./address.ts";
import { GAS_PRICE_UQOR, type Network } from "./config.ts";
import { broadcast, ChainRefusal } from "./native.ts";

export interface OwnerSigner {
  /** qor1… address of the owner account. */
  address: string;
  kind: "qorex" | "unified";
  send(messages: readonly EncodeObject[], memo?: string): Promise<{ txHash: string; code: number; rawLog?: string }>;
}

export function unifiedOwner(net: Network, account: UnifiedAccount): OwnerSigner {
  return {
    address: account.cosmos,
    kind: "unified",
    async send(messages, memo) {
      const r = await broadcast(net, account, messages, { memo });
      return { txHash: r.txHash, code: r.code, rawLog: r.rawLog };
    },
  };
}

export async function qorexOwner(net: Network, mnemonic: string): Promise<OwnerSigner> {
  const acc = await deriveNativeAccount(mnemonic);
  const address = (acc as any).address as string;
  const pqcKeypair = derivePqcCanonical(address, mnemonic);
  const signer = await directSignerFromPrivateKey((acc as any).privateKey, "qor");
  let tx: any = null;
  return {
    address,
    kind: "qorex",
    async send(messages, memo) {
      tx ??= await createClient({ rpc: net.rpc, rest: net.rest } as any).connectTx(signer, { pqcKeypair } as any);
      let gas = 400_000;
      try {
        gas = Math.max(200_000, Math.ceil((await tx.simulate(messages)) * 1.4));
      } catch {
        // keep the default; the chain gives the real answer
      }
      const fee = { amount: [{ denom: "uqor", amount: String(Math.ceil(gas * GAS_PRICE_UQOR)) }], gas: String(gas) };
      try {
        const r = await tx.signAndBroadcast(messages, fee, memo);
        return { txHash: r.transactionHash ?? r.txHash, code: r.code ?? 0, rawLog: r.rawLog };
      } catch (e) {
        throw new ChainRefusal(String((e as Error)?.message ?? e));
      }
    },
  };
}

/**
 * The owner signer for a mnemonic. With `expected`, the derivation whose
 * address matches it wins; otherwise `kind` decides (default: QoreX layout).
 */
export async function ownerFromMnemonic(net: Network, mnemonic: string, opts: { expected?: string | null; kind?: "qorex" | "unified" } = {}): Promise<OwnerSigner> {
  const m = mnemonic.trim();
  const [q, u] = await Promise.all([qorexOwner(net, m), deriveUnifiedAccount(m, 0)]);
  const unified = unifiedOwner(net, u);
  if (opts.expected) {
    const want = toQor(opts.expected);
    if (q.address === want) return q;
    if (unified.address === want) return unified;
    throw new Error(`this mnemonic controls ${q.address} (QoreX layout) and ${unified.address} (Ethereum layout), not ${want}`);
  }
  return opts.kind === "unified" ? unified : q;
}
