/**
 * deploy.ts - deploy QoreGuard to the QoreChain testnet and record where it is.
 *
 *   pnpm window open        # the deployer needs a live (unscoped) EVM window
 *   pnpm deploy:testnet
 *
 * Writes deployments/qorechain-diana.json and the generated modules the core
 * library and the dashboard read (address, deploy block, full ABI, selectors).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { network } from "hardhat";
import { writeGenerated } from "./generated.ts";

const NATIVE_CHAIN_ID = "qorechain-diana";

const { viem, networkName } = await network.getOrCreate();
if (networkName !== "qorechainTestnet") throw new Error(`run with --network qorechainTestnet (got ${networkName})`);

const publicClient = await viem.getPublicClient();
const [deployer] = await viem.getWalletClients();
const chainId = await publicClient.getChainId();
console.log(`deployer ${deployer.account.address} on EVM chain ${chainId}`);

const { contract, deploymentTransaction } = await viem.sendDeploymentTransaction("QoreGuard", [NATIVE_CHAIN_ID]);
console.log(`deploy tx ${deploymentTransaction.hash}`);
const receipt = await publicClient.waitForTransactionReceipt({ hash: deploymentTransaction.hash });
if (receipt.status !== "success") throw new Error(`deployment reverted in block ${receipt.blockNumber}`);

const bound = await contract.read.nativeChainId();
if (bound !== NATIVE_CHAIN_ID) throw new Error(`nativeChainId is ${bound}`);

const deployment = {
  contract: "QoreGuard",
  address: contract.address,
  evmChainId: chainId,
  nativeChainId: NATIVE_CHAIN_ID,
  deployer: deployer.account.address,
  deploymentTx: deploymentTransaction.hash,
  deploymentBlock: Number(receipt.blockNumber),
  gasUsed: Number(receipt.gasUsed),
  deployedAt: new Date().toISOString(),
};
mkdirSync("deployments", { recursive: true });
writeFileSync(`deployments/${NATIVE_CHAIN_ID}.json`, JSON.stringify(deployment, null, 2) + "\n");
writeGenerated({ address: contract.address, deployBlock: Number(receipt.blockNumber) });

console.log(`QoreGuard deployed at ${contract.address} (block ${receipt.blockNumber}, gas ${receipt.gasUsed})`);
