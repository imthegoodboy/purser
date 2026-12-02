import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { CodeBlock, Note } from "../components/Bits";
import { NETWORK, REPO } from "../lib/config";

const TOOLS: Array<[string, string]> = [
  ["guard_status", "The agent’s limits, payees, what is left today and when its key expires, read from the chain."],
  ["list_payees", "Who the owner allows the agent to pay, with each payee’s daily cap and what is left of it today."],
  ["pay", "Pay an allowed payee: the agent signs the payment with ML-DSA-87; the chain and the contract check every limit."],
  ["send_note", "Send the owner a short note, signed with the agent’s ML-DSA-87 key and verified by the contract."],
  ["read_owner_messages", "Read the owner’s instructions: only messages the owner signed in QoreX, verified by the chain."],
  ["sign_message", "Sign any text with the agent’s hybrid ML-DSA-87 key (QoreSign), so others can check it came from this agent."],
  ["verify_message", "Check a QoreSign signature against the signer’s key registered on QoreChain."],
  ["check_transaction", "Look up a QoreChain transaction and explain whether it succeeded or what refused it."],
  ["fetch_paid", "Fetch a URL that answers HTTP 402: pay its invoice through QoreGuard, then fetch the paid result."],
];

const PROMPTS = [
  "What can you spend today, and who are you allowed to pay?",
  "Get me the 3-day forecast for Lisbon from the QoreGuard demo API. It costs 0.1 QOR.",
  "Pay Weather API 0.5 QOR for this month’s credits, then send me a note with the transaction.",
  "Check whether I left you any instructions before you buy anything.",
];

const configJson = (path: string) =>
  JSON.stringify({ mcpServers: { qoreguard: { command: "node", args: [`${path}/mcp/dist/qoreguard.mjs`, "mcp"] } } }, null, 2);

export function Mcp() {
  return (
    <div className="wrap narrow page">
      <header className="page-head">
        <span className="kicker">Install guide</span>
        <h1 className="title">Give your agent QoreGuard</h1>
        <p className="lede">
          The QoreGuard MCP server runs on your machine next to your agent (Claude Code, Claude Desktop or any MCP client). It holds the agent’s
          keys and gives it tools to pay, report back and read your instructions. The limits are enforced by QoreChain, not by this server.
        </p>
      </header>

      <div className="stack-lg">
        <section className="card stack">
          <h2 className="subheading">What the server holds</h2>
          <dl className="kv">
            <dt>Session key</dt>
            <dd>An ed25519 key you link to your account. The only contract it may call is QoreGuard, and whatever it does stays within the limits you set until it expires.</dd>
            <dt>Agent identity</dt>
            <dd>
              A separate QoreChain account with its own ML-DSA-87 key. It signs every payment and note, and pays the network fees. It holds only a
              little test QOR for gas, never your money.
            </dd>
            <dt>Where</dt>
            <dd>
              <code>~/.qoreguard/agent.json</code>, readable only by you. Testnet only.
            </dd>
          </dl>
        </section>

        <Step n={1} title="Install from the source">
          <p className="small muted">Node.js 20 or later and pnpm. Everything runs locally; nothing is downloaded at run time.</p>
          <CodeBlock code={`git clone ${REPO}\ncd qoreguard\npnpm install\npnpm --filter mcp build`} label="Install commands" />
        </Step>

        <Step n={2} title="Create the agent’s keys">
          <p className="small muted">Use your own QoreX address (qor1…) as the owner. The agent will spend from that account, within your limits.</p>
          <CodeBlock code={`node mcp/dist/qoreguard.mjs init --owner <your qor1… address> --label "Claude Code"`} label="Create keys" />
          <p className="xs faint">
            The examples run the built file directly. If you link the package (<code>pnpm --filter mcp link --global</code>), the command is
            just <code>qoreguard</code>.
          </p>
        </Step>

        <Step n={3} title="Fund the agent identity and register its key">
          <p className="small muted">
            The identity needs a little test QOR for network fees. Get some from the{" "}
            <a href={NETWORK.faucet} target="_blank" rel="noreferrer">
              QoreChain faucet
            </a>{" "}
            for the address <code>whoami</code> prints, then register its ML-DSA-87 key once.
          </p>
          <CodeBlock code={`node mcp/dist/qoreguard.mjs whoami\nnode mcp/dist/qoreguard.mjs register`} label="Fund and register" />
        </Step>

        <Step n={4} title="Link the agent to your account">
          <p className="small muted">Print the link code and paste it in the console. You choose the limits there and approve them in QoreX.</p>
          <CodeBlock code="node mcp/dist/qoreguard.mjs link-code" label="Print link code" />
          <p className="row">
            <Link className="btn" to="/app/link">
              Paste the link code
            </Link>
          </p>
        </Step>

        <Step n={5} title="Add the server to your MCP client">
          <p className="small muted">
            <strong>Claude Code:</strong> add it from the repository folder:
          </p>
          <CodeBlock code={`claude mcp add qoreguard -- node "$PWD/mcp/dist/qoreguard.mjs" mcp`} label="Claude Code command" />
          <p className="small muted">
            <strong>Claude Desktop</strong> (or any client with a JSON config): add this to <code>claude_desktop_config.json</code>, with the
            full path to your clone:
          </p>
          <CodeBlock code={configJson("/path/to/qoreguard")} label="MCP config JSON" />
          <p className="xs faint">
            On Windows use a path like <code>C:/Users/you/qoreguard</code>. Restart the client after editing the file.
          </p>
        </Step>

        <section className="card list-card">
          <div className="card-head">
            <h2 className="card-title">Tools your agent gets</h2>
          </div>
          <div className="table-wrap">
            <table className="table">
              <tbody>
                {TOOLS.map(([name, text]) => (
                  <tr key={name}>
                    <td style={{ width: "1%", whiteSpace: "nowrap", paddingLeft: "clamp(18px, 3vw, 24px)" }}>
                      <code>{name}</code>
                    </td>
                    <td className="muted" style={{ paddingRight: "clamp(18px, 3vw, 24px)" }}>
                      {text}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="card stack">
          <h2 className="card-title">Try it</h2>
          <p className="small muted">Ask your agent in plain words. It picks the tools itself.</p>
          <ul className="ruled" style={{ border: "1px solid var(--border)", borderRadius: "var(--radius-sm)" }}>
            {PROMPTS.map((p) => (
              <li key={p} style={{ padding: "10px 14px" }} className="small">
                “{p}”
              </li>
            ))}
          </ul>
          <p className="small muted">
            The demo API at <code>/api/demo/forecast?city=Lisbon</code> answers HTTP 402 with an invoice; <code>fetch_paid</code> pays it through
            QoreGuard and fetches the real forecast.
          </p>
        </section>

        <Note tone="brand">
          <strong>Testnet only.</strong>
          <span>
            The agent’s keys sit in a local file. QoreGuard limits what a stolen key can do, and you can revoke it from the console at any
            time, but use it with test QOR only.
          </span>
        </Note>
      </div>
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section className="card form-card">
      <h2>
        <span className="n">{n}</span>
        {title}
      </h2>
      {children}
    </section>
  );
}
