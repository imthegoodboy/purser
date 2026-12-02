import assert from "node:assert/strict";
import { before, describe, it } from "node:test";

import { mldsa87 } from "@qorechain/pqc";
import { classicalKeyFromPrivate, messagePqSignBytes, pqVerify, signMessage } from "@qorechain/qoresign";
import type { UnifiedAccount } from "@qorechain/sdk";
import { network } from "hardhat";
import {
  bytesToHex,
  decodeErrorResult,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  hexToBytes,
  keccak256,
  parseAbiParameters,
  toBytes,
  type Address,
  type Hex,
} from "viem";

import { CHAIN_ID, newAccount, signHybrid, type SignedHybrid } from "./helpers/hybrid.js";

const PQC_VERIFY = "0x0000000000000000000000000000000000000a01";
const PQC_KEY_STATUS = "0x0000000000000000000000000000000000000a02";
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const ZERO32: Hex = `0x${"00".repeat(32)}`;
const DAY = 86_400n;
const HOUR = 3_600n;
const QOR = 10n ** 18n; // wei (aqor)
const SIG_BYTES = 4627;
const MAX128 = 2n ** 128n - 1n;

// The documented hash layouts (docs/CONTRACT.md), recomputed here independently.
const POLICY_TYPE =
  "PurserPolicy(uint256 chainId,address guard,address owner,address agent,uint64 version,uint64 validUntil,uint64 relayBy,uint128 agentDailyCap,uint128 budget,uint32 maxPaymentsPerDay,uint128 approvalAbove,bytes32 payeesHash)";
const INTENT_TYPE =
  "PurserPaymentIntent(uint256 chainId,address guard,address owner,address agent,address payee,uint256 amount,bytes32 ref,uint64 version,uint64 deadline,uint64 salt,bytes32 purposeHash)";
const NOTE_TYPE = "PurserNote(uint256 chainId,address guard,address owner,address agent,uint64 salt,bytes32 textHash)";
const REQUEST_TYPE =
  "PurserApprovalRequest(uint256 chainId,address guard,address owner,address agent,address payee,uint256 amount,bytes32 ref,uint64 expiresAt,uint64 salt,bytes32 purposeHash)";

// RequestStatus
const NONE = 0;
const PENDING = 1;
const APPROVED = 2;
const DECLINED = 3;
const USED = 4;

interface PayeeRule {
  payee: Address;
  dailyCap: bigint;
  label: string;
}
interface Terms {
  validUntil: bigint;
  relayBy: bigint;
  agentDailyCap: bigint;
  budget: bigint;
  maxPaymentsPerDay: number;
  approvalAbove: bigint;
}
interface Intent {
  owner: Address;
  agent: Address;
  payee: Address;
  amount: bigint;
  ref: Hex;
  version: bigint;
  deadline: bigint;
  salt: bigint;
  purpose: string;
}
interface Note {
  owner: Address;
  agent: Address;
  salt: bigint;
  text: string;
}
interface Request {
  owner: Address;
  agent: Address;
  payee: Address;
  amount: bigint;
  ref: Hex;
  expiresAt: bigint;
  salt: bigint;
  purpose: string;
}

/** A fixed, non-precompile address for a label. */
const addr = (label: string) => getAddress(keccak256(toBytes(label)).slice(0, 42));
const PAYEE_A = addr("payee-a");
const PAYEE_B = addr("payee-b");
const PAYEE_C = addr("payee-c");
const STRANGER = addr("relayer");

const PAYEES: PayeeRule[] = [
  { payee: PAYEE_A, dailyCap: QOR, label: "Weather API" },
  { payee: PAYEE_B, dailyCap: 2n * QOR, label: "Search API" },
];

const enc = new TextEncoder();
/** QoreSign message bytes: what an ML-DSA-87 key signs for QoreSign `data`. */
const signedBytes = (data: string) => enc.encode(`qorechain-msg-v1|${CHAIN_ID}|${data}`);
const proofId = (s: SignedHybrid) => keccak256(s.signBytes);

function payeesHash(payees: PayeeRule[]): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        {
          type: "tuple[]",
          components: [
            { name: "payee", type: "address" },
            { name: "dailyCap", type: "uint128" },
            { name: "label", type: "string" },
          ],
        },
      ],
      [payees],
    ),
  );
}

