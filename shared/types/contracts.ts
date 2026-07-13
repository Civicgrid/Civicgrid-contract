// ─── Soroban contract address config ─────────────────────────────────────────
export interface ContractAddresses {
  civicId: string;
  gridTrade: string;
  gridDao: string;
  usdc: string;
}

// ─── CivicID ──────────────────────────────────────────────────────────────────
export type CredentialType = "KYC_VERIFIED" | "KYC_BASIC" | "KYC_ADVANCED";

export interface CredentialRecord {
  user: string;
  credentialType: CredentialType;
  issuedLedger: number;
  active: boolean;
}

export interface IssueCredentialParams {
  user: string;
  credentialType: CredentialType;
}

export interface HasCredentialParams {
  user: string;
  credentialType: CredentialType;
}

// ─── GridTrade ────────────────────────────────────────────────────────────────
export interface EnergyOrder {
  id: bigint;
  producer: string;
  amountKwh: bigint;
  pricePerKwh: bigint;
  active: boolean;
}

/** Price is in stroops (1 XLM = 10_000_000 stroops) of USDC */
export interface ListEnergyParams {
  producer: string;
  amountKwh: bigint;
  pricePerKwh: bigint;
}

export interface BuyEnergyParams {
  consumer: string;
  orderId: bigint;
}

// ─── GridDAO ──────────────────────────────────────────────────────────────────
export interface Grant {
  grantee: string;
  totalAmount: bigint;
  claimedAmount: bigint;
  startTime: bigint;
  durationSecs: bigint;
  active: boolean;
}

export interface TreasuryInfo {
  signers: string[];
  threshold: number;
  totalDeposited: bigint;
}

export interface CreateGrantParams {
  grantee: string;
  totalAmount: bigint;
  durationSecs: bigint;
  signatures: string[];
}

export interface DepositParams {
  from: string;
  amount: bigint;
}

// ─── UI-layer derived types ───────────────────────────────────────────────────

/** A hydrated energy order with display-friendly fields */
export interface DisplayEnergyOrder {
  id: string;
  producer: string;
  producerShort: string;
  amountKwh: string;
  pricePerKwhUsdc: string;
  totalUsdc: string;
  active: boolean;
}

/** A hydrated grant with streaming progress */
export interface DisplayGrant {
  grantee: string;
  granteeShort: string;
  totalAmountUsdc: string;
  claimedAmountUsdc: string;
  claimableUsdc: string;
  progressPercent: number;
  active: boolean;
  startTime: Date;
  endsAt: Date;
}

export interface KycStatus {
  address: string;
  verified: boolean;
  credentialType: CredentialType | null;
  issuedLedger: number | null;
}
