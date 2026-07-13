#![no_std]

use soroban_sdk::{
    contract, contractclient, contractimpl, contracttype, symbol_short,
    token, Address, Env, Symbol,
};

// ---------------------------------------------------------------------------
// Storage keys
// ---------------------------------------------------------------------------

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Config,
    Order(u64),
    OrderCount,
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

#[contracttype]
#[derive(Clone)]
pub struct Config {
    pub civic_id_address: Address,
    pub dao_address: Address,
    pub usdc_address: Address,
    pub fee_bps: u32,
}

// ---------------------------------------------------------------------------
// EnergyOrder
// ---------------------------------------------------------------------------

#[contracttype]
#[derive(Clone)]
pub struct EnergyOrder {
    pub id: u64,
    pub producer: Address,
    pub amount_kwh: i128,
    pub price_per_kwh: i128,
    pub active: bool,
}

// ---------------------------------------------------------------------------
// CivicId cross-contract client interface
//
// We define the interface trait so Soroban can generate the Client type for us.
// The actual implementation lives in the `civic_id` contract — we only need the
// method signature we plan to call (`has_credential`).
// ---------------------------------------------------------------------------

#[contractclient(name = "CivicIdClient")]
pub trait CivicIdInterface {
    fn has_credential(env: Env, account: Address, credential_type: Symbol) -> bool;
}

// ---------------------------------------------------------------------------
// Helper: load config (panics if not initialised)
// ---------------------------------------------------------------------------

fn load_config(env: &Env) -> Config {
    env.storage()
        .instance()
        .get::<DataKey, Config>(&DataKey::Config)
        .expect("contract not initialised")
}

// ---------------------------------------------------------------------------
// Helper: assert KYC-verified via civic_id cross-contract call
// ---------------------------------------------------------------------------

fn assert_kyc_verified(env: &Env, config: &Config, account: &Address) {
    let verified = CivicIdClient::new(env, &config.civic_id_address)
        .has_credential(account, &Symbol::new(env, "KYC_VERIFIED"));
    if !verified {
        panic!("account is not KYC verified");
    }
}

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

#[contract]
pub struct GridTradeContract;

#[contractimpl]
impl GridTradeContract {
    // -----------------------------------------------------------------------
    // initialize
    // -----------------------------------------------------------------------

    /// One-time setup. Stores configuration in instance storage.
    pub fn initialize(
        env: Env,
        civic_id_address: Address,
        dao_address: Address,
        usdc_address: Address,
        fee_bps: u32,
    ) {
        // Prevent re-initialization
        if env
            .storage()
            .instance()
            .has(&DataKey::Config)
        {
            panic!("already initialised");
        }

        let config = Config {
            civic_id_address,
            dao_address,
            usdc_address,
            fee_bps,
        };
        env.storage()
            .instance()
            .set(&DataKey::Config, &config);

        // Initialise order counter
        env.storage()
            .instance()
            .set(&DataKey::OrderCount, &0u64);
    }

    // -----------------------------------------------------------------------
    // list_energy
    // -----------------------------------------------------------------------

    /// Producer lists an energy offer. Requires producer auth and KYC.
    /// Returns the newly created order_id.
    pub fn list_energy(
        env: Env,
        producer: Address,
        amount_kwh: i128,
        price_per_kwh: i128,
    ) -> u64 {
        // Auth: producer must authorise this call
        producer.require_auth();

        // Validate inputs
        if amount_kwh <= 0 {
            panic!("amount_kwh must be positive");
        }
        if price_per_kwh <= 0 {
            panic!("price_per_kwh must be positive");
        }

        let config = load_config(&env);

        // KYC check via civic_id contract
        assert_kyc_verified(&env, &config, &producer);

        // Auto-increment order counter
        let order_id: u64 = env
            .storage()
            .instance()
            .get::<DataKey, u64>(&DataKey::OrderCount)
            .unwrap_or(0);
        let next_id = order_id + 1;
        env.storage()
            .instance()
            .set(&DataKey::OrderCount, &next_id);

        // Create and persist the order
        let order = EnergyOrder {
            id: next_id,
            producer: producer.clone(),
            amount_kwh,
            price_per_kwh,
            active: true,
        };
        env.storage()
            .persistent()
            .set(&DataKey::Order(next_id), &order);

        // Emit event: (topics, data)
        env.events().publish(
            (symbol_short!("list"), producer),
            (next_id, amount_kwh, price_per_kwh),
        );

        next_id
    }

