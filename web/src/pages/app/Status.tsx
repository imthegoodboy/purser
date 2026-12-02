import { useQuery } from "@tanstack/react-query";
import { PageHeader, SectionCard, When } from "../../components/AppBits";
import { Hash, Icon, ICONS, Pill, Skeleton } from "../../components/Bits";
import { usePageMeta } from "../../components/Meta";
import { publicClient } from "../../lib/chain";
import { BRAND, HAS_APPROVALS, IS_V2 } from "../../lib/contract";
import { explorerAddress, GUARD, NETWORK } from "../../lib/config";
import { formatQor, formatWei } from "../../lib/format";
import { stats } from "../../lib/guard";
import { relayerHealth } from "../../lib/relayClient";

/** Time one request to an endpoint; ok when it answers 2xx. */
async function probe(url: string, init?: RequestInit): Promise<{ ok: boolean; ms: number; detail?: string }> {
  const t = performance.now();
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
    const ms = Math.round(performance.now() - t);
    return { ok: res.ok, ms, detail: res.ok ? undefined : `HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, ms: Math.round(performance.now() - t), detail: err instanceof Error ? err.message : "no answer" };
  }
}

export function Status() {
  usePageMeta("System status", "Live status of Purser: the relayer, the contract, and the QoreChain testnet endpoints it uses.");
  const health = useQuery({ queryKey: ["health"], queryFn: relayerHealth, refetchInterval: 15_000 });
  const contract = useQuery({ queryKey: ["stats"], queryFn: stats, enabled: GUARD.address !== null, refetchInterval: 30_000 });
  const evmBlock = useQuery({
    queryKey: ["status-evm-block"],
    refetchInterval: 10_000,
    queryFn: () => publicClient.getBlock({ blockTag: "latest" }),
  });
  const native = useQuery({
    queryKey: ["status-native"],
    refetchInterval: 10_000,
    queryFn: async () => {
      const res = await fetch(`${NETWORK.rpc}/status`, { signal: AbortSignal.timeout(10_000) });
      const j = (await res.json()) as { result?: { node_info?: { network?: string }; sync_info?: { latest_block_height?: string; latest_block_time?: string } } };
      return {
        height: Number(j.result?.sync_info?.latest_block_height ?? 0),
        time: j.result?.sync_info?.latest_block_time ? new Date(j.result.sync_info.latest_block_time) : undefined,
        network: j.result?.node_info?.network,
      };
    },
  });
  const endpoints = useQuery({
    queryKey: ["status-endpoints"],
    refetchInterval: 30_000,
    queryFn: async () => {
      const [rest, rpc, evm] = await Promise.all([
        probe(`${NETWORK.rest}/cosmos/base/tendermint/v1beta1/node_info`),
        probe(`${NETWORK.rpc}/health`),
        probe(NETWORK.evmRpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }) }),
      ]);
      return { rest, rpc, evm };
    },
  });

  const h = health.data;
  const relayerTone = !h ? "neutral" : h.ok && h.relayer?.window.live ? "ok" : h.ok ? "warn" : "bad";
  const allOk = h?.ok && endpoints.data && Object.values(endpoints.data).every((e) => e.ok) && !evmBlock.isError;

  return (
    <>
      <PageHeader
        title="System status"
        description="What Purser depends on, checked live from your browser. Refreshes on its own."
        actions={
          <Pill tone={!h || !endpoints.data ? "neutral" : allOk ? "ok" : "warn"}>
            {!h || !endpoints.data ? "Checking…" : allOk ? "All systems working" : "Something needs attention"}
          </Pill>
        }
      />
      <div className="stack-lg">
        <div className="tiles">
          <div className="card tile">
            <span className="tile-label">QoreChain block</span>
            <span className="tile-value">{native.data ? native.data.height.toLocaleString() : native.isError ? "Unavailable" : <Skeleton width="70%" height={28} />}</span>
            <span className="tile-foot">{native.data?.time ? <>Produced <When date={native.data.time} /></> : " "}</span>
          </div>
          <div className="card tile">
            <span className="tile-label">EVM block</span>
            <span className="tile-value">{evmBlock.data ? evmBlock.data.number.toLocaleString() : evmBlock.isError ? "Unavailable" : <Skeleton width="70%" height={28} />}</span>
            <span className="tile-foot">{evmBlock.data ? <>Produced <When unix={evmBlock.data.timestamp} /></> : " "}</span>
          </div>
          <div className="card tile">
            <span className="tile-label">Payments recorded</span>
            <span className="tile-value">{contract.data ? contract.data.payments.toLocaleString() : contract.isError ? "Unavailable" : <Skeleton width="50%" height={28} />}</span>
            <span className="tile-foot">{contract.data ? `${formatWei(contract.data.volume, { maxDecimals: 2 })} in total` : " "}</span>
          </div>
          <div className="card tile">
            <span className="tile-label">Owners and notes</span>
            <span className="tile-value">{contract.data ? `${contract.data.owners.toLocaleString()} / ${contract.data.notes.toLocaleString()}` : <Skeleton width="50%" height={28} />}</span>
            <span className="tile-foot">Owners with agents / signed agent notes</span>
          </div>
        </div>

        <div className="grid-2" style={{ alignItems: "start" }}>
          <SectionCard title="Relayer" sub="Delivers signed policies to the contract; cannot change them" action={<Pill tone={relayerTone}>{!h ? "Checking" : h.ok ? "Working" : "Unavailable"}</Pill>}>
            <div className="card-body">
              {!h ? (
                <Skeleton height={90} />
              ) : !h.ok ? (
                <p className="small muted">{h.message ?? "The relayer did not answer."}</p>
              ) : (
                <dl className="kv">
                  <dt>Account</dt>
                  <dd>{h.relayer && <Hash value={h.relayer.address} href={explorerAddress(h.relayer.address)} short />}</dd>
                  <dt>Balance for gas</dt>
                  <dd>{h.relayer ? formatQor(BigInt(h.relayer.balanceUqor), { maxDecimals: 3 }) : "?"}</dd>
                  <dt>EVM window</dt>
                  <dd>
                    {h.relayer?.window.live ? `Open, ${h.relayer.window.remainingTxs} transactions left` : "Closed (opens on the next relay)"}
                  </dd>
                  <dt>Scoped to the contract</dt>
                  <dd>{h.relayer?.window.scopedToGuard ? "Yes: it can call only Purser" : "No"}</dd>
                </dl>
              )}
            </div>
          </SectionCard>

          <SectionCard title="Contract" sub={IS_V2 ? "Purser v2" : "QoreGuard v1 (Purser’s first deployment)"}>
            <div className="card-body">
              {GUARD.address ? (
                <dl className="kv">
                  <dt>Address</dt>
                  <dd>
                    <Hash value={GUARD.address} href={explorerAddress(GUARD.address)} short />
                  </dd>
                  <dt>Deployed at block</dt>
                  <dd className="num">{GUARD.deployBlock.toLocaleString()}</dd>
                  <dt>Policy terms</dt>
                  <dd>{IS_V2 ? "Payees, agent daily limit, budget" : "Payees and an end date"}</dd>
                  <dt>Approvals</dt>
                  <dd>{HAS_APPROVALS ? "Available" : "Arrive with v2"}</dd>
                  <dt>Admin keys</dt>
                  <dd>None: no owner role, no upgrades, no QOR kept</dd>
                </dl>
              ) : (
                <p className="small muted">Not deployed yet.</p>
              )}
            </div>
          </SectionCard>
        </div>

        <SectionCard title="QoreChain testnet endpoints" sub={`${native.data?.network ?? NETWORK.nativeChainId}, EVM chain ${NETWORK.evmChainId}`}>
          <ul className="status-list">
            {(
              [
                ["REST (Cosmos)", NETWORK.rest, endpoints.data?.rest],
                ["CometBFT RPC", NETWORK.rpc, endpoints.data?.rpc],
                ["EVM JSON-RPC", NETWORK.evmRpc, endpoints.data?.evm],
              ] as const
            ).map(([name, url, r]) => (
              <li key={name}>
                <div className="stack-sm" style={{ gap: 2 }}>
                  <span className="strong">{name}</span>
                  <span className="hash">{url}</span>
                </div>
                {r ? <Pill tone={r.ok ? "ok" : "bad"}>{r.ok ? `${r.ms} ms` : r.detail ?? "Down"}</Pill> : <Skeleton width={70} height={22} />}
              </li>
            ))}
          </ul>
          <div className="card-foot row" style={{ gap: 18 }}>
            <a href={NETWORK.explorer} target="_blank" rel="noreferrer">
              <Icon d={ICONS.external} size={14} /> Explorer
            </a>
            <a href={NETWORK.faucet} target="_blank" rel="noreferrer">
              Faucet
            </a>
            <a href="/api/health" target="_blank" rel="noreferrer">
              Relayer health JSON
            </a>
            <a href={BRAND.repo} target="_blank" rel="noreferrer">
              Source code
            </a>
          </div>
        </SectionCard>
      </div>
    </>
  );
}
