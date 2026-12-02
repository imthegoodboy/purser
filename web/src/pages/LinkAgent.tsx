import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Hash, Note, NotDeployed, Steps, type StepState } from "../components/Bits";
import { OwnerGate, useOwner, useOwnerBasics } from "../components/Owner";
import { PolicyEditor } from "../components/PolicyEditor";
import { CliFallback } from "../components/Revoke";
import { fetchOwnerChainState, keyBytes } from "../lib/agents";
import { qorToEvm, shortAddress } from "../lib/address";
import { pqcKeyStatus, waitForNativeTx } from "../lib/chain";
import { explorerAddress, explorerTx, GUARD, LIMITS, NETWORK, SELECTORS } from "../lib/config";
import { errorText, formatDateTime, formatQor, parseQor, plural } from "../lib/format";
import { authenticatorLabel, LinkCodeError, parseLinkCode, type LinkCode } from "../lib/linkCode";
import { assertAccount, encodeMessages, loadSdk, signAndBroadcast, WalletError } from "../lib/qorex";

type Phase = "idle" | "wallet" | "including" | "done" | "failed";

export function LinkAgent() {
  const { owner, readOnly } = useOwner();
  return (
    <div className="wrap page">
      <header className="page-head">
        <div className="crumbs">
          <Link to="/app">Console</Link>
          <span aria-hidden>/</span>
          <span>Link an agent</span>
        </div>
        <h1 className="title">Link an agent</h1>
        <p className="muted">Give an AI agent a session key on your account, with limits QoreChain enforces. Then choose who it may pay.</p>
      </header>
      {!owner || readOnly ? <OwnerGate reason="Connect QoreX with the account your agent will spend from." /> : <LinkFlow owner={owner.address} />}
    </div>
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

  // Checks that need the chain: possession proof, the agent's ML-DSA-87 key, keys already on the account.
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
      const [agentKey, state] = await Promise.all([pqcKeyStatus(code!.agentEvm), fetchOwnerChainState(owner)]);
      const existing = state.keys.find((k) => k.pubkeyHex === code!.pubkey.slice(2));
      return { proofOk, agentKey, state, existing };
    },
  });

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
  const chainOk = checks.data?.proofOk === true && !(checks.data.existing && !checks.data.existing.revoked);
  const canSign = !!code && !ownerMismatch && limitsOk && chainOk && !!GUARD.address && phase !== "wallet" && phase !== "including";
  const expiry = new Date(Date.now() + (Number.isFinite(hoursN) ? hoursN : 0) * 3600_000);
  const cli = code ? `qoreguard owner link ${raw.trim()} --per-tx ${perTx || "<QOR>"} --daily ${daily || "<QOR>"} --hours ${hours || "24"}` : "";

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
        allowedEvmCalls: [`${guard}/${SELECTORS.pay}`, `${guard}/${SELECTORS.postNote}`],
        denomLimits: [],
      };
      // MsgUpdateSpendingRules replaces the account's rules wholesale: keep the others, QoreGuard's first
      // (the chain applies the first enabled rule to agent keys).
      const others = (checks.data?.state.rules ?? [])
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
      const res = await signAndBroadcast(encoded, "qoreguard: link agent", 600_000);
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

  if (phase === "done" && code) {
    return (
      <div className="app-grid">
        <div className="stack-lg">
          <Note tone="ok" role="status">
            <strong>{code.label || "Your agent"} is linked.</strong>
            <span>
              Its session key can call QoreGuard from your account until {formatDateTime(expiry)}.{" "}
              {txHash && (
                <a href={explorerTx(txHash)} target="_blank" rel="noreferrer">
                  View transaction
                </a>
              )}
            </span>
          </Note>
          <section className="card form-card">
            <h2>
              <span className={`n ${policySaved ? "done" : ""}`}>3</span>
              Choose who the agent may pay
            </h2>
            <p className="small muted">
              Until you sign a payee policy, the contract refuses every payment from this agent. Add the services it may pay and a daily cap
              for each.
            </p>
            <PolicyEditor
              owner={owner}
              ownerEvm={ownerEvm}
              agent={code.agentEvm}
              current={[]}
              onSaved={() => setPolicySaved(true)}
            />
          </section>
          {policySaved && (
            <p className="row">
              <Link className="btn" to="/app">
                Go to the console
              </Link>
              <Link className="btn secondary" to={`/app/agent/${code.agentEvm}`}>
                Agent page
              </Link>
            </p>
          )}
        </div>
        <aside className="card stack sticky">
          <h2 className="card-title">Next, on your agent’s machine</h2>
          <p className="small muted">
            Ask your agent to run <code>guard_status</code>. It should show the limits and payees you just set. Then try a payment with{" "}
            <code>pay</code>.
          </p>
          <Link className="small" to="/mcp">
            MCP tools and example prompts
          </Link>
        </aside>
      </div>
    );
  }

  return (
    <div className="app-grid">
      <div className="stack-lg">
        <NotDeployed what="Linking needs its address: the agent’s session key is allowed to call only QoreGuard." />
        <section className="card form-card">
          <h2>
            <span className={`n ${code && !ownerMismatch ? "done" : ""}`}>1</span>
            Paste the link code
          </h2>
          <div className="field">
            <label htmlFor="link-code">Link code from your agent</label>
            <textarea
              id="link-code"
              className="input mono"
              rows={4}
              placeholder="qg1:…"
              value={raw}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={!!parsed.error || !!ownerMismatch}
              aria-describedby="link-code-hint"
              onChange={(e) => setRaw(e.target.value)}
            />
            <span className="hint" id="link-code-hint">
              On the agent’s machine, run <code>qoreguard link-code</code> (see the <Link to="/mcp">install guide</Link>). The code holds no
              secret: it names the agent and proves it holds its session key.
            </span>
            {parsed.error && <span className="error">{parsed.error}</span>}
          </div>
          {code && ownerMismatch && (
            <Note tone="bad" role="alert">
              This code was made for {shortAddress(code.owner, 12, 6)}, but QoreX is connected as {shortAddress(owner, 12, 6)}. Switch QoreX to
              that account, or create a new code with <code>qoreguard link-code --owner {owner}</code>.
            </Note>
          )}
          {code && !ownerMismatch && (
            <dl className="kv">
              <dt>Agent</dt>
              <dd>{code.label || "Unnamed agent"}</dd>
              <dt>Agent identity</dt>
              <dd>
                <Hash value={code.agent} href={explorerAddress(code.agent)} />
              </dd>
              <dt>Session key</dt>
              <dd>
                <Hash value={code.pubkey.slice(2)} short /> <span className="tag">ed25519</span>
              </dd>
              <dt>Possession proof</dt>
              <dd>
                {checks.isLoading ? (
                  <span className="faint">Checking…</span>
                ) : checks.data?.proofOk ? (
                  <span style={{ color: "var(--ok)", fontWeight: 600 }}>Valid: the agent holds this key</span>
                ) : checks.data ? (
                  <span style={{ color: "var(--bad)", fontWeight: 600 }}>Invalid for this account. Create a fresh code.</span>
                ) : (
                  <span className="faint">Could not check</span>
                )}
              </dd>
              <dt>Agent’s ML-DSA-87 key</dt>
              <dd>
                {checks.data ? (
                  checks.data.agentKey.registered ? (
                    <span style={{ color: "var(--ok)", fontWeight: 600 }}>Registered</span>
                  ) : (
                    <span style={{ color: "var(--warn)", fontWeight: 600 }}>
                      Not registered yet: run <code>qoreguard register</code> on the agent’s machine before it pays
                    </span>
                  )
                ) : (
                  <span className="faint">{checks.isLoading ? "Checking…" : "Unknown"}</span>
                )}
              </dd>
            </dl>
          )}
          {checks.data?.existing && !checks.data.existing.revoked && (
            <Note tone="warn">This session key is already linked to your account. Revoke it in the console first if you want to change its limits.</Note>
          )}
          {checks.isError && <Note tone="bad">Could not check the code against QoreChain: {errorText(checks.error)}</Note>}
        </section>

        <section className="card form-card">
          <h2>
            <span className="n">2</span>
            Set the chain limits
          </h2>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="per-tx">Per payment</label>
              <div className="input-affix">
                <input id="per-tx" className="input num" inputMode="decimal" value={perTx} onChange={(e) => setPerTx(e.target.value)} aria-invalid={touched && !!errors.perTx} />
                <span className="affix">QOR</span>
              </div>
              {errors.perTx ? <span className="error">{errors.perTx}</span> : <span className="hint">Largest single payment</span>}
            </div>
            <div className="field">
              <label htmlFor="daily">Per day</label>
              <div className="input-affix">
                <input id="daily" className="input num" inputMode="decimal" value={daily} onChange={(e) => setDaily(e.target.value)} aria-invalid={touched && !!errors.daily} />
                <span className="affix">QOR</span>
              </div>
              {errors.daily ? <span className="error">{errors.daily}</span> : <span className="hint">Total per UTC day</span>}
            </div>
            <div className="field">
              <label htmlFor="hours">Key expires after</label>
              <div className="input-affix">
                <input id="hours" className="input num" inputMode="numeric" value={hours} onChange={(e) => setHours(e.target.value)} aria-invalid={touched && !!errors.hours} />
                <span className="affix">hours</span>
              </div>
              {errors.hours ? <span className="error">{errors.hours}</span> : <span className="hint">1 to {LIMITS.maxExpiryHours}</span>}
            </div>
          </div>
          <p className="xs faint">
            These limits apply to every agent key on your account: QoreChain keeps one spending rule, “{LIMITS.ruleId}”, for all of them.
            {balance.data !== undefined && ` Your balance: ${formatQor(balance.data, { maxDecimals: 3 })}.`}
          </p>
        </section>
      </div>

      <aside className="card stack sticky" aria-labelledby="summary-title">
        <h2 className="card-title" id="summary-title">
          What your agent will be able to do
        </h2>
        {code && !ownerMismatch && limitsOk ? (
          <>
            <ul className="checks">
              <Check pass title={`Pay up to ${formatQor(perTxU!)} at a time`} detail={`and ${formatQor(dailyU!)} per UTC day in total, from your account`} />
              <Check pass title="Call only the QoreGuard contract" detail="its pay and postNote functions; no other contract" />
              <Check pass title="Pay through QoreGuard only payees you sign for" detail="you choose them in the next step, each with a daily cap" />
              <Check pass title={`Until ${formatDateTime(expiry)}`} detail={`${plural(hoursN, "hour")} from now, or until you revoke it`} />
              <Check note title="Plain transfers stay inside these caps" detail="the chain still lets a session key send value without calling a contract, bounded by the same caps and expiry" />
              <Check title="Never change its own limits" detail="only you, the account owner, can" />
            </ul>
            <div className="divider" />
            <Steps
              steps={[
                { title: "Approve in QoreX", detail: "Two messages in one transaction: the spending rule and the session key.", state: stepState(0) },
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
            <Note tone="warn">
              <span>
                Current QoreX builds keep spending rules inside the wallet and refuse to sign them for a website. If QoreX refuses, link the
                agent with the QoreGuard command line (the exact command appears below), then come back here: the payee policy and your
                messages to the agent are signed in QoreX.
              </span>
            </Note>
            <button className="btn block" onClick={() => void sign()} disabled={!canSign}>
              {(phase === "wallet" || phase === "including") && <span className="spinner" aria-hidden />}
              {phase === "wallet" ? "Waiting for QoreX…" : phase === "including" ? "Waiting for the chain…" : "Link agent in QoreX"}
            </button>
            {!GUARD.address && <span className="xs faint">Available once the QoreGuard contract is deployed.</span>}
            {error && (
              <Note tone="bad" role="alert">
                <span>{error.text}</span>
                {error.code === "INSUFFICIENT_FUNDS" && (
                  <a href={NETWORK.faucet} target="_blank" rel="noreferrer">
                    Get free test QOR from the faucet
                  </a>
                )}
                {error.code !== "REJECTED" && error.code !== "WRONG_ACCOUNT" && error.code !== "INSUFFICIENT_FUNDS" && (
                  <CliFallback command={cli}>
                    If QoreX cannot show this kind of transaction, link the agent from the QoreGuard command line instead:
                  </CliFallback>
                )}
              </Note>
            )}
          </>
        ) : (
          <p className="small muted">
            {code && ownerMismatch ? "The code is for another account." : "Paste a valid link code and set the limits to see a plain summary before you sign."}
          </p>
        )}
      </aside>
    </div>
  );
}

function Check({ title, detail, pass, note }: { title: string; detail: string; pass?: boolean; note?: boolean }) {
  return (
    <li className={`check ${pass ? "pass" : note ? "info" : "cannot"}`}>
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
