/**
 * simulate_grid.ts — IoT Smart Meter Simulator
 *
 * Acts as a fleet of smart meters that periodically list energy on GridTrade
 * on behalf of verified producers. Each "producer" is a funded testnet account
 * whose secret key is in PRODUCER_SECRET_KEYS.
 *
 * Usage:
 *   npx tsx scripts/simulate_grid.ts
 *   # or: npm run simulate
 */

import "dotenv/config";
import {
  Keypair,
  SorobanRpc,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { GridTradeClient } from "@civicgrid/shared/clients";
import { config } from "../src/config.js";

// ─── Types ────────────────────────────────────────────────────────────────────

interface MeterReading {
  producerPublicKey: string;
  amountKwh: bigint;   // e.g. 10–100 kWh
  pricePerKwh: bigint; // in stroops (1 USDC = 10_000_000 stroops)
}

// ─── Config ───────────────────────────────────────────────────────────────────

/** How often to emit a new batch of listings (ms) */
const INTERVAL_MS = parseInt(process.env["SIM_INTERVAL_MS"] ?? "30000", 10);

/** Min/max kWh per listing */
const MIN_KWH = 10n;
const MAX_KWH = 100n;

/** Price range: 0.10–0.25 USDC/kWh in stroops */
const MIN_PRICE_STROOPS = 1_000_000n;  // 0.10 USDC
const MAX_PRICE_STROOPS = 2_500_000n;  // 0.25 USDC

// ─── Helpers ──────────────────────────────────────────────────────────────────

function randomBigIntInRange(min: bigint, max: bigint): bigint {
  const range = max - min + 1n;
  // Use Math.random() — sufficient for simulation, not for production keys
  return min + BigInt(Math.floor(Math.random() * Number(range)));
}

function formatUsdc(stroops: bigint): string {
  return `${(Number(stroops) / 10_000_000).toFixed(4)} USDC`;
}

async function submitSignedTx(
  xdr: string,
  keypair: Keypair,
  server: SorobanRpc.Server
): Promise<string> {
  const tx = TransactionBuilder.fromXDR(xdr, config.networkPassphrase);
  tx.sign(keypair);

  const result = await server.sendTransaction(tx);
  if (result.status === "ERROR") {
    throw new Error(
      `Transaction error: ${JSON.stringify(result.errorResult)}`
    );
  }

  const hash = result.hash;

  // Wait for confirmation
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const status = await server.getTransaction(hash);
    if (status.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS)
      return hash;
    if (status.status === SorobanRpc.Api.GetTransactionStatus.FAILED)
      throw new Error(`Transaction ${hash} failed on-chain`);
  }

  return hash; // unconfirmed but submitted
}

// ─── Main simulation loop ─────────────────────────────────────────────────────

async function emitListings(): Promise<void> {
  if (config.producerSecretKeys.length === 0) {
    console.warn(
      "⚠ No PRODUCER_SECRET_KEYS configured. Skipping listing round."
    );
    return;
  }

  const server = new SorobanRpc.Server(config.rpcUrl, { allowHttp: false });
  const gridTrade = new GridTradeClient({
    contractId: config.gridTradeAddress,
    rpcUrl: config.rpcUrl,
    networkPassphrase: config.networkPassphrase,
  });

  const timestamp = new Date().toISOString();
  console.log(`\n[${timestamp}] 🔌 Emitting energy listings…`);

  for (const secretKey of config.producerSecretKeys) {
    const keypair = Keypair.fromSecret(secretKey);
    const publicKey = keypair.publicKey();

    const reading: MeterReading = {
      producerPublicKey: publicKey,
      amountKwh: randomBigIntInRange(MIN_KWH, MAX_KWH),
      pricePerKwh: randomBigIntInRange(MIN_PRICE_STROOPS, MAX_PRICE_STROOPS),
    };

    console.log(
      `  Producer ${publicKey.slice(0, 8)}… listing ${reading.amountKwh} kWh @ ${formatUsdc(reading.pricePerKwh)}/kWh`
    );

    try {
      const txXdr = await gridTrade.buildListEnergyTx(
        {
          producer: publicKey,
          amountKwh: reading.amountKwh,
          pricePerKwh: reading.pricePerKwh,
        },
        publicKey
      );

      const txHash = await submitSignedTx(txXdr, keypair, server);
      console.log(`  ✔ Listed — tx: ${txHash}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`  ✘ Failed for ${publicKey.slice(0, 8)}: ${message}`);
    }
  }
}

// ─── Entry point ─────────────────────────────────────────────────────────────

console.log("╔══════════════════════════════════════════╗");
console.log("║     Civicgrid Grid Simulator Started     ║");
console.log("╚══════════════════════════════════════════╝");
console.log(`  Network     : ${config.network}`);
console.log(`  GridTrade   : ${config.gridTradeAddress}`);
console.log(`  Producers   : ${config.producerSecretKeys.length}`);
console.log(`  Interval    : ${INTERVAL_MS / 1000}s`);
console.log("");

// Run immediately then on interval
void emitListings();
setInterval(() => void emitListings(), INTERVAL_MS);
