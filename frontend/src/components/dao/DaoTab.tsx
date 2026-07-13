"use client";

import { useState, useEffect, useCallback } from "react";
import { SorobanRpc, TransactionBuilder } from "@stellar/stellar-sdk";
import { useWallet } from "@/hooks/useWallet";
import { Spinner, StatusMessage } from "@/components/ui";
import { getGridDaoClient, rpcConfig } from "@/lib/contracts";
import type { TreasuryInfo, DisplayGrant } from "@civicgrid/shared/types";

// ─── Treasury stats card ──────────────────────────────────────────────────────

function TreasuryCard({ info, balance }: { info: TreasuryInfo; balance: bigint }) {
  const tvlUsdc = (Number(balance) / 10_000_000).toFixed(4);
  const totalDepositedUsdc = (Number(info.totalDeposited) / 10_000_000).toFixed(4);

  return (
    <div className="card bg-gradient-to-br from-brand-950/40 to-slate-900">
      <h3 className="text-sm uppercase tracking-widest text-slate-400 font-semibold mb-4">
        Treasury
      </h3>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-6">
        <div>
          <p className="text-xs text-slate-500">TVL (Balance)</p>
          <p className="text-2xl font-extrabold text-brand-300">{tvlUsdc} USDC</p>
        </div>
        <div>
          <p className="text-xs text-slate-500">Total Deposited</p>
          <p className="text-2xl font-bold text-white">{totalDepositedUsdc} USDC</p>
        </div>
        <div>
          <p className="text-xs text-slate-500">Multi-sig</p>
          <p className="text-lg font-bold text-white">
            {info.threshold}/{info.signers.length} signers
          </p>
        </div>
      </div>
    </div>
  );
}

// ─── Streaming grant card ─────────────────────────────────────────────────────

function GrantCard({
  grant,
  onClaim,
  claiming,
}: {
  grant: DisplayGrant;
  onClaim: (grantee: string) => void;
  claiming: boolean;
}) {
  return (
    <div className="card flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-xs text-slate-500 uppercase tracking-widest font-semibold">
            Grant
          </p>
          <p className="text-sm font-mono text-slate-300">{grant.granteeShort}</p>
        </div>
        {grant.active ? (
          <span className="badge-green">● Streaming</span>
        ) : (
          <span className="badge-slate">Completed</span>
        )}
      </div>

      {/* Progress bar */}
      <div>
        <div className="flex justify-between text-xs text-slate-400 mb-1">
          <span>Claimed: {grant.claimedAmountUsdc} USDC</span>
          <span>{grant.progressPercent}%</span>
        </div>
        <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
          <div
            className="h-full bg-brand-500 transition-all duration-500"
            style={{ width: `${grant.progressPercent}%` }}
          />
        </div>
        <div className="flex justify-between text-xs text-slate-500 mt-1">
          <span>Total: {grant.totalAmountUsdc} USDC</span>
          <span>
            Ends {grant.endsAt.toLocaleDateString()}
          </span>
        </div>
      </div>

      {grant.active && parseFloat(grant.claimableUsdc) > 0 && (
        <button
          className="btn-primary self-start"
          disabled={claiming}
          onClick={() => onClaim(grant.grantee)}
        >
          {claiming ? (
            <span className="flex items-center gap-2">
              <Spinner size={16} /> Claiming…
            </span>
          ) : (
            `Claim ${grant.claimableUsdc} USDC`
          )}
        </button>
      )}
    </div>
  );
}

// ─── DAO tab ──────────────────────────────────────────────────────────────────

// For the demo we hard-code a small list of known grantees from env.
// In production this would index grant events from the chain.
const DEMO_GRANTEES = (
  process.env["NEXT_PUBLIC_DEMO_GRANTEES"] ?? ""
).split(",").filter(Boolean);