    // -----------------------------------------------------------------------
    // buy_energy
    // -----------------------------------------------------------------------

    /// Consumer purchases an energy order. Requires consumer auth and KYC.
    pub fn buy_energy(env: Env, consumer: Address, order_id: u64) {
        // Auth: consumer must authorise this call
        consumer.require_auth();

        let config = load_config(&env);

        // KYC check for consumer
        assert_kyc_verified(&env, &config, &consumer);

        // Load and validate order
        let mut order: EnergyOrder = env
            .storage()
            .persistent()
            .get::<DataKey, EnergyOrder>(&DataKey::Order(order_id))
            .expect("order not found");

        if !order.active {
            panic!("order is not active");
        }

        // Financial calculations (all in USDC stroops / smallest unit)
        let total: i128 = order.amount_kwh * order.price_per_kwh;
        let fee: i128 = total * i128::from(config.fee_bps) / 10_000;
        let net_to_producer: i128 = total - fee;

        // Transfer net amount from consumer to producer
        let usdc = token::Client::new(&env, &config.usdc_address);
        usdc.transfer(&consumer, &order.producer, &net_to_producer);

        // Transfer fee from consumer to DAO treasury
        if fee > 0 {
            usdc.transfer(&consumer, &config.dao_address, &fee);
        }

        // Mark order inactive
        order.active = false;
        env.storage()
            .persistent()
            .set(&DataKey::Order(order_id), &order);

        // Emit event
        env.events().publish(
            (symbol_short!("buy"), consumer.clone()),
            (order_id, total, fee, net_to_producer),
        );
    }

    // -----------------------------------------------------------------------
    // get_order
    // -----------------------------------------------------------------------

    /// Returns a copy of the order for the given order_id.
    pub fn get_order(env: Env, order_id: u64) -> EnergyOrder {
        env.storage()
            .persistent()
            .get::<DataKey, EnergyOrder>(&DataKey::Order(order_id))
            .expect("order not found")
    }

    // -----------------------------------------------------------------------
    // get_order_count
    // -----------------------------------------------------------------------

