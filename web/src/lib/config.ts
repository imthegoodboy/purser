import { getAbiItem, getAddress, toFunctionSelector, type Address } from "viem";
import { BRAND, DEPLOYED, EXPORTED_SELECTORS, PROTOCOL } from "./contract";

/** QoreChain testnet (qorechain-diana). Every endpoint sends CORS `*`. */
export const NETWORK = {
  nativeChainId: "qorechain-diana",
  evmChainId: 9800,
  rpc: "https://rpc-testnet.qore.host",
  rest: "https://api-testnet.qore.host",
  evmRpc: "https://evm-testnet.qore.host",
  explorer: "https://explore.qore.network",
  faucet: "https://dashboard.qorechain.io/faucet",
  denom: "uqor",
  bech32Prefix: "qor",
} as const;

const generated = DEPLOYED;
const exported = EXPORTED_SELECTORS;

/** The Purser (QoreGuard v1) contract, or `address: null` while it is not deployed. */
export const GUARD = {
  address: generated.address ? getAddress(generated.address) : null,
  deployBlock: BigInt(generated.deployBlock ?? 0),
  abi: generated.abi,
} as const;

export type GuardAddress = Address;

/** Selectors the chain's spending rule allows the agent key to call. */
export const SELECTORS = {
  pay: exported.PAY_SELECTOR ?? toFunctionSelector(getAbiItem({ abi: generated.abi, name: "pay" }) as never),
  postNote: exported.POSTNOTE_SELECTOR ?? toFunctionSelector(getAbiItem({ abi: generated.abi, name: "postNote" }) as never),
} as const;

export const PQC_PRECOMPILES = {
  verify: "0x0000000000000000000000000000000000000a01",
  keyStatus: "0x0000000000000000000000000000000000000a02",
} as const;

/** Rules the contract and the chain enforce, mirrored for form validation. */
export const LIMITS = {
  maxPayees: 16,
  maxLabelBytes: 32,
  maxMemoBytes: 256,
  maxNoteBytes: 280,
  maxPurposeBytes: 140,
  defaultExpiryHours: 24,
  maxExpiryHours: 720,
  /** The spending rule's id on the owner's account. */
  ruleId: PROTOCOL.ruleId,
} as const;

export const MEMO = {
  message: PROTOCOL.msg,
  policy: PROTOCOL.policy,
} as const;

export const REPO = BRAND.repo;

export const explorerTx = (hash: string) => `${NETWORK.explorer}/tx/${hash}`;
export const explorerAddress = (addr: string) => `${NETWORK.explorer}/address/${addr}`;
