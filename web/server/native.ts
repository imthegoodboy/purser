/**
 * Server-side native-lane signing (Node only): used by the relayer to open its
 * own scoped EVM window and by the admin and e2e scripts.
 */
import { StargateClient } from "@cosmjs/stargate";
import {
  EthNativeSigner,
  buildRegisterPqcKeyMsg,
  fetchPqcStatus,
  isRegisteredPqcKey,
  signProofOfPossession,
  type UnifiedAccount,
} from "@qorechain/sdk";
import { NETWORK } from "../src/lib/config";

type Messages = Parameters<EthNativeSigner["sign"]>[0]["messages"];

/** Hybrid transactions are ~5 KB; the gas limit is generous on purpose. */
const FEE = { amount: [{ denom: "uqor", amount: "100000" }], gas: "800000" };

export async function accountSequence(address: string): Promise<{ accountNumber: bigint; sequence: bigint }> {
  const res = await fetch(`${NETWORK.rest}/cosmos/auth/v1beta1/accounts/${address}`);
  if (res.status === 404) throw new Error(`${address} does not exist on chain yet: send it some QOR first`);
  if (!res.ok) throw new Error(`account query failed: HTTP ${res.status}`);
  const body = (await res.json()) as { account?: Record<string, unknown> };
  const acc = (body.account?.base_account ?? body.account ?? {}) as Record<string, string>;
  return { accountNumber: BigInt(acc.account_number ?? "0"), sequence: BigInt(acc.sequence ?? "0") };
}

export interface NativeResult {
  txHash: string;
  code: number;
  rawLog?: string;
}

export async function broadcastNative(
  account: UnifiedAccount,
  messages: Messages,
  { mode = "hybrid", memo }: { mode?: "hybrid" | "classical"; memo?: string } = {},
): Promise<NativeResult> {
  const { accountNumber, sequence } = await accountSequence(account.cosmos);
  const signer = new EthNativeSigner(account, { signMode: mode, rest: NETWORK.rest });
  const transport = await StargateClient.connect(NETWORK.rpc);
  try {
    const res = await signer.signAndBroadcast(transport, {
      chainId: NETWORK.nativeChainId,
      accountNumber,
      sequence,
      fee: FEE,
      memo,
      messages,
    });
    return { txHash: res.transactionHash, code: res.code, rawLog: res.rawLog };
  } finally {
    transport.disconnect();
  }
}

/** Register the account's ML-DSA-87 key once (the one message signed classically). */
export async function ensurePqcKey(account: UnifiedAccount): Promise<"registered" | "already"> {
  const status = await fetchPqcStatus({ rest: NETWORK.rest, address: account.cosmos });
  if (status.registered) {
    if (isRegisteredPqcKey(status, account.pqc.publicKey) === false) {
      throw new Error(`${account.cosmos} has a different PQC key registered`);
    }
    return "already";
  }
  const proofOfPossession = signProofOfPossession({
    chainId: NETWORK.nativeChainId,
    account: account.cosmos,
    keypair: account.pqc,
  });
  const msg = buildRegisterPqcKeyMsg(account.cosmos, { pqcKeypair: account.pqc, proofOfPossession });
  const res = await broadcastNative(account, [msg], { mode: "classical" });
  if (res.code !== 0) throw new Error(`PQC key registration failed (code ${res.code}): ${res.rawLog ?? ""}`);
  return "registered";
}

/** A bank transfer, signed hybrid. */
export function sendMsg(from: string, to: string, uqor: bigint) {
  return {
    typeUrl: "/cosmos.bank.v1beta1.MsgSend",
    value: { fromAddress: from, toAddress: to, amount: [{ denom: "uqor", amount: uqor.toString() }] },
  };
}
