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
const QOR = 10n ** 18n; // wei (aqor)
const FAR = 4_000_000_000n; // 2096: a deadline the tests never reach
const SIG_BYTES = 4627;

// The documented hash layouts (docs/CONTRACT.md), recomputed here independently.
const POLICY_TYPE =
  "QoreGuardPolicy(uint256 chainId,address guard,address owner,address agent,uint64 version,uint64 validUntil,bytes32 payeesHash)";
const INTENT_TYPE =
  "QoreGuardPaymentIntent(uint256 chainId,address guard,address owner,address agent,address payee,uint256 amount,bytes32 ref,uint64 deadline,uint64 salt,bytes32 purposeHash)";
const NOTE_TYPE = "QoreGuardNote(uint256 chainId,address guard,address owner,address agent,uint64 salt,bytes32 textHash)";

interface PayeeRule {
  payee: Address;
  dailyCap: bigint;
  label: string;
}
interface Intent {
  owner: Address;
  agent: Address;
  payee: Address;
  amount: bigint;
  ref: Hex;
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

describe("QoreGuard", async () => {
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
    return viem.deployContract("QoreGuard", [CHAIN_ID]);
  }
  type Guard = Awaited<ReturnType<typeof deploy>>;

  // ── owner policy: a real hybrid-signed native transaction ────────────
  /** The owner signs `memo` like QoreX does; the verifier double accepts exactly that triple. */
  async function ownerSigned(acc: UnifiedAccount, memo: string): Promise<SignedHybrid> {
    const s = signHybrid(acc, memo);
    await pqc.verify.write.allow([bytesToHex(s.pqcPublicKey), bytesToHex(s.pqcSignature), bytesToHex(s.signBytes)]);
    return s;
  }

  const policyArgs = (o: Address, ag: Address, validUntil: bigint, payees: PayeeRule[], s: SignedHybrid) =>
    [o, ag, validUntil, payees, s.proof.body, s.proof.authInfo, s.proof.classicalSig] as const;

  async function setPolicy(
    guard: Guard,
    o: UnifiedAccount,
    ag: UnifiedAccount,
    payees: PayeeRule[] = PAYEES,
    validUntil?: bigint,
  ) {
    const vu = validUntil ?? (await now()) + 30n * DAY;
    const memo = await guard.read.policyMemo([A(o), A(ag), vu, payees]);
    const s = await ownerSigned(o, memo);
    const hash = await guard.write.setPolicy(policyArgs(A(o), A(ag), vu, payees, s), { account: STRANGER });
    return { s, validUntil: vu, hash, memo };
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
  const intent = (over: Partial<Intent> = {}): Intent => ({
    owner: A(owner),
    agent: A(agent),
    payee: PAYEE_A,
    amount: QOR / 10n,
    ref: ZERO32,
    deadline: FAR,
    salt: ++salt,
    purpose: "weather API, 100 calls",
    ...over,
  });
  const note = (over: Partial<Note> = {}): Note => ({
    owner: A(owner),
    agent: A(agent),
    salt: ++salt,
    text: "Paid 0.1 QOR for weather data; 0.9 QOR left today.",
    ...over,
  });

  const signIntent = async (guard: Guard, p: Intent, signer?: UnifiedAccount) =>
    agentSign(signer ?? accounts.get(p.agent)!, await guard.read.intentMessage([p]));
  const signNote = async (guard: Guard, n: Note, signer?: UnifiedAccount) =>
    agentSign(signer ?? accounts.get(n.agent)!, await guard.read.noteMessage([n]));

  async function pay(guard: Guard, p: Intent, opts: { sig?: Hex; value?: bigint; from?: Address } = {}) {
    const sig = opts.sig ?? (await signIntent(guard, p));
    return guard.write.pay([p, sig], { account: opts.from ?? p.owner, value: opts.value ?? p.amount });
  }

  async function postNote(guard: Guard, n: Note, opts: { sig?: Hex; from?: Address } = {}) {
    const sig = opts.sig ?? (await signNote(guard, n));
    return guard.write.postNote([n, sig], { account: opts.from ?? n.owner });
  }

  async function gasOf(hash: Hex | Promise<Hex>) {
    return (await publicClient.waitForTransactionReceipt({ hash: await hash })).gasUsed;
  }

  /** A guard with the default policy (owner -> agent, PAYEES). */
  async function ready(payees: PayeeRule[] = PAYEES) {
    const guard = await deploy();
    const policy = await setPolicy(guard, owner, agent, payees);
    return { guard, policy };
  }

  function intentIdOffchain(guard: Address, p: Intent): Hex {
    return keccak256(
      encodeAbiParameters(
        parseAbiParameters("bytes32, uint256, address, address, address, address, uint256, bytes32, uint64, uint64, bytes32"),
        [
          keccak256(toBytes(INTENT_TYPE)),
          evmChainId,
          guard,
          p.owner,
          p.agent,
          p.payee,
          p.amount,
          p.ref,
          p.deadline,
          p.salt,
          keccak256(toBytes(p.purpose)),
        ],
      ),
    );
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
    // The owners' accounts call pay/postNote (MsgExecuteEVM runs as the owner).
    for (const a of [A(owner), A(owner2), STRANGER]) {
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
      // No receive, no fallback: the contract can never hold ether by accident.
      const [wallet] = await viem.getWalletClients();
      await assert.rejects(wallet.sendTransaction({ to: guard.address, value: 1n }));
      await assert.rejects(wallet.sendTransaction({ to: guard.address, value: 1n, data: "0xdeadbeef" }));
      assert.equal(await publicClient.getBalance({ address: guard.address }), 0n);
    });

    it("rejects a native chain id that could break the signed message format", async () => {
      const guard = await deploy(); // for the ABI
      for (const bad of ["", "qorechain|diana", "qorechain diana", "x".repeat(49)]) {
        await viem.assertions.revertWithCustomError(viem.deployContract("QoreGuard", [bad]), guard, "InvalidNativeChainId");
      }
      await viem.deployContract("QoreGuard", ["qorechain-vladi_1.0"]);
    });
  });

