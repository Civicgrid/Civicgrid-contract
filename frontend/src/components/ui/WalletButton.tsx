"use client";

import { useWallet } from "@/hooks/useWallet";

export function WalletButton() {
  const { connected, publicKey, connecting, connect, disconnect } = useWallet();

  if (connected && publicKey) {
    return (
      <div className="flex items-center gap-3">
        <span className="badge-green">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
          {publicKey.slice(0, 4)}…{publicKey.slice(-4)}
        </span>
        <button className="btn-secondary text-xs py-1.5" onClick={disconnect}>
          Disconnect
        </button>
      </div>
    );
  }

  return (
    <button
      className="btn-primary"
      onClick={() => void connect()}
      disabled={connecting}
    >
      {connecting ? "Connecting…" : "Connect Freighter"}
    </button>
  );
}
