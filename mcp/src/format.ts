import { addressUrl, formatQor, type GuardStatus, type OwnerMessage, type TxReport } from "@purser/core";

const when = (unix: number) => new Date(unix * 1000).toISOString().replace(".000Z", "Z");

function left(unix: number): string {
  const s = unix - Math.floor(Date.now() / 1000);
  if (s <= 0) return "expired";
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h >= 48 ? `${Math.floor(h / 24)} days left` : `${h} h ${m} min left`;
}

export function statusText(st: GuardStatus): string {
  const lines: string[] = [];
  lines.push(`Owner account   ${st.owner.address}  (balance ${formatQor(st.owner.balanceUqor)})`);
  lines.push(`Agent identity  ${st.agent.address}  (gas ${formatQor(st.agent.gasUqor)}, ML-DSA-87 key ${st.agent.pqcRegistered ? "registered" : "NOT registered"})`);
  const s = st.session;
  lines.push(
    `Session key     ed25519 ${s.pubkey.slice(0, 12)}…  ${s.state.toUpperCase()}` +
      (s.expiresAt ? `, expires ${when(s.expiresAt)} (${left(s.expiresAt)})` : "") +
      (s.permissions.length ? `, may: ${s.permissions.join(", ")}` : "") +
      `, executions so far: ${s.executions}`,
  );
  if (st.chainRule) {
    lines.push(
      `Chain limits    per payment ${formatQor(st.chainRule.perTxUqor)}, per day ${formatQor(st.chainRule.dailyUqor)} (enforced by QoreChain for the whole account)`,
    );
  }
  lines.push(`Paid today      ${formatQor(st.agentSpentTodayUqor)} by this agent; ${formatQor(st.spentTodayUqor)} by all agents of this owner (Purser payments, UTC day)`);
  if (st.policy) {
    lines.push(`Payee policy    version ${st.policy.version}, valid until ${when(st.policy.validUntil)}${st.policy.expired ? " (EXPIRED)" : ""}, signed by the owner with ML-DSA-87`);
    const p = st.policy;
    const extra: string[] = [];
    if (p.agentDailyCapUqor > 0n) extra.push(`agent ${formatQor(p.agentSpentTodayUqor)} of ${formatQor(p.agentDailyCapUqor)} today across payees`);
    if (p.budgetUqor > 0n) extra.push(`budget ${formatQor(p.budgetUsedUqor)} of ${formatQor(p.budgetUqor)} used`);
    if (p.maxPaymentsPerDay > 0) extra.push(`${p.paymentsToday} of ${p.maxPaymentsPerDay} payments today`);
    if (p.approvalAboveUqor > 0n) extra.push(`payments above ${formatQor(p.approvalAboveUqor)} need the owner's approval (request_approval)`);
    if (extra.length) lines.push(`  limits: ${extra.join("; ")}`);
    if (!st.policy.payees.length) lines.push("  (no payees: the agent is frozen)");
    for (const p of st.policy.payees) {
      lines.push(`  - ${p.label.padEnd(20)} ${p.address}  ${formatQor(p.leftTodayUqor)} left of ${formatQor(p.dailyCapUqor)} today`);
    }
  } else lines.push("Payee policy    none yet");
  if (st.window) {
    const w = st.window;
    lines.push(
      `Agent's EVM window ${w.live ? "LIVE" : "closed"}${w.scopedToPurser ? ", scoped to the Purser contract" : ""}: ${w.remainingTxs} txs, ${formatQor(w.remainingValueUqor)} and ${w.remainingBlocks} blocks left (used for notes, approval requests, relaying policies)`,
    );
  } else lines.push("Agent's EVM window none yet (opened automatically, scoped to the Purser contract, on the first note or approval request)");
  if (st.approvals.length) {
    lines.push("Approval requests:");
    for (const a of st.approvals) lines.push(`  - ${a.status.toUpperCase()} ${formatQor(a.amountUqor)} to ${a.payee} for "${a.purpose}" (id ${a.id.slice(0, 18)}…, expires ${when(a.expiresAt)})`);
  }
  if (st.problems.length) {
    lines.push("", "Problems:");
    for (const p of st.problems) lines.push(`  ! ${p}`);
  } else lines.push("", "Ready: the agent can pay the payees above within these limits.");
  if (st.alerts.length) {
    lines.push("", "Alerts for the owner:");
    for (const a of st.alerts) lines.push(`  * ${a}`);
  }
  return lines.join("\n");
}

export function messagesText(msgs: OwnerMessage[]): string {
  if (!msgs.length) return "No instructions from the owner yet. (Owner instructions are QoreX-signed transactions with a memo starting with purser:msg:.)";
  return msgs
    .map(
      (m) =>
        `[${m.time}] "${m.text}"\n  ML-DSA-87: ${m.chainVerified ? "verified by QoreChain" : "NOT verified by the chain"}; ${m.locallyVerified ? "re-verified here against the owner's registered key" : "local re-check failed"}\n  ${m.explorer}`,
    )
    .join("\n\n");
}

export function txText(r: TxReport): string {
  if (!r.found) return `Transaction ${r.hash} was not found on qorechain-diana (it may not be indexed yet).`;
  const lines = [
    `Transaction ${r.hash}`,
    `  result: ${r.code === 0 ? "accepted (code 0)" : `failed (code ${r.code})`}, block ${r.height}, ${r.time}`,
    `  signature: ${r.pqcVerified ? "hybrid secp256k1 + ML-DSA-87, verified by QoreChain" : "no verified ML-DSA-87 signature on this transaction"}`,
    `  messages: ${r.messages.join(", ")}`,
  ];
  if (r.memo) lines.push(`  memo: ${r.memo}`);
  for (const [i, e] of r.executions.entries()) lines.push(`  agent execution ${i + 1}: ${e.success ? "succeeded" : `REFUSED by QoreChain: ${e.reason}`}`);
  const g = r.purser;
  if (g) {
    lines.push(`  Purser ${g.kind}: owner ${g.owner}, agent ${g.agent}`);
    if (g.kind === "pay") lines.push(`    ${g.amount} to ${g.payee} for "${g.purpose}"`);
    else lines.push(`    note: "${g.text}"`);
    lines.push(`    agent's ML-DSA-87 signature over "${g.signedMessage}": ${g.agentSignatureValid ? "VALID (checked against the key registered on chain)" : "INVALID"}`);
  }
  lines.push(`  ${r.explorer}`);
  return lines.join("\n");
}

export const addressLink = addressUrl;
