import { useMemo, useState } from "react";
import type { Address } from "viem";
import { parseParty } from "../lib/address";
import { nativeBalance, pqcKeyStatus, waitForNativeTx } from "../lib/chain";
import { explorerTx, GUARD, LIMITS, MEMO, NETWORK } from "../lib/config";
import { contractErrorText } from "../lib/errors";
import { byteLength, errorText, formatDate, formatQor, fromUnix, parseQor, qorInput, uqorToWei, weiToUqor } from "../lib/format";
import { TERM_FIELDS } from "../lib/contract";
import { GUARD_V2, policyMemo, RELAY_WINDOW_S, type PayeeRule, type Policy, type PolicyTerms } from "../lib/guard";
import { assertAccount, signMemo, WalletError } from "../lib/qorex";
import { relayerHealth, relayPolicy, RelayError, type RelayResult } from "../lib/relayClient";
import { Icon, ICONS, Note, Steps, type StepState } from "./Bits";

interface Row {
  id: number;
  address: string;
  label: string;
  cap: string;
}

type Phase = "idle" | "checking" | "memo" | "wallet" | "including" | "relaying" | "done" | "failed";

interface RunState {
  phase: Phase;
  failedAt?: Phase;
  error?: string;
  code?: string;
  txHash?: string;
  result?: RelayResult;
}

let nextId = 1;
const emptyRow = (): Row => ({ id: nextId++, address: "", label: "", cap: "" });

/** Local date (yyyy-mm-dd) for an <input type="date">. */
const dateInput = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** The end of that local day, unix seconds. */
const endOfDay = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return Math.floor(new Date(y, m - 1, d, 23, 59, 59).getTime() / 1000);
};

const MIN_FEE_BALANCE = 50_000n;

/** An optional QOR amount: "" is 0 (no limit). */
const optionalQor = (s: string): { value?: bigint; error?: string } => {
  if (!s.trim()) return { value: 0n };
  const v = parseQor(s);
  if (v === undefined) return { error: "A QOR amount, up to 6 decimals." };
  return { value: v };
};

