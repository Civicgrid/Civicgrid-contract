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
  Grant,
  TreasuryInfo,
  DisplayGrant,
  CreateGrantParams,
  DepositParams,
} from "../types/contracts.js";

export interface GridDaoClientOptions {
  contractId: string;
  rpcUrl: string;
  networkPassphrase: string;
}

function stroopsToUsdc(stroops: bigint): string {
  const whole = stroops / 10_000_000n;
  const frac = stroops % 10_000_000n;
  return `${whole}.${frac.toString().padStart(7, "0")}`;
}

function shortAddress(addr: string): string {
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

/**
 * Type-safe client wrapper for the grid_dao Soroban contract.
 */
export class GridDaoClient {
  private readonly contract: Contract;
  private readonly server: SorobanRpc.Server;
  private readonly networkPassphrase: string;

  constructor(opts: GridDaoClientOptions) {
    this.contract = new Contract(opts.contractId);
    this.server = new SorobanRpc.Server(opts.rpcUrl, { allowHttp: false });
    this.networkPassphrase = opts.networkPassphrase;
  }

  /** Returns the contract's current USDC balance (TVL). */
  async getBalance(): Promise<bigint> {
    const result = await this.simulate("get_balance");
    return scValToNative(result) as bigint;
  }

  /** Returns treasury metadata: signers, threshold, total deposited. */
  async getTreasuryInfo(): Promise<TreasuryInfo> {
    const result = await this.simulate("get_treasury_info");
    const raw = scValToNative(result) as Record<string, unknown>;
    return {
      signers: raw["signers"] as string[],
      threshold: raw["threshold"] as number,
      totalDeposited: raw["total_deposited"] as bigint,
    };
  }

  /** Returns a specific grant by grantee address. */
  async getGrant(grantee: string): Promise<Grant> {
    const result = await this.simulate(
      "get_grant",
      Address.fromString(grantee).toScVal()
    );
    const raw = scValToNative(result) as Record<string, unknown>;
    return {
      grantee: raw["grantee"] as string,
      totalAmount: raw["total_amount"] as bigint,
      claimedAmount: raw["claimed_amount"] as bigint,
      startTime: raw["start_time"] as bigint,
      durationSecs: raw["duration_secs"] as bigint,
      active: raw["active"] as boolean,
    };
  }

  /** Returns a display-ready grant with streaming progress computed client-side. */
  async getDisplayGrant(grantee: string): Promise<DisplayGrant> {
    const grant = await this.getGrant(grantee);
    const nowSecs = BigInt(Math.floor(Date.now() / 1000));
    const elapsed = nowSecs - grant.startTime;
    const unlocked =
      elapsed >= grant.durationSecs
        ? grant.totalAmount
        : (grant.totalAmount * elapsed) / grant.durationSecs;
    const claimable =
      unlocked > grant.claimedAmount ? unlocked - grant.claimedAmount : 0n;
    const progressPercent =
      grant.totalAmount > 0n
        ? Number((grant.claimedAmount * 100n) / grant.totalAmount)
        : 0;

    return {
      grantee: grant.grantee,
      granteeShort: shortAddress(grant.grantee),
      totalAmountUsdc: stroopsToUsdc(grant.totalAmount),
      claimedAmountUsdc: stroopsToUsdc(grant.claimedAmount),
      claimableUsdc: stroopsToUsdc(claimable),
      progressPercent,
      active: grant.active,
      startTime: new Date(Number(grant.startTime) * 1000),
      endsAt: new Date(Number(grant.startTime + grant.durationSecs) * 1000),
    };
  }

  /**
   * Builds an unsigned create_grant transaction XDR.
   * Each signer in params.signatures must separately authorize it.
   */
  async buildCreateGrantTx(
    params: CreateGrantParams,
    sourcePublicKey: string
  ): Promise<string> {
    const account = await this.server.getAccount(sourcePublicKey);
    const signerVals = params.signatures.map((s) =>
      Address.fromString(s).toScVal()
    );
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(
        this.contract.call(
          "create_grant",
          Address.fromString(params.grantee).toScVal(),
          nativeToScVal(params.totalAmount, { type: "i128" }),
          nativeToScVal(params.durationSecs, { type: "u64" }),
          xdr.ScVal.scvVec(signerVals)
        )
      )
      .setTimeout(30)
      .build();
    const prepared = await this.server.prepareTransaction(tx);
    return prepared.toXDR();
  }

  /**
   * Builds an unsigned claim_grant transaction XDR.
   * Signed by the grantee via Freighter.
   */
  async buildClaimGrantTx(
    grantee: string,
    sourcePublicKey: string
  ): Promise<string> {
    const account = await this.server.getAccount(sourcePublicKey);
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(
        this.contract.call(
          "claim_grant",
          Address.fromString(grantee).toScVal()
        )
      )
      .setTimeout(30)
      .build();
    const prepared = await this.server.prepareTransaction(tx);
    return prepared.toXDR();
  }

  /**
   * Builds an unsigned deposit transaction XDR.
   */
  async buildDepositTx(
    params: DepositParams,
    sourcePublicKey: string
  ): Promise<string> {
    const account = await this.server.getAccount(sourcePublicKey);
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(
        this.contract.call(
          "deposit",
          Address.fromString(params.from).toScVal(),
          nativeToScVal(params.amount, { type: "i128" })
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
