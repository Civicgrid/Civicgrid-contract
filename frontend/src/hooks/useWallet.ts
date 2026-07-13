"use client";

import { useState, useEffect, useCallback } from "react";
import {
  isConnected,
  getPublicKey,
  signTransaction,
  getNetworkDetails,
} from "@stellar/freighter-api";

export interface WalletState {
  connected: boolean;
  publicKey: string | null;
  network: string | null;
  connecting: boolean;
  error: string | null;
}

export interface UseWalletReturn extends WalletState {
  connect: () => Promise<void>;
  disconnect: () => void;
  signTx: (txXdr: string) => Promise<string>;
}

export function useWallet(): UseWalletReturn {
  const [state, setState] = useState<WalletState>({
    connected: false,
    publicKey: null,
    network: null,
    connecting: false,
    error: null,
  });

  // Re-check on mount (handles page reload with Freighter already authorized)
  useEffect(() => {
    void (async () => {
      try {
        const result = await isConnected();
        const connected = typeof result === "object" ? result.isConnected : result;
        if (connected) {
          const pkResult = await getPublicKey();
          const pk = typeof pkResult === "object" && "publicKey" in pkResult
            ? (pkResult as { publicKey: string }).publicKey
            : (pkResult as string);
          const netResult = await getNetworkDetails();
          const net = typeof netResult === "object" && "networkPassphrase" in netResult
            ? (netResult as { networkPassphrase: string }).networkPassphrase
            : null;
          setState({
            connected: true,
            publicKey: pk,
            network: net,
            connecting: false,
            error: null,
          });
        }
      } catch {
        // Freighter not installed — stay disconnected
      }
    })();
  }, []);

  const connect = useCallback(async () => {
    setState((s) => ({ ...s, connecting: true, error: null }));
    try {
      const pkResult = await getPublicKey();
      const pk = typeof pkResult === "object" && "publicKey" in pkResult
        ? (pkResult as { publicKey: string }).publicKey
        : (pkResult as string);
      if (!pk) throw new Error("Freighter did not return a public key.");
      const netResult = await getNetworkDetails();
      const net = typeof netResult === "object" && "networkPassphrase" in netResult
        ? (netResult as { networkPassphrase: string }).networkPassphrase
        : null;
      setState({
        connected: true,
        publicKey: pk,
        network: net,
        connecting: false,
        error: null,
      });
    } catch (err) {
      setState((s) => ({
        ...s,
        connecting: false,
        error: err instanceof Error ? err.message : "Failed to connect wallet",
      }));
    }
  }, []);

  const disconnect = useCallback(() => {
    setState({
      connected: false,
      publicKey: null,
      network: null,
      connecting: false,
      error: null,
    });
  }, []);

  const signTx = useCallback(
    async (txXdr: string): Promise<string> => {
      if (!state.publicKey) throw new Error("Wallet not connected");
      const result = await signTransaction(txXdr, {
        accountToSign: state.publicKey,
      });
      // Freighter v2 returns { signedTxXdr } or a string
      if (typeof result === "object" && "signedTxXdr" in result) {
        return (result as { signedTxXdr: string }).signedTxXdr;
      }
      return result as string;
    },
    [state.publicKey]
  );

  return { ...state, connect, disconnect, signTx };
}
