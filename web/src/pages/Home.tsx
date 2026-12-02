import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Empty, Icon, ICONS, Skeleton } from "../components/Bits";
import { Reveal } from "../components/Motion";
import { publicClient } from "../lib/chain";
import { explorerAddress, GUARD, NETWORK } from "../lib/config";
import { formatWei } from "../lib/format";
import { stats } from "../lib/guard";

export function Home() {
  return (
    <>
      <Hero />
      <Problem />
      <Locks />
      <Connect />
      <Live />
      <section className="section" style={{ paddingTop: 0 }}>
        <div className="wrap">
          <Reveal className="cta-band">
            <div className="stack-sm">
              <h2>Give your agent a budget, not your keys.</h2>
              <p>Link an agent in a few minutes. You need QoreX, a little free test QOR, and the QoreGuard MCP server.</p>
            </div>
            <div className="row">
              <Link className="btn large" to="/app">
                Open the console
              </Link>
              <Link className="btn large secondary" to="/mcp">
                Install the MCP server
              </Link>
            </div>
          </Reveal>
        </div>
      </section>
    </>
  );
}

function Hero() {
  return (
    <section className="wrap hero">
      <div className="hero-copy">
        <span className="eyebrow">Post-quantum AI agents on QoreChain testnet</span>
        <h1 className="hero-title">A wallet your AI agent can use but cannot abuse.</h1>
        <p className="lede">
          QoreGuard lets Claude, or any MCP agent, pay from your QoreChain account within limits you set. The chain enforces the caps,
          a contract enforces who may be paid, and every instruction is signed with ML-DSA-87, the post-quantum signature standard.
        </p>
        <div className="hero-actions">
          <Link className="btn large" to="/app">
            Open the console
          </Link>
          <Link className="btn large secondary" to="/mcp">
            Install the MCP server
          </Link>
        </div>
        <ul className="hero-points">
          {["Limits enforced by the chain", "Payees you sign for", "Revoke in one click"].map((t) => (
            <li key={t}>
              <Icon d={ICONS.check} size={16} />
              {t}
            </li>
          ))}
        </ul>
      </div>
      <div className="hero-panel card">
        <div className="card-head" style={{ marginBottom: 4 }}>
          <span className="card-title">Every payment your agent makes</span>
          <span className="tag">checked on chain</span>
        </div>
        <ol className="flow">
          <FlowItem icon={ICONS.key} title="Inside the session key’s limits" detail="QoreChain itself checks the per-payment cap, the daily cap and the expiry. The only contract the key may call is QoreGuard." />
          <FlowItem icon={ICONS.file} title="To a payee you approved" detail="The contract checks your payee list and each payee’s daily cap, signed by you with ML-DSA-87 in QoreX." />
          <FlowItem icon={ICONS.pen} title="Signed by your agent, post-quantum" detail="The contract verifies the agent’s ML-DSA-87 signature over the exact payment, with QoreChain’s pqcVerify precompile." />
          <FlowItem icon={ICONS.shieldCheck} tone="ok" title="Paid, or refused with the reason" detail="A payment that breaks any rule is refused and nothing moves. You can revoke the agent at any time." />
        </ol>
      </div>
    </section>
  );
}

function FlowItem({ icon, title, detail, tone }: { icon: ReactNode; title: string; detail: string; tone?: "ok" | "bad" }) {
  return (
    <li>
      <span className={`flow-icon ${tone ?? ""}`}>
        <Icon d={icon} size={18} />
      </span>
      <div>
        <div className="flow-title">{title}</div>
        <div className="flow-detail">{detail}</div>
      </div>
    </li>
  );
}

const PROBLEMS: Array<[ReactNode, string, string]> = [
  [
    ICONS.key,
    "A private key is all or nothing",
    "Give an agent a key and it can spend everything. One prompt injection on a web page it reads, and it may try to.",
  ],
  [
    ICONS.terminal,
    "Limits in the agent’s own code are advice",
    "If the MCP server checks the budget itself, a bug or a compromised machine skips the check. Limits have to live somewhere the agent cannot edit.",
  ],
  [
    ICONS.alert,
    "Classical signatures will be forgeable",
    "A large quantum computer breaks ed25519 and secp256k1. Anything that authorises money with only a classical signature has an expiry date.",
  ],
];

