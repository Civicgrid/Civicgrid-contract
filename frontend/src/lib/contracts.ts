import { CivicIdClient, GridTradeClient, GridDaoClient } from "@civicgrid/shared/clients";

const network = process.env["NEXT_PUBLIC_NETWORK"] ?? "testnet";
const rpcUrl =
  network === "mainnet"
    ? "https://soroban-mainnet.stellar.org"
    : "https://soroban-testnet.stellar.org";
const networkPassphrase =
  network === "mainnet"
    ? "Public Global Stellar Network ; September 2015"
    : "Test SDF Network ; September 2015";

function requireAddr(key: string): string {
  const val = process.env[key];
  if (!val) throw new Error(`Missing env var ${key}`);
  return val;
}

export const contractAddresses = {
  civicId: requireAddr("NEXT_PUBLIC_CIVIC_ID_ADDRESS"),
  gridTrade: requireAddr("NEXT_PUBLIC_GRID_TRADE_ADDRESS"),
  gridDao: requireAddr("NEXT_PUBLIC_GRID_DAO_ADDRESS"),
  usdc: requireAddr("NEXT_PUBLIC_USDC_ADDRESS"),
};

export const rpcConfig = { rpcUrl, networkPassphrase };

export function getCivicIdClient(): CivicIdClient {
  return new CivicIdClient({
    contractId: contractAddresses.civicId,
    ...rpcConfig,
  });
}

export function getGridTradeClient(): GridTradeClient {
  return new GridTradeClient({
    contractId: contractAddresses.gridTrade,
    ...rpcConfig,
  });
}

export function getGridDaoClient(): GridDaoClient {
  return new GridDaoClient({
    contractId: contractAddresses.gridDao,
    ...rpcConfig,
  });
}

export const ORACLE_URL =
  process.env["NEXT_PUBLIC_ORACLE_URL"] ?? "http://localhost:3001";