  // ────────────────────────────────────────────────────────────────────
  describe("setPolicy", () => {
    it("sets a policy from the owner's hybrid-signed native transaction, relayed by anyone", async () => {
      const guard = await deploy();
      const validUntil = (await now()) + 30n * DAY;
      const memo = await guard.read.policyMemo([A(owner), A(agent), validUntil, PAYEES]);
      const s = await ownerSigned(owner, memo);
      const nativeTx: Hex = `0x${s.txHash.toLowerCase()}`;

      await viem.assertions.emitWithArgs(
        guard.write.setPolicy(policyArgs(A(owner), A(agent), validUntil, PAYEES, s), { account: STRANGER }),
        guard,
        "PolicySet",
        [A(owner), A(agent), 1n, validUntil, PAYEES, nativeTx, keccak256(owner.pqc.publicKey)],
      );

      const pol = await guard.read.policyOf([A(owner), A(agent)]);
      assert.equal(pol.version, 1n);
      assert.equal(pol.validUntil, validUntil);
      assert.equal(pol.updatedAt, await now());
      assert.equal(pol.nativeTx, nativeTx);
      const [payees, spent] = await guard.read.payeesOf([A(owner), A(agent)]);
      assert.deepEqual(payees, PAYEES);
      assert.deepEqual(spent, [0n, 0n]);
      assert.deepEqual(await guard.read.agentsOf([A(owner)]), [A(agent)]);
      assert.equal(await guard.read.nativeTxUsed([nativeTx]), true);
      assert.equal((await guard.read.stats())[0], 1n);
    });

    it("the memo commits to a digest anyone can recompute off-chain", async () => {
      const guard = await deploy();
      const validUntil = 2_000_000_000n;
      const digest = keccak256(
        encodeAbiParameters(parseAbiParameters("bytes32, uint256, address, address, address, uint64, uint64, bytes32"), [
          keccak256(toBytes(POLICY_TYPE)),
          evmChainId,
          guard.address,
          A(owner),
          A(agent),
          1n,
          validUntil,
          payeesHash(PAYEES),
        ]),
      );
      assert.equal(await guard.read.policyDigest([A(owner), A(agent), 1n, validUntil, PAYEES]), digest);
      assert.equal(await guard.read.policyMemo([A(owner), A(agent), validUntil, PAYEES]), `qoreguard:v1:policy:${digest}`);
    });

    it("a relayer cannot change anything the owner signed", async () => {
      const guard = await deploy();
      const validUntil = (await now()) + 30n * DAY;
      const memo = await guard.read.policyMemo([A(owner), A(agent), validUntil, PAYEES]);
      const s = await ownerSigned(owner, memo);
      const tampered: Array<[Address, bigint, PayeeRule[]]> = [
        [A(agent), validUntil + 1n, PAYEES],
        [A(agent), validUntil, [{ ...PAYEES[0], dailyCap: PAYEES[0].dailyCap + 1n }, PAYEES[1]]],
        [A(agent), validUntil, [{ ...PAYEES[0], label: "Weather AP1" }, PAYEES[1]]],
        [A(agent), validUntil, [PAYEES[0]]],
        [A(agent), validUntil, [PAYEES[1], PAYEES[0]]],
        [A(agent), validUntil, [...PAYEES, { payee: PAYEE_C, dailyCap: 1n, label: "extra" }]],
        [A(agent2), validUntil, PAYEES],
      ];
      for (const [ag, vu, payees] of tampered) {
        await viem.assertions.revertWithCustomError(
          guard.write.setPolicy(policyArgs(A(owner), ag, vu, payees, s)),
          guard,
          "WrongMemo",
        );
      }
      // The untouched policy still goes through.
      await guard.write.setPolicy(policyArgs(A(owner), A(agent), validUntil, PAYEES, s));
    });

    it("a native transaction authorises one policy only", async () => {
      const { guard, policy } = await ready();
      await viem.assertions.revertWithCustomErrorWithArgs(
        guard.write.setPolicy(policyArgs(A(owner), A(agent), policy.validUntil, PAYEES, policy.s)),
        guard,
        "NativeTxAlreadyUsed",
        [`0x${policy.s.txHash.toLowerCase()}`],
      );
    });

    it("a signed policy goes stale once another policy lands (the version is in the digest)", async () => {
      const guard = await deploy();
      const validUntil = (await now()) + 30n * DAY;
      const first = [PAYEES[0]];
      const second = [PAYEES[1]];
      // Both signed against version 1, before either is submitted.
      const s1 = await ownerSigned(owner, await guard.read.policyMemo([A(owner), A(agent), validUntil, first]));
      const s2 = await ownerSigned(owner, await guard.read.policyMemo([A(owner), A(agent), validUntil, second]));
      await guard.write.setPolicy(policyArgs(A(owner), A(agent), validUntil, first, s1));
      await viem.assertions.revertWithCustomError(
        guard.write.setPolicy(policyArgs(A(owner), A(agent), validUntil, second, s2)),
        guard,
        "WrongMemo",
      );
    });

    it("a new version replaces the payees; payees of older versions stop counting", async () => {
      const { guard } = await ready();
      await pay(guard, intent({ payee: PAYEE_A }));
      const v2: PayeeRule[] = [{ payee: PAYEE_C, dailyCap: QOR, label: "Maps API" }];
      await viem.assertions.emit((await setPolicy(guard, owner, agent, v2)).hash, guard, "PolicySet");

      assert.equal((await guard.read.policyOf([A(owner), A(agent)])).version, 2n);
      const [payees, spent] = await guard.read.payeesOf([A(owner), A(agent)]);
      assert.deepEqual(payees, v2);
      assert.deepEqual(spent, [0n]);
      for (const old of [PAYEE_A, PAYEE_B]) {
        await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, intent({ payee: old })), guard, "PayeeNotAllowed", [
          A(owner),
          A(agent),
          old,
        ]);
      }
      await pay(guard, intent({ payee: PAYEE_C }));
      assert.deepEqual(await guard.read.agentsOf([A(owner)]), [A(agent)], "an agent is listed once");
      assert.equal((await guard.read.stats())[0], 1n);
    });