export function DaoTab() {
  const { connected, publicKey, signTx } = useWallet();

  const [treasury, setTreasury] = useState<{
    info: TreasuryInfo;
    balance: bigint;
  } | null>(null);
  const [grants, setGrants] = useState<DisplayGrant[]>([]);
  const [loadingTreasury, setLoadingTreasury] = useState(false);
  const [claimingGrantee, setClaimingGrantee] = useState<string | null>(null);
  const [txStatus, setTxStatus] = useState<{
    variant: "success" | "error" | "info";
    message: string;
  } | null>(null);

  const fetchTreasury = useCallback(async () => {
    setLoadingTreasury(true);
    setTxStatus(null);
    try {
      const client = getGridDaoClient();
      const [info, balance] = await Promise.all([
        client.getTreasuryInfo(),
        client.getBalance(),
      ]);
      setTreasury({ info, balance });

      // Load known grants
      const grantees =
        DEMO_GRANTEES.length > 0
          ? DEMO_GRANTEES
          : publicKey
          ? [publicKey]
          : [];

      const grantResults = await Promise.allSettled(
        grantees.map((g) => client.getDisplayGrant(g))
      );
      setGrants(
        grantResults
          .filter(
            (r): r is PromiseFulfilledResult<DisplayGrant> =>
              r.status === "fulfilled"
          )
          .map((r) => r.value)
      );
    } catch (err) {
      setTxStatus({
        variant: "error",
        message: err instanceof Error ? err.message : "Failed to load treasury",
      });
    } finally {
      setLoadingTreasury(false);
    }
  }, [publicKey]);

  useEffect(() => {
    if (connected) void fetchTreasury();
  }, [connected, fetchTreasury]);

  const handleClaim = useCallback(
    async (grantee: string) => {
      if (!publicKey) return;
      setClaimingGrantee(grantee);
      setTxStatus(null);

      try {
        const client = getGridDaoClient();
        const txXdr = await client.buildClaimGrantTx(grantee, publicKey);

        const signedXdr = await signTx(txXdr);

        const server = new SorobanRpc.Server(rpcConfig.rpcUrl, { allowHttp: false });
        const tx = TransactionBuilder.fromXDR(signedXdr, rpcConfig.networkPassphrase);
        const result = await server.sendTransaction(tx);

        if (result.status === "ERROR") {
          throw new Error(`Submission failed: ${JSON.stringify(result.errorResult)}`);
        }

        setTxStatus({
          variant: "success",
          message: `Grant claimed! TX: ${result.hash}`,
        });

        setTimeout(() => void fetchTreasury(), 5000);
      } catch (err) {
        setTxStatus({
          variant: "error",
          message: err instanceof Error ? err.message : "Claim failed",
        });
      } finally {
        setClaimingGrantee(null);
      }
    },
    [publicKey, signTx, fetchTreasury]
  );

  if (!connected) {
    return (
      <div className="card text-center py-12 text-slate-400">
        Connect your Freighter wallet to view the DAO treasury.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-bold">GridDAO Treasury</h2>
          <p className="text-sm text-slate-400">
            Funded by GridTrade protocol fees. Grants stream linearly to community projects.
          </p>
        </div>
        <button
          className="btn-secondary"
          onClick={() => void fetchTreasury()}
          disabled={loadingTreasury}
        >
          {loadingTreasury ? <Spinner size={16} /> : "↺ Refresh"}
        </button>
      </div>

      {txStatus && (
        <StatusMessage variant={txStatus.variant} message={txStatus.message} />
      )}

      {loadingTreasury && !treasury && (
        <div className="flex justify-center py-12">
          <Spinner size={32} />
        </div>
      )}

      {treasury && (
        <TreasuryCard info={treasury.info} balance={treasury.balance} />
      )}

      {/* Active grants */}
      <div>
        <h3 className="font-semibold text-slate-300 mb-3">Streaming Grants</h3>

        {grants.length === 0 && !loadingTreasury && (
          <div className="card text-center py-8 text-slate-400 text-sm">
            No active grants found.{" "}
            {DEMO_GRANTEES.length === 0 &&
              "Set NEXT_PUBLIC_DEMO_GRANTEES to show specific grantees."}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {grants.map((grant) => (
            <GrantCard
              key={grant.grantee}
              grant={grant}
              onClaim={(g) => void handleClaim(g)}
              claiming={claimingGrantee === grant.grantee}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