export function PolicyEditor({
  owner,
  ownerEvm,
  agent,
  current,
  currentPolicy,
  currentValidUntil,
  onSaved,
  readOnly,
}: {
  owner: string;
  ownerEvm: Address;
  agent: Address;
  current: PayeeRule[];
  currentPolicy?: Policy;
  currentValidUntil?: bigint;
  onSaved: (r: RelayResult) => void;
  readOnly?: boolean;
}) {
  const [rows, setRows] = useState<Row[]>(() =>
    current.length ? current.map((p) => ({ id: nextId++, address: p.payee, label: p.label, cap: qorInput(weiToUqor(p.dailyCap)) })) : [emptyRow()],
  );
  const prevUntil = currentPolicy?.validUntil ?? currentValidUntil;
  const defaultUntil = prevUntil && Number(prevUntil) * 1000 > Date.now() ? fromUnix(prevUntil) : new Date(Date.now() + 30 * 86_400_000);
  const [until, setUntil] = useState(dateInput(defaultUntil));
  const [agentCap, setAgentCap] = useState(currentPolicy?.agentDailyCap ? qorInput(weiToUqor(currentPolicy.agentDailyCap)) : "");
  const [budget, setBudget] = useState(currentPolicy?.budget ? qorInput(weiToUqor(currentPolicy.budget)) : "");
  const [approveAbove, setApproveAbove] = useState(currentPolicy?.approvalAbove ? qorInput(weiToUqor(currentPolicy.approvalAbove)) : "");
  const [maxPerDay, setMaxPerDay] = useState(currentPolicy?.maxPaymentsPerDay ? currentPolicy.maxPaymentsPerDay.toString() : "");
  const [touched, setTouched] = useState(false);
  const [run, setRun] = useState<RunState>({ phase: "idle" });
  const [signed, setSigned] = useState<{ txHash: string; payees: PayeeRule[]; terms: PolicyTerms }>();

  const checked = useMemo(() => {
    const seen = new Set<string>();
    return rows.map((r) => {
      const errors: { address?: string; label?: string; cap?: string } = {};
      const party = parseParty(r.address);
      if (!r.address.trim()) errors.address = "Enter the payee’s address.";
      else if (!party) errors.address = "Not a 0x or qor1 address.";
      else if (party.evm === ownerEvm) errors.address = "This is your own address.";
      else if (party.evm === agent) errors.address = "A payee cannot be the agent itself.";
      else if (GUARD.address && party.evm === GUARD.address) errors.address = "This is the Purser contract itself.";
      else if (seen.has(party.evm)) errors.address = "This payee is listed twice.";
      if (party) seen.add(party.evm);
      const lb = byteLength(r.label.trim());
      if (lb === 0) errors.label = "Give the payee a name.";
      else if (lb > LIMITS.maxLabelBytes) errors.label = `At most ${LIMITS.maxLabelBytes} bytes (${lb} now).`;
      const cap = parseQor(r.cap);
      if (!r.cap.trim()) errors.cap = "Enter a daily cap.";
      else if (cap === undefined) errors.cap = "A QOR amount, up to 6 decimals.";
      else if (cap === 0n) errors.cap = "Must be more than 0.";
      return { row: r, party, cap, errors, ok: Object.keys(errors).length === 0 };
    });
  }, [rows, ownerEvm, agent]);

  const validUntil = until ? endOfDay(until) : 0;
  const untilError = !until ? "Choose an end date." : validUntil <= Date.now() / 1000 ? "Choose a date in the future." : undefined;
  const has = (f: string) => GUARD_V2 && TERM_FIELDS.has(f);
  const agentCapParsed = optionalQor(agentCap);
  const budgetParsed = optionalQor(budget);
  const approveParsed = optionalQor(approveAbove);
  const maxPerDayError = maxPerDay.trim() && !/^d{1,6}$/.test(maxPerDay.trim()) ? "A whole number of payments." : undefined;
  const termsOk =
    (!has("agentDailyCap") || !agentCapParsed.error) && (!has("budget") || !budgetParsed.error) && (!has("approvalAbove") || !approveParsed.error) && (!has("maxPaymentsPerDay") || !maxPerDayError);
  const formOk = checked.every((c) => c.ok) && !untilError && termsOk;
  const busy = !["idle", "done", "failed"].includes(run.phase);

  const payees: PayeeRule[] = checked.filter((c) => c.ok).map((c) => ({ payee: c.party!.evm, label: c.row.label.trim(), dailyCap: uqorToWei(c.cap!) }));
  const agentCapU = has("agentDailyCap") ? (agentCapParsed.value ?? 0n) : 0n;
  const budgetU = has("budget") ? (budgetParsed.value ?? 0n) : 0n;
  const approveU = has("approvalAbove") ? (approveParsed.value ?? 0n) : 0n;
  const maxPerDayN = has("maxPaymentsPerDay") && maxPerDay.trim() && !maxPerDayError ? BigInt(maxPerDay.trim()) : 0n;

  const update = (id: number, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  async function relay(txHash: string, p: PayeeRule[], terms: PolicyTerms) {
    setRun({ phase: "relaying", txHash });
    try {
      const result = await relayPolicy({ owner: ownerEvm, agent, terms, payees: p, txHash });
      setRun({ phase: "done", txHash, result });
      setSigned(undefined);
      onSaved(result);
    } catch (err) {
      const code = err instanceof RelayError ? err.code : undefined;
      setRun({ phase: "failed", failedAt: "relaying", txHash, error: contractErrorText(code) ?? errorText(err), code });
    }
  }

  async function save() {
    setTouched(true);
    if (!formOk || !GUARD.address) return;
    const now = Math.floor(Date.now() / 1000);
    const terms: PolicyTerms = { validUntil: BigInt(validUntil), relayBy: BigInt(now + RELAY_WINDOW_S), agentDailyCap: uqorToWei(agentCapU), budget: uqorToWei(budgetU), maxPaymentsPerDay: maxPerDayN, approvalAbove: uqorToWei(approveU) };
    const p = payees;
    setRun({ phase: "checking" });
    try {
      await assertAccount(owner);
      const [key, balance, health] = await Promise.all([pqcKeyStatus(ownerEvm), nativeBalance(owner), relayerHealth()]);
      if (!key.registered) throw new WalletError("UNKNOWN", "Your account has no ML-DSA-87 key registered yet. Finish QoreX’s post-quantum setup first.");
      if (balance < MIN_FEE_BALANCE) throw new WalletError("INSUFFICIENT_FUNDS", `Your wallet holds ${formatQor(balance)}; signing needs a little test QOR for the network fee.`);
      if (!health.ok) throw new Error(`The Purser relayer is unavailable right now (${health.message ?? "no answer"}). Nothing was signed.`);
    } catch (err) {
      setRun({ phase: "failed", failedAt: "checking", error: errorText(err), code: err instanceof WalletError ? err.code : undefined });
      return;
    }
    let memo: string;
    try {
      setRun({ phase: "memo" });
      memo = await policyMemo(ownerEvm, agent, terms, p);
      if (!memo.startsWith(MEMO.policy)) throw new Error("The contract returned an unexpected memo.");
    } catch (err) {
      setRun({ phase: "failed", failedAt: "memo", error: `The contract could not prepare this policy: ${contractErrorText(errorText(err)) ?? errorText(err)}` });
      return;
    }
    let txHash: string;
    try {
      setRun({ phase: "wallet" });
      ({ txHash } = await signMemo(owner, memo));
    } catch (err) {
      setRun({ phase: "failed", failedAt: "wallet", error: errorText(err), code: err instanceof WalletError ? err.code : undefined });
      return;
    }
    setSigned({ txHash, payees: p, terms });
    try {
      setRun({ phase: "including", txHash });
      const tx = await waitForNativeTx(txHash, 60_000);
      if (tx.code !== 0) throw new Error(`QoreChain refused the signed transaction (code ${tx.code}).`);
    } catch (err) {
      setRun({ phase: "failed", failedAt: "including", txHash, error: errorText(err) });
      return;
    }
    await relay(txHash, p, terms);
  }

  const order: Phase[] = ["memo", "wallet", "including", "relaying"];
  const at = run.phase === "failed" ? run.failedAt! : run.phase === "checking" ? "memo" : run.phase;
  const idx = run.phase === "done" ? order.length : order.indexOf(at);
  const stepState = (i: number): StepState => (run.phase === "failed" && i === idx ? "failed" : i < idx ? "done" : i === idx ? "active" : "pending");

  const summary = (() => {
    const who =
      payees.length === 0
        ? "Your agent may pay nobody."
        : `Your agent may pay only ${payees.map((p) => `${p.label} (up to ${formatQor(weiToUqor(p.dailyCap))} a day)`).join(", ")}.`;
    const extra: string[] = [];
    if (agentCapU > 0n) extra.push(`At most ${formatQor(agentCapU)} a day across all payees.`);
    if (maxPerDayN > 0n) extra.push(`At most ${maxPerDayN.toString()} payment${maxPerDayN === 1n ? "" : "s"} a day.`);
    if (budgetU > 0n) extra.push(`At most ${formatQor(budgetU)} in total under this policy.`);
    if (approveU > 0n) extra.push(`Any payment above ${formatQor(approveU)} waits for your approval in QoreX.`);
    return `${who} ${extra.join(" ")} Until ${formatDate(new Date(validUntil * 1000))}.`;
  })();

  if (readOnly) return null;

  return (
    <div className="stack">
      <div className="payee-head" aria-hidden>
        <span>Payee address</span>
        <span>Name</span>
        <span>Daily cap</span>
        <span />
      </div>
      <div className="payee-rows">
        {checked.map(({ row, errors }, i) => (
          <div className="payee-row" key={row.id}>
            <div className="field payee-address">
              <label className="sr-label" htmlFor={`payee-${row.id}`}>
                Payee {i + 1} address
              </label>
              <input
                id={`payee-${row.id}`}
                className="input mono"
                placeholder="0x… or qor1…"
                value={row.address}
                spellCheck={false}
                autoComplete="off"
                aria-label={`Payee ${i + 1} address`}
                aria-invalid={touched && !!errors.address}
                onChange={(e) => update(row.id, { address: e.target.value })}
                disabled={busy}
              />
              {touched && errors.address && <span className="error">{errors.address}</span>}
            </div>
            <div className="field">
              <label className="sr-label" htmlFor={`label-${row.id}`}>
                Name
              </label>
              <input
                id={`label-${row.id}`}
                className="input"
                placeholder="Weather API"
                value={row.label}
                aria-label={`Payee ${i + 1} name`}
                aria-invalid={touched && !!errors.label}
                onChange={(e) => update(row.id, { label: e.target.value })}
                disabled={busy}
              />
              {touched && errors.label && <span className="error">{errors.label}</span>}
            </div>
            <div className="field">
              <label className="sr-label" htmlFor={`cap-${row.id}`}>
                Daily cap
              </label>
              <div className="input-group">
                <input
                  id={`cap-${row.id}`}
                  className="input num"
                  inputMode="decimal"
                  placeholder="1"
                  value={row.cap}
                  aria-label={`Payee ${i + 1} daily cap in QOR`}
                  aria-invalid={touched && !!errors.cap}
                  onChange={(e) => update(row.id, { cap: e.target.value })}
                  disabled={busy}
                />
                <span className="affix">QOR</span>
              </div>
              {touched && errors.cap && <span className="error">{errors.cap}</span>}
            </div>
            <button
              className="btn secondary remove"
              type="button"
              aria-label={`Remove payee ${i + 1}`}
              title="Remove payee"
              onClick={() => setRows((rs) => rs.filter((r) => r.id !== row.id))}
              disabled={busy}
            >
              <Icon d={ICONS.trash} size={16} />
            </button>
          </div>
        ))}
      </div>
      <div className="row between">
        <button className="btn secondary sm" type="button" onClick={() => setRows((rs) => [...rs, emptyRow()])} disabled={busy || rows.length >= LIMITS.maxPayees}>
          <Icon d={ICONS.plus} size={16} />
          Add payee
        </button>
        <span className="xs muted">
          {rows.length} of {LIMITS.maxPayees} payees
        </span>
      </div>

      <div className={GUARD_V2 ? "form-grid" : ""} style={GUARD_V2 ? undefined : { maxWidth: 320 }}>
        <div className="field">
          <label htmlFor="valid-until">Policy valid until</label>
          <input
            id="valid-until"
            type="date"
            className="input"
            value={until}
            min={dateInput(new Date())}
            aria-invalid={touched && !!untilError}
            onChange={(e) => setUntil(e.target.value)}
            disabled={busy}
          />
          {touched && untilError ? <span className="error">{untilError}</span> : <span className="hint">No payments after the end of this day.</span>}
        </div>
        {has("agentDailyCap") && (
          <>
            <div className="field">
              <label htmlFor="agent-cap">Most this agent may pay per day</label>
              <div className="input-group">
                <input
                  id="agent-cap"
                  className="input num"
                  inputMode="decimal"
                  placeholder="No extra limit"
                  value={agentCap}
                  aria-invalid={!!agentCapParsed.error}
                  onChange={(e) => setAgentCap(e.target.value)}
                  disabled={busy}
                />
                <span className="affix">QOR</span>
              </div>
              {agentCapParsed.error ? <span className="error">{agentCapParsed.error}</span> : <span className="hint">Across all payees. Optional.</span>}
            </div>
          </>
        )}
        {has("budget") && (
          <>
            <div className="field">
              <label htmlFor="budget">Total budget for this policy</label>
              <div className="input-group">
                <input
                  id="budget"
                  className="input num"
                  inputMode="decimal"
                  placeholder="No budget"
                  value={budget}
                  aria-invalid={!!budgetParsed.error}
                  onChange={(e) => setBudget(e.target.value)}
                  disabled={busy}
                />
                <span className="affix">QOR</span>
              </div>
              {budgetParsed.error ? <span className="error">{budgetParsed.error}</span> : <span className="hint">Until the policy ends. Optional.</span>}
            </div>
          </>
        )}
        {has("maxPaymentsPerDay") && (
          <div className="field">
            <label htmlFor="max-per-day">Max payments per day</label>
            <input
              id="max-per-day"
              className="input num"
              inputMode="numeric"
              placeholder="No limit"
              value={maxPerDay}
              aria-invalid={!!maxPerDayError}
              onChange={(e) => setMaxPerDay(e.target.value)}
              disabled={busy}
            />
            {maxPerDayError ? <span className="error">{maxPerDayError}</span> : <span className="hint">Counted per UTC day. Optional.</span>}
          </div>
        )}
        {has("approvalAbove") && (
          <div className="field">
            <label htmlFor="approve-above">Ask me to approve payments above</label>
            <div className="input-group">
              <input
                id="approve-above"
                className="input num"
                inputMode="decimal"
                placeholder="Never ask"
                value={approveAbove}
                aria-invalid={!!approveParsed.error}
                onChange={(e) => setApproveAbove(e.target.value)}
                disabled={busy}
              />
              <span className="affix">QOR</span>
            </div>
            {approveParsed.error ? <span className="error">{approveParsed.error}</span> : <span className="hint">You approve each one in QoreX. Optional.</span>}
          </div>
        )}
      </div>

      {rows.length === 0 && <Note tone="warn">An empty payee list freezes the agent: it cannot pay anyone until you sign a new policy.</Note>}

      {formOk && (
        <Note tone="brand">
          <strong>What you are about to sign</strong>
          <span>{summary}</span>
          <span className="xs muted">
            This replaces the agent’s current policy. QoreX signs it with your ML-DSA-87 key as a 1 uqor transfer to yourself; the contract verifies
            that signature before storing it.
          </span>
        </Note>
      )}

      <div className="row">
        <button className="btn" onClick={() => void save()} disabled={busy || !GUARD.address}>
          {busy ? <span className="spinner" aria-hidden /> : <Icon d={ICONS.pen} size={16} />}
          {busy ? "Saving…" : "Sign policy in QoreX"}
        </button>
        {!GUARD.address && <span className="small muted">Available once the Purser contract is deployed.</span>}
      </div>

      {run.phase !== "idle" && (
        <div className="stack" style={{ gap: 12 }}>
          {run.phase === "checking" ? (
            <div className="row small muted" aria-live="polite">
              <span className="spinner" aria-hidden /> Checking your key, balance and the relayer…
            </div>
          ) : run.failedAt === "checking" ? null : (
            <Steps
              steps={[
                { title: "The contract prepares the memo for this policy", state: stepState(0) },
                {
                  title: "Approve in QoreX",
                  detail: idx === 1 && run.phase !== "failed" ? "A 1 uqor transfer to yourself, carrying the policy memo, signed with ML-DSA-87." : undefined,
                  state: stepState(1),
                },
                {
                  title: "Included on QoreChain",
                  detail: run.txHash ? (
                    <a href={explorerTx(run.txHash)} target="_blank" rel="noreferrer">
                      {run.txHash.slice(0, 16)}…
                    </a>
                  ) : undefined,
                  state: stepState(2),
                },
                {
                  title: "Verified and stored by the Purser contract",
                  detail:
                    run.phase === "done" && run.result?.evmTx ? (
                      <a href={explorerTx(run.result.evmTx)} target="_blank" rel="noreferrer">
                        {run.result.evmTx.slice(0, 18)}…
                      </a>
                    ) : run.phase === "done" ? (
                      "It was already stored."
                    ) : idx === 3 ? (
                      "The relayer submits your signed transaction; the contract checks your ML-DSA-87 signature with pqcVerify."
                    ) : undefined,
                  state: stepState(3),
                },
              ]}
            />
          )}
          {run.phase === "done" && (
            <Note tone="ok" role="status">
              <strong>Policy saved{run.result?.version ? ` (version ${run.result.version})` : ""}.</strong>
              <span>Your agent can now pay the listed payees within their daily caps and the chain’s limits.</span>
            </Note>
          )}
          {run.phase === "failed" &&
            (signed && run.failedAt !== "wallet" ? (
              <Note tone="warn" role="alert">
                <strong>Your signature is on QoreChain, but the contract has not stored the policy yet.</strong>
                <span>{run.error}</span>
                <span className="xs">Nothing is lost: the signed transaction can be submitted again{GUARD_V2 ? " within 30 minutes of signing" : ""}.</span>
                {!["WRONG_MEMO", "WrongMemo", "NativeTxAlreadyUsed", "ProofAlreadyUsed", "ProofExpired"].includes(run.code ?? "") && (
                  <span>
                    <button className="btn sm" onClick={() => void relay(signed.txHash, signed.payees, signed.terms)}>
                      Try again
                    </button>
                  </span>
                )}
              </Note>
            ) : (
              <Note tone="bad" role="alert">
                <span>{run.error}</span>
                {run.code === "INSUFFICIENT_FUNDS" && (
                  <a href={NETWORK.faucet} target="_blank" rel="noreferrer">
                    Get free test QOR from the faucet
                  </a>
                )}
              </Note>
            ))}
        </div>
      )}
    </div>
  );
}
