/**
 * Sending EVM transactions from a hybrid account (Node). A QoreChain account
 * with an ML-DSA-87 key may send secp256k1-signed EVM transactions only inside
 * an EVM window it opened with a hybrid-signed native message. QoreGuard opens
 * windows scoped to its own contract, small and short.
 */
import { evmWindowCost, evmWindowStatus } from "@qorechain/evm";
import { openEvmWindowMsg, type UnifiedAccount } from "@qorechain/sdk";
import { createWalletClient, http, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { Network } from "./config.ts";
import { qorechainDiana, publicClient } from "./guard.ts";
import { broadcast, ChainRefusal } from "./native.ts";

const WINDOW_BLOCKS = 17_280n; // about a day
const WINDOW_TXS = 100n;
const BUDGET_GAS_PER_TX = 2_000_000n;

export async function ensureEvmWindow(net: Network, acc: UnifiedAccount, target: Address, txCost: bigint, force = false) {
  const w = await evmWindowStatus({ rest: net.rest, address: acc.cosmos });
  const scoped = !w.nativeOnly && w.allowedTargets.map((a: string) => a.toLowerCase()).includes(target.toLowerCase());
  if (!force && w.found && w.live && scoped && w.remainingTxs >= 1n && w.remainingBlocks >= 30n && w.remainingValue >= txCost) return;
  const fees = await publicClient(net).estimateFeesPerGas();
  const budget = evmWindowCost({ gas: BUDGET_GAS_PER_TX, maxFeePerGas: fees.maxFeePerGas }) * WINDOW_TXS;
  const res = await broadcast(net, acc, [
    openEvmWindowMsg({ sender: acc.cosmos, blocks: WINDOW_BLOCKS, maxTxs: WINDOW_TXS, maxValue: budget > txCost ? budget : txCost, allowedTargets: [target] }),
  ]);
  if (res.code !== 0) throw new ChainRefusal(`could not open the EVM window: ${res.rawLog ?? res.code}`, res.code);
  const until = Date.now() + 20_000;
  for (;;) {
    const now = await evmWindowStatus({ rest: net.rest, address: acc.cosmos });
    if (now.live && now.openedHeight !== w.openedHeight) return;
    if (Date.now() > until) throw new ChainRefusal("the EVM window did not open in time");
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/** Simulate, open/refresh the scoped window, send, and wait for the receipt. */
export async function sendContractTx(
  net: Network,
  acc: UnifiedAccount,
  call: { address: Address; abi: readonly unknown[]; functionName: string; args: readonly unknown[]; value?: bigint },
): Promise<{ hash: Hex; blockNumber: bigint; gasUsed: bigint }> {
  const account = privateKeyToAccount((acc.privateKey.startsWith("0x") ? acc.privateKey : `0x${acc.privateKey}`) as Hex);
  const pc = publicClient(net);
  const wallet = createWalletClient({ account, chain: qorechainDiana, transport: http(net.evmRpc, { retryCount: 2, timeout: 15_000 }) });
  const c = call as any;
  await pc.simulateContract({ account, ...c });
  const gas = ((await pc.estimateContractGas({ account, ...c })) * 13n) / 10n;
  const fees = await pc.estimateFeesPerGas();
  const txCost = evmWindowCost({ gas, maxFeePerGas: fees.maxFeePerGas }) + (call.value ?? 0n) / 1_000_000_000_000n;
  let force = false;
  for (let attempt = 1; ; attempt++) {
    try {
      await ensureEvmWindow(net, acc, call.address, txCost, force);
      const hash = await wallet.writeContract({ ...c, gas, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas });
      const receipt = await pc.waitForTransactionReceipt({ hash, timeout: 40_000 });
      if (receipt.status !== "success") throw new ChainRefusal(`EVM transaction reverted: ${hash}`);
      return { hash, blockNumber: receipt.blockNumber, gasUsed: receipt.gasUsed };
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      if (attempt >= 3 || e instanceof ChainRefusal) throw e;
      if (/window|codespace pqc|not authori[sz]ed/i.test(msg)) force = true;
      else if (!/nonce/i.test(msg)) throw e;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
}