function Problem() {
  return (
    <section className="section alt">
      <div className="wrap">
        <Reveal className="section-head">
          <span className="kicker">The problem</span>
          <h2 className="heading">Agents need to pay for things. Handing them a key is the wrong answer.</h2>
        </Reveal>
        <div className="grid-3">
          {PROBLEMS.map(([icon, title, text], i) => (
            <Reveal key={title} delay={i * 70} className="card feature">
              <span className="feature-icon bad">
                <Icon d={icon} size={22} />
              </span>
              <h3>{title}</h3>
              <p>{text}</p>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}

const LOCKS: Array<[string, ReactNode, string, string, string]> = [
  [
    "Lock 1, enforced by QoreChain",
    ICONS.key,
    "A session key with hard limits",
    "Your agent gets an ed25519 session key linked to your account by x/abstractaccount. The only contract calls it may make are QoreGuard’s pay and postNote, and everything it does stays within a per-payment cap, a daily cap and an expiry.",
    "Even a stolen key cannot go past those caps, and you can revoke it instantly.",
  ],
  [
    "Lock 2, signed by you",
    ICONS.file,
    "Your payee policy, ML-DSA-87",
    "You list who the agent may pay and how much per day. QoreX signs the policy with your ML-DSA-87 key; the contract verifies that signature on chain before storing it.",
    "Nobody, not even our relayer, can change it for you.",
  ],
  [
    "Lock 3, signed by the agent",
    ICONS.pen,
    "A post-quantum signature on every payment",
    "The agent’s own ML-DSA-87 key signs the exact payment: payee, amount, purpose, deadline. The contract verifies it with the pqcVerify precompile.",
    "So a QoreGuard payment needs the agent’s ML-DSA-87 signature and a payee you approved, not just the session key.",
  ],
];

function Locks() {
  return (
    <section className="section" id="how">
      <div className="wrap">
        <Reveal className="section-head">
          <span className="kicker">How it works</span>
          <h2 className="heading">Three locks on every payment.</h2>
          <p className="lede">
            Each lock is checked by QoreChain or by the QoreGuard contract, not by the agent or its MCP server. A payment goes through
            only if all three agree.
          </p>
        </Reveal>
        <div className="grid-3">
          {LOCKS.map(([num, icon, title, text, foot], i) => (
            <Reveal key={title} delay={i * 70} className="card feature">
              <span className="feature-icon">
                <Icon d={icon} size={22} />
              </span>
              <span className="lock-num">{num}</span>
              <h3>{title}</h3>
              <p>{text}</p>
              <p className="small" style={{ color: "var(--text)" }}>
                {foot}
              </p>
            </Reveal>
          ))}
        </div>
        <Reveal className="card" style={{ marginTop: 20 }}>
          <div className="split" style={{ alignItems: "center" }}>
            <div className="stack-sm">
              <h3 className="subheading">Messages you can trust in both directions</h3>
              <p className="muted small">
                You message your agent with a QoreX-signed transaction; the chain verifies your ML-DSA-87 signature, and the agent obeys
                only those, never instructions it finds on a web page. The agent reports back with notes it signs with its own ML-DSA-87
                key, verified by the contract.
              </p>
            </div>
            <div className="stack-sm">
              <h3 className="subheading">Anyone can check a payment</h3>
              <p className="muted small">
                Paste a transaction or payment id on the <Link to="/verify">Verify</Link> page: your browser re-checks the agent’s
                ML-DSA-87 signature with FIPS 204 code, and asks QoreChain’s precompile to check it too.
              </p>
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

const STEPS: Array<[string, string, ReactNode]> = [
  [
    "Install the MCP server",
    "Clone QoreGuard, build the MCP server and add it to Claude Code or Claude Desktop. It creates the agent’s keys on your machine.",
    <Link to="/mcp">Install guide</Link>,
  ],
  [
    "Paste the link code",
    "The MCP server prints a link code. Paste it in the console: it names the agent and proves it holds its session key.",
    <Link to="/app/link">Link an agent</Link>,
  ],
  [
    "Set limits and payees",
    "Choose a per-payment cap, a daily cap and an expiry, then the payees. Approve each in QoreX. Your agent can pay from then on.",
    <Link to="/app">Open the console</Link>,
  ],
];

function Connect() {
  return (
    <section className="section alt">
      <div className="wrap">
        <Reveal className="section-head">
          <span className="kicker">Connect your agent</span>
          <h2 className="heading">Three steps, about five minutes.</h2>
        </Reveal>
        <div className="grid-3">
          {STEPS.map(([title, text, link], i) => (
            <Reveal key={title} delay={i * 70} className="card feature step-card">
              <span className="num">{i + 1}</span>
              <h3>{title}</h3>
              <p>{text}</p>
              <span className="small">{link}</span>
            </Reveal>
          ))}
        </div>
      </div>
    </section>
  );
}

function Live() {
  const deployed = GUARD.address !== null;
  const s = useQuery({ queryKey: ["stats"], queryFn: stats, enabled: deployed, refetchInterval: 30_000 });
  const block = useQuery({ queryKey: ["block"], queryFn: () => publicClient.getBlockNumber(), refetchInterval: 15_000 });

  const tiles: Array<[string, string | undefined]> = [
    ["Owners protected", s.data?.owners.toLocaleString()],
    ["Payments made by agents", s.data?.payments.toLocaleString()],
    ["Paid through QoreGuard", s.data ? formatWei(s.data.volume, { maxDecimals: 2 }) : undefined],
    ["Signed notes from agents", s.data?.notes.toLocaleString()],
  ];

  return (
    <section className="section">
      <div className="wrap">
        <Reveal className="section-head">
          <span className="kicker">Live on QoreChain</span>
          <h2 className="heading">Read straight from the contract.</h2>
          <p className="muted small row" style={{ gap: "4px 16px" }}>
            <span>Network {NETWORK.nativeChainId}</span>
            <span>
              Latest block{" "}
              {block.data !== undefined ? <span className="num">{block.data.toLocaleString()}</span> : <Skeleton width={80} height={14} />}
            </span>
            {GUARD.address && (
              <a href={explorerAddress(GUARD.address)} target="_blank" rel="noreferrer">
                Contract on the explorer
              </a>
            )}
          </p>
        </Reveal>
        {!deployed ? (
          <div className="card">
            <Empty icon={ICONS.chip} title="The QoreGuard contract is not deployed yet">
              <span className="small">Network statistics appear here, read from the contract’s stats(), as soon as it is live.</span>
            </Empty>
          </div>
        ) : s.isError ? (
          <div className="card">
            <Empty icon={ICONS.alert} title="Could not read the contract right now">
              <button className="btn secondary small" onClick={() => void s.refetch()}>
                Try again
              </button>
            </Empty>
          </div>
        ) : (
          <div className="stats">
            {tiles.map(([what, value]) => (
              <div key={what} className="card stat">
                <div className="stat-num">{value ?? <Skeleton width="60%" height={36} />}</div>
                <div className="what">{what}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