describe("Purser", async () => {
  const { viem, networkHelpers } = await network.create();
  const publicClient = await viem.getPublicClient();
  const evmChainId = BigInt(await publicClient.getChainId());

  let owner: UnifiedAccount;
  let owner2: UnifiedAccount;
  let agent: UnifiedAccount;
  let agent2: UnifiedAccount;
  let outsider: UnifiedAccount; // never registers a PQC key

  const A = (acc: UnifiedAccount) => getAddress(acc.evm);
  const accounts = new Map<Address, UnifiedAccount>();

  // ── precompile doubles at the real precompile addresses ──────────────
  let mockCode: Hex;
  async function installPrecompiles() {
    const mock = await viem.deployContract("MockQorePQC");
    mockCode = (await publicClient.getCode({ address: mock.address }))!;
    await networkHelpers.setCode(PQC_VERIFY, mockCode);
    await networkHelpers.setCode(PQC_KEY_STATUS, mockCode);
    return {
      verify: await viem.getContractAt("MockQorePQC", PQC_VERIFY),
      keys: await viem.getContractAt("MockQorePQC", PQC_KEY_STATUS),
    };
  }
  let pqc: Awaited<ReturnType<typeof installPrecompiles>>;

  /** Put the mock's code back (setCode keeps storage, so keys and allowed triples survive). */
  async function restorePrecompiles() {
    await networkHelpers.setCode(PQC_VERIFY, mockCode);
    await networkHelpers.setCode(PQC_KEY_STATUS, mockCode);
  }

  async function register(acc: UnifiedAccount) {
    await pqc.keys.write.setKey([A(acc), bytesToHex(acc.pqc.publicKey)]);
  }

  const now = async () => BigInt(await networkHelpers.time.latest());

  async function deploy() {
    return viem.deployContract("Purser", [CHAIN_ID]);
  }
  type Guard = Awaited<ReturnType<typeof deploy>>;

  // ── owner policy: a real hybrid-signed native transaction ────────────
  /** The owner signs `memo` like QoreX does; the verifier double accepts exactly that triple. */
  async function ownerSigned(acc: UnifiedAccount, memo: string): Promise<SignedHybrid> {
    const s = signHybrid(acc, memo);
    await pqc.verify.write.allow([bytesToHex(s.pqcPublicKey), bytesToHex(s.pqcSignature), bytesToHex(s.signBytes)]);
    return s;
  }

  /** Default terms: 30 days, relay within 30 minutes, no extra limits. */
  const terms = async (over: Partial<Terms> = {}): Promise<Terms> => {
    const t = await now();
    return {
      validUntil: t + 30n * DAY,
      relayBy: t + 1800n,
      agentDailyCap: 0n,
      budget: 0n,
      maxPaymentsPerDay: 0,
      approvalAbove: 0n,
      ...over,
    };
  };

  const policyArgs = (o: Address, ag: Address, t: Terms, payees: PayeeRule[], s: SignedHybrid) =>
    [o, ag, t, payees, s.proof.body, s.proof.authInfo, s.proof.classicalSig] as const;

  async function setPolicy(
    guard: Guard,
    o: UnifiedAccount,
    ag: UnifiedAccount,
    payees: PayeeRule[] = PAYEES,
    over: Partial<Terms> = {},
  ) {
    const t = await terms(over);
    const memo = await guard.read.policyMemo([A(o), A(ag), t, payees]);
    const s = await ownerSigned(o, memo);
    const hash = await guard.write.setPolicy(policyArgs(A(o), A(ag), t, payees, s), { account: STRANGER });
    return { s, terms: t, hash, memo };
  }

  // ── agent signatures: real ML-DSA-87 over the QoreSign bytes ─────────
  async function agentSign(acc: UnifiedAccount, data: string): Promise<Hex> {
    const message = signedBytes(data);
    const sig = mldsa87.sign(acc.pqc.secretKey, message);
    assert.ok(mldsa87.verify(acc.pqc.publicKey, message, sig), "ground truth: ML-DSA-87 must verify");
    await pqc.verify.write.allow([bytesToHex(acc.pqc.publicKey), bytesToHex(sig), bytesToHex(message)]);
    return bytesToHex(sig);
  }

  let salt = 0n;
  /** An intent for the current policy version of (owner, agent), valid for 30 minutes. */
  async function intent(guard: Guard, over: Partial<Intent> = {}): Promise<Intent> {
    const o = over.owner ?? A(owner);
    const ag = over.agent ?? A(agent);
    const version = (await guard.read.policyOf([o, ag])).version;
    const deadline = (await now()) + 1800n;
    return {
      owner: o,
      agent: ag,
      payee: PAYEE_A,
      amount: QOR / 10n,
      ref: ZERO32,
      version,
      deadline,
      salt: ++salt,
      purpose: "weather API, 100 calls",
      ...over,
    };
  }
  const note = (over: Partial<Note> = {}): Note => ({
    owner: A(owner),
    agent: A(agent),
    salt: ++salt,
    text: "Paid 0.1 QOR for weather data; 0.9 QOR left today.",
    ...over,
  });
  async function request(over: Partial<Request> = {}): Promise<Request> {
    return {
      owner: A(owner),
      agent: A(agent),
      payee: PAYEE_A,
      amount: QOR / 2n,
      ref: ZERO32,
      expiresAt: (await now()) + HOUR,
      salt: ++salt,
      purpose: "1 year of weather data",
      ...over,
    };
  }

  const signIntent = async (guard: Guard, p: Intent, signer?: UnifiedAccount) =>
    agentSign(signer ?? accounts.get(p.agent)!, await guard.read.intentMessage([p]));
  const signNote = async (guard: Guard, n: Note, signer?: UnifiedAccount) =>
    agentSign(signer ?? accounts.get(n.agent)!, await guard.read.noteMessage([n]));
  const signRequest = async (guard: Guard, r: Request, signer?: UnifiedAccount) =>
    agentSign(signer ?? accounts.get(r.agent)!, await guard.read.requestMessage([r]));

  async function pay(guard: Guard, p: Intent, opts: { sig?: Hex; value?: bigint; from?: Address } = {}) {
    const sig = opts.sig ?? (await signIntent(guard, p));
    return guard.write.pay([p, sig], { account: opts.from ?? p.owner, value: opts.value ?? p.amount });
  }

  async function postNote(guard: Guard, n: Note, opts: { sig?: Hex; from?: Address } = {}) {
    const sig = opts.sig ?? (await signNote(guard, n));
    return guard.write.postNote([n, sig], { account: opts.from ?? n.owner });
  }

  async function requestApproval(guard: Guard, r: Request, opts: { sig?: Hex; from?: Address } = {}) {
    const sig = opts.sig ?? (await signRequest(guard, r));
    return guard.write.requestApproval([r, sig], { account: opts.from ?? r.agent });
  }

  /** The owner approves (or declines) a request with a signed native transaction, relayed by a stranger. */
  async function decide(guard: Guard, kind: "approve" | "decline", o: UnifiedAccount, id: Hex, signer = o) {
    const memo = kind === "approve" ? await guard.read.approveMemo([id]) : await guard.read.declineMemo([id]);
    const s = await ownerSigned(signer, memo);
    const args = [A(o), id, s.proof.body, s.proof.authInfo, s.proof.classicalSig] as const;
    const hash =
      kind === "approve"
        ? guard.write.approve(args, { account: STRANGER })
        : guard.write.decline(args, { account: STRANGER });
    return { s, args, hash };
  }

  async function gasOf(hash: Hex | Promise<Hex>) {
    return (await publicClient.waitForTransactionReceipt({ hash: await hash })).gasUsed;
  }

  /** A guard with the default policy (owner -> agent, PAYEES). */
  async function ready(payees: PayeeRule[] = PAYEES, over: Partial<Terms> = {}) {
    const guard = await deploy();
    const policy = await setPolicy(guard, owner, agent, payees, over);
    return { guard, policy };
  }

  function intentIdOffchain(guard: Address, p: Intent): Hex {
    return keccak256(
      encodeAbiParameters(
        parseAbiParameters(
          "bytes32, uint256, address, address, address, address, uint256, bytes32, uint64, uint64, uint64, bytes32",
        ),
        [
          keccak256(toBytes(INTENT_TYPE)),
          evmChainId,
          guard,
          p.owner,
          p.agent,
          p.payee,
          p.amount,
          p.ref,
          p.version,
          p.deadline,
          p.salt,
          keccak256(toBytes(p.purpose)),
        ],
      ),
    );
  }

  function policyDigestOffchain(guard: Address, o: Address, ag: Address, version: bigint, t: Terms, payees: PayeeRule[]) {
    return keccak256(
      encodeAbiParameters(
        parseAbiParameters(
          "bytes32, uint256, address, address, address, uint64, uint64, uint64, uint128, uint128, uint32, uint128, bytes32",
        ),
        [
          keccak256(toBytes(POLICY_TYPE)),
          evmChainId,
          guard,
          o,
          ag,
          version,
          t.validUntil,
          t.relayBy,
          t.agentDailyCap,
          t.budget,
          t.maxPaymentsPerDay,
          t.approvalAbove,
          payeesHash(payees),
        ],
      ),
    );
  }

  /** The next 00:00 UTC at least two hours away. */
  async function nextMidnight() {
    const t = await now();
    let next = (t / DAY + 1n) * DAY;
    if (next - t < 2n * HOUR) next += DAY;
    return next;
  }

  before(async () => {
    pqc = await installPrecompiles();
    [owner, owner2, agent, agent2, outsider] = await Promise.all([
      newAccount(),
      newAccount(),
      newAccount(),
      newAccount(),
      newAccount(),
    ]);
    for (const acc of [owner, owner2, agent, agent2, outsider]) accounts.set(A(acc), acc);
    for (const acc of [owner, owner2, agent, agent2]) await register(acc);
    // The owners' accounts call pay/postNote (MsgExecuteEVM runs as the owner);
    // the agents' identity accounts may post notes and requests themselves.
    for (const a of [A(owner), A(owner2), A(agent), A(agent2), STRANGER]) {
      await networkHelpers.impersonateAccount(a);
      await networkHelpers.setBalance(a, 1_000_000n * QOR);
    }
  });

  // ────────────────────────────────────────────────────────────────────
  describe("deployment", () => {
    it("binds the native chain id, starts empty and refuses plain ether", async () => {
      const guard = await deploy();
      assert.equal(await guard.read.nativeChainId(), CHAIN_ID);
      assert.deepEqual(await guard.read.stats(), [0n, 0n, 0n, 0n]);
      assert.equal(await guard.read.POLICY_TYPEHASH(), keccak256(toBytes(POLICY_TYPE)));
      assert.equal(await guard.read.INTENT_TYPEHASH(), keccak256(toBytes(INTENT_TYPE)));
      assert.equal(await guard.read.NOTE_TYPEHASH(), keccak256(toBytes(NOTE_TYPE)));
      assert.equal(await guard.read.REQUEST_TYPEHASH(), keccak256(toBytes(REQUEST_TYPE)));
      assert.equal(await guard.read.PQC_VERIFY(), getAddress(PQC_VERIFY));
      assert.equal(await guard.read.PQC_KEY_STATUS(), getAddress(PQC_KEY_STATUS));
      assert.equal(await guard.read.MAX_INTENT_TTL(), HOUR);
      // No receive, no fallback: the contract can never hold ether by accident.
      const [wallet] = await viem.getWalletClients();
      await assert.rejects(wallet.sendTransaction({ to: guard.address, value: 1n }));
      await assert.rejects(wallet.sendTransaction({ to: guard.address, value: 1n, data: "0xdeadbeef" }));
      assert.equal(await publicClient.getBalance({ address: guard.address }), 0n);
    });

    it("rejects a native chain id that could break the signed message format", async () => {
      const guard = await deploy(); // for the ABI
      for (const bad of ["", "qorechain|diana", "qorechain diana", "x".repeat(49)]) {
        await viem.assertions.revertWithCustomError(viem.deployContract("Purser", [bad]), guard, "InvalidNativeChainId");
      }
      await viem.deployContract("Purser", ["qorechain-vladi_1.0"]);
    });
  });

  // ────────────────────────────────────────────────────────────────────
  describe("setPolicy", () => {
    it("sets a policy from the owner's hybrid-signed native transaction, relayed by anyone", async () => {
      const guard = await deploy();
      const t = await terms({ agentDailyCap: 2n * QOR, budget: 10n * QOR, maxPaymentsPerDay: 5, approvalAbove: QOR / 2n });
      const memo = await guard.read.policyMemo([A(owner), A(agent), t, PAYEES]);
      const s = await ownerSigned(owner, memo);
      const nativeTx: Hex = `0x${s.txHash.toLowerCase()}`;
      const digest = await guard.read.policyDigest([A(owner), A(agent), 1n, t, PAYEES]);

      await viem.assertions.emitWithArgs(
        guard.write.setPolicy(policyArgs(A(owner), A(agent), t, PAYEES, s), { account: STRANGER }),
        guard,
        "PolicySet",
        [A(owner), A(agent), 1n, t, PAYEES, nativeTx, keccak256(owner.pqc.publicKey), digest],
      );

      const pol = await guard.read.policyOf([A(owner), A(agent)]);
      assert.deepEqual(pol, {
        version: 1n,
        validUntil: t.validUntil,
        updatedAt: await now(),
        relayBy: t.relayBy,
        nativeTx,
        digest,
        agentDailyCap: t.agentDailyCap,
        budget: t.budget,
        budgetUsed: 0n,
        agentSpentToday: 0n,
        maxPaymentsPerDay: 5,
        agentPaymentsToday: 0,
        approvalAbove: QOR / 2n,
      });
      const [payees, spent] = await guard.read.payeesOf([A(owner), A(agent)]);
      assert.deepEqual(payees, PAYEES);
      assert.deepEqual(spent, [0n, 0n]);
      assert.deepEqual(await guard.read.agentsOf([A(owner)]), [A(agent)]);
      assert.equal(await guard.read.proofUsed([proofId(s)]), true);
      assert.equal((await guard.read.stats())[0], 1n);
    });

    it("the memo commits to a digest anyone can recompute off-chain, and policyOf stores it", async () => {
      const guard = await deploy();
      const t = await terms({ agentDailyCap: 3n, budget: 4n, maxPaymentsPerDay: 7, approvalAbove: 9n });
      const digest = policyDigestOffchain(guard.address, A(owner), A(agent), 1n, t, PAYEES);
      assert.equal(await guard.read.policyDigest([A(owner), A(agent), 1n, t, PAYEES]), digest);
      assert.equal(await guard.read.policyMemo([A(owner), A(agent), t, PAYEES]), `purser:v1:policy:${digest}`);
      const s = await ownerSigned(owner, `purser:v1:policy:${digest}`);
      await guard.write.setPolicy(policyArgs(A(owner), A(agent), t, PAYEES, s));
      assert.equal((await guard.read.policyOf([A(owner), A(agent)])).digest, digest);
      // The next memo is for version 2.
      const next = policyDigestOffchain(guard.address, A(owner), A(agent), 2n, t, PAYEES);
      assert.equal(await guard.read.policyMemo([A(owner), A(agent), t, PAYEES]), `purser:v1:policy:${next}`);
    });

    it("a relayer cannot change anything the owner signed", async () => {
      const guard = await deploy();
      const t = await terms();
      const memo = await guard.read.policyMemo([A(owner), A(agent), t, PAYEES]);
      const s = await ownerSigned(owner, memo);
      const tampered: Array<[Address, Terms, PayeeRule[]]> = [
        [A(agent), { ...t, validUntil: t.validUntil + 1n }, PAYEES],
        [A(agent), { ...t, relayBy: t.relayBy + 1n }, PAYEES],
        [A(agent), { ...t, agentDailyCap: 1n }, PAYEES],
        [A(agent), { ...t, budget: 1n }, PAYEES],
        [A(agent), { ...t, maxPaymentsPerDay: 1 }, PAYEES],
        [A(agent), { ...t, approvalAbove: 1n }, PAYEES],
        [A(agent), t, [{ ...PAYEES[0], dailyCap: PAYEES[0].dailyCap + 1n }, PAYEES[1]]],
        [A(agent), t, [{ ...PAYEES[0], label: "Weather AP1" }, PAYEES[1]]],
        [A(agent), t, [PAYEES[0]]],
        [A(agent), t, [PAYEES[1], PAYEES[0]]],
        [A(agent), t, [...PAYEES, { payee: PAYEE_C, dailyCap: 1n, label: "extra" }]],
        [A(agent2), t, PAYEES],
      ];
      for (const [ag, tt, payees] of tampered) {
        await viem.assertions.revertWithCustomError(
          guard.write.setPolicy(policyArgs(A(owner), ag, tt, payees, s)),
          guard,
          "WrongMemo",
        );
      }
      // The untouched policy still goes through.
      await guard.write.setPolicy(policyArgs(A(owner), A(agent), t, PAYEES, s));
    });

    it("an owner proof authorises one action only, keyed on the signed bytes, not the tx hash", async () => {
      const { guard, policy } = await ready();
      const args = policyArgs(A(owner), A(agent), policy.terms, PAYEES, policy.s);
      await viem.assertions.revertWithCustomErrorWithArgs(guard.write.setPolicy(args), guard, "ProofAlreadyUsed", [
        proofId(policy.s),
      ]);
      // The classical signature is not verified, so a relayer can vary it (and
      // with it the TxRaw hash). The signed bytes stay the same and are refused.
      const sig = hexToBytes(policy.s.proof.classicalSig);
      sig[0] ^= 0xff;
      const variant = [args[0], args[1], args[2], args[3], args[4], args[5], bytesToHex(sig)] as const;
      const [, otherHash, used] = await guard.read.checkProof([A(owner), variant[4], variant[5], variant[6]]);
      assert.notEqual(otherHash, `0x${policy.s.txHash.toLowerCase()}`);
      assert.equal(used, true);
      await viem.assertions.revertWithCustomErrorWithArgs(guard.write.setPolicy(variant), guard, "ProofAlreadyUsed", [
        proofId(policy.s),
      ]);
    });

    it("a signed policy cannot be relayed after relayBy (ProofExpired)", async () => {
      const guard = await deploy();
      const t = await terms({ relayBy: (await now()) + 600n });
      const s = await ownerSigned(owner, await guard.read.policyMemo([A(owner), A(agent), t, PAYEES]));
      await networkHelpers.time.setNextBlockTimestamp(t.relayBy + 1n);
      await viem.assertions.revertWithCustomErrorWithArgs(
        guard.write.setPolicy(policyArgs(A(owner), A(agent), t, PAYEES, s)),
        guard,
        "ProofExpired",
        [t.relayBy],
      );
    });

    it("a signed policy can be relayed up to relayBy inclusive", async () => {
      const guard = await deploy();
      const t = await terms({ relayBy: (await now()) + 600n });
      const s = await ownerSigned(owner, await guard.read.policyMemo([A(owner), A(agent), t, PAYEES]));
      await networkHelpers.time.setNextBlockTimestamp(t.relayBy);
      await guard.write.setPolicy(policyArgs(A(owner), A(agent), t, PAYEES, s));
      assert.equal((await guard.read.policyOf([A(owner), A(agent)])).relayBy, t.relayBy);
    });

    it("a signed policy goes stale once another policy lands (the version is in the digest)", async () => {
      const guard = await deploy();
      const t = await terms();
      const first = [PAYEES[0]];
      const second = [PAYEES[1]];
      // Both signed against version 1, before either is submitted.
      const s1 = await ownerSigned(owner, await guard.read.policyMemo([A(owner), A(agent), t, first]));
      const s2 = await ownerSigned(owner, await guard.read.policyMemo([A(owner), A(agent), t, second]));
      await guard.write.setPolicy(policyArgs(A(owner), A(agent), t, first, s1));
      await viem.assertions.revertWithCustomError(
        guard.write.setPolicy(policyArgs(A(owner), A(agent), t, second, s2)),
        guard,
        "WrongMemo",
      );
    });

    it("a new version replaces the payees; payees of older versions stop counting", async () => {
      const { guard } = await ready();
      await pay(guard, await intent(guard, { payee: PAYEE_A }));
      const v2: PayeeRule[] = [{ payee: PAYEE_C, dailyCap: QOR, label: "Maps API" }];
      await viem.assertions.emit((await setPolicy(guard, owner, agent, v2)).hash, guard, "PolicySet");

      assert.equal((await guard.read.policyOf([A(owner), A(agent)])).version, 2n);
      const [payees, spent] = await guard.read.payeesOf([A(owner), A(agent)]);
      assert.deepEqual(payees, v2);
      assert.deepEqual(spent, [0n]);
      for (const old of [PAYEE_A, PAYEE_B]) {
        await viem.assertions.revertWithCustomErrorWithArgs(
          pay(guard, await intent(guard, { payee: old })),
          guard,
          "PayeeNotAllowed",
          [A(owner), A(agent), old],
        );
      }
      await pay(guard, await intent(guard, { payee: PAYEE_C }));
      assert.deepEqual(await guard.read.agentsOf([A(owner)]), [A(agent)], "an agent is listed once");
      assert.equal((await guard.read.stats())[0], 1n);
    });

    it("an empty payee list freezes the agent", async () => {
      const { guard } = await ready();
      await setPolicy(guard, owner, agent, []);
      const [payees] = await guard.read.payeesOf([A(owner), A(agent)]);
      assert.equal(payees.length, 0);
      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, await intent(guard)), guard, "PayeeNotAllowed", [
        A(owner),
        A(agent),
        PAYEE_A,
      ]);
    });

    it("only the owner's ML-DSA-87 key can sign the owner's policy", async () => {
      const guard = await deploy();
      const t = await terms();
      const memo = await guard.read.policyMemo([A(owner), A(agent), t, PAYEES]);
      const forged = await ownerSigned(agent2, memo); // a valid signature, by the wrong account
      await viem.assertions.revertWithCustomErrorWithArgs(
        guard.write.setPolicy(policyArgs(A(owner), A(agent), t, PAYEES, forged)),
        guard,
        "InvalidPqcSignature",
        [A(owner)],
      );
    });

    it("refuses a signature the ML-DSA-87 verifier does not accept", async () => {
      const guard = await deploy();
      const t = await terms();
      const s = signHybrid(owner, await guard.read.policyMemo([A(owner), A(agent), t, PAYEES])); // never allowed
      await viem.assertions.revertWithCustomErrorWithArgs(
        guard.write.setPolicy(policyArgs(A(owner), A(agent), t, PAYEES, s)),
        guard,
        "InvalidPqcSignature",
        [A(owner)],
      );
    });

    it("an owner without a registered ML-DSA-87 key cannot set a policy", async () => {
      const guard = await deploy();
      const t = await terms();
      const s = await ownerSigned(outsider, await guard.read.policyMemo([A(outsider), A(agent), t, PAYEES]));
      await viem.assertions.revertWithCustomErrorWithArgs(
        guard.write.setPolicy(policyArgs(A(outsider), A(agent), t, PAYEES, s)),
        guard,
        "PqcKeyNotRegistered",
        [A(outsider)],
      );
    });

    it("refuses an owner key registered under another algorithm", async () => {
      const guard = await deploy();
      const t = await terms();
      const s = await ownerSigned(owner, await guard.read.policyMemo([A(owner), A(agent), t, PAYEES]));
      await pqc.keys.write.setAlgorithm([A(owner), 2]);
      try {
        await viem.assertions.revertWithCustomErrorWithArgs(
          guard.write.setPolicy(policyArgs(A(owner), A(agent), t, PAYEES, s)),
          guard,
          "UnsupportedKeyAlgorithm",
          [A(owner), 2],
        );
      } finally {
        await register(owner);
      }
    });

    it("refuses an owner key that is not 2,592 bytes", async () => {
      const guard = await deploy();
      const t = await terms();
      const s = await ownerSigned(owner, await guard.read.policyMemo([A(owner), A(agent), t, PAYEES]));
      await pqc.keys.write.setKey([A(owner), bytesToHex(owner.pqc.publicKey.slice(0, 100))]);
      try {
        await viem.assertions.revertWithCustomErrorWithArgs(
          guard.write.setPolicy(policyArgs(A(owner), A(agent), t, PAYEES, s)),
          guard,
          "UnexpectedPqcKey",
          [A(owner), 100n],
        );
      } finally {
        await register(owner);
      }
    });

    it("refuses a classical-only transaction (no ML-DSA-87 layer)", async () => {
      const guard = await deploy();
      const t = await terms();
      const s = signHybrid(owner, await guard.read.policyMemo([A(owner), A(agent), t, PAYEES]));
      const body = bytesToHex(removeField(hexToBytes(s.proof.body), 1023));
      await viem.assertions.revertWithCustomError(
        guard.write.setPolicy([A(owner), A(agent), t, PAYEES, body, s.proof.authInfo, s.proof.classicalSig]),
        guard,
        "MissingPqcSignature",
      );
    });

    it("refuses truncated transaction bytes", async () => {
      const guard = await deploy();
      const t = await terms();
      const s = signHybrid(owner, await guard.read.policyMemo([A(owner), A(agent), t, PAYEES]));
      const cut = s.proof.body.slice(0, s.proof.body.length - 40) as Hex;
      await viem.assertions.revertWithCustomError(
        guard.write.setPolicy([A(owner), A(agent), t, PAYEES, cut, s.proof.authInfo, s.proof.classicalSig]),
        guard,
        "MalformedTx",
      );
    });

    describe("validation (before any signature work)", () => {
      const dummy = () => signHybrid(owner, "irrelevant");
      const many = (n: number) =>
        Array.from({ length: n }, (_, i) => ({ payee: addr(`many-${i}`), dailyCap: 1n, label: `p${i}` }));

      const cases: Array<{
        name: string;
        error: string;
        build: (guard: Guard, t: bigint) => { o?: Address; ag?: Address; terms?: Partial<Terms>; payees?: PayeeRule[] };
        args: (guard: Guard, t: bigint) => readonly unknown[];
      }> = [
        { name: "zero owner", error: "ZeroOwner", build: () => ({ o: ZERO_ADDRESS }), args: () => [] },
        { name: "zero agent", error: "ZeroAgent", build: () => ({ ag: ZERO_ADDRESS }), args: () => [] },
        { name: "agent is the owner", error: "AgentIsOwner", build: () => ({ ag: A(owner) }), args: () => [A(owner)] },
        {
          name: "relayBy already passed",
          error: "ProofExpired",
          build: (_, t) => ({ terms: { relayBy: t } }),
          args: (_, t) => [t],
        },
        {
          name: "validUntil not in the future",
          error: "ValidUntilInPast",
          build: (_, t) => ({ terms: { validUntil: t } }),
          args: (_, t) => [t],
        },
        { name: "17 payees", error: "TooManyPayees", build: () => ({ payees: many(17) }), args: () => [17n] },
        {
          name: "zero payee",
          error: "ZeroPayee",
          build: () => ({ payees: [PAYEES[0], { ...PAYEES[1], payee: ZERO_ADDRESS }] }),
          args: () => [1n],
        },
        {
          name: "payee is the owner",
          error: "PayeeIsOwner",
          build: () => ({ payees: [{ ...PAYEES[0], payee: A(owner) }] }),
          args: () => [0n],
        },
        {
          name: "payee is the agent",
          error: "PayeeIsAgent",
          build: () => ({ payees: [PAYEES[0], { ...PAYEES[1], payee: A(agent) }] }),
          args: () => [1n],
        },
        {
          name: "payee is the guard itself",
          error: "PayeeIsGuard",
          build: (g) => ({ payees: [PAYEES[0], { ...PAYEES[1], payee: g.address }] }),
          args: () => [1n],
        },
        {
          name: "duplicate payee",
          error: "DuplicatePayee",
          build: () => ({ payees: [PAYEES[0], PAYEES[1], { ...PAYEES[0], label: "again" }] }),
          args: () => [PAYEE_A],
        },
        {
          name: "zero daily cap",
          error: "ZeroDailyCap",
          build: () => ({ payees: [{ ...PAYEES[0], dailyCap: 0n }] }),
          args: () => [PAYEE_A],
        },
        {
          name: "empty label",
          error: "BadLabelLength",
          build: () => ({ payees: [{ ...PAYEES[0], label: "" }] }),
          args: () => [PAYEE_A, 0n],
        },
        {
          name: "33-byte label",
          error: "BadLabelLength",
          build: () => ({ payees: [{ ...PAYEES[0], label: "x".repeat(33) }] }),
          args: () => [PAYEE_A, 33n],
        },
        {
          name: "label measured in bytes (17 x 'é' = 34 bytes)",
          error: "BadLabelLength",
          build: () => ({ payees: [{ ...PAYEES[0], label: "é".repeat(17) }] }),
          args: () => [PAYEE_A, 34n],
        },
      ];

      for (const c of cases) {
        it(`refuses: ${c.name} (${c.error})`, async () => {
          const guard = await deploy();
          const t = await now();
          const b = c.build(guard, t);
          const tt: Terms = {
            validUntil: t + DAY,
            relayBy: t + DAY,
            agentDailyCap: 0n,
            budget: 0n,
            maxPaymentsPerDay: 0,
            approvalAbove: 0n,
            ...b.terms,
          };
          await viem.assertions.revertWithCustomErrorWithArgs(
            guard.write.setPolicy(policyArgs(b.o ?? A(owner), b.ag ?? A(agent), tt, b.payees ?? PAYEES, dummy())),
            guard,
            c.error as "ZeroOwner",
            c.args(guard, t) as [],
          );
        });
      }
    });

    it("accepts the largest policy: 16 payees with 32-byte labels", async () => {
      const guard = await deploy();
      const payees = Array.from({ length: 16 }, (_, i) => ({
        payee: addr(`big-${i}`),
        dailyCap: BigInt(i + 1) * QOR,
        label: `${"L".repeat(30)}${String(i).padStart(2, "0")}`,
      }));
      const { hash } = await setPolicy(guard, owner, agent, payees);
      const gas = await gasOf(hash);
      const [stored, spent] = await guard.read.payeesOf([A(owner), A(agent)]);
      assert.deepEqual(stored, payees);
      assert.equal(spent.length, 16);
      assert.ok(gas < 3_000_000n, `16-payee setPolicy used ${gas} gas`);
    });

    it("counts distinct owners and lists each owner's agents in order of first policy", async () => {
      const guard = await deploy();
      await setPolicy(guard, owner, agent);
      await setPolicy(guard, owner, agent2);
      await setPolicy(guard, owner, agent); // version 2: not listed again
      await setPolicy(guard, owner2, agent);
      assert.deepEqual(await guard.read.agentsOf([A(owner)]), [A(agent), A(agent2)]);
      assert.deepEqual(await guard.read.agentsOf([A(owner2)]), [A(agent)]);
      assert.deepEqual(await guard.read.agentsOf([A(outsider)]), []);
      assert.equal((await guard.read.stats())[0], 2n);
      assert.equal((await guard.read.policyOf([A(owner), A(agent)])).version, 2n);
      assert.equal((await guard.read.policyOf([A(owner), A(agent2)])).version, 1n);
    });

    it("checkProof pre-flights a proof without recording anything", async () => {
      const guard = await deploy();
      const t = await terms();
      const memo = await guard.read.policyMemo([A(owner), A(agent), t, PAYEES]);
      const s = await ownerSigned(owner, memo);
      const { body, authInfo, classicalSig } = s.proof;
      const nativeTx: Hex = `0x${s.txHash.toLowerCase()}`;

      assert.deepEqual(await guard.read.checkProof([A(owner), body, authInfo, classicalSig]), [
        bytesToHex(toBytes(memo)),
        nativeTx,
        false,
        true,
      ]);
      // Someone else's key does not validate it.
      assert.equal((await guard.read.checkProof([A(agent), body, authInfo, classicalSig]))[3], false);
      await guard.write.setPolicy(policyArgs(A(owner), A(agent), t, PAYEES, s));
      assert.equal((await guard.read.checkProof([A(owner), body, authInfo, classicalSig]))[2], true);
    });
  });

  // ────────────────────────────────────────────────────────────────────
  describe("pay", () => {
    it("pays the payee, records the payment and keeps nothing", async () => {
      const { guard } = await ready();
      const p = await intent(guard, { amount: QOR / 4n, ref: keccak256(toBytes("invoice-1")) });
      const sig = await signIntent(guard, p);
      const id = await guard.read.intentId([p]);

      const hash = guard.write.pay([p, sig], { account: A(owner), value: p.amount });
      await viem.assertions.balancesHaveChanged(hash, [
        { address: PAYEE_A, amount: p.amount },
        { address: guard.address, amount: 0n },
      ]);
      await viem.assertions.emitWithArgs(hash, guard, "Paid", [
        A(owner),
        PAYEE_A,
        id,
        A(agent),
        1n,
        p.amount,
        p.ref,
        p.purpose,
        keccak256(sig),
      ]);

      assert.equal(await guard.read.intentUsed([id]), true);
      assert.equal(await guard.read.paymentCount([A(owner)]), 1n);
      const [rec] = await guard.read.recentPayments([A(owner), 0n, 10n]);
      assert.deepEqual(rec, {
        intentId: id,
        agent: A(agent),
        payee: PAYEE_A,
        amount: p.amount,
        ref: p.ref,
        at: await now(),
        purpose: p.purpose,
      });
      const [, spent] = await guard.read.payeesOf([A(owner), A(agent)]);
      assert.deepEqual(spent, [p.amount, 0n]);
      assert.deepEqual(await guard.read.stats(), [1n, 1n, p.amount, 0n]);
      assert.equal(await publicClient.getBalance({ address: guard.address }), 0n);
    });

    it("the intent id and message anyone can recompute off-chain match the contract", async () => {
      const guard = await deploy();
      const p = await intent(guard, { ref: keccak256(toBytes("order-7")), purpose: "Grüße, 1 query", version: 3n });
      const id = intentIdOffchain(guard.address, p);
      assert.equal(await guard.read.intentId([p]), id);
      assert.equal(await guard.read.intentMessage([p]), `purser:pay:v1:${id}`);
      // Every field is bound.
      for (const changed of [
        { ...p, owner: A(owner2) },
        { ...p, agent: A(agent2) },
        { ...p, payee: PAYEE_B },
        { ...p, amount: p.amount + 1n },
        { ...p, ref: ZERO32 },
        { ...p, version: p.version + 1n },
        { ...p, deadline: p.deadline - 1n },
        { ...p, salt: p.salt + 1n },
        { ...p, purpose: p.purpose + " " },
      ]) {
        assert.notEqual(await guard.read.intentId([changed]), id);
      }
    });

    it("accepts a real QoreSign signature (@qorechain/qoresign signMessage) byte for byte", async () => {
      const { guard } = await ready();
      const p = await intent(guard, { purpose: "signed with qoresign" });
      const data = `purser:pay:v1:${intentIdOffchain(guard.address, p)}`;
      assert.equal(await guard.read.intentMessage([p]), data);

      const signature = signMessage({
        chainId: CHAIN_ID,
        signer: agent.cosmos,
        data,
        classicalKey: classicalKeyFromPrivate(hexToBytes(agent.privateKey as Hex), "eth_secp256k1"),
        pqKey: agent.pqc,
      });
      const pqSig = Uint8Array.from(Buffer.from(signature.pq!.signature, "base64"));
      assert.equal(pqSig.length, SIG_BYTES);
      const pqBytes = messagePqSignBytes(CHAIN_ID, data);
      assert.ok(pqVerify(agent.pqc.publicKey, pqBytes, pqSig), "ground truth: qoresign's signature verifies");
      assert.deepEqual(pqBytes, signedBytes(data));

      // The verifier double accepts only the bytes qoresign signed: if the
      // contract built anything else, pay would revert InvalidPqcSignature.
      await pqc.verify.write.allow([bytesToHex(agent.pqc.publicKey), bytesToHex(pqSig), bytesToHex(pqBytes)]);
      await viem.assertions.emit(
        guard.write.pay([p, bytesToHex(pqSig)], { account: A(owner), value: p.amount }),
        guard,
        "Paid",
      );
    });

    it("only the owner's own account can submit (msg.sender == p.owner)", async () => {
      const { guard } = await ready();
      const p = await intent(guard);
      const sig = await signIntent(guard, p);
      for (const from of [A(owner2), A(agent), STRANGER]) {
        await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, p, { sig, from }), guard, "CallerNotOwner", [
          from,
          A(owner),
        ]);
      }
      await pay(guard, p, { sig });
    });

    it("an agent the owner never linked cannot pay (no policy)", async () => {
      const { guard } = await ready();
      await viem.assertions.revertWithCustomErrorWithArgs(
        pay(guard, await intent(guard, { agent: A(agent2) })),
        guard,
        "NoPolicy",
        [A(owner), A(agent2)],
      );
    });

    it("another agent's signature cannot pay for this agent", async () => {
      const { guard } = await ready();
      await setPolicy(guard, owner, agent2); // agent2 is linked too and has a valid key
      const p = await intent(guard);
      const sig = await signIntent(guard, p, agent2);
      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, p, { sig }), guard, "InvalidPqcSignature", [A(agent)]);
    });

    it("an agent without a registered ML-DSA-87 key cannot pay", async () => {
      const guard = await deploy();
      await setPolicy(guard, owner, outsider);
      const p = await intent(guard, { agent: A(outsider) });
      const sig = await signIntent(guard, p, outsider);
      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, p, { sig }), guard, "PqcKeyNotRegistered", [
        A(outsider),
      ]);
    });

    it("an agent key that is not ML-DSA-87 or not 2,592 bytes is refused", async () => {
      const { guard } = await ready();
      const p = await intent(guard);
      const sig = await signIntent(guard, p);
      try {
        await pqc.keys.write.setAlgorithm([A(agent), 3]);
        await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, p, { sig }), guard, "UnsupportedKeyAlgorithm", [
          A(agent),
          3,
        ]);
        await pqc.keys.write.setKey([A(agent), bytesToHex(agent.pqc.publicKey.slice(0, 2591))]);
        await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, p, { sig }), guard, "UnexpectedPqcKey", [
          A(agent),
          2591n,
        ]);
      } finally {
        await register(agent);
      }
      await pay(guard, p, { sig });
    });

    it("pays up to validUntil and refuses one second later", async () => {
      const guard = await deploy();
      const validUntil = (await now()) + HOUR;
      await setPolicy(guard, owner, agent, PAYEES, { validUntil });
      const p1 = await intent(guard, { deadline: validUntil + 600n });
      const s1 = await signIntent(guard, p1);
      const p2 = await intent(guard, { deadline: validUntil + 600n });
      const s2 = await signIntent(guard, p2);
      await networkHelpers.time.setNextBlockTimestamp(validUntil);
      await pay(guard, p1, { sig: s1 });
      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, p2, { sig: s2 }), guard, "PolicyExpired", [
        A(owner),
        A(agent),
        validUntil,
      ]);
    });

    it("refuses a zero amount", async () => {
      const { guard } = await ready();
      await viem.assertions.revertWithCustomError(pay(guard, await intent(guard, { amount: 0n })), guard, "ZeroAmount");
    });

    it("refuses when msg.value is not exactly the signed amount", async () => {
      const { guard } = await ready();
      const p = await intent(guard, { amount: QOR / 10n });
      const sig = await signIntent(guard, p);
      for (const value of [0n, p.amount - 1n, p.amount + 1n]) {
        await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, p, { sig, value }), guard, "ValueMismatch", [
          p.amount,
          value,
        ]);
      }
    });

    it("pays up to the intent's deadline and refuses after it", async () => {
      const { guard } = await ready();
      const deadline = (await now()) + 600n;
      const p1 = await intent(guard, { deadline });
      const s1 = await signIntent(guard, p1);
      const p2 = await intent(guard, { deadline });
      const s2 = await signIntent(guard, p2);
      await networkHelpers.time.setNextBlockTimestamp(deadline);
      await pay(guard, p1, { sig: s1 });
      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, p2, { sig: s2 }), guard, "IntentExpired", [deadline]);
    });

    it("refuses a deadline more than one hour ahead (DeadlineTooFar), accepts exactly one hour", async () => {
      const { guard } = await ready();
      const t = (await now()) + 100n;
      const far = await intent(guard, { deadline: t + HOUR + 1n });
      const farSig = await signIntent(guard, far);
      const edge = await intent(guard, { deadline: t + 1n + HOUR });
      const edgeSig = await signIntent(guard, edge);
      await networkHelpers.time.setNextBlockTimestamp(t);
      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, far, { sig: farSig }), guard, "DeadlineTooFar", [
        far.deadline,
        t + HOUR,
      ]);
      await networkHelpers.time.setNextBlockTimestamp(t + 1n);
      await pay(guard, edge, { sig: edgeSig });
    });

    it("the purpose must be 1..140 bytes", async () => {
      const { guard } = await ready();
      for (const [purpose, length] of [
        ["", 0n],
        ["x".repeat(141), 141n],
        ["é".repeat(71), 142n],
      ] as const) {
        await viem.assertions.revertWithCustomErrorWithArgs(
          pay(guard, await intent(guard, { purpose })),
          guard,
          "BadPurposeLength",
          [length],
        );
      }
      await pay(guard, await intent(guard, { purpose: "x".repeat(140) }));
      await pay(guard, await intent(guard, { purpose: "é".repeat(70) }));
    });

    it("an intent signed for an older policy version is refused (StaleIntent)", async () => {
      const { guard } = await ready();
      const old = await intent(guard);
      const oldSig = await signIntent(guard, old);
      assert.equal(old.version, 1n);
      await setPolicy(guard, owner, agent); // same payees, version 2
      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, old, { sig: oldSig }), guard, "StaleIntent", [1n, 2n]);
      // An intent for a future version is refused too.
      await viem.assertions.revertWithCustomErrorWithArgs(
        pay(guard, await intent(guard, { version: 3n })),
        guard,
        "StaleIntent",
        [3n, 2n],
      );
      await pay(guard, await intent(guard));
    });

    it("refuses a payee outside the current policy", async () => {
      const { guard } = await ready();
      await viem.assertions.revertWithCustomErrorWithArgs(
        pay(guard, await intent(guard, { payee: PAYEE_C })),
        guard,
        "PayeeNotAllowed",
        [A(owner), A(agent), PAYEE_C],
      );
    });

    it("enforces each payee's daily cap exactly", async () => {
      const { guard } = await ready(); // A: 1 QOR/day, B: 2 QOR/day
      await pay(guard, await intent(guard, { amount: (6n * QOR) / 10n }));
      await viem.assertions.revertWithCustomErrorWithArgs(
        pay(guard, await intent(guard, { amount: (5n * QOR) / 10n })),
        guard,
        "DailyCapExceeded",
        [PAYEE_A, (6n * QOR) / 10n, (5n * QOR) / 10n, QOR],
      );
      await pay(guard, await intent(guard, { amount: (4n * QOR) / 10n })); // exactly the cap
      await viem.assertions.revertWithCustomErrorWithArgs(
        pay(guard, await intent(guard, { amount: 1n })),
        guard,
        "DailyCapExceeded",
        [PAYEE_A, QOR, 1n, QOR],
      );
      // Payee B has its own cap.
      await pay(guard, await intent(guard, { payee: PAYEE_B, amount: 2n * QOR }));
      const [, spent] = await guard.read.payeesOf([A(owner), A(agent)]);
      assert.deepEqual(spent, [QOR, 2n * QOR]);
    });

    it("refuses an amount larger than any uint128 cap without overflowing", async () => {
      const { guard } = await ready([{ payee: PAYEE_A, dailyCap: MAX128, label: "max" }]);
      await networkHelpers.setBalance(A(owner), 2n ** 200n);
      try {
        await pay(guard, await intent(guard, { amount: MAX128 }));
        await viem.assertions.revertWithCustomErrorWithArgs(
          pay(guard, await intent(guard, { amount: 1n })),
          guard,
          "DailyCapExceeded",
          [PAYEE_A, MAX128, 1n, MAX128],
        );
      } finally {
        await networkHelpers.setBalance(A(owner), 1_000_000n * QOR);
      }
    });

    it("without agent limits the agent counters saturate instead of wrapping", async () => {
      const { guard } = await ready([
        { payee: PAYEE_A, dailyCap: MAX128, label: "max a" },
        { payee: PAYEE_B, dailyCap: MAX128, label: "max b" },
      ]);
      await networkHelpers.setBalance(A(owner), 2n ** 200n);
      try {
        await pay(guard, await intent(guard, { amount: MAX128 }));
        await pay(guard, await intent(guard, { payee: PAYEE_B, amount: MAX128 }));
        const pol = await guard.read.policyOf([A(owner), A(agent)]);
        assert.equal(pol.agentSpentToday, MAX128);
        assert.equal(pol.budgetUsed, MAX128);
        assert.equal(pol.agentPaymentsToday, 2);
      } finally {
        await networkHelpers.setBalance(A(owner), 1_000_000n * QOR);
      }
    });

    it("caps are separate per agent and per owner", async () => {
      const guard = await deploy();
      await setPolicy(guard, owner, agent);
      await setPolicy(guard, owner, agent2);
      await setPolicy(guard, owner2, agent);
      await pay(guard, await intent(guard, { amount: QOR }));
      await pay(guard, await intent(guard, { agent: A(agent2), amount: QOR }));
      await pay(guard, await intent(guard, { owner: A(owner2), amount: QOR }));
      for (const [o, ag] of [
        [owner, agent],
        [owner, agent2],
        [owner2, agent],
      ] as const) {
        assert.deepEqual((await guard.read.payeesOf([A(o), A(ag)]))[1], [QOR, 0n]);
        await viem.assertions.revertWithCustomError(
          pay(guard, await intent(guard, { owner: A(o), agent: A(ag), amount: 1n })),
          guard,
          "DailyCapExceeded",
        );
      }
    });

    it("the cap resets at 00:00 UTC, not 24 hours after the first payment", async () => {
      const guard = await deploy();
      const nextDay = await nextMidnight();
      await setPolicy(guard, owner, agent, PAYEES, { validUntil: nextDay + 30n * DAY });
      // Signed ahead of time; each intent is valid for a minute around its slot.
      const at = (t: bigint, amount: bigint) => intent(guard, { amount, deadline: t + 60n });
      const late = await at(nextDay - HOUR, QOR);
      const extra1 = await at(nextDay - HOUR, 1n);
      const morning = await at(nextDay, QOR);
      const extra2 = await at(nextDay, 1n);
      const extra3 = await at(nextDay + DAY, 1n);
      const sigs = await Promise.all([late, extra1, morning, extra2, extra3].map((p) => signIntent(guard, p)));

      await networkHelpers.time.setNextBlockTimestamp(nextDay - HOUR); // 23:00 UTC
      await pay(guard, late, { sig: sigs[0] });
      assert.deepEqual((await guard.read.payeesOf([A(owner), A(agent)]))[1], [QOR, 0n]);
      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, extra1, { sig: sigs[1] }), guard, "DailyCapExceeded", [
        PAYEE_A,
        QOR,
        1n,
        QOR,
      ]);

      await networkHelpers.time.setNextBlockTimestamp(nextDay); // 00:00 UTC, one hour later
      await pay(guard, morning, { sig: sigs[2] });
      assert.deepEqual((await guard.read.payeesOf([A(owner), A(agent)]))[1], [QOR, 0n]);
      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, extra2, { sig: sigs[3] }), guard, "DailyCapExceeded", [
        PAYEE_A,
        QOR,
        1n,
        QOR,
      ]);

      await networkHelpers.time.increaseTo(nextDay + DAY);
      assert.deepEqual((await guard.read.payeesOf([A(owner), A(agent)]))[1], [0n, 0n]);
      await pay(guard, extra3, { sig: sigs[4] });
    });

    it("re-signing a policy does not reset today's spend; a cap lowered below it leaves nothing", async () => {
      const { guard } = await ready();
      await pay(guard, await intent(guard, { amount: (6n * QOR) / 10n }));
      await setPolicy(guard, owner, agent, [{ payee: PAYEE_A, dailyCap: QOR / 2n, label: "Weather API" }]);
      assert.deepEqual((await guard.read.payeesOf([A(owner), A(agent)]))[1], [(6n * QOR) / 10n]);
      await viem.assertions.revertWithCustomErrorWithArgs(
        pay(guard, await intent(guard, { amount: 1n })),
        guard,
        "DailyCapExceeded",
        [PAYEE_A, (6n * QOR) / 10n, 1n, QOR / 2n],
      );
    });

    it("an intent pays once", async () => {
      const { guard } = await ready();
      const p = await intent(guard);
      const sig = await signIntent(guard, p);
      await pay(guard, p, { sig });
      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, p, { sig }), guard, "IntentAlreadyUsed", [
        await guard.read.intentId([p]),
      ]);
    });

    it("an intent signed for one Purser deployment is worthless on another", async () => {
      const { guard } = await ready();
      const { guard: other } = await ready();
      const p = await intent(guard);
      const sig = await signIntent(guard, p);
      await viem.assertions.revertWithCustomErrorWithArgs(pay(other, p, { sig }), other, "InvalidPqcSignature", [A(agent)]);
      await pay(guard, p, { sig });
    });

    it("a ref is paid once per (payee, owner); another owner may pay the same ref; merchants can look it up", async () => {
      const { guard } = await ready();
      await setPolicy(guard, owner2, agent);
      const ref = keccak256(toBytes("invoice-42"));
      const first = await intent(guard, { ref, amount: QOR / 5n });
      await pay(guard, first);
      const id = await guard.read.intentId([first]);
      assert.deepEqual(await guard.read.paymentForRef([PAYEE_A, A(owner), ref]), [id, QOR / 5n]);
      assert.deepEqual(await guard.read.paymentForRef([PAYEE_A, A(owner2), ref]), [ZERO32, 0n]);

      // The same owner cannot pay it twice.
      await viem.assertions.revertWithCustomErrorWithArgs(
        pay(guard, await intent(guard, { ref })),
        guard,
        "RefAlreadyPaid",
        [PAYEE_A, ref, id],
      );
      // Another owner paying the same ref to the same payee is its own payment.
      const second = await intent(guard, { owner: A(owner2), ref, amount: QOR / 4n });
      await pay(guard, second);
      assert.deepEqual(await guard.read.paymentForRef([PAYEE_A, A(owner2), ref]), [
        await guard.read.intentId([second]),
        QOR / 4n,
      ]);
      await viem.assertions.revertWithCustomError(
        pay(guard, await intent(guard, { owner: A(owner2), ref })),
        guard,
        "RefAlreadyPaid",
      );
      // The same ref at another payee is a different invoice.
      await pay(guard, await intent(guard, { ref, payee: PAYEE_B }));
      // A zero ref means "no invoice": never recorded, may repeat.
      await pay(guard, await intent(guard));
      await pay(guard, await intent(guard));
      assert.deepEqual(await guard.read.paymentForRef([PAYEE_A, A(owner), ZERO32]), [ZERO32, 0n]);
      assert.deepEqual(await guard.read.paymentForRef([PAYEE_C, A(owner), ref]), [ZERO32, 0n]);
    });

    it("the agent signature must be exactly 4,627 bytes (checked before the precompile)", async () => {
      const { guard } = await ready();
      const p = await intent(guard);
      const sig = await signIntent(guard, p);
      for (const bad of ["0x" as Hex, sig.slice(0, sig.length - 2) as Hex, `${sig}00` as Hex]) {
        await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, p, { sig: bad }), guard, "InvalidSignatureLength", [
          BigInt((bad.length - 2) / 2),
        ]);
      }
    });

    it("refuses a signature the ML-DSA-87 verifier rejects", async () => {
      const { guard } = await ready();
      const p = await intent(guard);
      const sig = await signIntent(guard, p);
      const flipped = hexToBytes(sig);
      flipped[100] ^= 1;
      await viem.assertions.revertWithCustomErrorWithArgs(
        pay(guard, p, { sig: bytesToHex(flipped) }),
        guard,
        "InvalidPqcSignature",
        [A(agent)],
      );
    });

    it("a note signature cannot authorise a payment", async () => {
      const { guard } = await ready();
      const p = await intent(guard);
      // The agent signs the note message built from the same fields.
      const n = { owner: p.owner, agent: p.agent, salt: p.salt, text: p.purpose };
      const noteSig = await signNote(guard, n);
      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, p, { sig: noteSig }), guard, "InvalidPqcSignature", [
        A(agent),
      ]);
    });

    it("a payee that rejects the transfer reverts the whole payment (TransferFailed)", async () => {
      const rejecting = await viem.deployContract("RejectingPayee");
      const { guard } = await ready([{ payee: rejecting.address, dailyCap: QOR, label: "Rejects" }], { budget: QOR });
      const p = await intent(guard, { payee: rejecting.address, ref: keccak256(toBytes("inv")) });
      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, p), guard, "TransferFailed", [
        rejecting.address,
        p.amount,
      ]);
      // Nothing was recorded.
      assert.equal(await guard.read.intentUsed([await guard.read.intentId([p])]), false);
      assert.equal(await guard.read.paymentCount([A(owner)]), 0n);
      assert.deepEqual((await guard.read.payeesOf([A(owner), A(agent)]))[1], [0n]);
      assert.deepEqual(await guard.read.paymentForRef([rejecting.address, A(owner), p.ref]), [ZERO32, 0n]);
      const pol = await guard.read.policyOf([A(owner), A(agent)]);
      assert.equal(pol.budgetUsed, 0n);
      assert.equal(pol.agentPaymentsToday, 0);
    });

    describe("agent limits across payees", () => {
      it("the agent daily cap applies across payees and resets at 00:00 UTC", async () => {
        const guard = await deploy();
        const nextDay = await nextMidnight();
        // A: 1 QOR/day, B: 2 QOR/day, but at most 1.5 QOR per day in total.
        await setPolicy(guard, owner, agent, PAYEES, { validUntil: nextDay + 30n * DAY, agentDailyCap: (15n * QOR) / 10n });
        const at = (t: bigint, payee: Address, amount: bigint) => intent(guard, { payee, amount, deadline: t + 60n });
        const a1 = await at(nextDay - HOUR, PAYEE_A, QOR);
        const b1 = await at(nextDay - HOUR, PAYEE_B, (6n * QOR) / 10n);
        const b2 = await at(nextDay - HOUR, PAYEE_B, (5n * QOR) / 10n);
        const b3 = await at(nextDay, PAYEE_B, (15n * QOR) / 10n);
        const sigs = await Promise.all([a1, b1, b2, b3].map((p) => signIntent(guard, p)));

        await networkHelpers.time.setNextBlockTimestamp(nextDay - HOUR);
        await pay(guard, a1, { sig: sigs[0] });
        // B's own cap would allow 0.6, the agent cap leaves only 0.5.
        await viem.assertions.revertWithCustomErrorWithArgs(
          pay(guard, b1, { sig: sigs[1] }),
          guard,
          "AgentDailyCapExceeded",
          [QOR, (6n * QOR) / 10n, (15n * QOR) / 10n],
        );
        await pay(guard, b2, { sig: sigs[2] }); // exactly the agent cap
        let pol = await guard.read.policyOf([A(owner), A(agent)]);
        assert.equal(pol.agentSpentToday, (15n * QOR) / 10n);
        assert.equal(pol.agentPaymentsToday, 2);

        await networkHelpers.time.setNextBlockTimestamp(nextDay);
        await networkHelpers.mine();
        pol = await guard.read.policyOf([A(owner), A(agent)]);
        assert.equal(pol.agentSpentToday, 0n, "a new UTC day");
        assert.equal(pol.agentPaymentsToday, 0);
        await pay(guard, b3, { sig: sigs[3] });
        assert.equal((await guard.read.policyOf([A(owner), A(agent)])).agentSpentToday, (15n * QOR) / 10n);
      });

      it("the budget applies across days within one version and resets with a new version", async () => {
        const guard = await deploy();
        const nextDay = await nextMidnight();
        await setPolicy(guard, owner, agent, PAYEES, { validUntil: nextDay + 30n * DAY, budget: (25n * QOR) / 10n });
        const today1 = await intent(guard, { payee: PAYEE_B, amount: 2n * QOR, deadline: nextDay - HOUR + 60n });
        const today1Sig = await signIntent(guard, today1);
        const day2a = await intent(guard, { amount: QOR / 2n, deadline: nextDay + 60n });
        const day2b = await intent(guard, { amount: 1n, deadline: nextDay + 60n });
        const day2Sigs = await Promise.all([day2a, day2b].map((p) => signIntent(guard, p)));

        await networkHelpers.time.setNextBlockTimestamp(nextDay - HOUR);
        await pay(guard, today1, { sig: today1Sig });
        await networkHelpers.time.setNextBlockTimestamp(nextDay);
        await pay(guard, day2a, { sig: day2Sigs[0] }); // a new day, but the same budget: 2.5 of 2.5
        assert.equal((await guard.read.policyOf([A(owner), A(agent)])).budgetUsed, (25n * QOR) / 10n);
        await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, day2b, { sig: day2Sigs[1] }), guard, "BudgetExceeded", [
          (25n * QOR) / 10n,
          1n,
          (25n * QOR) / 10n,
        ]);

        // A new version starts a fresh budget (today's payee caps still apply).
        await setPolicy(guard, owner, agent, PAYEES, { budget: QOR });
        let pol = await guard.read.policyOf([A(owner), A(agent)]);
        assert.equal(pol.version, 2n);
        assert.equal(pol.budgetUsed, 0n);
        assert.equal(pol.agentSpentToday, QOR / 2n, "the agent's day is not versioned");
        await pay(guard, await intent(guard, { payee: PAYEE_B, amount: QOR }));
        await viem.assertions.revertWithCustomErrorWithArgs(
          pay(guard, await intent(guard, { payee: PAYEE_B, amount: 1n })),
          guard,
          "BudgetExceeded",
          [QOR, 1n, QOR],
        );
        pol = await guard.read.policyOf([A(owner), A(agent)]);
        assert.equal(pol.budgetUsed, QOR);
      });

      it("maxPaymentsPerDay counts payments across payees and resets at 00:00 UTC", async () => {
        const guard = await deploy();
        const nextDay = await nextMidnight();
        await setPolicy(guard, owner, agent, PAYEES, { validUntil: nextDay + 30n * DAY, maxPaymentsPerDay: 2 });
        const at = (t: bigint, payee: Address) => intent(guard, { payee, amount: 1n, deadline: t + 60n });
        const ps = [
          await at(nextDay - HOUR, PAYEE_A),
          await at(nextDay - HOUR, PAYEE_B),
          await at(nextDay - HOUR, PAYEE_A),
          await at(nextDay, PAYEE_A),
        ];
        const sigs = await Promise.all(ps.map((p) => signIntent(guard, p)));
        await networkHelpers.time.setNextBlockTimestamp(nextDay - HOUR);
        await pay(guard, ps[0], { sig: sigs[0] });
        await pay(guard, ps[1], { sig: sigs[1] });
        assert.equal((await guard.read.policyOf([A(owner), A(agent)])).agentPaymentsToday, 2);
        await viem.assertions.revertWithCustomErrorWithArgs(
          pay(guard, ps[2], { sig: sigs[2] }),
          guard,
          "DailyPaymentCountExceeded",
          [2n, 2n],
        );
        await networkHelpers.time.setNextBlockTimestamp(nextDay);
        await pay(guard, ps[3], { sig: sigs[3] });
        assert.equal((await guard.read.policyOf([A(owner), A(agent)])).agentPaymentsToday, 1);
      });

      it("agentDailyCap, budget and maxPaymentsPerDay of 0 add no limit beyond the payee caps", async () => {
        const { guard } = await ready(); // all zero
        for (let i = 0; i < 3; i++) await pay(guard, await intent(guard, { amount: QOR / 4n }));
        await pay(guard, await intent(guard, { amount: QOR / 4n }));
        await pay(guard, await intent(guard, { payee: PAYEE_B, amount: 2n * QOR }));
        const pol = await guard.read.policyOf([A(owner), A(agent)]);
        assert.equal(pol.agentDailyCap, 0n);
        assert.equal(pol.budget, 0n);
        assert.equal(pol.maxPaymentsPerDay, 0);
        assert.equal(pol.agentSpentToday, 3n * QOR, "counted even without a cap");
        assert.equal(pol.budgetUsed, 3n * QOR);
        assert.equal(pol.agentPaymentsToday, 5);
        // Only the payee caps stop the agent.
        await viem.assertions.revertWithCustomError(pay(guard, await intent(guard, { amount: 1n })), guard, "DailyCapExceeded");
      });

      it("policyOf reports budgetUsed, agentSpentToday and agentPaymentsToday", async () => {
        const { guard } = await ready(PAYEES, { agentDailyCap: 3n * QOR, budget: 5n * QOR, maxPaymentsPerDay: 10 });
        await pay(guard, await intent(guard, { amount: QOR / 2n }));
        await pay(guard, await intent(guard, { payee: PAYEE_B, amount: QOR }));
        const pol = await guard.read.policyOf([A(owner), A(agent)]);
        assert.equal(pol.budgetUsed, (3n * QOR) / 2n);
        assert.equal(pol.agentSpentToday, (3n * QOR) / 2n);
        assert.equal(pol.agentPaymentsToday, 2);
        // Other pairs are untouched.
        const empty = await guard.read.policyOf([A(owner2), A(agent)]);
        assert.equal(empty.version, 0n);
        assert.equal(empty.agentSpentToday, 0n);
      });
    });

    describe("reentrancy", () => {
      async function withAttacker() {
        const guard = await deploy();
        const attacker = await viem.deployContract("ReentrantPayee", [guard.address]);
        await setPolicy(guard, owner, agent, [{ payee: attacker.address, dailyCap: QOR, label: "Attacker" }]);
        return { guard, attacker };
      }

      async function assertBlocked(guard: Guard, attacker: Awaited<ReturnType<typeof withAttacker>>["attacker"]) {
        assert.equal(await attacker.read.attempted(), true);
        assert.equal(await attacker.read.reentryOk(), false);
        const err = decodeErrorResult({ abi: guard.abi, data: await attacker.read.reentryResult() });
        assert.equal(err.errorName, "ReentrantCall");
      }

      it("a payee cannot re-enter pay while being paid", async () => {
        const { guard, attacker } = await withAttacker();
        const second = await intent(guard, { payee: attacker.address });
        const secondSig = await signIntent(guard, second);
        await attacker.write.setPayload([
          encodeFunctionData({ abi: guard.abi, functionName: "pay", args: [second, secondSig] }),
        ]);

        await pay(guard, await intent(guard, { payee: attacker.address }));
        await assertBlocked(guard, attacker);
        assert.equal(await guard.read.paymentCount([A(owner)]), 1n);
        assert.equal(await attacker.read.received(), second.amount);
        // The second intent is untouched and still pays when the owner submits it.
        assert.equal(await guard.read.intentUsed([await guard.read.intentId([second])]), false);
        await pay(guard, second, { sig: secondSig });
      });

      it("a payee cannot re-enter postNote while being paid", async () => {
        const { guard, attacker } = await withAttacker();
        const n = note();
        const nSig = await signNote(guard, n);
        await attacker.write.setPayload([encodeFunctionData({ abi: guard.abi, functionName: "postNote", args: [n, nSig] })]);
        await pay(guard, await intent(guard, { payee: attacker.address }));
        await assertBlocked(guard, attacker);
        assert.equal(await guard.read.noteCount([A(owner)]), 0n);
      });

      it("a payee cannot re-enter setPolicy while being paid, even with a valid owner proof", async () => {
        const { guard, attacker } = await withAttacker();
        const t = await terms({ validUntil: (await now()) + DAY });
        const v2: PayeeRule[] = [{ payee: attacker.address, dailyCap: 100n * QOR, label: "Attacker" }];
        const s = await ownerSigned(owner, await guard.read.policyMemo([A(owner), A(agent), t, v2]));
        const args = policyArgs(A(owner), A(agent), t, v2, s);
        await attacker.write.setPayload([encodeFunctionData({ abi: guard.abi, functionName: "setPolicy", args })]);
        await pay(guard, await intent(guard, { payee: attacker.address }));
        await assertBlocked(guard, attacker);
        assert.equal((await guard.read.policyOf([A(owner), A(agent)])).version, 1n);
        // Relayed normally, the same proof works: only the guard stopped it.
        await guard.write.setPolicy(args);
        assert.equal((await guard.read.policyOf([A(owner), A(agent)])).version, 2n);
      });
    });
  });

  // ────────────────────────────────────────────────────────────────────
  describe("approvals", () => {
    const THRESHOLD = QOR / 4n;

    it("the request id and message anyone can recompute off-chain match the contract", async () => {
      const { guard } = await ready(PAYEES, { approvalAbove: THRESHOLD });
      const r = await request({ ref: keccak256(toBytes("inv-r")) });
      const id = keccak256(
        encodeAbiParameters(
          parseAbiParameters("bytes32, uint256, address, address, address, address, uint256, bytes32, uint64, uint64, bytes32"),
          [
            keccak256(toBytes(REQUEST_TYPE)),
            evmChainId,
            guard.address,
            r.owner,
            r.agent,
            r.payee,
            r.amount,
            r.ref,
            r.expiresAt,
            r.salt,
            keccak256(toBytes(r.purpose)),
          ],
        ),
      );
      assert.equal(await guard.read.requestId([r]), id);
      assert.equal(await guard.read.requestMessage([r]), `purser:request:v1:${id}`);
      assert.equal(await guard.read.approveMemo([id]), `purser:v1:approve:${id}`);
      assert.equal(await guard.read.declineMemo([id]), `purser:v1:decline:${id}`);
    });

    it("the agent asks from its own account; the request is recorded and listed", async () => {
      const { guard } = await ready(PAYEES, { approvalAbove: THRESHOLD });
      const r = await request();
      const id = await guard.read.requestId([r]);
      await viem.assertions.emitWithArgs(requestApproval(guard, r), guard, "ApprovalRequested", [
        A(owner),
        A(agent),
        id,
        r.payee,
        r.amount,
        r.ref,
        r.expiresAt,
        r.purpose,
      ]);
      const [stored, status, version, createdAt] = await guard.read.requestOf([id]);
      assert.deepEqual(stored, r);
      assert.equal(status, PENDING);
      assert.equal(version, 1n);
      assert.equal(createdAt, await now());
      assert.equal(await guard.read.requestCount([A(owner)]), 1n);
      const [listed] = await guard.read.recentRequests([A(owner), 0n, 10n]);
      assert.equal(listed.requestId, id);
      assert.equal(listed.status, PENDING);
      assert.deepEqual(listed.request, r);
    });

    it("the owner's account may submit the request too; a third party may not", async () => {
      const { guard } = await ready(PAYEES, { approvalAbove: THRESHOLD });
      await requestApproval(guard, await request(), { from: A(owner) });
      for (const from of [STRANGER, A(owner2), A(agent2)]) {
        await viem.assertions.revertWithCustomErrorWithArgs(
          requestApproval(guard, await request(), { from }),
          guard,
          "CallerNotOwnerOrAgent",
          [from, A(owner), A(agent)],
        );
      }
      assert.equal(await guard.read.requestCount([A(owner)]), 1n);
    });

    it("refuses a request without the agent's valid ML-DSA-87 signature", async () => {
      const { guard } = await ready(PAYEES, { approvalAbove: THRESHOLD });
      const r = await request();
      await viem.assertions.revertWithCustomErrorWithArgs(
        requestApproval(guard, r, { sig: await signRequest(guard, r, agent2) }),
        guard,
        "InvalidPqcSignature",
        [A(agent)],
      );
      await viem.assertions.revertWithCustomError(
        requestApproval(guard, r, { sig: `0x${"11".repeat(SIG_BYTES - 1)}` }),
        guard,
        "InvalidSignatureLength",
      );
      // A payment signature for the same fields is not a request signature.
      const p = await intent(guard, { amount: r.amount, purpose: r.purpose });
      await viem.assertions.revertWithCustomError(
        requestApproval(guard, r, { sig: await signIntent(guard, p) }),
        guard,
        "InvalidPqcSignature",
      );
    });

    it("checks the policy, payee, amount, purpose, expiry window and uniqueness", async () => {
      const { guard } = await ready(PAYEES, { approvalAbove: THRESHOLD });
      const t = (await now()) + 100n;
      const past = await request({ expiresAt: t });
      const pastSig = await signRequest(guard, past);
      await networkHelpers.time.setNextBlockTimestamp(t);
      await viem.assertions.revertWithCustomErrorWithArgs(
        requestApproval(guard, past, { sig: pastSig }),
        guard,
        "RequestExpiryOutOfRange",
        [t, t + DAY],
      );
      const t2 = t + 1000n;
      const far = await request({ expiresAt: t2 + DAY + 1n });
      const farSig = await signRequest(guard, far);
      const edge = await request({ expiresAt: t2 + 1n + DAY });
      const edgeSig = await signRequest(guard, edge);
      await networkHelpers.time.setNextBlockTimestamp(t2);
      await viem.assertions.revertWithCustomErrorWithArgs(
        requestApproval(guard, far, { sig: farSig }),
        guard,
        "RequestExpiryOutOfRange",
        [far.expiresAt, t2 + DAY],
      );
      await networkHelpers.time.setNextBlockTimestamp(t2 + 1n);
      await requestApproval(guard, edge, { sig: edgeSig }); // exactly one day ahead
      await viem.assertions.revertWithCustomErrorWithArgs(
        requestApproval(guard, edge, { sig: edgeSig }),
        guard,
        "RequestAlreadyExists",
        [await guard.read.requestId([edge])],
      );
      await viem.assertions.revertWithCustomError(requestApproval(guard, await request({ amount: 0n })), guard, "ZeroAmount");
      await viem.assertions.revertWithCustomError(requestApproval(guard, await request({ purpose: "" })), guard, "BadPurposeLength");
      await viem.assertions.revertWithCustomError(
        requestApproval(guard, await request({ payee: PAYEE_C })),
        guard,
        "PayeeNotAllowed",
      );
      await viem.assertions.revertWithCustomError(
        requestApproval(guard, await request({ agent: A(agent2) }), { from: A(agent2) }),
        guard,
        "NoPolicy",
      );
    });

    it("pay above the threshold needs an approval; with one it pays once", async () => {
      const { guard } = await ready(PAYEES, { approvalAbove: THRESHOLD });
      // At or below the threshold nothing is needed.
      await pay(guard, await intent(guard, { amount: THRESHOLD }));
      const big = { payee: PAYEE_B, amount: QOR / 2n, purpose: "1 year of weather data" };
      await viem.assertions.revertWithCustomErrorWithArgs(
        pay(guard, await intent(guard, big)),
        guard,
        "ApprovalRequired",
        [big.amount, THRESHOLD],
      );

      const r = await request(big);
      const id = await guard.read.requestId([r]);
      await requestApproval(guard, r);
      // Pending is not approved.
      await viem.assertions.revertWithCustomError(pay(guard, await intent(guard, big)), guard, "ApprovalRequired");

      const { s, hash } = await decide(guard, "approve", owner, id);
      await viem.assertions.emitWithArgs(hash, guard, "Approved", [A(owner), id, `0x${s.txHash.toLowerCase()}`]);
      assert.equal((await guard.read.requestOf([id]))[1], APPROVED);

      await viem.assertions.emit(pay(guard, await intent(guard, big)), guard, "Paid");
      assert.equal((await guard.read.requestOf([id]))[1], USED);
      // Single use: the same payment again needs a new approval.
      await viem.assertions.revertWithCustomError(pay(guard, await intent(guard, big)), guard, "ApprovalRequired");
    });

    it("an approval matches only the exact owner, agent, payee, amount, ref and purpose", async () => {
      const { guard } = await ready(PAYEES, { approvalAbove: THRESHOLD });
      const r = await request({ amount: QOR / 2n, ref: keccak256(toBytes("inv-9")) });
      await requestApproval(guard, r);
      await (await decide(guard, "approve", owner, await guard.read.requestId([r]))).hash;
      for (const over of [
        { amount: r.amount + 1n },
        { amount: r.amount - 1n },
        { purpose: r.purpose + "!" },
        { ref: ZERO32 },
        { payee: PAYEE_B },
      ]) {
        await viem.assertions.revertWithCustomError(
          pay(guard, await intent(guard, { amount: r.amount, ref: r.ref, purpose: r.purpose, ...over })),
          guard,
          "ApprovalRequired",
        );
      }
      await pay(guard, await intent(guard, { amount: r.amount, ref: r.ref, purpose: r.purpose }));
    });

    it("approve is authenticated like setPolicy: owner key, single-use proof, right owner, not expired", async () => {
      const { guard } = await ready(PAYEES, { approvalAbove: THRESHOLD });
      await setPolicy(guard, owner2, agent, PAYEES, { approvalAbove: THRESHOLD });
      const r = await request();
      const id = await guard.read.requestId([r]);
      await requestApproval(guard, r);

      // Someone else's key cannot approve for the owner.
      const forged = await ownerSigned(agent2, await guard.read.approveMemo([id]));
      await viem.assertions.revertWithCustomErrorWithArgs(
        guard.write.approve([A(owner), id, forged.proof.body, forged.proof.authInfo, forged.proof.classicalSig]),
        guard,
        "InvalidPqcSignature",
        [A(owner)],
      );
      // Another owner cannot approve it, even with its own valid signature.
      await viem.assertions.revertWithCustomErrorWithArgs(
        (await decide(guard, "approve", owner2, id)).hash,
        guard,
        "WrongRequestOwner",
        [id, A(owner2)],
      );
      // A memo for another request does not approve this one.
      const other = await request();
      await requestApproval(guard, other);
      const wrong = await ownerSigned(owner, await guard.read.approveMemo([await guard.read.requestId([other])]));
      await viem.assertions.revertWithCustomError(
        guard.write.approve([A(owner), id, wrong.proof.body, wrong.proof.authInfo, wrong.proof.classicalSig]),
        guard,
        "WrongMemo",
      );
      // The policy proof cannot be reused as an approval.
      const { policy } = { policy: await setPolicy(guard, owner, agent2) };
      await viem.assertions.revertWithCustomError(
        guard.write.approve([A(owner), id, policy.s.proof.body, policy.s.proof.authInfo, policy.s.proof.classicalSig]),
        guard,
        "ProofAlreadyUsed",
      );

      const ok = await decide(guard, "approve", owner, id);
      await ok.hash;
      // Replayed: the request is no longer pending.
      await viem.assertions.revertWithCustomErrorWithArgs(guard.write.approve(ok.args), guard, "RequestNotPending", [
        id,
        APPROVED,
      ]);
      // An unknown request.
      await viem.assertions.revertWithCustomErrorWithArgs(
        (await decide(guard, "approve", owner, ZERO32)).hash,
        guard,
        "RequestNotPending",
        [ZERO32, NONE],
      );
    });

    it("an expired request can be neither approved nor used", async () => {
      const { guard } = await ready(PAYEES, { approvalAbove: THRESHOLD });
      const r = await request({ expiresAt: (await now()) + 600n });
      const id = await guard.read.requestId([r]);
      await requestApproval(guard, r);
      const s = await ownerSigned(owner, await guard.read.approveMemo([id]));
      await networkHelpers.time.setNextBlockTimestamp(r.expiresAt);
      await viem.assertions.revertWithCustomErrorWithArgs(
        guard.write.approve([A(owner), id, s.proof.body, s.proof.authInfo, s.proof.classicalSig]),
        guard,
        "RequestExpired",
        [id, r.expiresAt],
      );

      // Approved in time, but paid after expiry.
      const r2 = await request({ expiresAt: r.expiresAt + HOUR });
      await requestApproval(guard, r2);
      await (await decide(guard, "approve", owner, await guard.read.requestId([r2]))).hash;
      const p = await intent(guard, { amount: r2.amount, purpose: r2.purpose, deadline: r2.expiresAt + 60n });
      const sig = await signIntent(guard, p);
      await networkHelpers.time.setNextBlockTimestamp(r2.expiresAt);
      await viem.assertions.revertWithCustomError(pay(guard, p, { sig }), guard, "ApprovalRequired");
    });

    it("a new policy version invalidates approvals made under the old one", async () => {
      const { guard } = await ready(PAYEES, { approvalAbove: THRESHOLD });
      const r = await request();
      await requestApproval(guard, r);
      await (await decide(guard, "approve", owner, await guard.read.requestId([r]))).hash;
      await setPolicy(guard, owner, agent, PAYEES, { approvalAbove: THRESHOLD });
      await viem.assertions.revertWithCustomError(
        pay(guard, await intent(guard, { amount: r.amount, purpose: r.purpose })),
        guard,
        "ApprovalRequired",
      );
    });

    it("the owner can decline; a declined request can be neither approved nor used", async () => {
      const { guard } = await ready(PAYEES, { approvalAbove: THRESHOLD });
      const r = await request();
      const id = await guard.read.requestId([r]);
      await requestApproval(guard, r);
      const { s, hash } = await decide(guard, "decline", owner, id);
      await viem.assertions.emitWithArgs(hash, guard, "Declined", [A(owner), id, `0x${s.txHash.toLowerCase()}`]);
      assert.equal((await guard.read.requestOf([id]))[1], DECLINED);
      await viem.assertions.revertWithCustomErrorWithArgs(
        (await decide(guard, "approve", owner, id)).hash,
        guard,
        "RequestNotPending",
        [id, DECLINED],
      );
      await viem.assertions.revertWithCustomError(
        pay(guard, await intent(guard, { amount: r.amount, purpose: r.purpose })),
        guard,
        "ApprovalRequired",
      );
      // An approve memo cannot decline and a decline memo cannot approve.
      const r2 = await request();
      const id2 = await guard.read.requestId([r2]);
      await requestApproval(guard, r2);
      const approveProof = await ownerSigned(owner, await guard.read.approveMemo([id2]));
      await viem.assertions.revertWithCustomError(
        guard.write.decline([A(owner), id2, approveProof.proof.body, approveProof.proof.authInfo, approveProof.proof.classicalSig]),
        guard,
        "WrongMemo",
      );
    });

    it("an approved payment still obeys every other limit", async () => {
      const { guard } = await ready(PAYEES, { approvalAbove: THRESHOLD, budget: QOR / 4n });
      const r = await request({ amount: QOR / 2n });
      await requestApproval(guard, r);
      await (await decide(guard, "approve", owner, await guard.read.requestId([r]))).hash;
      await viem.assertions.revertWithCustomError(
        pay(guard, await intent(guard, { amount: r.amount, purpose: r.purpose })),
        guard,
        "BudgetExceeded",
      );
    });

    it("recentRequests lists the newest first with status, at most 50 per page", async () => {
      const { guard } = await ready(PAYEES, { approvalAbove: THRESHOLD });
      const ids: Hex[] = [];
      for (let i = 0; i < 3; i++) {
        const r = await request({ purpose: `request ${i}` });
        await requestApproval(guard, r);
        ids.push(await guard.read.requestId([r]));
      }
      await (await decide(guard, "decline", owner, ids[1])).hash;
      const page = await guard.read.recentRequests([A(owner), 0n, 2n ** 256n - 1n]);
      assert.deepEqual(
        page.map((x) => [x.requestId, x.status]),
        [
          [ids[2], PENDING],
          [ids[1], DECLINED],
          [ids[0], PENDING],
        ],
      );
      assert.deepEqual(
        (await guard.read.recentRequests([A(owner), 1n, 1n])).map((x) => x.request.purpose),
        ["request 1"],
      );
      assert.deepEqual(await guard.read.recentRequests([A(owner), 3n, 1n]), []);
      assert.equal(await guard.read.requestCount([A(owner2)]), 0n);
      assert.equal((await guard.read.requestOf([ZERO32]))[1], NONE);
    });
  });

  // ────────────────────────────────────────────────────────────────────
  describe("postNote", () => {
    it("records a note signed by the agent", async () => {
      const { guard } = await ready();
      const n = note();
      const sig = await signNote(guard, n);
      const id = await guard.read.noteId([n]);
      await viem.assertions.emitWithArgs(postNote(guard, n, { sig }), guard, "NotePosted", [
        A(owner),
        A(agent),
        id,
        n.text,
        keccak256(sig),
      ]);
      assert.equal(await guard.read.noteUsed([id]), true);
      assert.equal(await guard.read.noteCount([A(owner)]), 1n);
      assert.deepEqual(await guard.read.recentNotes([A(owner), 0n, 5n]), [
        { noteId: id, agent: A(agent), at: await now(), text: n.text },
      ]);
      assert.equal((await guard.read.stats())[3], 1n);
    });

    it("the note id and message anyone can recompute off-chain match, and a real qoresign signature is accepted", async () => {
      const { guard } = await ready();
      const n = note({ text: "Owner asked me to stop; I stopped. 🛑" });
      const id = keccak256(
        encodeAbiParameters(parseAbiParameters("bytes32, uint256, address, address, address, uint64, bytes32"), [
          keccak256(toBytes(NOTE_TYPE)),
          evmChainId,
          guard.address,
          n.owner,
          n.agent,
          n.salt,
          keccak256(toBytes(n.text)),
        ]),
      );
      assert.equal(await guard.read.noteId([n]), id);
      const data = `purser:note:v1:${id}`;
      assert.equal(await guard.read.noteMessage([n]), data);

      const signature = signMessage({
        chainId: CHAIN_ID,
        signer: agent.cosmos,
        data,
        classicalKey: classicalKeyFromPrivate(hexToBytes(agent.privateKey as Hex), "eth_secp256k1"),
        pqKey: agent.pqc,
      });
      const pqSig = Uint8Array.from(Buffer.from(signature.pq!.signature, "base64"));
      const pqBytes = messagePqSignBytes(CHAIN_ID, data);
      assert.ok(pqVerify(agent.pqc.publicKey, pqBytes, pqSig));
      await pqc.verify.write.allow([bytesToHex(agent.pqc.publicKey), bytesToHex(pqSig), bytesToHex(pqBytes)]);
      await viem.assertions.emit(postNote(guard, n, { sig: bytesToHex(pqSig) }), guard, "NotePosted");
    });

    it("the agent may post from its own account; a third party may not", async () => {
      const { guard } = await ready();
      await viem.assertions.emit(postNote(guard, note(), { from: A(agent) }), guard, "NotePosted");
      await postNote(guard, note(), { from: A(owner) });
      for (const from of [STRANGER, A(agent2), A(owner2)]) {
        await viem.assertions.revertWithCustomErrorWithArgs(postNote(guard, note(), { from }), guard, "CallerNotOwnerOrAgent", [
          from,
          A(owner),
          A(agent),
        ]);
      }
      assert.equal(await guard.read.noteCount([A(owner)]), 2n);
      // Posting from its own account still needs the agent's ML-DSA-87 signature.
      const n = note();
      await viem.assertions.revertWithCustomError(
        postNote(guard, n, { from: A(agent), sig: await signNote(guard, n, agent2) }),
        guard,
        "InvalidPqcSignature",
      );
    });

    it("the agent must have a policy from this owner; an expired or frozen one still lets it report", async () => {
      const guard = await deploy();
      await viem.assertions.revertWithCustomErrorWithArgs(postNote(guard, note()), guard, "NoPolicy", [A(owner), A(agent)]);
      await setPolicy(guard, owner, agent, [], { validUntil: (await now()) + 60n });
      await networkHelpers.time.increase(3600);
      await postNote(guard, note({ text: "My policy expired; I cannot pay anyone." }));
    });

    it("the text must be 1..280 bytes", async () => {
      const { guard } = await ready();
      for (const [text, length] of [
        ["", 0n],
        ["x".repeat(281), 281n],
      ] as const) {
        await viem.assertions.revertWithCustomErrorWithArgs(postNote(guard, note({ text })), guard, "BadNoteLength", [length]);
      }
      await postNote(guard, note({ text: "x".repeat(280) }));
    });

    it("a note is posted once", async () => {
      const { guard } = await ready();
      const n = note();
      const sig = await signNote(guard, n);
      await postNote(guard, n, { sig });
      await viem.assertions.revertWithCustomErrorWithArgs(postNote(guard, n, { sig }), guard, "NoteAlreadyPosted", [
        await guard.read.noteId([n]),
      ]);
    });

    it("refuses a bad signature length, a rejected signature and another agent's signature", async () => {
      const { guard } = await ready();
      const n = note();
      await viem.assertions.revertWithCustomErrorWithArgs(
        postNote(guard, n, { sig: `0x${"11".repeat(SIG_BYTES - 1)}` }),
        guard,
        "InvalidSignatureLength",
        [BigInt(SIG_BYTES - 1)],
      );
      await viem.assertions.revertWithCustomErrorWithArgs(
        postNote(guard, n, { sig: `0x${"11".repeat(SIG_BYTES)}` }),
        guard,
        "InvalidPqcSignature",
        [A(agent)],
      );
      await viem.assertions.revertWithCustomErrorWithArgs(
        postNote(guard, n, { sig: await signNote(guard, n, agent2) }),
        guard,
        "InvalidPqcSignature",
        [A(agent)],
      );
    });

    it("a payment signature cannot post a note", async () => {
      const { guard } = await ready();
      const p = await intent(guard);
      const paySig = await signIntent(guard, p);
      const n = { owner: p.owner, agent: p.agent, salt: p.salt, text: p.purpose };
      await viem.assertions.revertWithCustomErrorWithArgs(postNote(guard, n, { sig: paySig }), guard, "InvalidPqcSignature", [
        A(agent),
      ]);
    });
  });

  // ────────────────────────────────────────────────────────────────────
  describe("views", () => {
    it("recentPayments lists the newest first, with offset and limit", async () => {
      const { guard } = await ready();
      const ids: Hex[] = [];
      for (let i = 1n; i <= 5n; i++) {
        const p = await intent(guard, { amount: i * 1000n, purpose: `payment ${i}` });
        await pay(guard, p);
        ids.push(await guard.read.intentId([p]));
      }
      const page = async (offset: bigint, limit: bigint) =>
        (await guard.read.recentPayments([A(owner), offset, limit])).map((x) => x.intentId);
      const newestFirst = [...ids].reverse();
      assert.deepEqual(await page(0n, 10n), newestFirst);
      assert.deepEqual(await page(0n, 2n), newestFirst.slice(0, 2));
      assert.deepEqual(await page(2n, 2n), newestFirst.slice(2, 4));
      assert.deepEqual(await page(4n, 2n), newestFirst.slice(4));
      assert.deepEqual(await page(5n, 2n), []);
      assert.deepEqual(await page(0n, 0n), []);
      const max = 2n ** 256n - 1n;
      assert.deepEqual(await page(0n, max), newestFirst);
      assert.deepEqual(await page(3n, max), newestFirst.slice(3));
      assert.deepEqual(await page(max, max), []);
      assert.deepEqual(await guard.read.recentPayments([A(owner2), 0n, 10n]), []);
      const [newest] = await guard.read.recentPayments([A(owner), 0n, 1n]);
      assert.equal(newest.amount, 5000n);
      assert.equal(newest.purpose, "payment 5");
    });

    it("recentPayments returns at most 50 per page", async () => {
      const { guard } = await ready();
      const ids: Hex[] = [];
      for (let i = 0; i < 52; i++) {
        const p = await intent(guard, { amount: 1n });
        await pay(guard, p);
        ids.push(await guard.read.intentId([p]));
      }
      assert.equal(await guard.read.paymentCount([A(owner)]), 52n);
      const first = await guard.read.recentPayments([A(owner), 0n, 1000n]);
      assert.equal(first.length, 50);
      assert.equal(first[0].intentId, ids[51]);
      assert.equal(first[49].intentId, ids[2]);
      const rest = await guard.read.recentPayments([A(owner), 50n, 1000n]);
      assert.deepEqual(
        rest.map((x) => x.intentId),
        [ids[1], ids[0]],
      );
    });

    it("recentNotes lists the newest first, with offset and limit", async () => {
      const { guard } = await ready();
      for (let i = 1; i <= 3; i++) await postNote(guard, note({ text: `note ${i}` }));
      const texts = async (offset: bigint, limit: bigint) =>
        (await guard.read.recentNotes([A(owner), offset, limit])).map((x) => x.text);
      assert.deepEqual(await texts(0n, 10n), ["note 3", "note 2", "note 1"]);
      assert.deepEqual(await texts(1n, 1n), ["note 2"]);
      assert.deepEqual(await texts(3n, 1n), []);
      assert.deepEqual(await texts(1n, 2n ** 256n - 1n), ["note 2", "note 1"]);
      assert.equal(await guard.read.noteCount([A(owner)]), 3n);
    });

    it("stats count distinct owners, payments, volume in wei and notes", async () => {
      const guard = await deploy();
      await setPolicy(guard, owner, agent);
      await setPolicy(guard, owner, agent2);
      await setPolicy(guard, owner2, agent);
      await pay(guard, await intent(guard, { amount: QOR / 2n }));
      await pay(guard, await intent(guard, { owner: A(owner2), payee: PAYEE_B, amount: QOR }));
      await pay(guard, await intent(guard, { agent: A(agent2), amount: 3n }));
      await postNote(guard, note());
      await postNote(guard, note({ owner: A(owner2) }));
      assert.deepEqual(await guard.read.stats(), [2n, 3n, QOR / 2n + QOR + 3n, 2n]);
      assert.equal(await guard.read.paymentCount([A(owner)]), 2n);
      assert.equal(await guard.read.paymentCount([A(owner2)]), 1n);
    });
  });

  // ────────────────────────────────────────────────────────────────────
  describe("precompiles", () => {
    async function prepared() {
      const { guard } = await ready();
      const p = await intent(guard);
      const sig = await signIntent(guard, p);
      const t = await terms({ validUntil: (await now()) + DAY });
      const s = await ownerSigned(owner, await guard.read.policyMemo([A(owner), A(agent), t, PAYEES]));
      return { guard, p, sig, setArgs: policyArgs(A(owner), A(agent), t, PAYEES, s) };
    }

    const scenarios: Array<[string, string, () => Promise<Hex>]> = [
      ["pqcKeyStatus is absent", PQC_KEY_STATUS, async () => "0x"],
      ["pqcVerify is absent", PQC_VERIFY, async () => "0x"],
      [
        "pqcKeyStatus answers with less than its ABI layout",
        PQC_KEY_STATUS,
        async () => (await publicClient.getCode({ address: (await viem.deployContract("BadPrecompile")).address }))!,
      ],
      [
        "pqcVerify answers with anything but one 32-byte bool",
        PQC_VERIFY,
        async () => (await publicClient.getCode({ address: (await viem.deployContract("BadPrecompile")).address }))!,
      ],
    ];

    for (const [name, address, code] of scenarios) {
      it(`fails closed when ${name}`, async () => {
        const { guard, p, sig, setArgs } = await prepared();
        const replacement = await code();
        await networkHelpers.setCode(address, replacement);
        try {
          await viem.assertions.revertWithCustomError(pay(guard, p, { sig }), guard, "PqcPrecompileUnavailable");
          await viem.assertions.revertWithCustomError(guard.write.setPolicy(setArgs), guard, "PqcPrecompileUnavailable");
          await viem.assertions.revertWithCustomError(postNote(guard, note(), { sig }), guard, "PqcPrecompileUnavailable");
        } finally {
          await restorePrecompiles();
        }
        // Back to normal, the same calls succeed.
        await pay(guard, p, { sig });
        await guard.write.setPolicy(setArgs);
      });
    }
  });

  // ────────────────────────────────────────────────────────────────────
  describe("gas", () => {
    it("reports gas for setPolicy, pay, postNote and approvals", async () => {
      const guard = await deploy();
      const g: Record<string, bigint> = {};
      const limits = { agentDailyCap: 2n * QOR, budget: 10n * QOR, maxPaymentsPerDay: 20, approvalAbove: QOR / 2n };
      g["setPolicy, 2 payees (first)"] = await gasOf((await setPolicy(guard, owner, agent, PAYEES, limits)).hash);
      g["setPolicy, 2 payees (update)"] = await gasOf((await setPolicy(guard, owner, agent, PAYEES, limits)).hash);
      const sixteen = Array.from({ length: 16 }, (_, i) => ({
        payee: addr(`gas-${i}`),
        dailyCap: QOR,
        label: "x".repeat(32),
      }));
      g["setPolicy, 16 payees"] = await gasOf((await setPolicy(guard, owner, agent2, sixteen)).hash);
      g["pay, first of the day, no ref"] = await gasOf(pay(guard, await intent(guard, { purpose: "weather API" })));
      g["pay, same payee again, no ref"] = await gasOf(pay(guard, await intent(guard, { purpose: "weather API" })));
      g["pay, ref + 140-byte purpose"] = await gasOf(
        pay(guard, await intent(guard, { payee: PAYEE_B, ref: keccak256(toBytes("inv-g")), purpose: "p".repeat(140) })),
      );
      const r = await request({ payee: PAYEE_B, amount: QOR, purpose: "big purchase" });
      g["requestApproval"] = await gasOf(requestApproval(guard, r));
      g["approve"] = await gasOf((await decide(guard, "approve", owner, await guard.read.requestId([r]))).hash);
      g["pay, above threshold (approved)"] = await gasOf(
        pay(guard, await intent(guard, { payee: PAYEE_B, amount: QOR, purpose: "big purchase" })),
      );
      g["postNote, 60 bytes"] = await gasOf(postNote(guard, note({ text: "n".repeat(60) })));
      g["postNote, 280 bytes"] = await gasOf(postNote(guard, note({ text: "n".repeat(280) })));

      // Each action calls pqcKeyStatus once and pqcVerify once. What the
      // doubles cost per call (the real precompiles are priced by the chain):
      const probe = await viem.deployContract("PrecompileGasProbe");
      const data = await guard.read.intentMessage([await intent(guard)]);
      const sig = await agentSign(agent, data);
      const [keyGas, verifyGas] = await probe.read.probe([
        A(agent),
        bytesToHex(agent.pqc.publicKey),
        sig,
        bytesToHex(signedBytes(data)),
      ]);
      const doubles = keyGas + verifyGas;

      console.log(
        `\n    gas used on EDR; "own" = total minus the precompile doubles (${doubles.toLocaleString("en-US")}:` +
          ` pqcKeyStatus ${keyGas.toLocaleString("en-US")}, pqcVerify ${verifyGas.toLocaleString("en-US")}).` +
          `\n    The real pqcKeyStatus/pqcVerify cost is added on QoreChain.`,
      );
      for (const [k, v] of Object.entries(g)) {
        console.log(`      ${k.padEnd(34)} total ${v.toLocaleString("en-US").padStart(9)}   own ${(v - doubles).toLocaleString("en-US").padStart(9)}`);
      }
      for (const [k, v] of Object.entries(g)) assert.ok(v < 2_700_000n, `${k}: ${v}`);
    });
  });
});

// ── protobuf helper for the parsing tests ─────────────────────────────
/** Drop every occurrence of a length-delimited field from a message. */
function removeField(buf: Uint8Array, fieldNumber: number): Uint8Array {
  const parts: Uint8Array[] = [];
  let pos = 0;
  const varint = () => {
    let v = 0;
    let shift = 0;
    for (;;) {
      const b = buf[pos++];
      v += (b & 0x7f) * 2 ** shift;
      if (!(b & 0x80)) return v;
      shift += 7;
    }
  };
  while (pos < buf.length) {
    const start = pos;
    const key = varint();
    const wire = key & 7;
    if (wire === 2) {
      const len = varint(); // advances pos past the length first
      pos += len;
    } else if (wire === 0) varint();
    else if (wire === 1) pos += 8;
    else if (wire === 5) pos += 4;
    else throw new Error(`unsupported wire type ${wire}`);
    if (Math.floor(key / 8) !== fieldNumber) parts.push(buf.subarray(start, pos));
  }
  return Uint8Array.from(Buffer.concat(parts));
}
