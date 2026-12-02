import { useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { PageHeader } from "../../components/AppBits";
import { CodeBlock, Hash, Icon, ICONS, Note, NotDeployed, Steps, type StepState } from "../../components/Bits";
import { usePageMeta } from "../../components/Meta";
import { OwnerGate, useOwner, useOwnerBasics } from "../../components/Owner";
import { PolicyEditor } from "../../components/PolicyEditor";
import { fetchOwnerChainState, isKeyLive, keyBytes } from "../../lib/agents";
import { qorToEvm, shortAddress } from "../../lib/address";
import { pqcKeyStatus, waitForNativeTx } from "../../lib/chain";
import { BRAND, IS_V2 } from "../../lib/contract";
import { explorerAddress, explorerTx, GUARD, LIMITS, NETWORK, SELECTORS } from "../../lib/config";
import { errorText, formatDateTime, formatQor, fromUnix, parseQor, plural } from "../../lib/format";
import { authenticatorLabel, LinkCodeError, parseLinkCode, type LinkCode } from "../../lib/linkCode";
import { assertAccount, encodeMessages, loadSdk, signAndBroadcast, WalletError } from "../../lib/qorex";

type Phase = "idle" | "wallet" | "including" | "done" | "failed";

export function LinkAgent() {
  usePageMeta("Link an agent", "Give an AI agent a session key on your QoreChain account, with limits the chain enforces, then choose who it may pay.");
  const { owner, readOnly } = useOwner();
  return (
    <>
      <PageHeader
        crumb={
          <>
            <Link to="/app/agents">Agents</Link> / Link an agent
          </>
        }
        title="Link an agent"
        description="Give an AI agent a session key on your account, with limits QoreChain enforces. Then choose who it may pay."
      />
      {!owner || readOnly ? <OwnerGate reason="Connect QoreX with the account your agent will spend from." /> : <LinkFlow owner={owner.address} />}
    </>
  );
}

function StepCard({ n, title, done, children, id }: { n: number; title: string; done?: boolean; children: ReactNode; id?: string }) {
  return (
    <section className="card" id={id} aria-labelledby={`step-${n}`}>
      <div className="card-head plain">
        <h2 className="card-title row" id={`step-${n}`} style={{ gap: 12 }}>
          <span className={`lock-n`} style={done ? { background: "var(--ok)" } : undefined} aria-hidden>
            {done ? <Icon d={ICONS.check} size={15} /> : n}
          </span>
          {title}
          {done && <span className="visually-hidden">(done)</span>}
        </h2>
      </div>
      <div className="card-body stack">{children}</div>
    </section>
  );
}

function LinkFlow({ owner }: { owner: string }) {
  const qc = useQueryClient();
  const [raw, setRaw] = useState("");
  const [perTx, setPerTx] = useState("1");
  const [daily, setDaily] = useState("5");
  const [hours, setHours] = useState(String(LIMITS.defaultExpiryHours));
  const [touched, setTouched] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<{ text: string; code?: string }>();
  const [txHash, setTxHash] = useState<string>();
  const [policySaved, setPolicySaved] = useState(false);
  const ownerEvm = useMemo(() => qorToEvm(owner), [owner]);
  const { balance } = useOwnerBasics({ address: owner, evm: ownerEvm });

  const parsed = useMemo((): { code?: LinkCode; error?: string } => {
    if (!raw.trim()) return {};
    try {
      return { code: parseLinkCode(raw) };
    } catch (err) {
      return { error: err instanceof LinkCodeError ? err.message : errorText(err) };
    }
  }, [raw]);
  const code = parsed.code;
  const ownerMismatch = code && code.owner !== owner;

  // Checks that need the chain: possession proof, the agent's ML-DSA-87 key.
  const checks = useQuery({
    queryKey: ["link-checks", code?.pubkey, code?.agent, owner],
    enabled: !!code && !ownerMismatch,
    queryFn: async () => {
      const { verifyAuthenticatorLinkProof } = await loadSdk();
      const proofOk = verifyAuthenticatorLinkProof({
        chainId: NETWORK.nativeChainId,
        account: owner,
        scheme: "ed25519",
        pubkey: keyBytes(code!.pubkey),
        possessionProof: keyBytes(code!.proof),
      });
      const agentKey = await pqcKeyStatus(code!.agentEvm);
      return { proofOk, agentKey };
    },
  });

  // Watch the account for the key: linking usually happens from the command line.
  const state = useQuery({
    queryKey: ["owner-chain", owner],
    queryFn: () => fetchOwnerChainState(owner),
    enabled: !!code && !ownerMismatch,
    refetchInterval: (q) => (code && !q.state.data?.keys.some((k) => k.pubkeyHex === code.pubkey.slice(2) && isKeyLive(k)) ? 5_000 : 30_000),
  });
  const linkedKey = code ? state.data?.keys.find((k) => k.pubkeyHex === code.pubkey.slice(2) && isKeyLive(k)) : undefined;
  const revokedKey = code ? state.data?.keys.find((k) => k.pubkeyHex === code.pubkey.slice(2) && k.revoked) : undefined;

  const perTxU = parseQor(perTx);
  const dailyU = parseQor(daily);
  const hoursN = Number(hours);
  const errors = {
    perTx: perTxU === undefined ? "A QOR amount, up to 6 decimals." : perTxU === 0n ? "Must be more than 0." : undefined,
    daily:
      dailyU === undefined
        ? "A QOR amount, up to 6 decimals."
        : dailyU === 0n
          ? "Must be more than 0."
          : perTxU !== undefined && perTxU > dailyU
            ? "Cannot be less than the per-payment limit."
            : undefined,
    hours: !Number.isInteger(hoursN) || hoursN < 1 || hoursN > LIMITS.maxExpiryHours ? `Whole hours, 1 to ${LIMITS.maxExpiryHours}.` : undefined,
  };
  const limitsOk = !errors.perTx && !errors.daily && !errors.hours;
  const codeOk = !!code && !ownerMismatch && checks.data?.proofOk === true && !revokedKey;
  const canSign = codeOk && limitsOk && !!GUARD.address && phase !== "wallet" && phase !== "including";
  const expiry = new Date(Date.now() + (Number.isFinite(hoursN) ? hoursN : 0) * 3600_000);
  const cli = `${BRAND.cli} owner link ${code ? raw.trim().replace(/\s+/g, "") : "<link code>"} --per-tx ${perTx || "<QOR>"} --daily ${daily || "<QOR>"} --hours ${hours || "24"}`;
  const linked = phase === "done" || !!linkedKey;

  async function sign() {
    setTouched(true);
    if (!canSign || !code || !GUARD.address || perTxU === undefined || dailyU === undefined) return;
    setError(undefined);
    setPhase("wallet");
    try {
      await assertAccount(owner);
      const { linkAuthenticatorMsgs } = await loadSdk();
      const guard = GUARD.address.toLowerCase();
      const guardRule = {
        id: LIMITS.ruleId,
        enabled: true,
        perTxLimit: perTxU.toString(),
        dailyLimit: dailyU.toString(),
        allowedDenoms: [NETWORK.denom],
        // v2: the session key may call only pay; notes and approval requests use the agent's own window.
        allowedEvmCalls: IS_V2 ? [`${guard}/${SELECTORS.pay}`] : [`${guard}/${SELECTORS.pay}`, `${guard}/${SELECTORS.postNote}`],
        denomLimits: [],
      };
      // MsgUpdateSpendingRules replaces the account's rules wholesale: keep the others, Purser's first
      // (the chain applies the first enabled rule to agent keys).
      const others = (state.data?.rules ?? [])
        .filter((r) => r.id !== LIMITS.ruleId)
        .map((r) => ({
          id: r.id,
          enabled: r.enabled,
          perTxLimit: r.perTxLimit.toString(),
          dailyLimit: r.dailyLimit.toString(),
          allowedDenoms: r.allowedDenoms,
          allowedEvmCalls: r.allowedEvmCalls,
          denomLimits: [],
        }));
      const msgs = linkAuthenticatorMsgs({
        owner,
        chainId: NETWORK.nativeChainId,
        scheme: "ed25519",
        pubkey: keyBytes(code.pubkey),
        possessionProof: keyBytes(code.proof),
        permissions: ["evm"],
        expiryUnix: Math.floor(Date.now() / 1000) + hoursN * 3600,
        label: authenticatorLabel(code.agentEvm, code.label),
        spendingRules: [guardRule, ...others],
      });
      const encoded = await encodeMessages(msgs);
      const res = await signAndBroadcast(encoded, "purser: link agent", 600_000);
      setTxHash(res.txHash);
      setPhase("including");
      const tx = await waitForNativeTx(res.txHash, 60_000);
      if (tx.code !== 0) throw new WalletError("TX_FAILED", `QoreChain refused the link (code ${tx.code}): ${tx.log}`);
      setPhase("done");
      void qc.invalidateQueries({ queryKey: ["owner-chain", owner] });
    } catch (err) {
      setPhase("failed");
      setError({ text: errorText(err), code: err instanceof WalletError ? err.code : undefined });
    }
  }

  const stepIdx = phase === "done" ? 2 : phase === "including" ? 1 : 0;
  const stepState = (i: number): StepState => (phase === "failed" && i === stepIdx ? "failed" : i < stepIdx ? "done" : i === stepIdx && phase !== "idle" ? "active" : "pending");

  return (
    <div className="detail-grid">
      <div className="stack-lg">
        <Note tone="brand">
          <strong>Linking is done with one command, for now</strong>
          <span>
            Current QoreX builds keep spending rules inside the wallet and refuse to sign them for a website (“managed by the wallet itself”). So you link
            the agent’s session key with the command shown in step 3. Choosing who the agent may pay, and messaging it, are signed in QoreX right here:
            that path is verified with a real QoreX wallet.
          </span>
        </Note>
        <NotDeployed what="Linking needs its address: the agent’s session key is allowed to call only the Purser contract." />

        <StepCard n={1} title="Paste the agent’s link code" done={codeOk}>
          <div className="field">
            <label htmlFor="link-code">Link code</label>
            <textarea
              id="link-code"
              className="input mono"
              rows={3}
              placeholder="pr1:…"
              value={raw}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={!!parsed.error || !!ownerMismatch}
              aria-describedby="link-code-hint"
              onChange={(e) => setRaw(e.target.value)}
            />
            {parsed.error ? (
              <span className="error">{parsed.error}</span>
            ) : (
              <span className="hint" id="link-code-hint">
                On the agent’s machine, run <code>{BRAND.cli} link-code</code>. The code holds no secret: it names the agent and proves it holds its
                session key.
              </span>
            )}
          </div>
          {code && ownerMismatch && (
            <Note tone="bad" role="alert">
              This code was made for {shortAddress(code.owner, 12, 6)}, but QoreX is connected as {shortAddress(owner, 12, 6)}. Switch QoreX to that
              account, or make a new code with <code>{BRAND.cli} init --owner {owner}</code>.
            </Note>
          )}
          {code && !ownerMismatch && (
            <dl className="kv">
              <dt>Agent</dt>
              <dd className="strong">{code.label || "Unnamed agent"}</dd>
              <dt>Agent identity</dt>
              <dd>
                <Hash value={code.agent} href={explorerAddress(code.agent)} short />
              </dd>
              <dt>Session key</dt>
              <dd>
                <Hash value={code.pubkey.slice(2)} short /> <span className="tag">ed25519</span>
              </dd>
              <dt>Possession proof</dt>
              <dd>
                {checks.isLoading ? (
                  <span className="muted">Checking…</span>
                ) : checks.data?.proofOk ? (
                  <span className="ok-text strong">Valid: the agent holds this key</span>
                ) : checks.data ? (
                  <span className="bad-text strong">Invalid for this account. Make a fresh code.</span>
                ) : (
                  <span className="muted">Could not check</span>
                )}
              </dd>
              <dt>Agent’s ML-DSA-87 key</dt>
              <dd>
                {checks.data ? (
                  checks.data.agentKey.registered ? (
                    <span className="ok-text strong">Registered on QoreChain</span>
                  ) : (
                    <span className="warn-text strong">
                      Not registered yet: run <code>{BRAND.cli} register</code> on the agent’s machine before it pays
                    </span>
                  )
                ) : (
                  <span className="muted">{checks.isLoading ? "Checking…" : "Unknown"}</span>
                )}
              </dd>
            </dl>
          )}
          {revokedKey && <Note tone="bad">You revoked this session key earlier. Make a new code on the agent’s machine to link a fresh key.</Note>}
          {checks.isError && <Note tone="bad">Could not check the code against QoreChain: {errorText(checks.error)}</Note>}
        </StepCard>

        <StepCard n={2} title="Choose the chain limits" done={codeOk && limitsOk && linked}>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="per-tx">Per payment</label>
              <div className="input-group">
                <input id="per-tx" className="input num" inputMode="decimal" value={perTx} onChange={(e) => setPerTx(e.target.value)} aria-invalid={touched && !!errors.perTx} disabled={linked} />
                <span className="affix">QOR</span>
              </div>
              {errors.perTx ? <span className="error">{errors.perTx}</span> : <span className="hint">Largest single payment</span>}
            </div>
            <div className="field">
              <label htmlFor="daily">Per day</label>
              <div className="input-group">
                <input id="daily" className="input num" inputMode="decimal" value={daily} onChange={(e) => setDaily(e.target.value)} aria-invalid={touched && !!errors.daily} disabled={linked} />
                <span className="affix">QOR</span>
              </div>
              {errors.daily ? <span className="error">{errors.daily}</span> : <span className="hint">Total per UTC day</span>}
            </div>
            <div className="field">
              <label htmlFor="hours">Key expires after</label>
              <div className="input-group">
                <input id="hours" className="input num" inputMode="numeric" value={hours} onChange={(e) => setHours(e.target.value)} aria-invalid={touched && !!errors.hours} disabled={linked} />
                <span className="affix">hours</span>
              </div>
              {errors.hours ? <span className="error">{errors.hours}</span> : <span className="hint">1 to {LIMITS.maxExpiryHours}</span>}
            </div>
          </div>
          <p className="xs muted">
            These limits apply to every agent key on your account: QoreChain keeps one spending rule, “{LIMITS.ruleId}”, for all of them.
            {balance.data !== undefined && ` Your balance: ${formatQor(balance.data, { maxDecimals: 3 })}.`}
          </p>
        </StepCard>

        <StepCard n={3} title="Link the session key" done={linked} id="link">
          {linked ? (
            <Note tone="ok" role="status">
              <strong>{code?.label || "Your agent"} is linked.</strong>
              <span>
                {linkedKey
                  ? `Its session key can call Purser from your account until ${formatDateTime(fromUnix(linkedKey.expiryUnix))}.`
                  : `Its session key can call Purser from your account until ${formatDateTime(expiry)}.`}{" "}
                {txHash && (
                  <a href={explorerTx(txHash)} target="_blank" rel="noreferrer">
                    View transaction
                  </a>
                )}
              </span>
            </Note>
          ) : (
            <>
              <p className="muted">
                Run this on a machine with your owner key in <code>{BRAND.ownerMnemonicEnv}</code> (testnet owners). It links exactly this key with the
                limits above.
              </p>
              <CodeBlock code={cli} label="Link command" />
              {codeOk && limitsOk && (
                <div className="row small muted" aria-live="polite">
                  <span className="spinner" aria-hidden /> Watching your account for the key. This page moves on by itself once it is linked.
                </div>
              )}
              <details>
                <summary className="small strong" style={{ cursor: "pointer", color: "var(--link)" }}>
                  Or try signing in QoreX
                </summary>
                <div className="stack" style={{ marginTop: 12 }}>
                  <p className="small muted">Newer QoreX builds may sign it: two messages in one transaction, the spending rule and the session key.</p>
                  {phase !== "idle" && (
                    <Steps
                      steps={[
                        { title: "Approve in QoreX", state: stepState(0) },
                        {
                          title: "Included on QoreChain",
                          detail: txHash ? (
                            <a href={explorerTx(txHash)} target="_blank" rel="noreferrer">
                              {txHash.slice(0, 16)}…
                            </a>
                          ) : undefined,
                          state: stepState(1),
                        },
                      ]}
                    />
                  )}
                  <span>
                    <button className="btn secondary" onClick={() => void sign()} disabled={!canSign}>
                      {(phase === "wallet" || phase === "including") && <span className="spinner" aria-hidden />}
                      {phase === "wallet" ? "Waiting for QoreX…" : phase === "including" ? "Waiting for the chain…" : "Link agent in QoreX"}
                    </button>
                  </span>
                  {error && (
                    <Note tone="bad" role="alert">
                      <span>{error.text}</span>
                      {error.code === "INSUFFICIENT_FUNDS" ? (
                        <a href={NETWORK.faucet} target="_blank" rel="noreferrer">
                          Get free test QOR from the faucet
                        </a>
                      ) : (
                        error.code !== "REJECTED" && error.code !== "WRONG_ACCOUNT" && <span className="xs">Use the command above instead.</span>
                      )}
                    </Note>
                  )}
                </div>
              </details>
            </>
          )}
        </StepCard>

        <StepCard n={4} title="Choose who the agent may pay" done={policySaved}>
          {linked && code ? (
            <>
              <p className="muted">Until you sign a payee policy, the contract refuses every payment from this agent. Add the services it may pay and a daily cap for each.</p>
              <PolicyEditor owner={owner} ownerEvm={ownerEvm} agent={code.agentEvm} current={[]} onSaved={() => setPolicySaved(true)} />
              {policySaved && (
                <div className="row">
                  <Link className="btn" to={`/app/agent/${code.agentEvm}`}>
                    Open the agent
                  </Link>
                  <Link className="btn secondary" to="/app">
                    Go to the overview
                  </Link>
                </div>
              )}
            </>
          ) : (
            <p className="small muted">Available once the session key is linked.</p>
          )}
        </StepCard>
      </div>

      <aside className="card card-pad stack sticky" aria-labelledby="summary-title">
        <h2 className="card-title" id="summary-title">
          What your agent will be able to do
        </h2>
        {code && !ownerMismatch && limitsOk ? (
          <ul className="checks">
            <Check pass title={`Pay up to ${formatQor(perTxU!)} at a time`} detail={`and ${formatQor(dailyU!)} per UTC day in total, from your account`} />
            <Check pass title="Call only the Purser contract" detail="its pay and postNote functions; no other contract" />
            <Check pass title="Pay only payees you sign for" detail="you choose them in step 4, each with a daily cap" />
            <Check pass title={`Until ${formatDateTime(expiry)}`} detail={`${plural(hoursN, "hour")} from now, or until you revoke it`} />
            <Check note title="Plain transfers stay inside these caps" detail="QoreChain still lets a session key send value without calling a contract, bounded by the same caps and expiry. Alerts flags each one." />
            <Check title="Never change its own limits" detail="only you, the account owner, can" />
          </ul>
        ) : (
          <p className="small muted">{code && ownerMismatch ? "The code is for another account." : "Paste a valid link code and set the limits to see a plain summary before you link."}</p>
        )}
        <div className="xs muted">
          Need the code? <Link to="/mcp">Install the MCP server</Link> first.
        </div>
      </aside>
    </div>
  );
}

function Check({ title, detail, pass, note }: { title: string; detail: string; pass?: boolean; note?: boolean }) {
  return (
    <li className={pass ? "pass" : note ? "info" : "cannot"}>
      <span className="tick" aria-hidden>
        {pass ? "✓" : note ? "i" : "✕"}
      </span>
      <div>
        <div className="check-title">{title}</div>
        <div className="check-detail">{detail}</div>
      </div>
    </li>
  );
}
