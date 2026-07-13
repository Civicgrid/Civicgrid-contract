#![no_std]

use soroban_sdk::{
    contract, contractimpl, contracttype, symbol_short, token, vec,
    Address, Env, Vec,
};

// ---------------------------------------------------------------------------
// Storage keys
// ---------------------------------------------------------------------------

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    /// Vec<Address> — authorised signers
    Signers,
    /// u32 — approval threshold
    Threshold,
    /// Address — USDC token contract
    UsdcAddress,
    /// i128 — total USDC deposited into the treasury (lifetime)
    TotalDeposited,
    /// Grant record keyed by grantee address
    Grant(Address),
}

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/// A vesting grant stored on-chain.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct Grant {
    pub grantee: Address,
    pub total_amount: i128,
    pub claimed_amount: i128,
    pub start_time: u64,
    pub duration_secs: u64,
    pub active: bool,
}

/// Summary returned by `get_treasury_info`.
#[contracttype]
#[derive(Clone, Debug)]
pub struct TreasuryInfo {
    pub signers: Vec<Address>,
    pub threshold: u32,
    pub total_deposited: i128,
}

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

#[contract]
pub struct GridDaoContract;

#[contractimpl]
impl GridDaoContract {
    // -----------------------------------------------------------------------
    // Admin / initialisation
    // -----------------------------------------------------------------------

    /// Initialise the treasury.  May only be called once (panics if already set).
    pub fn initialize(
        env: Env,
        signers: Vec<Address>,
        threshold: u32,
        usdc_address: Address,
    ) {
        // Guard: already initialised
        if env.storage().instance().has(&DataKey::Threshold) {
            panic!("already initialized");
        }

        if signers.is_empty() {
            panic!("signers list must not be empty");
        }
        if threshold == 0 || threshold as u32 > signers.len() {
            panic!("invalid threshold");
        }

        env.storage().instance().set(&DataKey::Signers, &signers);
        env.storage().instance().set(&DataKey::Threshold, &threshold);
        env.storage().instance().set(&DataKey::UsdcAddress, &usdc_address);
        env.storage().instance().set(&DataKey::TotalDeposited, &0_i128);
    }

    // -----------------------------------------------------------------------
    // Deposit
    // -----------------------------------------------------------------------

    /// Deposit USDC into the treasury.
    /// `from` must authorise the call; the USDC is pulled from `from` to the contract.
    pub fn deposit(env: Env, from: Address, amount: i128) {
        if amount <= 0 {
            panic!("amount must be positive");
        }

        // The depositor must sign.
        from.require_auth();

        // Transfer USDC into the contract.
        let usdc_addr: Address = env.storage().instance().get(&DataKey::UsdcAddress).unwrap();
        let usdc = token::Client::new(&env, &usdc_addr);
        usdc.transfer(&from, &env.current_contract_address(), &amount);

        // Update lifetime total.
        let mut total: i128 = env
            .storage()
            .instance()
            .get(&DataKey::TotalDeposited)
            .unwrap_or(0);
        total += amount;
        env.storage().instance().set(&DataKey::TotalDeposited, &total);

        // Emit event: topics = (symbol "deposit", from), data = amount
        env.events().publish(
            (symbol_short!("deposit"), from),
            amount,
        );
    }

    // -----------------------------------------------------------------------
    // Create grant (multi-sig)
    // -----------------------------------------------------------------------

    /// Create a linear-vesting grant for `grantee`.
    ///
    /// `signatures` must contain at least `threshold` addresses, each of which
    /// must be a registered signer.  Every signer in `signatures` is required
    /// to authorise this transaction (`require_auth`).
    pub fn create_grant(
        env: Env,
        grantee: Address,
        total_amount: i128,
        duration_secs: u64,
        signatures: Vec<Address>,
    ) {
        if total_amount <= 0 {
            panic!("total_amount must be positive");
        }
        if duration_secs == 0 {
            panic!("duration_secs must be > 0");
        }

        // Load governance parameters.
        let threshold: u32 = env
            .storage()
            .instance()
            .get(&DataKey::Threshold)
            .expect("not initialized");
        let signers: Vec<Address> = env
            .storage()
            .instance()
            .get(&DataKey::Signers)
            .expect("not initialized");

        // Check quorum.
        if (signatures.len() as u32) < threshold {
            panic!("insufficient signatures");
        }

        // Validate each signer and collect their auth.
        for signer in signatures.iter() {
            // Must be a registered signer.
            if !signers.contains(&signer) {
                panic!("unknown signer");
            }
            // Each signer must actually sign this transaction.
            signer.require_auth();
        }

        // Record the grant.
        let now: u64 = env.ledger().timestamp();
        let grant = Grant {
            grantee: grantee.clone(),
            total_amount,
            claimed_amount: 0,
            start_time: now,
            duration_secs,
            active: true,
        };
        env.storage()
            .persistent()
            .set(&DataKey::Grant(grantee.clone()), &grant);

        // Emit event: topics = (symbol "grant", grantee), data = total_amount
        env.events().publish(
            (symbol_short!("grant"), grantee),
            total_amount,
        );
    }

