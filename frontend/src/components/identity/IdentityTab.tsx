"use client";

import { useState, useCallback } from "react";
import { useWallet } from "@/hooks/useWallet";
import { Spinner, StatusMessage } from "@/components/ui";
import { ORACLE_URL, getCivicIdClient } from "@/lib/contracts";
import type { KycStatus } from "@civicgrid/shared/types";

// ─── Soulbound NFT card ───────────────────────────────────────────────────────

function SoulboundCard({ address }: { address: string }) {
  return (
    <div className="card flex flex-col gap-3 border-emerald-800 bg-gradient-to-br from-emerald-950/60 to-slate-900">
      <div className="flex items-center gap-3">
        {/* NFT icon */}
        <div className="w-14 h-14 rounded-full bg-emerald-900/70 border-2 border-emerald-500 flex items-center justify-center text-2xl">
          🔐
        </div>
        <div>
          <p className="text-xs text-slate-400 uppercase tracking-widest font-semibold">
            Soulbound Token
          </p>
          <h3 className="text-lg font-bold text-emerald-300">KYC Verified</h3>
        </div>
      </div>
      <div className="text-xs text-slate-400 font-mono break-all border-t border-slate-800 pt-3">
        {address}
      </div>
      <p className="text-xs text-slate-500">
        This non-transferable credential grants access to GridTrade and DAO voting.
      </p>
    </div>
  );
}

// ─── KYC request form ────────────────────────────────────────────────────────

interface FormState {
  fullName: string;
  documentId: string;
}

export function IdentityTab() {
  const { connected, publicKey } = useWallet();

  const [kycStatus, setKycStatus] = useState<KycStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(false);
  const [status, setStatus] = useState<{
    variant: "success" | "error" | "info";
    message: string;
  } | null>(null);
  const [form, setForm] = useState<FormState>({ fullName: "", documentId: "" });

  // Check existing credential on demand
  const checkStatus = useCallback(async () => {
    if (!publicKey) return;
    setChecking(true);
    setStatus(null);
    try {
      const client = getCivicIdClient();
      const result = await client.getKycStatus(publicKey);
      setKycStatus(result);
    } catch (err) {
      setStatus({
        variant: "error",
        message: err instanceof Error ? err.message : "Failed to check status",
      });
    } finally {
      setChecking(false);
    }
  }, [publicKey]);

  // Submit KYC request to oracle
  const requestKyc = useCallback(async () => {
    if (!publicKey) return;
    setLoading(true);
    setStatus(null);
    try {
      const res = await fetch(`${ORACLE_URL}/api/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          address: publicKey,
          fullName: form.fullName,
          documentId: form.documentId,
        }),
      });
      const data = (await res.json()) as {
        success: boolean;
        txHash?: string;
        error?: string;
        message?: string;
      };

      if (!data.success) {
        setStatus({ variant: "error", message: data.error ?? "KYC failed" });
        return;
      }

      setStatus({
        variant: "success",
        message: `${data.message ?? "Credential issued!"} TX: ${data.txHash ?? ""}`,
      });

      // Refresh credential status
      await checkStatus();
    } catch (err) {
      setStatus({
        variant: "error",
        message: err instanceof Error ? err.message : "Request failed",
      });
    } finally {
      setLoading(false);
    }
  }, [publicKey, form, checkStatus]);

  if (!connected || !publicKey) {
    return (
      <div className="card text-center py-12 text-slate-400">
        Connect your Freighter wallet to manage your on-chain identity.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Current credential */}
      <div className="card flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold">Credential Status</h2>
          <button
            className="btn-secondary"
            onClick={() => void checkStatus()}
            disabled={checking}
          >
            {checking ? <Spinner size={16} /> : "Refresh"}
          </button>
        </div>

        {kycStatus === null && !checking && (
          <p className="text-slate-400 text-sm">
            Click Refresh to check your on-chain credential.
          </p>
        )}

        {kycStatus !== null && kycStatus.verified && (
          <SoulboundCard address={kycStatus.address} />
        )}

        {kycStatus !== null && !kycStatus.verified && (
          <div className="badge-yellow self-start">⏳ Not yet verified</div>
        )}
      </div>

      {/* KYC request form */}
      {(kycStatus === null || !kycStatus.verified) && (
        <div className="card flex flex-col gap-5">
          <h2 className="text-lg font-bold">Request KYC Verification</h2>
          <p className="text-sm text-slate-400">
            Submit your details to the oracle. This mints a Soulbound Token on-chain
            granting access to GridTrade and DAO participation.
          </p>

          <div className="flex flex-col gap-4">
            <label className="flex flex-col gap-1.5 text-sm">
              <span className="text-slate-300 font-medium">Full Legal Name</span>
              <input
                type="text"
                className="bg-slate-800 border border-slate-700 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                placeholder="Jane Doe"
                value={form.fullName}
                onChange={(e) => setForm((f) => ({ ...f, fullName: e.target.value }))}
              />
            </label>

            <label className="flex flex-col gap-1.5 text-sm">
              <span className="text-slate-300 font-medium">Document ID / Passport</span>
              <input
                type="text"
                className="bg-slate-800 border border-slate-700 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                placeholder="AB1234567"
                value={form.documentId}
                onChange={(e) => setForm((f) => ({ ...f, documentId: e.target.value }))}
              />
            </label>
          </div>

          {status && (
            <StatusMessage variant={status.variant} message={status.message} />
          )}

          <button
            className="btn-primary self-start"
            disabled={loading || !form.fullName || !form.documentId}
            onClick={() => void requestKyc()}
          >
            {loading ? (
              <span className="flex items-center gap-2">
                <Spinner size={16} /> Verifying…
              </span>
            ) : (
              "Submit for Verification"
            )}
          </button>
        </div>
      )}
    </div>
  );
}
