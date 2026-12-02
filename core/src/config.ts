/** QoreChain testnet (qorechain-diana). QoreGuard runs on testnet only. */
export const NETWORK = {
  chainId: "qorechain-diana",
  evmChainId: 9800,
  rest: "https://api-testnet.qore.host",
  rpc: "https://rpc-testnet.qore.host",
  evmRpc: "https://evm-testnet.qore.host",
  explorer: "https://explore.qore.network",
  faucet: "https://dashboard.qorechain.io/faucet",
} as const;

export interface Network {
  chainId: string;
  evmChainId: number;
  rest: string;
  rpc: string;
  evmRpc: string;
  explorer: string;
  faucet: string;
}

/** Read endpoint overrides from the environment (Node only). */
export function networkFromEnv(env: Record<string, string | undefined> = globalThis.process?.env ?? {}): Network {
  return {
    ...NETWORK,
    rest: env.QORE_REST ?? NETWORK.rest,
    rpc: env.QORE_RPC ?? NETWORK.rpc,
    evmRpc: env.QORE_EVM_RPC ?? NETWORK.evmRpc,
  };
}

/** Precompiles active on the testnet (lowercase for viem). */
export const PRECOMPILES = {
  pqcVerify: "0x0000000000000000000000000000000000000a01",
  pqcKeyStatus: "0x0000000000000000000000000000000000000a02",
} as const;

export const txUrl = (hash: string) => `${NETWORK.explorer}/tx/${hash}`;
export const addressUrl = (address: string) => `${NETWORK.explorer}/address/${address}`;

/** Native fee per gas: the chain's minimum is 0.1 uqor (feemarket min_gas_price); a small margin over it. */
export const GAS_PRICE_UQOR = 0.12;