    // -----------------------------------------------------------------------
    // Claim grant
    // -----------------------------------------------------------------------

    /// Claim the vested portion of a grant.
    /// The `grantee` must authorise this call.
    pub fn claim_grant(env: Env, grantee: Address) {
        grantee.require_auth();

        // Load grant (panics if not found).
        let mut grant: Grant = env
            .storage()
            .persistent()
            .get(&DataKey::Grant(grantee.clone()))
            .expect("grant not found");

        if !grant.active {
            panic!("grant is not active");
        }

        let now: u64 = env.ledger().timestamp();

        // How long has vesting been running?
        let elapsed = if now >= grant.start_time + grant.duration_secs {
            grant.duration_secs
        } else {
            now.saturating_sub(grant.start_time)
        };

        // Unlocked so far (integer division — no fractional tokens).
        let unlocked: i128 = grant
            .total_amount
            .checked_mul(elapsed as i128)
            .expect("overflow")
            / grant.duration_secs as i128;

        // Cap at total to handle any edge-case rounding.
        let unlocked = unlocked.min(grant.total_amount);

        let claimable = unlocked - grant.claimed_amount;
        if claimable <= 0 {
            panic!("nothing to claim");
        }

        // --- Checks-Effects-Interactions ---
        // 1. Update state BEFORE the external call (re-entrancy guard).
        grant.claimed_amount += claimable;
        if grant.claimed_amount >= grant.total_amount {
            grant.active = false;
        }
        env.storage()
            .persistent()
            .set(&DataKey::Grant(grantee.clone()), &grant);

        // 2. Now perform the external transfer.
        let usdc_addr: Address = env.storage().instance().get(&DataKey::UsdcAddress).unwrap();
        let usdc = token::Client::new(&env, &usdc_addr);
        usdc.transfer(&env.current_contract_address(), &grantee, &claimable);

        // Emit event: topics = (symbol "claim", grantee), data = claimable
        env.events().publish(
            (symbol_short!("claim"), grantee),
            claimable,
        );
    }

    // -----------------------------------------------------------------------
    // Read-only helpers
    // -----------------------------------------------------------------------

    /// Return the full grant record for `grantee`.
    pub fn get_grant(env: Env, grantee: Address) -> Grant {
        env.storage()
            .persistent()
            .get(&DataKey::Grant(grantee))
            .expect("grant not found")
    }

    /// Return the contract's current USDC balance.
    pub fn get_balance(env: Env) -> i128 {
        let usdc_addr: Address = env.storage().instance().get(&DataKey::UsdcAddress).unwrap();
        let usdc = token::Client::new(&env, &usdc_addr);
        usdc.balance(&env.current_contract_address())
    }

