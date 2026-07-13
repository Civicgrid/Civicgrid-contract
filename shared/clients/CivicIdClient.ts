import {
  Contract,
  SorobanRpc,
  TransactionBuilder,
  Networks,
  BASE_FEE,
  xdr,
  Address,
  nativeToScVal,
  scValToNative,
} from "@stellar/stellar-sdk";
import type {
  CredentialType,
  IssueCredentialParams,
  HasCredentialParams,
  KycStatus,
} from "../types/contracts.js";

export interface CivicIdClientOptions {
  contractId: string;
  rpcUrl: string;
  networkPassphrase: string;
}

/**
 * Type-safe client wrapper for the civic_id Soroban contract.
 * Used by both the oracle backend (to issue credentials) and the
 * frontend (to read credential status).
 */
export class CivicIdClient {
  private readonly contract: Contract;
  private readonly server: SorobanRpc.Server;
  private readonly networkPassphrase: string;

  constructor(opts: CivicIdClientOptions) {
    this.contract = new Contract(opts.contractId);
    this.server = new SorobanRpc.Server(opts.rpcUrl, { allowHttp: false });
    this.networkPassphrase = opts.networkPassphrase;
  }

  /** Read-only: checks whether a user holds an active credential. */
  async hasCredential(params: HasCredentialParams): Promise<boolean> {
    const { user, credentialType } = params;

    const result = await this.server.simulateTransaction(
      this.buildTx(
        "has_credential",
        Address.fromString(user).toScVal(),
        nativeToScVal(credentialType, { type: "symbol" })
      )
    );

    if (SorobanRpc.Api.isSimulationError(result)) {
      throw new Error(`has_credential simulation failed: ${result.error}`);
    }

    const retval = (result as SorobanRpc.Api.SimulateTransactionSuccessResponse)
      .result?.retval;
    return retval ? (scValToNative(retval) as boolean) : false;
  }

  /** Returns a full KycStatus for a given address. */
  async getKycStatus(address: string): Promise<KycStatus> {
    const credentialType: CredentialType = "KYC_VERIFIED";
    const verified = await this.hasCredential({ user: address, credentialType });
    return {
      address,
      verified,
      credentialType: verified ? credentialType : null,
      issuedLedger: null, // ledger not returned by has_credential; extend if needed
    };
  }

  /**
   * Builds an unsigned issue_credential transaction XDR.
   * The caller (oracle backend) must sign and submit it.
   */
  async buildIssueCredentialTx(
    params: IssueCredentialParams,
    sourcePublicKey: string
  ): Promise<string> {
    const account = await this.server.getAccount(sourcePublicKey);
    const tx = new TransactionBuilder(account, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(
        this.contract.call(
          "issue_credential",
          Address.fromString(params.user).toScVal(),
          nativeToScVal(params.credentialType, { type: "symbol" })
        )
      )
      .setTimeout(30)
      .build();

    const prepared = await this.server.prepareTransaction(tx);
    return prepared.toXDR();
  }

  // ── Private helpers ──────────────────────────────────────────────────────

  private buildTx(method: string, ...args: xdr.ScVal[]) {
    // Dummy source for simulation (fee doesn't matter)
    const dummyAccount = {
      accountId: () => "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN",
      sequenceNumber: () => "0",
      incrementSequenceNumber: () => {},
    } as Parameters<typeof TransactionBuilder>[0];

    return new TransactionBuilder(dummyAccount, {
      fee: BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(this.contract.call(method, ...args))
      .setTimeout(30)
      .build();
  }
}
