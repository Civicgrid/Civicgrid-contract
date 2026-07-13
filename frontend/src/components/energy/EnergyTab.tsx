"use client";

import { useState, useEffect, useCallback } from "react";
import { SorobanRpc, TransactionBuilder } from "@stellar/stellar-sdk";
import { useWallet } from "@/hooks/useWallet";
import { Spinner, StatusMessage } from "@/components/ui";
import { getGridTradeClient, rpcConfig } from "@/lib/contracts";
import type { DisplayEnergyOrder } from "@civicgrid/shared/types";

// ─── Single order card ────────────────────────────────────────────────────────

function OrderCard({
  order,
  onBuy,
  buying,
}: {
  order: DisplayEnergyOrder;
  onBuy: (orderId: string) => void;
  buying: boolean;
}) {
  return (
    <div className="card flex flex-col gap-3 hover:border-slate-700 transition-colors">
      <div className="flex items-start justify-between">
        <div>
          <p className="text-xs text-slate-500 uppercase tracking-widest font-semibold">
            Order #{order.id}
          </p>
          <p className="text-sm text-slate-400 font-mono mt-0.5">{order.producerShort}</p>
        </div>
        <span className="badge-green">Active</span>
      </div>

      <div className="grid grid-cols-3 gap-3 border-t border-slate-800 pt-3">
        <div>
          <p className="text-xs text-slate-500">Energy</p>
          <p className="text-base font-bold text-white">{order.amountKwh} kWh</p>
        </div>
        <div>
          <p className="text-xs text-slate-500">Price / kWh</p>
          <p className="text-base font-bold text-brand-300">{order.pricePerKwhUsdc} USDC</p>
        </div>
        <div>
          <p className="text-xs text-slate-500">Total</p>
          <p className="text-base font-bold text-white">{order.totalUsdc} USDC</p>
        </div>
      </div>

      <button
        className="btn-primary w-full mt-1"
        disabled={buying}
        onClick={() => onBuy(order.id)}
      >
        {buying ? (
          <span className="flex items-center justify-center gap-2">
            <Spinner size={16} /> Confirming…
          </span>
        ) : (
          "⚡ Buy Energy"
        )}
      </button>
    </div>
  );
}

// ─── Energy tab ───────────────────────────────────────────────────────────────

export function EnergyTab() {
  const { connected, publicKey, signTx } = useWallet();

  const [orders, setOrders] = useState<DisplayEnergyOrder[]>([]);
  const [loadingOrders, setLoadingOrders] = useState(false);
  const [buyingId, setBuyingId] = useState<string | null>(null);
  const [txStatus, setTxStatus] = useState<{
    variant: "success" | "error" | "info";
    message: string;
  } | null>(null);

  const fetchOrders = useCallback(async () => {
    setLoadingOrders(true);
    setTxStatus(null);
    try {
      const client = getGridTradeClient();
      const displayOrders = await client.getDisplayOrders();
      setOrders(displayOrders);
    } catch (err) {
      setTxStatus({
        variant: "error",
        message: err instanceof Error ? err.message : "Failed to load orders",
      });
    } finally {
      setLoadingOrders(false);
    }
  }, []);

  useEffect(() => {
    if (connected) void fetchOrders();
  }, [connected, fetchOrders]);

  const handleBuy = useCallback(
    async (orderId: string) => {
      if (!publicKey) return;
      setBuyingId(orderId);
      setTxStatus(null);

      try {
        const client = getGridTradeClient();
        const txXdr = await client.buildBuyEnergyTx(
          { consumer: publicKey, orderId: BigInt(orderId) },
          publicKey
        );

        // Sign with Freighter
        const signedXdr = await signTx(txXdr);

        // Submit to Soroban RPC
        const server = new SorobanRpc.Server(rpcConfig.rpcUrl, { allowHttp: false });
        const tx = TransactionBuilder.fromXDR(signedXdr, rpcConfig.networkPassphrase);
        const result = await server.sendTransaction(tx);

        if (result.status === "ERROR") {
          throw new Error(`Submission failed: ${JSON.stringify(result.errorResult)}`);
        }

        setTxStatus({
          variant: "success",
          message: `Purchase submitted! TX: ${result.hash}`,
        });

        // Refresh orders after a short delay
        setTimeout(() => void fetchOrders(), 5000);
      } catch (err) {
        setTxStatus({
          variant: "error",
          message: err instanceof Error ? err.message : "Transaction failed",
        });
      } finally {
        setBuyingId(null);
      }
    },
    [publicKey, signTx, fetchOrders]
  );

  if (!connected) {
    return (
      <div className="card text-center py-12 text-slate-400">
        Connect your Freighter wallet to view and buy energy orders.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-bold">Live Energy Orders</h2>
          <p className="text-sm text-slate-400">
            Purchase kWh tokens from verified producers. Fees go to the GridDAO treasury.
          </p>
        </div>
        <button
          className="btn-secondary"
          onClick={() => void fetchOrders()}
          disabled={loadingOrders}
        >
          {loadingOrders ? <Spinner size={16} /> : "↺ Refresh"}
        </button>
      </div>

      {txStatus && (
        <StatusMessage variant={txStatus.variant} message={txStatus.message} />
      )}

      {/* Orders grid */}
      {loadingOrders && orders.length === 0 && (
        <div className="flex justify-center py-12">
          <Spinner size={32} />
        </div>
      )}

      {!loadingOrders && orders.length === 0 && (
        <div className="card text-center py-12 text-slate-400">
          No active energy orders. The grid simulator will post new listings shortly.
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {orders.map((order) => (
          <OrderCard
            key={order.id}
            order={order}
            onBuy={(id) => void handleBuy(id)}
            buying={buyingId === order.id}
          />
        ))}
      </div>
    </div>
  );
}