    /// Return treasury metadata.
    pub fn get_treasury_info(env: Env) -> TreasuryInfo {
        let signers: Vec<Address> = env
            .storage()
            .instance()
            .get(&DataKey::Signers)
            .expect("not initialized");
        let threshold: u32 = env
            .storage()
            .instance()
            .get(&DataKey::Threshold)
            .expect("not initialized");
        let total_deposited: i128 = env
            .storage()
            .instance()
            .get(&DataKey::TotalDeposited)
            .unwrap_or(0);

        TreasuryInfo {
            signers,
            threshold,
            total_deposited,
        }
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::{
        testutils::{Address as _, Ledger, LedgerInfo},
        token::{Client as TokenClient, StellarAssetClient},
        Address, Env, Vec,
    };

    // -----------------------------------------------------------------------
    // Helpers
    // -----------------------------------------------------------------------

    /// Deploy a mock USDC token and return (token_id, admin).
    fn deploy_usdc(env: &Env) -> (Address, Address) {
        let admin = Address::generate(env);
        let token_id = env.register_stellar_asset_contract_v2(admin.clone());
        (token_id.address(), admin)
    }

    /// Deploy the GridDAO contract and return its address.
    fn deploy_dao(env: &Env) -> Address {
        env.register(GridDaoContract, ())
    }

    /// Mint `amount` USDC to `recipient`.
    fn mint(env: &Env, token: &Address, admin: &Address, recipient: &Address, amount: i128) {
        StellarAssetClient::new(env, token).mint(recipient, &amount);
    }

    // -----------------------------------------------------------------------
    // initialize
    // -----------------------------------------------------------------------

    #[test]
    fn test_initialize_success() {
        let env = Env::default();
        env.mock_all_auths();

        let (usdc, _admin) = deploy_usdc(&env);
        let dao = deploy_dao(&env);

        let signer1 = Address::generate(&env);
        let signer2 = Address::generate(&env);
        let signers = vec![&env, signer1.clone(), signer2.clone()];

        let client = GridDaoContractClient::new(&env, &dao);
        client.initialize(&signers, &2, &usdc);

        let info = client.get_treasury_info();
        assert_eq!(info.threshold, 2);
        assert_eq!(info.total_deposited, 0);
        assert_eq!(info.signers.len(), 2);
    }

    #[test]
    #[should_panic(expected = "already initialized")]
    fn test_initialize_twice_panics() {
        let env = Env::default();
        env.mock_all_auths();

        let (usdc, _) = deploy_usdc(&env);
        let dao = deploy_dao(&env);

        let signers = vec![&env, Address::generate(&env)];
        let client = GridDaoContractClient::new(&env, &dao);
        client.initialize(&signers, &1, &usdc);
        client.initialize(&signers, &1, &usdc); // should panic
    }

    #[test]
    #[should_panic(expected = "invalid threshold")]
    fn test_initialize_threshold_zero_panics() {
        let env = Env::default();
        env.mock_all_auths();

        let (usdc, _) = deploy_usdc(&env);
        let dao = deploy_dao(&env);

        let signers = vec![&env, Address::generate(&env)];
        let client = GridDaoContractClient::new(&env, &dao);
        client.initialize(&signers, &0, &usdc);
    }

    // -----------------------------------------------------------------------
    // deposit
    // -----------------------------------------------------------------------

    #[test]
    fn test_deposit_success() {
        let env = Env::default();
        env.mock_all_auths();

        let (usdc, usdc_admin) = deploy_usdc(&env);
        let dao = deploy_dao(&env);

        let user = Address::generate(&env);
        mint(&env, &usdc, &usdc_admin, &user, 1_000_0000000);

        let signers = vec![&env, Address::generate(&env)];
        let client = GridDaoContractClient::new(&env, &dao);
        client.initialize(&signers, &1, &usdc);

        client.deposit(&user, &500_0000000);

        let info = client.get_treasury_info();
        assert_eq!(info.total_deposited, 500_0000000);

        let balance = client.get_balance();
        assert_eq!(balance, 500_0000000);
    }

    #[test]
    #[should_panic(expected = "amount must be positive")]
    fn test_deposit_zero_panics() {
        let env = Env::default();
        env.mock_all_auths();

        let (usdc, _) = deploy_usdc(&env);
        let dao = deploy_dao(&env);

        let signers = vec![&env, Address::generate(&env)];
        let client = GridDaoContractClient::new(&env, &dao);
        client.initialize(&signers, &1, &usdc);

        let user = Address::generate(&env);
        client.deposit(&user, &0);
    }

    // -----------------------------------------------------------------------
    // create_grant
    // -----------------------------------------------------------------------

    #[test]
    fn test_create_grant_success() {
        let env = Env::default();
        env.mock_all_auths();

        let (usdc, usdc_admin) = deploy_usdc(&env);
        let dao = deploy_dao(&env);

        let signer1 = Address::generate(&env);
        let signer2 = Address::generate(&env);
        let signers = vec![&env, signer1.clone(), signer2.clone()];

        let depositor = Address::generate(&env);
        mint(&env, &usdc, &usdc_admin, &depositor, 10_000_0000000);

        let client = GridDaoContractClient::new(&env, &dao);
        client.initialize(&signers, &2, &usdc);
        client.deposit(&depositor, &10_000_0000000);

        let grantee = Address::generate(&env);
        let sigs = vec![&env, signer1.clone(), signer2.clone()];
        client.create_grant(&grantee, &1_000_0000000, &86400_u64, &sigs);

        let grant = client.get_grant(&grantee);
        assert_eq!(grant.total_amount, 1_000_0000000);
        assert_eq!(grant.claimed_amount, 0);
        assert!(grant.active);
        assert_eq!(grant.duration_secs, 86400);
    }

    #[test]
    #[should_panic(expected = "insufficient signatures")]
    fn test_create_grant_insufficient_sigs() {
        let env = Env::default();
        env.mock_all_auths();

        let (usdc, _) = deploy_usdc(&env);
        let dao = deploy_dao(&env);

        let signer1 = Address::generate(&env);
        let signer2 = Address::generate(&env);
        let signers = vec![&env, signer1.clone(), signer2.clone()];

        let client = GridDaoContractClient::new(&env, &dao);
        client.initialize(&signers, &2, &usdc);

        let grantee = Address::generate(&env);
        // Only one sig provided but threshold is 2
        let sigs = vec![&env, signer1.clone()];
        client.create_grant(&grantee, &100_0000000, &3600_u64, &sigs);
    }

    #[test]
    #[should_panic(expected = "unknown signer")]
    fn test_create_grant_unknown_signer() {
        let env = Env::default();
        env.mock_all_auths();

        let (usdc, _) = deploy_usdc(&env);
        let dao = deploy_dao(&env);

        let signer1 = Address::generate(&env);
        let signers = vec![&env, signer1.clone()];

        let client = GridDaoContractClient::new(&env, &dao);
        client.initialize(&signers, &1, &usdc);

        let grantee = Address::generate(&env);
        let impostor = Address::generate(&env); // not in signers list
        let sigs = vec![&env, impostor];
        client.create_grant(&grantee, &100_0000000, &3600_u64, &sigs);
    }

    // -----------------------------------------------------------------------
    // claim_grant
    // -----------------------------------------------------------------------

    fn setup_grant_env() -> (Env, GridDaoContractClient<'static>, Address, Address) {
        // Note: we use Box::leak to get a 'static Env reference for the client.
        // In real test suites you'd usually keep env alive via a shared ref.
        let env = Env::default();
        env.mock_all_auths();

        let (usdc, usdc_admin) = deploy_usdc(&env);
        let dao = deploy_dao(&env);

        let signer = Address::generate(&env);
        let signers = vec![&env, signer.clone()];

        let depositor = Address::generate(&env);
        mint(&env, &usdc, &usdc_admin, &depositor, 100_000_0000000);

        let client = GridDaoContractClient::new(&env, &dao);
        client.initialize(&signers, &1, &usdc);
        client.deposit(&depositor, &100_000_0000000);

        let grantee = Address::generate(&env);
        let sigs = vec![&env, signer.clone()];
        // 1000 tokens over 1000 seconds = 1 token/second
        client.create_grant(&grantee, &1_000_0000000, &1000_u64, &sigs);

        (env, client, grantee, usdc)
    }

    #[test]
    fn test_claim_partial() {
        let env = Env::default();
        env.mock_all_auths();

        let (usdc, usdc_admin) = deploy_usdc(&env);
        let dao = deploy_dao(&env);

        let signer = Address::generate(&env);
        let signers = vec![&env, signer.clone()];

        let depositor = Address::generate(&env);
        mint(&env, &usdc, &usdc_admin, &depositor, 100_000_0000000);

        let client = GridDaoContractClient::new(&env, &dao);
        client.initialize(&signers, &1, &usdc);
        client.deposit(&depositor, &100_000_0000000);

        let grantee = Address::generate(&env);
        let sigs = vec![&env, signer.clone()];

        // Set start time explicitly via ledger
        env.ledger().set(LedgerInfo {
            timestamp: 1_000_000,
            protocol_version: 22,
            sequence_number: 100,
            network_id: Default::default(),
            base_reserve: 10,
            min_temp_entry_ttl: 1000,
            min_persistent_entry_ttl: 1000,
            max_entry_ttl: 10_000_000,
        });

        // 1000 tokens over 1000 seconds
        client.create_grant(&grantee, &1_000_0000000, &1000_u64, &sigs);

        // Advance 500 seconds → 50% unlocked
        env.ledger().set(LedgerInfo {
            timestamp: 1_000_500,
            protocol_version: 22,
            sequence_number: 150,
            network_id: Default::default(),
            base_reserve: 10,
            min_temp_entry_ttl: 1000,
            min_persistent_entry_ttl: 1000,
            max_entry_ttl: 10_000_000,
        });

        client.claim_grant(&grantee);

        let grant = client.get_grant(&grantee);
        // 500/1000 * 1_000_0000000 = 500_0000000
        assert_eq!(grant.claimed_amount, 500_0000000);
        assert!(grant.active, "grant should still be active after partial claim");

        // Check grantee USDC balance
        let usdc_client = TokenClient::new(&env, &usdc);
        assert_eq!(usdc_client.balance(&grantee), 500_0000000);
    }

    #[test]
    fn test_claim_full() {
        let env = Env::default();
        env.mock_all_auths();

        let (usdc, usdc_admin) = deploy_usdc(&env);
        let dao = deploy_dao(&env);

        let signer = Address::generate(&env);
        let signers = vec![&env, signer.clone()];

        let depositor = Address::generate(&env);
        mint(&env, &usdc, &usdc_admin, &depositor, 100_000_0000000);

        let client = GridDaoContractClient::new(&env, &dao);
        client.initialize(&signers, &1, &usdc);
        client.deposit(&depositor, &100_000_0000000);

        let grantee = Address::generate(&env);
        let sigs = vec![&env, signer.clone()];

        env.ledger().set(LedgerInfo {
            timestamp: 2_000_000,
            protocol_version: 22,
            sequence_number: 200,
            network_id: Default::default(),
            base_reserve: 10,
            min_temp_entry_ttl: 1000,
            min_persistent_entry_ttl: 1000,
            max_entry_ttl: 10_000_000,
        });

        client.create_grant(&grantee, &1_000_0000000, &1000_u64, &sigs);

        // Advance past full duration
        env.ledger().set(LedgerInfo {
            timestamp: 2_002_000,
            protocol_version: 22,
            sequence_number: 300,
            network_id: Default::default(),
            base_reserve: 10,
            min_temp_entry_ttl: 1000,
            min_persistent_entry_ttl: 1000,
            max_entry_ttl: 10_000_000,
        });

        client.claim_grant(&grantee);

        let grant = client.get_grant(&grantee);
        assert_eq!(grant.claimed_amount, 1_000_0000000);
        assert!(!grant.active, "grant should be inactive after full claim");

        let usdc_client = TokenClient::new(&env, &usdc);
        assert_eq!(usdc_client.balance(&grantee), 1_000_0000000);
    }

    #[test]
    #[should_panic(expected = "nothing to claim")]
    fn test_claim_nothing_to_claim() {
        let env = Env::default();
        env.mock_all_auths();

        let (usdc, usdc_admin) = deploy_usdc(&env);
        let dao = deploy_dao(&env);

        let signer = Address::generate(&env);
        let signers = vec![&env, signer.clone()];

        let depositor = Address::generate(&env);
        mint(&env, &usdc, &usdc_admin, &depositor, 100_000_0000000);

        let client = GridDaoContractClient::new(&env, &dao);
        client.initialize(&signers, &1, &usdc);
        client.deposit(&depositor, &100_000_0000000);

        let grantee = Address::generate(&env);
        let sigs = vec![&env, signer.clone()];

        env.ledger().set(LedgerInfo {
            timestamp: 3_000_000,
            protocol_version: 22,
            sequence_number: 300,
            network_id: Default::default(),
            base_reserve: 10,
            min_temp_entry_ttl: 1000,
            min_persistent_entry_ttl: 1000,
            max_entry_ttl: 10_000_000,
        });

        client.create_grant(&grantee, &1_000_0000000, &1000_u64, &sigs);

        // Claim immediately — no time has passed, nothing unlocked
        client.claim_grant(&grantee);
    }

    #[test]
    fn test_get_balance() {
        let env = Env::default();
        env.mock_all_auths();

        let (usdc, usdc_admin) = deploy_usdc(&env);
        let dao = deploy_dao(&env);

        let signer = Address::generate(&env);
        let signers = vec![&env, signer.clone()];

        let depositor = Address::generate(&env);
        mint(&env, &usdc, &usdc_admin, &depositor, 5_000_0000000);

        let client = GridDaoContractClient::new(&env, &dao);
        client.initialize(&signers, &1, &usdc);

        assert_eq!(client.get_balance(), 0);
        client.deposit(&depositor, &3_000_0000000);
        assert_eq!(client.get_balance(), 3_000_0000000);
    }

    #[test]
    fn test_multiple_deposits_accumulate() {
        let env = Env::default();
        env.mock_all_auths();

        let (usdc, usdc_admin) = deploy_usdc(&env);
        let dao = deploy_dao(&env);

        let signer = Address::generate(&env);
        let signers = vec![&env, signer.clone()];

        let user1 = Address::generate(&env);
        let user2 = Address::generate(&env);
        mint(&env, &usdc, &usdc_admin, &user1, 1_000_0000000);
        mint(&env, &usdc, &usdc_admin, &user2, 2_000_0000000);

        let client = GridDaoContractClient::new(&env, &dao);
        client.initialize(&signers, &1, &usdc);

        client.deposit(&user1, &1_000_0000000);
        client.deposit(&user2, &2_000_0000000);

        let info = client.get_treasury_info();
        assert_eq!(info.total_deposited, 3_000_0000000);
        assert_eq!(client.get_balance(), 3_000_0000000);
    }
}
