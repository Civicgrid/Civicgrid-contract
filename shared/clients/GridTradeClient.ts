import {
  Contract,
  SorobanRpc,
  TransactionBuilder,
  BASE_FEE,
  xdr,
  Address,
  nativeToScVal,
  scValToNative,
} from "@stellar/stellar-sdk";
import type {
  EnergyOrder,
  ListEnergyParams,
  BuyEnergyParams,
  DisplayEnergyOrder,
} from "../types/contracts.js";

export interface GridTradeClientOptions {
  contractId: string;
  rpcUrl: string;
  networkPassphrase: string;
}

/** Formats a bigint stroop amount as a USDC display string (7 decimals). */
function stroopsToUsdc(stroops: bigint): string {
  const whole = stroops / 10_000_000n;
  const frac = stroops % 10_000_000n;
  return `${whole}.${frac.toString().padStart(7, "0")}`;
}

function shortAddress(addr: string): string {
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

/**
 * Type-safe client wrapper for the grid_trade Soroban contract.
 */
export class GridTradeClient {
  private readonly contract: Contract;
  private readonly server: SorobanRpc.Server;
  private readonly networkPassphrase: string;

  constructor(opts: GridTradeClientOptions) {
    this.contract = new Contract(opts.contractId);
    this.server = new SorobanRpc.Server(opts.rpcUrl, { allowHttp: false });
    this.networkPassphrase = opts.networkPassphrase;
  }

  /** Returns the total number of energy orders ever created. */
  async getOrderCount(): Promise<bigint> {
    const result = await this.simulate("get_order_count");
    return scValToNative(result) as bigint;
  }

  /** Fetches a single order by ID. */
  async getOrder(orderId: bigint): Promise<EnergyOrder> {
    const result = await this.simulate(
      "get_order",
      nativeToScVal(orderId, { type: "u64" })
    );
    const raw = scValToNative(result) as Record<string, unknown>;
    return {
      id: raw["id"] as bigint,
      producer: raw["producer"] as string,
      amountKwh: raw["amount_kwh"] as bigint,
      pricePerKwh: raw["price_per_kwh"] as bigint,
      active: raw["active"] as boolean,
    };
  }

  /** Fetches all active orders (paginated by scanning from 0 to count). */
  async getActiveOrders(): Promise<EnergyOrder[]> {
    const count = await this.getOrderCount();
    const orders: EnergyOrder[] = [];
    // Fetch in parallel batches of 10
    for (let i = 0n; i < count; i += 10n) {
      const batch = Array.from(
        { length: Number(count - i < 10n ? count - i : 10n) },
        (_, j) => this.getOrder(i + BigInt(j))
      );
      const results = await Promise.all(batch);
      orders.push(...results.filter((o) => o.active));
    }
    return orders;
  }

  /** Returns display-ready energy orders. */
  async getDisplayOrders(): Promise<DisplayEnergyOrder[]> {
    const orders = await this.getActiveOrders();
    return orders.map((o) => {
      const total = o.amountKwh * o.pricePerKwh;
      return {
        id: o.id.toString(),
        producer: o.producer,
        producerShort: shortAddress(o.producer),
        amountKwh: o.amountKwh.toString(),
        pricePerKwhUsdc: stroopsToUsdc(o.pricePerKwh),
        totalUsdc: stroopsToUsdc(total),
        active: o.active,
      };
    });
  }

  /**
   * Builds an unsigned list_energy transaction XDR.
   * Signed by the producer via Freighter or the oracle backend.
   */
  async buildListEnergyTx(
    params: ListEnergyParams,
    sourcePublicKey: string
  ): Promise<string> {
    const account = await this.server.getAccount(sourcePublicKey);
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(
        this.contract.call(
          "list_energy",
          Address.fromString(params.producer).toScVal(),
          nativeToScVal(params.amountKwh, { type: "i128" }),
          nativeToScVal(params.pricePerKwh, { type: "i128" })
        )
      )
      .setTimeout(30)
      .build();

    const prepared = await this.server.prepareTransaction(tx);
    return prepared.toXDR();
  }

  /**
   * Builds an unsigned buy_energy transaction XDR.
   * Signed by the consumer via Freighter.
   */
  async buildBuyEnergyTx(
    params: BuyEnergyParams,
    sourcePublicKey: string
  ): Promise<string> {
    const account = await this.server.getAccount(sourcePublicKey);
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(
        this.contract.call(
          "buy_energy",
          Address.fromString(params.consumer).toScVal(),
          nativeToScVal(params.orderId, { type: "u64" })
        )
      )
      .setTimeout(30)
      .build();

    const prepared = await this.server.prepareTransaction(tx);
    return prepared.toXDR();
  }

  // ── Private helpers ──────────────────────────────────────────────────────

  private async simulate(method: string, ...args: xdr.ScVal[]): Promise<xdr.ScVal> {
    const dummyAccount = {
      accountId: () => "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN",
      sequenceNumber: () => "0",
      incrementSequenceNumber: () => {},
    } as Parameters<typeof TransactionBuilder>[0];

    const tx = new TransactionBuilder(dummyAccount, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(this.contract.call(method, ...args))
      .setTimeout(30)
      .build();

    const result = await this.server.simulateTransaction(tx);
    if (SorobanRpc.Api.isSimulationError(result)) {
      throw new Error(`${method} simulation failed: ${result.error}`);
    }

    const retval = (result as SorobanRpc.Api.SimulateTransactionSuccessResponse)
      .result?.retval;
    if (!retval) throw new Error(`${method} returned no value`);
    return retval;
  }
}
