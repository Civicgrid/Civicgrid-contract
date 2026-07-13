import "dotenv/config";

function require_env(key: string): string {
  const val = process.env[key];
  if (!val) throw new Error(`Missing required environment variable: ${key}`);
  return val;
}

export const config = {
  port: parseInt(process.env["PORT"] ?? "3001", 10),
  network: (process.env["NETWORK"] ?? "testnet") as "testnet" | "mainnet",
  rpcUrl:
    process.env["RPC_URL"] ??
    "https://soroban-testnet.stellar.org",
  networkPassphrase:
    process.env["NETWORK_PASSPHRASE"] ??
    "Test SDF Network ; September 2015",

  // Oracle signing key — keeps the KYC oracle's Stellar keypair
  oracleSecretKey: require_env("ORACLE_SECRET_KEY"),

  // Deployed contract addresses
  civicIdAddress: require_env("CIVIC_ID_ADDRESS"),
  gridTradeAddress: require_env("GRID_TRADE_ADDRESS"),
  gridDaoAddress: require_env("GRID_DAO_ADDRESS"),
  usdcAddress: require_env("USDC_ADDRESS"),

  // Grid simulator: comma-separated list of verified producer secret keys
  producerSecretKeys: (process.env["PRODUCER_SECRET_KEYS"] ?? "").split(",").filter(Boolean),
} as const;
