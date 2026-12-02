/**
 * The architecture, as inline SVG: the agent's path to a payment (agent →
 * MCP server → session key → QoreChain → Purser contract → payee) and the
 * owner's signed inputs. A wide version for desktop, a tall one for phones.
 */

const C = {
  ink: "#0f1d33",
  muted: "#5b6b85",
  line: "#9db6d6",
  box: "#ffffff",
  boxLine: "#c3d6ee",
  lock: "#eaf3ff",
  lockLine: "#1f6feb",
  blue: "#1a5fd0",
  ok: "#12754a",
};

function Box({ x, y, w, h, title, lines, lock, tag }: { x: number; y: number; w: number; h: number; title: string; lines: string[]; lock?: boolean; tag?: string }) {
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} rx={10} fill={lock ? C.lock : C.box} stroke={lock ? C.lockLine : C.boxLine} strokeWidth={lock ? 1.5 : 1} />
      {tag && (
        <g>
          <rect x={x + 12} y={y - 11} width={tag.length * 6.6 + 16} height={22} rx={11} fill={C.lockLine} />
          <text x={x + 20} y={y + 4} fontSize={11.5} fontWeight={700} fill="#fff">
            {tag}
          </text>
        </g>
      )}
      <text x={x + 14} y={y + 30} fontSize={14.5} fontWeight={700} fill={C.ink}>
        {title}
      </text>
      {lines.map((l, i) => (
        <text key={l} x={x + 14} y={y + 52 + i * 17} fontSize={12} fill={C.muted}>
          {l}
        </text>
      ))}
    </g>
  );
}

function Arrow({ d, label, lx, ly, anchor = "middle" }: { d: string; label?: string; lx?: number; ly?: number; anchor?: "start" | "middle" | "end" }) {
  return (
    <g>
      <path d={d} fill="none" stroke={C.line} strokeWidth={1.6} markerEnd="url(#arrow)" />
      {label && (
        <text x={lx} y={ly} fontSize={11.5} fill={C.blue} fontWeight={600} textAnchor={anchor}>
          {label}
        </text>
      )}
    </g>
  );
}

const Defs = () => (
  <defs>
    <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M0 0L10 5L0 10z" fill={C.line} />
    </marker>
  </defs>
);

export function ArchitectureDiagram() {
  return (
    <figure className="diagram" style={{ margin: 0 }}>
      <svg className="desktop-only" viewBox="0 0 1000 440" role="img" aria-labelledby="arch-title arch-desc" style={{ fontFamily: "var(--font)" }}>
        <title id="arch-title">Purser architecture</title>
        <desc id="arch-desc">
          The AI agent calls the Purser MCP server, which signs with the session key; QoreChain enforces the key’s limits and runs the Purser contract,
          which checks the owner’s payee policy and the agent’s ML-DSA-87 signature before paying the payee. The owner signs the policy in QoreX; a
          relayer delivers it to the contract.
        </desc>
        <Defs />
        <Box x={10} y={40} w={170} h={110} title="AI agent" lines={["Claude Code, Claude", "Desktop or any MCP", "client"]} />
        <Box x={212} y={40} w={170} h={110} title="Purser MCP server" lines={["On your machine.", "Holds the session key", "and agent identity"]} />
        <Box x={414} y={40} w={170} h={110} lock tag="Lock 1" title="Session key" lines={["Per-payment cap, daily", "cap, expiry; may call", "only pay and postNote"]} />
        <Box x={616} y={40} w={170} h={110} title="QoreChain" lines={["Verifies hybrid", "signatures, enforces", "the key’s rule"]} />
        <Box x={818} y={40} w={172} h={110} lock tag="Locks 2 and 3" title="Purser contract" lines={["Owner’s signed payees", "and caps; agent’s", "ML-DSA-87 via pqcVerify"]} />

        <Arrow d="M180 95H208" />
        <Arrow d="M382 95H410" />
        <Arrow d="M584 95H612" />
        <Arrow d="M786 95H814" />
        <text x={196} y={180} fontSize={11.5} fill={C.blue} fontWeight={600} textAnchor="middle">
          tool calls
        </text>
        <text x={398} y={180} fontSize={11.5} fill={C.blue} fontWeight={600} textAnchor="middle">
          signs intent
        </text>
        <text x={600} y={180} fontSize={11.5} fill={C.blue} fontWeight={600} textAnchor="middle">
          MsgExecuteEVM
        </text>
        <text x={802} y={180} fontSize={11.5} fill={C.blue} fontWeight={600} textAnchor="middle">
          pay()
        </text>

        <Box x={10} y={300} w={250} h={110} title="You, the owner (QoreX)" lines={["Hybrid secp256k1 + ML-DSA-87.", "Links and revokes the key, signs", "payees and messages to the agent"]} />
        <Box x={616} y={300} w={170} h={110} title="Relayer" lines={["Delivers your signed", "policy; cannot change", "or forge it"]} />
        <Box x={818} y={300} w={172} h={110} title="Payee" lines={["Receives QOR only", "when every check", "passes"]} />

        <Arrow d="M200 300C200 240 470 230 490 154" label="links the key with its limits" lx={300} ly={250} />
        <Arrow d="M260 370H612" label="signed payee policy (1 uqor tx, memo)" lx={436} ly={360} />
        <Arrow d="M740 300V230H860V154" label="setPolicy" lx={800} ly={222} />
        <Arrow d="M904 150V296" label="QOR" lx={914} ly={230} anchor="start" />
      </svg>

      <svg className="mobile-only" viewBox="0 0 340 860" role="img" aria-labelledby="arch-title-m" style={{ fontFamily: "var(--font)" }}>
        <title id="arch-title-m">Purser architecture</title>
        <Defs />
        <Box x={10} y={14} w={320} h={88} title="AI agent" lines={["Claude Code, Claude Desktop or any MCP client"]} />
        <Arrow d="M170 102V128" />
        <Box x={10} y={132} w={320} h={88} title="Purser MCP server" lines={["On your machine: session key + agent identity"]} />
        <Arrow d="M170 220V250" />
        <Box x={10} y={256} w={320} h={88} lock tag="Lock 1" title="Session key" lines={["Caps, expiry, may call only pay and postNote"]} />
        <Arrow d="M170 344V370" />
        <Box x={10} y={374} w={320} h={88} title="QoreChain" lines={["Verifies signatures, enforces the key’s rule"]} />
        <Arrow d="M170 462V492" />
        <Box x={10} y={498} w={320} h={106} lock tag="Locks 2 and 3" title="Purser contract" lines={["Owner’s signed payees and caps,", "agent’s ML-DSA-87 signature (pqcVerify)"]} />
        <Arrow d="M170 604V630" />
        <Box x={10} y={634} w={320} h={70} title="Payee" lines={["Paid only when every check passes"]} />
        <Box x={10} y={736} w={320} h={106} title="You, the owner (QoreX)" lines={["Link and revoke the key, sign the payee", "policy (delivered by a relayer that cannot", "change it) and messages to your agent"]} />
      </svg>
      <figcaption>
        Everything left of QoreChain runs on your machine and can be wrong or compromised. The highlighted boxes are the locks: they run on chain, where
        the agent cannot reach them.
      </figcaption>
    </figure>
  );
}
