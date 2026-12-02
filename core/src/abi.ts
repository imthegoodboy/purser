import { PURSER } from "./generated/purser.ts";

/** The compiled Purser ABI (functions, events and custom errors). */
export const QOREGUARD_ABI = PURSER.abi;
export const PURSER_ABI = PURSER.abi;
export { PAY_SELECTOR, POSTNOTE_SELECTOR } from "./generated/purser.ts";