    it("an empty payee list freezes the agent", async () => {
      const { guard } = await ready();
      await setPolicy(guard, owner, agent, []);
      const [payees] = await guard.read.payeesOf([A(owner), A(agent)]);
      assert.equal(payees.length, 0);
      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, intent()), guard, "PayeeNotAllowed", [
        A(owner),
        A(agent),
        PAYEE_A,
      ]);
    });

    it("only the owner's ML-DSA-87 key can sign the owner's policy", async () => {
      const guard = await deploy();
      const validUntil = (await now()) + DAY;
      const memo = await guard.read.policyMemo([A(owner), A(agent), validUntil, PAYEES]);
      const forged = await ownerSigned(agent2, memo); // a valid signature, by the wrong account
      await viem.assertions.revertWithCustomErrorWithArgs(
        guard.write.setPolicy(policyArgs(A(owner), A(agent), validUntil, PAYEES, forged)),
        guard,
        "InvalidPqcSignature",
        [A(owner)],
      );
    });

    it("refuses a signature the ML-DSA-87 verifier does not accept", async () => {
      const guard = await deploy();
      const validUntil = (await now()) + DAY;
      const s = signHybrid(owner, await guard.read.policyMemo([A(owner), A(agent), validUntil, PAYEES])); // never allowed
      await viem.assertions.revertWithCustomErrorWithArgs(
        guard.write.setPolicy(policyArgs(A(owner), A(agent), validUntil, PAYEES, s)),
        guard,
        "InvalidPqcSignature",
        [A(owner)],
      );
    });

    it("an owner without a registered ML-DSA-87 key cannot set a policy", async () => {
      const guard = await deploy();
      const validUntil = (await now()) + DAY;
      const s = await ownerSigned(outsider, await guard.read.policyMemo([A(outsider), A(agent), validUntil, PAYEES]));
      await viem.assertions.revertWithCustomErrorWithArgs(
        guard.write.setPolicy(policyArgs(A(outsider), A(agent), validUntil, PAYEES, s)),
        guard,
        "PqcKeyNotRegistered",
        [A(outsider)],
      );
    });

    it("refuses an owner key registered under another algorithm", async () => {
      const guard = await deploy();
      const validUntil = (await now()) + DAY;
      const s = await ownerSigned(owner, await guard.read.policyMemo([A(owner), A(agent), validUntil, PAYEES]));
      await pqc.keys.write.setAlgorithm([A(owner), 2]);
      try {
        await viem.assertions.revertWithCustomErrorWithArgs(
          guard.write.setPolicy(policyArgs(A(owner), A(agent), validUntil, PAYEES, s)),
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
      const validUntil = (await now()) + DAY;
      const s = await ownerSigned(owner, await guard.read.policyMemo([A(owner), A(agent), validUntil, PAYEES]));
      await pqc.keys.write.setKey([A(owner), bytesToHex(owner.pqc.publicKey.slice(0, 100))]);
      try {
        await viem.assertions.revertWithCustomErrorWithArgs(
          guard.write.setPolicy(policyArgs(A(owner), A(agent), validUntil, PAYEES, s)),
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
      const validUntil = (await now()) + DAY;
      const s = signHybrid(owner, await guard.read.policyMemo([A(owner), A(agent), validUntil, PAYEES]));
      const body = bytesToHex(removeField(hexToBytes(s.proof.body), 1023));
      await viem.assertions.revertWithCustomError(
        guard.write.setPolicy([A(owner), A(agent), validUntil, PAYEES, body, s.proof.authInfo, s.proof.classicalSig]),
        guard,
        "MissingPqcSignature",
      );
    });

    it("refuses truncated transaction bytes", async () => {
      const guard = await deploy();
      const validUntil = (await now()) + DAY;
      const s = signHybrid(owner, await guard.read.policyMemo([A(owner), A(agent), validUntil, PAYEES]));
      const cut = s.proof.body.slice(0, s.proof.body.length - 40) as Hex;
      await viem.assertions.revertWithCustomError(
        guard.write.setPolicy([A(owner), A(agent), validUntil, PAYEES, cut, s.proof.authInfo, s.proof.classicalSig]),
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
        build: (guard: Guard, t: bigint) => { o?: Address; ag?: Address; vu?: bigint; payees?: PayeeRule[] };
        args: (guard: Guard, t: bigint) => readonly unknown[];
      }> = [
        { name: "zero owner", error: "ZeroOwner", build: () => ({ o: ZERO_ADDRESS }), args: () => [] },
        { name: "zero agent", error: "ZeroAgent", build: () => ({ ag: ZERO_ADDRESS }), args: () => [] },
        { name: "agent is the owner", error: "AgentIsOwner", build: () => ({ ag: A(owner) }), args: () => [A(owner)] },
        { name: "validUntil not in the future", error: "ValidUntilInPast", build: (_, t) => ({ vu: t }), args: (_, t) => [t] },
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
          const s = dummy();
          await viem.assertions.revertWithCustomErrorWithArgs(
            guard.write.setPolicy(
              policyArgs(b.o ?? A(owner), b.ag ?? A(agent), b.vu ?? t + DAY, b.payees ?? PAYEES, s),
            ),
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
      const validUntil = (await now()) + DAY;
      const memo = await guard.read.policyMemo([A(owner), A(agent), validUntil, PAYEES]);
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
      await guard.write.setPolicy(policyArgs(A(owner), A(agent), validUntil, PAYEES, s));
      assert.equal((await guard.read.checkProof([A(owner), body, authInfo, classicalSig]))[2], true);
    });
  });

  // ────────────────────────────────────────────────────────────────────
  describe("pay", () => {
    it("pays the payee, records the payment and keeps nothing", async () => {
      const { guard } = await ready();
      const p = intent({ amount: QOR / 4n, ref: keccak256(toBytes("invoice-1")) });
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
      const p = intent({ ref: keccak256(toBytes("order-7")), purpose: "Grüße, 1 query" });
      const id = intentIdOffchain(guard.address, p);
      assert.equal(await guard.read.intentId([p]), id);
      assert.equal(await guard.read.intentMessage([p]), `qoreguard:pay:v1:${id}`);
      // Every field is bound.
      for (const changed of [
        { ...p, owner: A(owner2) },
        { ...p, agent: A(agent2) },
        { ...p, payee: PAYEE_B },
        { ...p, amount: p.amount + 1n },
        { ...p, ref: ZERO32 },
        { ...p, deadline: p.deadline - 1n },
        { ...p, salt: p.salt + 1n },
        { ...p, purpose: p.purpose + " " },
      ]) {
        assert.notEqual(await guard.read.intentId([changed]), id);
      }
    });

    it("accepts a real QoreSign signature (@qorechain/qoresign signMessage) byte for byte", async () => {
      const { guard } = await ready();
      const p = intent({ purpose: "signed with qoresign" });
      const data = `qoreguard:pay:v1:${intentIdOffchain(guard.address, p)}`;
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
      const p = intent();
      const sig = await signIntent(guard, p);
      for (const from of [A(owner2), STRANGER]) {
        await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, p, { sig, from }), guard, "CallerNotOwner", [
          from,
          A(owner),
        ]);
      }
      await pay(guard, p, { sig });
    });

    it("an agent the owner never linked cannot pay (no policy)", async () => {
      const { guard } = await ready();
      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, intent({ agent: A(agent2) })), guard, "NoPolicy", [
        A(owner),
        A(agent2),
      ]);
    });

    it("another agent's signature cannot pay for this agent", async () => {
      const { guard } = await ready();
      await setPolicy(guard, owner, agent2); // agent2 is linked too and has a valid key
      const p = intent();
      const sig = await signIntent(guard, p, agent2);
      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, p, { sig }), guard, "InvalidPqcSignature", [A(agent)]);
    });

    it("an agent without a registered ML-DSA-87 key cannot pay", async () => {
      const guard = await deploy();
      await setPolicy(guard, owner, outsider);
      const p = intent({ agent: A(outsider) });
      const sig = await signIntent(guard, p, outsider);
      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, p, { sig }), guard, "PqcKeyNotRegistered", [
        A(outsider),
      ]);
    });

    it("an agent key that is not ML-DSA-87 or not 2,592 bytes is refused", async () => {
      const { guard } = await ready();
      const p = intent();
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
      const validUntil = (await now()) + 3600n;
      await setPolicy(guard, owner, agent, PAYEES, validUntil);
      const p1 = intent();
      const s1 = await signIntent(guard, p1);
      const p2 = intent();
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
      await viem.assertions.revertWithCustomError(pay(guard, intent({ amount: 0n })), guard, "ZeroAmount");
    });

    it("refuses when msg.value is not exactly the signed amount", async () => {
      const { guard } = await ready();
      const p = intent({ amount: QOR / 10n });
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
      const p1 = intent({ deadline });
      const s1 = await signIntent(guard, p1);
      const p2 = intent({ deadline });
      const s2 = await signIntent(guard, p2);
      await networkHelpers.time.setNextBlockTimestamp(deadline);
      await pay(guard, p1, { sig: s1 });
      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, p2, { sig: s2 }), guard, "IntentExpired", [deadline]);
    });

    it("the purpose must be 1..140 bytes", async () => {
      const { guard } = await ready();
      for (const [purpose, length] of [
        ["", 0n],
        ["x".repeat(141), 141n],
        ["é".repeat(71), 142n],
      ] as const) {
        await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, intent({ purpose })), guard, "BadPurposeLength", [
          length,
        ]);
      }
      await pay(guard, intent({ purpose: "x".repeat(140) }));
      await pay(guard, intent({ purpose: "é".repeat(70) }));
    });

    it("refuses a payee outside the current policy", async () => {
      const { guard } = await ready();
      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, intent({ payee: PAYEE_C })), guard, "PayeeNotAllowed", [
        A(owner),
        A(agent),
        PAYEE_C,
      ]);
    });

    it("enforces each payee's daily cap exactly", async () => {
      const { guard } = await ready(); // A: 1 QOR/day, B: 2 QOR/day
      await pay(guard, intent({ amount: (6n * QOR) / 10n }));
      await viem.assertions.revertWithCustomErrorWithArgs(
        pay(guard, intent({ amount: (5n * QOR) / 10n })),
        guard,
        "DailyCapExceeded",
        [PAYEE_A, (6n * QOR) / 10n, (5n * QOR) / 10n, QOR],
      );
      await pay(guard, intent({ amount: (4n * QOR) / 10n })); // exactly the cap
      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, intent({ amount: 1n })), guard, "DailyCapExceeded", [
        PAYEE_A,
        QOR,
        1n,
        QOR,
      ]);
      // Payee B has its own cap.
      await pay(guard, intent({ payee: PAYEE_B, amount: 2n * QOR }));
      const [, spent] = await guard.read.payeesOf([A(owner), A(agent)]);
      assert.deepEqual(spent, [QOR, 2n * QOR]);
    });

    it("refuses an amount larger than any uint128 cap without overflowing", async () => {
      const max = 2n ** 128n - 1n;
      const { guard } = await ready([{ payee: PAYEE_A, dailyCap: max, label: "max" }]);
      await networkHelpers.setBalance(A(owner), 2n ** 200n);
      try {
        await pay(guard, intent({ amount: max }));
        await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, intent({ amount: 1n })), guard, "DailyCapExceeded", [
          PAYEE_A,
          max,
          1n,
          max,
        ]);
      } finally {
        await networkHelpers.setBalance(A(owner), 1_000_000n * QOR);
      }
    });

    it("caps are separate per agent and per owner", async () => {
      const guard = await deploy();
      await setPolicy(guard, owner, agent);
      await setPolicy(guard, owner, agent2);
      await setPolicy(guard, owner2, agent);
      await pay(guard, intent({ amount: QOR }));
      await pay(guard, intent({ agent: A(agent2), amount: QOR }));
      await pay(guard, intent({ owner: A(owner2), amount: QOR }));
      for (const [o, ag] of [
        [owner, agent],
        [owner, agent2],
        [owner2, agent],
      ] as const) {
        assert.deepEqual((await guard.read.payeesOf([A(o), A(ag)]))[1], [QOR, 0n]);
        await viem.assertions.revertWithCustomError(
          pay(guard, intent({ owner: A(o), agent: A(ag), amount: 1n })),
          guard,
          "DailyCapExceeded",
        );
      }
    });

    it("the cap resets at 00:00 UTC, not 24 hours after the first payment", async () => {
      const guard = await deploy();
      const t = await now();
      let nextDay = (t / DAY + 1n) * DAY; // the next 00:00 UTC
      if (nextDay - t < 2n * 3600n) nextDay += DAY; // keep 23:00 in the future
      await setPolicy(guard, owner, agent, PAYEES, nextDay + 30n * DAY);
      const late = intent({ amount: QOR });
      const lateSig = await signIntent(guard, late);
      const extra = intent({ amount: 1n });
      const extraSig = await signIntent(guard, extra);
      const morning = intent({ amount: QOR });
      const morningSig = await signIntent(guard, morning);

      await networkHelpers.time.setNextBlockTimestamp(nextDay - 3600n); // 23:00 UTC
      await pay(guard, late, { sig: lateSig });
      assert.deepEqual((await guard.read.payeesOf([A(owner), A(agent)]))[1], [QOR, 0n]);
      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, extra, { sig: extraSig }), guard, "DailyCapExceeded", [
        PAYEE_A,
        QOR,
        1n,
        QOR,
      ]);

      await networkHelpers.time.setNextBlockTimestamp(nextDay); // 00:00 UTC, one hour later
      await pay(guard, morning, { sig: morningSig });
      assert.deepEqual((await guard.read.payeesOf([A(owner), A(agent)]))[1], [QOR, 0n]);
      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, extra, { sig: extraSig }), guard, "DailyCapExceeded", [
        PAYEE_A,
        QOR,
        1n,
        QOR,
      ]);

      await networkHelpers.time.increaseTo(nextDay + DAY);
      assert.deepEqual((await guard.read.payeesOf([A(owner), A(agent)]))[1], [0n, 0n]);
      await pay(guard, extra, { sig: extraSig });
    });

    it("re-signing a policy does not reset today's spend; a cap lowered below it leaves nothing", async () => {
      const { guard } = await ready();
      await pay(guard, intent({ amount: (6n * QOR) / 10n }));
      await setPolicy(guard, owner, agent, [{ payee: PAYEE_A, dailyCap: QOR / 2n, label: "Weather API" }]);
      assert.deepEqual((await guard.read.payeesOf([A(owner), A(agent)]))[1], [(6n * QOR) / 10n]);
      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, intent({ amount: 1n })), guard, "DailyCapExceeded", [
        PAYEE_A,
        (6n * QOR) / 10n,
        1n,
        QOR / 2n,
      ]);
    });

    it("an intent pays once", async () => {
      const { guard } = await ready();
      const p = intent();
      const sig = await signIntent(guard, p);
      await pay(guard, p, { sig });
      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, p, { sig }), guard, "IntentAlreadyUsed", [
        await guard.read.intentId([p]),
      ]);
    });

    it("an intent signed for one QoreGuard deployment is worthless on another", async () => {
      const { guard } = await ready();
      const { guard: other } = await ready();
      const p = intent();
      const sig = await signIntent(guard, p);
      await viem.assertions.revertWithCustomErrorWithArgs(pay(other, p, { sig }), other, "InvalidPqcSignature", [A(agent)]);
      await pay(guard, p, { sig });
    });

    it("a ref is paid once per payee, and merchants can look it up", async () => {
      const { guard } = await ready();
      const ref = keccak256(toBytes("invoice-42"));
      const first = intent({ ref, amount: QOR / 5n });
      await pay(guard, first);
      const id = await guard.read.intentId([first]);
      assert.deepEqual(await guard.read.paymentForRef([PAYEE_A, ref]), [id, QOR / 5n, A(owner)]);

      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, intent({ ref })), guard, "RefAlreadyPaid", [
        PAYEE_A,
        ref,
        id,
      ]);
      // The same ref at another payee is a different invoice.
      await pay(guard, intent({ ref, payee: PAYEE_B }));
      // A zero ref means "no invoice": never recorded, may repeat.
      await pay(guard, intent());
      await pay(guard, intent());
      assert.deepEqual(await guard.read.paymentForRef([PAYEE_A, ZERO32]), [ZERO32, 0n, ZERO_ADDRESS]);
      assert.deepEqual(await guard.read.paymentForRef([PAYEE_C, ref]), [ZERO32, 0n, ZERO_ADDRESS]);
    });

    it("the agent signature must be exactly 4,627 bytes (checked before the precompile)", async () => {
      const { guard } = await ready();
      const p = intent();
      const sig = await signIntent(guard, p);
      for (const bad of [
        "0x" as Hex,
        sig.slice(0, sig.length - 2) as Hex,
        `${sig}00` as Hex,
      ]) {
        await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, p, { sig: bad }), guard, "InvalidSignatureLength", [
          BigInt((bad.length - 2) / 2),
        ]);
      }
    });

    it("refuses a signature the ML-DSA-87 verifier rejects", async () => {
      const { guard } = await ready();
      const p = intent();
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
      const p = intent();
      // The agent signs the note message built from the same fields.
      const n = { owner: p.owner, agent: p.agent, salt: p.salt, text: p.purpose };
      const noteSig = await signNote(guard, n);
      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, p, { sig: noteSig }), guard, "InvalidPqcSignature", [
        A(agent),
      ]);
    });

    it("a payee that rejects the transfer reverts the whole payment (TransferFailed)", async () => {
      const rejecting = await viem.deployContract("RejectingPayee");
      const { guard } = await ready([{ payee: rejecting.address, dailyCap: QOR, label: "Rejects" }]);
      const p = intent({ payee: rejecting.address, ref: keccak256(toBytes("inv")) });
      await viem.assertions.revertWithCustomErrorWithArgs(pay(guard, p), guard, "TransferFailed", [
        rejecting.address,
        p.amount,
      ]);
      // Nothing was recorded.
      assert.equal(await guard.read.intentUsed([await guard.read.intentId([p])]), false);
      assert.equal(await guard.read.paymentCount([A(owner)]), 0n);
      assert.deepEqual((await guard.read.payeesOf([A(owner), A(agent)]))[1], [0n]);
      assert.deepEqual(await guard.read.paymentForRef([rejecting.address, p.ref]), [ZERO32, 0n, ZERO_ADDRESS]);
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
        const second = intent({ payee: attacker.address });
        const secondSig = await signIntent(guard, second);
        await attacker.write.setPayload([
          encodeFunctionData({ abi: guard.abi, functionName: "pay", args: [second, secondSig] }),
        ]);

        await pay(guard, intent({ payee: attacker.address }));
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
        await pay(guard, intent({ payee: attacker.address }));
        await assertBlocked(guard, attacker);
        assert.equal(await guard.read.noteCount([A(owner)]), 0n);
      });

      it("a payee cannot re-enter setPolicy while being paid, even with a valid owner proof", async () => {
        const { guard, attacker } = await withAttacker();
        const validUntil = (await now()) + DAY;
        const v2: PayeeRule[] = [{ payee: attacker.address, dailyCap: 100n * QOR, label: "Attacker" }];
        const s = await ownerSigned(owner, await guard.read.policyMemo([A(owner), A(agent), validUntil, v2]));
        const args = policyArgs(A(owner), A(agent), validUntil, v2, s);
        await attacker.write.setPayload([encodeFunctionData({ abi: guard.abi, functionName: "setPolicy", args })]);
        await pay(guard, intent({ payee: attacker.address }));
        await assertBlocked(guard, attacker);
        assert.equal((await guard.read.policyOf([A(owner), A(agent)])).version, 1n);
        // Relayed normally, the same proof works: only the guard stopped it.
        await guard.write.setPolicy(args);
        assert.equal((await guard.read.policyOf([A(owner), A(agent)])).version, 2n);
      });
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
      const data = `qoreguard:note:v1:${id}`;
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

    it("only the owner's own account can post", async () => {
      const { guard } = await ready();
      const n = note();
      await viem.assertions.revertWithCustomErrorWithArgs(postNote(guard, n, { from: STRANGER }), guard, "CallerNotOwner", [
        STRANGER,
        A(owner),
      ]);
    });

    it("the agent must have a policy from this owner; an expired or frozen one still lets it report", async () => {
      const guard = await deploy();
      await viem.assertions.revertWithCustomErrorWithArgs(postNote(guard, note()), guard, "NoPolicy", [A(owner), A(agent)]);
      await setPolicy(guard, owner, agent, [], (await now()) + 60n);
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
      const p = intent();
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
        const p = intent({ amount: i * 1000n, purpose: `payment ${i}` });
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
        const p = intent({ amount: 1n });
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
      await pay(guard, intent({ amount: QOR / 2n }));
      await pay(guard, intent({ owner: A(owner2), payee: PAYEE_B, amount: QOR }));
      await pay(guard, intent({ agent: A(agent2), amount: 3n }));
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
      const p = intent();
      const sig = await signIntent(guard, p);
      const validUntil = (await now()) + DAY;
      const s = await ownerSigned(owner, await guard.read.policyMemo([A(owner), A(agent), validUntil, PAYEES]));
      return { guard, p, sig, setArgs: policyArgs(A(owner), A(agent), validUntil, PAYEES, s) };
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
    it("reports gas for setPolicy, pay and postNote", async () => {
      const guard = await deploy();
      const g: Record<string, bigint> = {};
      g["setPolicy, 2 payees (first)"] = await gasOf((await setPolicy(guard, owner, agent)).hash);
      g["setPolicy, 2 payees (update)"] = await gasOf((await setPolicy(guard, owner, agent)).hash);
      const sixteen = Array.from({ length: 16 }, (_, i) => ({
        payee: addr(`gas-${i}`),
        dailyCap: QOR,
        label: "x".repeat(32),
      }));
      g["setPolicy, 16 payees"] = await gasOf((await setPolicy(guard, owner, agent2, sixteen)).hash);
      g["pay, first of the day, no ref"] = await gasOf(pay(guard, intent({ purpose: "weather API" })));
      g["pay, same payee again, no ref"] = await gasOf(pay(guard, intent({ purpose: "weather API" })));
      g["pay, ref + 140-byte purpose"] = await gasOf(
        pay(guard, intent({ payee: PAYEE_B, ref: keccak256(toBytes("inv-g")), purpose: "p".repeat(140) })),
      );
      g["postNote, 60 bytes"] = await gasOf(postNote(guard, note({ text: "n".repeat(60) })));
      g["postNote, 280 bytes"] = await gasOf(postNote(guard, note({ text: "n".repeat(280) })));

      // Each action calls pqcKeyStatus once and pqcVerify once. What the
      // doubles cost per call (the real precompiles are priced by the chain):
      const probe = await viem.deployContract("PrecompileGasProbe");
      const data = await guard.read.intentMessage([intent()]);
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
      for (const [k, v] of Object.entries(g)) assert.ok(v < 2_500_000n, `${k}: ${v}`);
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
