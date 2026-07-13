# Civicgrid

**A Decentralized Civic Organization on Stellar / Soroban**

Civicgrid combines on-chain identity verification, peer-to-peer energy trading, and a DAO treasury into a single cohesive protocol. Verified citizens can buy and sell tokenized kilowatt-hours; every trade generates a protocol fee that flows automatically into a multi-sig treasury that streams grants to community projects.

---

## Table of Contents

- [Architecture Overview](#architecture-overview)
- [Repository Structure](#repository-structure)
- [Smart Contracts](#smart-contracts)
  - [CivicID](#1-civicid-civic_id)
  - [GridTrade](#2-gridtrade-grid_trade)
  - [GridDAO](#3-griddao-grid_dao)
- [Backend Oracle](#backend-oracle)
- [Frontend](#frontend)
- [Shared Package](#shared-package)
- [Getting Started](#getting-started)
  - [Prerequisites](#prerequisites)
  - [1. Build Contracts](#1-build-contracts)
  - [2. Deploy](#2-deploy)
  - [3. Run the Backend](#3-run-the-backend)
  - [4. Run the Frontend](#4-run-the-frontend)
- [Environment Variables](#environment-variables)
- [Security Design](#security-design)
- [Tech Stack](#tech-stack)

---

## Architecture Overview

```
┌─────────────────────────────────────────────────────────┐
│                      Frontend (Next.js 15)               │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐  │
│  │ Identity Tab │  │  Energy Tab  │  │   DAO Tab    │  │
│  └──────┬───────┘  └──────┬───────┘  └──────┬───────┘  │
│         │   Freighter Wallet (signs txs)      │          │
└─────────┼──────────────────┼─────────────────┼──────────┘
          │                  │                  │
          ▼                  ▼                  ▼
┌─────────────────────────────────────────────────────────┐
│                   Soroban RPC (Testnet)                   │
│                                                          │
│  ┌────────────┐   ┌─────────────┐   ┌───────────────┐  │
│  │  civic_id  │◄──│  grid_trade │──►│   grid_dao    │  │
│  │            │   │             │   │               │  │
│  │ Soulbound  │   │ KYC-gated   │   │ Multi-sig     │  │
│  │ credentials│   │ energy swap │   │ treasury +    │  │
│  │ (oracle)   │   │ + fee route │   │ streaming     │  │
│  └────────────┘   └─────────────┘   │ grants        │  │
│                                      └───────────────┘  │
└─────────────────────────────────────────────────────────┘
          ▲
          │  signs & submits issue_credential
┌─────────┴──────────────────────────────┐
│         Backend Oracle (Node.js)        │
│  POST /api/verify  — KYC provider      │
│  simulate_grid.ts  — IoT smart meters  │
└────────────────────────────────────────┘
```

**Data flow for energy trading:**

1. User requests KYC via the Identity tab → oracle verifies and calls `issue_credential` on `civic_id`.
2. Verified producer lists energy via `grid_trade::list_energy` (cross-contract KYC check).
3. Consumer calls `grid_trade::buy_energy` → USDC atomic swap: net amount to producer, fee to `grid_dao`.
4. DAO members create vesting grants; grantees call `claim_grant` to stream USDC linearly over time.

---

## Repository Structure

```
Civicgrid-contract/
├── Cargo.toml                    # Cargo workspace (resolver = "2")
├── deploy_org.sh                 # Sequenced deployment script
│
├── contracts/
│   ├── civic_id/                 # Soulbound identity contract
│   │   ├── Cargo.toml
│   │   └── src/lib.rs
│   ├── grid_trade/               # P2P energy trading contract
│   │   ├── Cargo.toml
│   │   └── src/lib.rs
│   └── grid_dao/                 # Multi-sig treasury & grants contract
│       ├── Cargo.toml
│       └── src/lib.rs
│
├── shared/                       # TypeScript types + contract clients
│   ├── package.json
│   ├── tsconfig.json
│   ├── index.ts
│   ├── types/contracts.ts
│   └── clients/
│       ├── CivicIdClient.ts
│       ├── GridTradeClient.ts
│       └── GridDaoClient.ts
│
├── backend/                      # Node.js oracle + grid simulator
│   ├── package.json
│   ├── tsconfig.json
│   ├── .env.example
│   ├── src/
│   │   ├── index.ts              # Express server
│   │   ├── config.ts             # Env loader
│   │   └── routes/verify.ts      # /api/verify route
│   └── scripts/
│       └── simulate_grid.ts      # IoT meter simulator
│
└── frontend/                     # Next.js 15 dashboard
    ├── package.json
    ├── tsconfig.json
    ├── next.config.ts
    ├── tailwind.config.ts
    ├── .env.example
    └── src/
        ├── app/
        │   ├── layout.tsx
        │   ├── page.tsx
        │   └── globals.css
        ├── components/
        │   ├── identity/IdentityTab.tsx
        │   ├── energy/EnergyTab.tsx
        │   ├── dao/DaoTab.tsx
        │   └── ui/               # Shared UI primitives
        ├── hooks/useWallet.ts    # Freighter wallet hook
        └── lib/contracts.ts      # Contract client factory
```

---

## Smart Contracts

All contracts are written in Rust with `#![no_std]` and `soroban-sdk 22.0.0`.

### 1. CivicID (`civic_id`)

The identity layer. Acts as the KYC oracle registry — only the trusted oracle address (set at initialization) can issue credentials.

**Storage**
| Key | Location | Type | Description |
|-----|----------|------|-------------|
| `AdminKey::Admin` | Instance | `Address` | KYC oracle address |
| `CredentialKey { user, credential_type }` | Persistent | `CredentialRecord` | Issued credential |

**Entry Points**

| Function | Auth | Description |
|----------|------|-------------|
| `initialize(env, admin)` | None | One-time setup. Panics if called twice. |
| `get_admin(env) → Address` | None | Returns the oracle address. |
| `issue_credential(env, user, credential_type)` | Admin | Mints a soulbound credential. Emits `(civic_id, issued)` event. |
| `has_credential(env, user, credential_type) → bool` | None | Read-only cross-contract check. |
| `transfer(...)` | — | Always panics: `"soulbound: transfer not allowed"`. |

**Credential types:** `KYC_VERIFIED`, `KYC_BASIC`, `KYC_ADVANCED` (extensible via the oracle).

---

### 2. GridTrade (`grid_trade`)

The energy marketplace. KYC-gates both sides of every trade via a cross-contract call to `civic_id`. Protocol fees are forwarded automatically to the DAO.

**Storage**
| Key | Location | Type | Description |
|-----|----------|------|-------------|
| `DataKey::Config` | Instance | `Config` | Contract config |
| `DataKey::OrderCount` | Instance | `u64` | Auto-increment counter |
| `DataKey::Order(id)` | Persistent | `EnergyOrder` | Individual order |

**`Config` fields:** `civic_id_address`, `dao_address`, `usdc_address`, `fee_bps`.

**Entry Points**

| Function | Auth | Description |
|----------|------|-------------|
| `initialize(env, civic_id_address, dao_address, usdc_address, fee_bps)` | None | One-time setup. |
| `list_energy(env, producer, amount_kwh, price_per_kwh) → u64` | Producer | KYC-checks producer, stores order, returns order ID. |
| `buy_energy(env, consumer, order_id)` | Consumer | KYC-checks consumer, executes atomic USDC swap, routes fee to DAO. |
| `get_order(env, order_id) → EnergyOrder` | None | Read order by ID. |
| `get_order_count(env) → u64` | None | Total orders created. |

**Fee calculation:**
```
total       = amount_kwh × price_per_kwh
fee         = total × fee_bps / 10_000   (e.g. 50 bps = 0.5%)
net         = total − fee
→ net  transferred: consumer → producer
→ fee  transferred: consumer → dao_address
```

---

### 3. GridDAO (`grid_dao`)

The treasury. Receives protocol fees from GridTrade, holds them under a multi-sig, and distributes them as linearly-vesting grants to community projects.

**Storage**
| Key | Location | Type | Description |
|-----|----------|------|-------------|
| `DataKey::Signers` | Instance | `Vec<Address>` | Authorised signers |
| `DataKey::Threshold` | Instance | `u32` | Required approvals |
| `DataKey::UsdcAddress` | Instance | `Address` | USDC token contract |
| `DataKey::TotalDeposited` | Instance | `i128` | Lifetime deposit total |
| `DataKey::Grant(address)` | Persistent | `Grant` | Per-grantee vesting record |

**Entry Points**

| Function | Auth | Description |
|----------|------|-------------|
| `initialize(env, signers, threshold, usdc_address)` | None | One-time setup. Validates threshold ∈ [1, signers.len()]. |
| `deposit(env, from, amount)` | `from` | Transfers USDC into the treasury. Emits `(deposit, from)` event. |
| `create_grant(env, grantee, total_amount, duration_secs, signatures)` | Each signer in `signatures` | Validates quorum + signer membership. Creates vesting `Grant`. |
| `claim_grant(env, grantee)` | Grantee | Computes linearly unlocked amount, transfers claimable USDC. |
| `get_grant(env, grantee) → Grant` | None | Read grant record. |
| `get_balance(env) → i128` | None | Current USDC balance. |
| `get_treasury_info(env) → TreasuryInfo` | None | Signers, threshold, total deposited. |

**Linear vesting formula:**
```
unlocked   = total_amount × min(elapsed, duration_secs) / duration_secs
claimable  = unlocked − claimed_amount
```
Re-entrancy is prevented by updating `claimed_amount` in storage **before** the token transfer (Checks-Effects-Interactions pattern).

---

## Backend Oracle

An Express.js server that acts as the trusted KYC provider and an IoT grid simulator.

### `POST /api/verify`

Submits a KYC request. On success, the oracle signs and submits an `issue_credential` transaction.

**Request body:**
```json
{
  "address": "G...",
  "fullName": "Jane Doe",
  "documentId": "AB1234567"
}
```

**Response (success):**
```json
{
  "success": true,
  "address": "G...",
  "txHash": "abc123...",
  "message": "KYC credential issued successfully."
}
```

### `GET /api/verify/:address`

Returns the current KYC status for a Stellar address by querying `civic_id::has_credential` via simulation.

### `GET /health`

Returns service health and configured contract addresses.

### Grid Simulator (`scripts/simulate_grid.ts`)

Runs as a background process simulating IoT smart meters. On a configurable interval (default 30 s), it builds and submits `list_energy` transactions for each producer keypair in `PRODUCER_SECRET_KEYS`, with randomised kWh amounts (10–100 kWh) and prices (0.10–0.25 USDC/kWh).

```bash
npm run simulate
# or directly:
npx tsx scripts/simulate_grid.ts
```

---

## Frontend

A Next.js 15 single-page dashboard with three tabs, styled with Tailwind CSS. Wallet interaction uses the Freighter browser extension.

### Identity Tab
- Checks on-chain KYC status by simulating `has_credential`.
- Displays a Soulbound Token card for verified users.
- Provides a KYC request form that calls the oracle backend.

### Energy Tab
- Fetches all active `EnergyOrder` records from `grid_trade`.
- Displays them in a responsive grid with price, kWh, and total USDC.
- **Buy** button builds a `buy_energy` transaction, prompts Freighter to sign, and submits it to Soroban RPC.
- Auto-refreshes after a confirmed purchase.

### DAO Tab
- Displays real-time treasury TVL, total deposited, and multi-sig config.
- Lists active streaming grants with a progress bar showing claimed vs. total.
- **Claim** button builds a `claim_grant` transaction and submits it via Freighter.

---

## Shared Package

`@civicgrid/shared` is a strict TypeScript package (zero `any`, `noUncheckedIndexedAccess`) consumed by both the backend and frontend.

**Types** (`shared/types/contracts.ts`): `CredentialRecord`, `EnergyOrder`, `Grant`, `TreasuryInfo`, `DisplayEnergyOrder`, `DisplayGrant`, `KycStatus`, and all parameter interfaces.

**Clients** (`shared/clients/`): Thin wrappers around `@stellar/stellar-sdk` that expose typed async methods. Read-only calls use `simulateTransaction`; write calls return a prepared XDR string for the caller to sign and submit.

| Client | Key methods |
|--------|-------------|
| `CivicIdClient` | `hasCredential`, `getKycStatus`, `buildIssueCredentialTx` |
| `GridTradeClient` | `getOrder`, `getOrderCount`, `getActiveOrders`, `getDisplayOrders`, `buildListEnergyTx`, `buildBuyEnergyTx` |
| `GridDaoClient` | `getBalance`, `getTreasuryInfo`, `getGrant`, `getDisplayGrant`, `buildCreateGrantTx`, `buildClaimGrantTx`, `buildDepositTx` |

---

## Getting Started

### Prerequisites

| Tool | Version | Notes |
|------|---------|-------|
| Rust | 1.78+ | `rustup target add wasm32-unknown-unknown` |
| `stellar` CLI | 21+ | [Install guide](https://developers.stellar.org/docs/tools/developer-tools/cli/install-cli) |
| Node.js | 20+ | |
| pnpm / npm | any | |
| Freighter | latest | Browser extension for wallet signing |

---

### 1. Build Contracts

```bash
# From the workspace root
stellar contract build --release
```

Compiled WASMs land in `target/wasm32-unknown-unknown/release/`.

**Run contract tests:**
```bash
cargo test --workspace
```

---

### 2. Deploy

Copy and fill in the deployment environment:

```bash
cp backend/.env.example .env
# Edit .env:
#   DEPLOYER_SECRET   — funded testnet account
#   ADMIN_ADDRESS     — oracle public key (matches ORACLE_SECRET_KEY)
#   USDC_ADDRESS      — testnet USDC contract ID
#   DAO_SIGNERS       — space-separated signer addresses
#   DAO_THRESHOLD     — e.g. 2
#   FEE_BPS           — e.g. 50 (= 0.5%)
```

Run the deployment script:

```bash
chmod +x deploy_org.sh
./deploy_org.sh testnet
```

The script:
1. Builds all contracts.
2. Deploys and initializes `civic_id` (with the oracle address).
3. Deploys and initializes `grid_dao` (with signers and threshold).
4. Deploys and initializes `grid_trade` (passing both addresses + fee config).
5. Writes contract addresses to `.deployed.testnet.env`.

---

### 3. Run the Backend

```bash
cd backend
cp .env.example .env
# Fill in ORACLE_SECRET_KEY, contract addresses from .deployed.testnet.env

npm install
npm run dev          # KYC oracle on http://localhost:3001
npm run simulate     # Grid simulator (separate terminal)
```

---

### 4. Run the Frontend

```bash
cd frontend
cp .env.example .env.local
# Fill in contract addresses from .deployed.testnet.env

npm install
npm run dev          # http://localhost:3000
```

Open `http://localhost:3000`, connect Freighter (set to Testnet), and use the three tabs.

---

## Environment Variables

### Backend (`backend/.env`)

| Variable | Required | Description |
|----------|----------|-------------|
| `PORT` | No | Server port (default `3001`) |
| `NETWORK` | No | `testnet` or `mainnet` (default `testnet`) |
| `RPC_URL` | No | Soroban RPC endpoint |
| `NETWORK_PASSPHRASE` | No | Stellar network passphrase |
| `ORACLE_SECRET_KEY` | **Yes** | Signing key for the KYC oracle |
| `CIVIC_ID_ADDRESS` | **Yes** | Deployed `civic_id` contract ID |
| `GRID_TRADE_ADDRESS` | **Yes** | Deployed `grid_trade` contract ID |
| `GRID_DAO_ADDRESS` | **Yes** | Deployed `grid_dao` contract ID |
| `USDC_ADDRESS` | **Yes** | USDC token contract ID |
| `PRODUCER_SECRET_KEYS` | No | Comma-separated producer keys for the simulator |
| `SIM_INTERVAL_MS` | No | Simulator listing interval (default `30000`) |
| `FRONTEND_URL` | No | CORS allowed origin (default `http://localhost:3000`) |

### Frontend (`frontend/.env.local`)

| Variable | Description |
|----------|-------------|
| `NEXT_PUBLIC_NETWORK` | `testnet` or `mainnet` |
| `NEXT_PUBLIC_CIVIC_ID_ADDRESS` | `civic_id` contract ID |
| `NEXT_PUBLIC_GRID_TRADE_ADDRESS` | `grid_trade` contract ID |
| `NEXT_PUBLIC_GRID_DAO_ADDRESS` | `grid_dao` contract ID |
| `NEXT_PUBLIC_USDC_ADDRESS` | USDC contract ID |
| `NEXT_PUBLIC_ORACLE_URL` | Backend URL (default `http://localhost:3001`) |
| `NEXT_PUBLIC_DEMO_GRANTEES` | Comma-separated addresses to show on the DAO tab |

---

## Security Design

**Soulbound enforcement** — `civic_id` exposes a `transfer` function that unconditionally panics with `"soulbound: transfer not allowed"`. There is no other path to move a credential.

**Oracle exclusivity** — `issue_credential` calls `admin.require_auth()`, so only the oracle keypair can mint credentials. The admin address is set once at initialization and cannot be changed.

**KYC gating** — Both `list_energy` and `buy_energy` make a cross-contract call to `has_credential` before any state change. An unverified account cannot participate in energy trading regardless of USDC balance.

**Re-entrancy protection** — `claim_grant` follows Checks-Effects-Interactions: `claimed_amount` is written to storage before the USDC token transfer. A re-entrant call would see the already-updated balance and get zero claimable tokens.

**Multi-sig grants** — `create_grant` requires `signatures.len() >= threshold`, validates every address against the registered signer list, and calls `require_auth` on each signer. A single compromised key cannot drain the treasury.

**Input validation** — All numeric inputs (amounts, prices, thresholds) are validated to be positive and within sane ranges at the contract boundary.

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Smart contracts | Rust, `soroban-sdk 22.0.0`, `wasm32-unknown-unknown` |
| Blockchain | Stellar / Soroban (testnet + mainnet) |
| Wallet | Freighter (`@stellar/freighter-api 2.0.0`) |
| SDK | `@stellar/stellar-sdk 12.3.0` |
| Frontend | Next.js 15, React 19, Tailwind CSS 3, TypeScript 5 |
| Backend | Node.js 20, Express 4, Zod, tsx |
| Shared types | TypeScript (strict, zero `any`) |
| Deployment | `stellar` CLI, `deploy_org.sh` |