    /// Returns the total number of orders created so far.
    pub fn get_order_count(env: Env) -> u64 {
        env.storage()
            .instance()
            .get::<DataKey, u64>(&DataKey::OrderCount)
            .unwrap_or(0)
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::{
        testutils::Address as _,
        token::{Client as TokenClient, StellarAssetClient},
        Address, Env,
    };

    // -----------------------------------------------------------------------
    // Minimal mock for the CivicId contract so tests can run standalone
    // -----------------------------------------------------------------------

    /// A stub civic_id contract that always returns `true` for
    /// `has_credential`, used in the "happy path" tests.
    mod civic_id_always_verified {
        use soroban_sdk::{contract, contractimpl, Address, Env, Symbol};

        #[contract]
        pub struct CivicIdAlwaysVerified;

        #[contractimpl]
        impl CivicIdAlwaysVerified {
            pub fn has_credential(_env: Env, _account: Address, _ctype: Symbol) -> bool {
                true
            }
        }
    }

    /// A stub civic_id contract that always returns `false`.
    mod civic_id_never_verified {
        use soroban_sdk::{contract, contractimpl, Address, Env, Symbol};

        #[contract]
        pub struct CivicIdNeverVerified;

        #[contractimpl]
        impl CivicIdNeverVerified {
            pub fn has_credential(_env: Env, _account: Address, _ctype: Symbol) -> bool {
                false
            }
        }
    }

    // -----------------------------------------------------------------------
    // Test helpers
    // -----------------------------------------------------------------------

    struct TestEnv {
        env: Env,
        contract_id: Address,
        civic_id: Address,
        dao: Address,
        usdc_admin: Address,
        usdc: Address,
        fee_bps: u32,
    }

    impl TestEnv {
        /// Set up a fresh environment with the "always verified" civic_id stub.
        fn setup() -> Self {
            let env = Env::default();
            env.mock_all_auths();

            // Deploy the GridTrade contract
            let contract_id = env.register(GridTradeContract, ());

            // Deploy the always-verified civic_id stub
            let civic_id =
                env.register(civic_id_always_verified::CivicIdAlwaysVerified, ());

            // Addresses
            let dao = Address::generate(&env);
            let usdc_admin = Address::generate(&env);

            // Deploy a native Stellar asset (USDC mock)
            let usdc = env.register_stellar_asset_contract_v2(usdc_admin.clone());
            let usdc_address = usdc.address();

            let fee_bps: u32 = 100; // 1 %

            // Initialize the contract
            let client = GridTradeContractClient::new(&env, &contract_id);
            client.initialize(&civic_id, &dao, &usdc_address, &fee_bps);

            Self {
                env,
                contract_id,
                civic_id,
                dao,
                usdc_admin,
                usdc: usdc_address,
                fee_bps,
            }
        }

        fn client(&self) -> GridTradeContractClient {
            GridTradeContractClient::new(&self.env, &self.contract_id)
        }

        /// Mint `amount` USDC to `recipient`
        fn mint_usdc(&self, recipient: &Address, amount: i128) {
            StellarAssetClient::new(&self.env, &self.usdc)
                .mint(recipient, &amount);
        }
    }

    // -----------------------------------------------------------------------
    // initialize tests
    // -----------------------------------------------------------------------

    #[test]
    fn test_initialize_stores_config() {
        let t = TestEnv::setup();
        // Verify by calling get_order_count — only works if initialised
        let count = t.client().get_order_count();
        assert_eq!(count, 0);
    }

    #[test]
    #[should_panic(expected = "already initialised")]
    fn test_double_initialize_panics() {
        let t = TestEnv::setup();
        let dao2 = Address::generate(&t.env);
        let usdc2 = Address::generate(&t.env);
        t.client()
            .initialize(&t.civic_id, &dao2, &usdc2, &200u32);
    }

    // -----------------------------------------------------------------------
    // list_energy tests
    // -----------------------------------------------------------------------

    #[test]
    fn test_list_energy_returns_incrementing_ids() {
        let t = TestEnv::setup();
        let producer = Address::generate(&t.env);

        let id1 = t.client().list_energy(&producer, &1000_i128, &5_i128);
        let id2 = t.client().list_energy(&producer, &500_i128, &10_i128);

        assert_eq!(id1, 1);
        assert_eq!(id2, 2);
        assert_eq!(t.client().get_order_count(), 2);
    }

    #[test]
    fn test_list_energy_order_stored_correctly() {
        let t = TestEnv::setup();
        let producer = Address::generate(&t.env);

        let id = t.client().list_energy(&producer, &2000_i128, &7_i128);
        let order = t.client().get_order(&id);

        assert_eq!(order.id, id);
        assert_eq!(order.producer, producer);
        assert_eq!(order.amount_kwh, 2000);
        assert_eq!(order.price_per_kwh, 7);
        assert!(order.active);
    }

    #[test]
    #[should_panic(expected = "amount_kwh must be positive")]
    fn test_list_energy_zero_amount_panics() {
        let t = TestEnv::setup();
        let producer = Address::generate(&t.env);
        t.client().list_energy(&producer, &0_i128, &5_i128);
    }

    #[test]
    #[should_panic(expected = "price_per_kwh must be positive")]
    fn test_list_energy_zero_price_panics() {
        let t = TestEnv::setup();
        let producer = Address::generate(&t.env);
        t.client().list_energy(&producer, &100_i128, &0_i128);
    }

    #[test]
    #[should_panic(expected = "account is not KYC verified")]
    fn test_list_energy_unverified_producer_panics() {
        let env = Env::default();
        env.mock_all_auths();

        let contract_id = env.register(GridTradeContract, ());
        // Use the "never verified" civic_id stub
        let civic_id = env.register(civic_id_never_verified::CivicIdNeverVerified, ());
        let dao = Address::generate(&env);
        let usdc_admin = Address::generate(&env);
        let usdc = env
            .register_stellar_asset_contract_v2(usdc_admin)
            .address();

        let client = GridTradeContractClient::new(&env, &contract_id);
        client.initialize(&civic_id, &dao, &usdc, &100u32);

        let producer = Address::generate(&env);
        client.list_energy(&producer, &100_i128, &5_i128);
    }

    // -----------------------------------------------------------------------
    // buy_energy tests
    // -----------------------------------------------------------------------

    #[test]
    fn test_buy_energy_transfers_and_marks_inactive() {
        let t = TestEnv::setup();
        let producer = Address::generate(&t.env);
        let consumer = Address::generate(&t.env);

        // Producer lists 1000 kWh at 10 units each → total = 10_000
        let id = t.client().list_energy(&producer, &1000_i128, &10_i128);

        // total = 10_000, fee (1%) = 100, net = 9_900
        let total: i128 = 1000 * 10;
        let fee: i128 = total * 100 / 10_000;
        let net: i128 = total - fee;

        // Mint enough USDC to consumer
        t.mint_usdc(&consumer, total + 1_000);

        let producer_before =
            TokenClient::new(&t.env, &t.usdc).balance(&producer);
        let dao_before =
            TokenClient::new(&t.env, &t.usdc).balance(&t.dao);

        t.client().buy_energy(&consumer, &id);

        // Verify balances
        let usdc_client = TokenClient::new(&t.env, &t.usdc);
        assert_eq!(
            usdc_client.balance(&producer),
            producer_before + net
        );
        assert_eq!(
            usdc_client.balance(&t.dao),
            dao_before + fee
        );

        // Order must be inactive
        let order = t.client().get_order(&id);
        assert!(!order.active);
    }

    #[test]
    #[should_panic(expected = "order is not active")]
    fn test_buy_energy_already_purchased_panics() {
        let t = TestEnv::setup();
        let producer = Address::generate(&t.env);
        let consumer = Address::generate(&t.env);

        let id = t.client().list_energy(&producer, &100_i128, &5_i128);
        t.mint_usdc(&consumer, 1_000_000);

        // First purchase succeeds
        t.client().buy_energy(&consumer, &id);

        // Second purchase must panic
        t.client().buy_energy(&consumer, &id);
    }

    #[test]
    #[should_panic(expected = "order not found")]
    fn test_buy_energy_nonexistent_order_panics() {
        let t = TestEnv::setup();
        let consumer = Address::generate(&t.env);
        t.client().buy_energy(&consumer, &999u64);
    }

    #[test]
    #[should_panic(expected = "account is not KYC verified")]
    fn test_buy_energy_unverified_consumer_panics() {
        let env = Env::default();
        env.mock_all_auths();

        let contract_id = env.register(GridTradeContract, ());
        // Use the "never verified" civic_id stub
        let civic_id = env.register(civic_id_never_verified::CivicIdNeverVerified, ());
        let dao = Address::generate(&env);
        let usdc_admin = Address::generate(&env);
        let usdc = env
            .register_stellar_asset_contract_v2(usdc_admin)
            .address();

        let client = GridTradeContractClient::new(&env, &contract_id);
        client.initialize(&civic_id, &dao, &usdc, &100u32);

        // We can't list_energy because civic_id never verifies,
        // so manually manufacture a scenario by not calling list_energy —
        // but we still need an order_id. Use a nonexistent one; the KYC
        // check happens before the order lookup, so it should panic with
        // "account is not KYC verified".
        let consumer = Address::generate(&env);
        client.buy_energy(&consumer, &1u64);
    }

    // -----------------------------------------------------------------------
    // get_order_count
    // -----------------------------------------------------------------------

    #[test]
    fn test_get_order_count_increments() {
        let t = TestEnv::setup();
        let producer = Address::generate(&t.env);

        assert_eq!(t.client().get_order_count(), 0);
        t.client().list_energy(&producer, &100_i128, &1_i128);
        assert_eq!(t.client().get_order_count(), 1);
        t.client().list_energy(&producer, &200_i128, &2_i128);
        assert_eq!(t.client().get_order_count(), 2);
    }

    // -----------------------------------------------------------------------
    // zero fee edge case
    // -----------------------------------------------------------------------

    #[test]
    fn test_buy_energy_zero_fee_skips_dao_transfer() {
        let env = Env::default();
        env.mock_all_auths();

        let contract_id = env.register(GridTradeContract, ());
        let civic_id = env.register(civic_id_always_verified::CivicIdAlwaysVerified, ());
        let dao = Address::generate(&env);
        let usdc_admin = Address::generate(&env);
        let usdc = env
            .register_stellar_asset_contract_v2(usdc_admin.clone())
            .address();

        let client = GridTradeContractClient::new(&env, &contract_id);
        // fee_bps = 0 → no DAO transfer
        client.initialize(&civic_id, &dao, &usdc, &0u32);

        let producer = Address::generate(&env);
        let consumer = Address::generate(&env);

        let id = client.list_energy(&producer, &100_i128, &10_i128);
        let total: i128 = 100 * 10;

        StellarAssetClient::new(&env, &usdc).mint(&consumer, &(total + 100));

        let dao_before = TokenClient::new(&env, &usdc).balance(&dao);
        client.buy_energy(&consumer, &id);

        // DAO balance unchanged
        assert_eq!(TokenClient::new(&env, &usdc).balance(&dao), dao_before);
        // Producer received full amount
        assert_eq!(TokenClient::new(&env, &usdc).balance(&producer), total);
    }
}
