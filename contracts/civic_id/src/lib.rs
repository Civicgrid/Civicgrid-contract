#![no_std]

use soroban_sdk::{
    contract, contractimpl, contracttype, symbol_short, Address, Env, String,
};

// ---------------------------------------------------------------------------
// Storage key types
// ---------------------------------------------------------------------------

/// Instance-storage key for the KYC oracle / admin address.
#[contracttype]
#[derive(Clone)]
pub enum AdminKey {
    Admin,
}

/// Persistent-storage key for individual credential records.
/// Keyed by (user address, credential_type string).
#[contracttype]
#[derive(Clone)]
pub struct CredentialKey {
    pub user: Address,
    pub credential_type: String,
}

// ---------------------------------------------------------------------------
// Data types
// ---------------------------------------------------------------------------

/// Immutable record written when a credential is issued.
/// Soulbound: no owner field is mutable and there is no transfer entry-point.
#[contracttype]
#[derive(Clone)]
pub struct CredentialRecord {
    /// The account that holds this credential (redundant but useful for indexing).
    pub user: Address,
    /// Human-readable category, e.g. "KYC_BASIC", "KYC_ADVANCED", "VOTER".
    pub credential_type: String,
    /// Ledger sequence at which the credential was issued.
    pub issued_ledger: u32,
    /// Whether the credential is currently active.
    pub active: bool,
}

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

#[contract]
pub struct CivicIdContract;

#[contractimpl]
impl CivicIdContract {
    // -----------------------------------------------------------------------
    // Admin / initialisation
    // -----------------------------------------------------------------------

    /// Initialise the contract and record the KYC oracle address.
    /// Can only be called once — panics if already initialised.
    pub fn initialize(env: Env, admin: Address) {
        if env
            .storage()
            .instance()
            .has(&AdminKey::Admin)
        {
            panic!("already initialized");
        }
        env.storage()
            .instance()
            .set(&AdminKey::Admin, &admin);
    }

    /// Return the stored admin / KYC oracle address.
    pub fn get_admin(env: Env) -> Address {
        env.storage()
            .instance()
            .get::<AdminKey, Address>(&AdminKey::Admin)
            .expect("not initialized")
    }

    // -----------------------------------------------------------------------
    // Credential issuance
    // -----------------------------------------------------------------------

    /// Issue a credential to `user` of the given `credential_type`.
    ///
    /// * Only the admin (KYC oracle) may call this.
    /// * Credentials are soulbound — there is no transfer entry-point.
    /// * Emits a `credential_issued` event.
    pub fn issue_credential(env: Env, user: Address, credential_type: String) {
        // Require the admin to authorise this call.
        let admin = Self::get_admin(env.clone());
        admin.require_auth();

        let key = CredentialKey {
            user: user.clone(),
            credential_type: credential_type.clone(),
        };

        let record = CredentialRecord {
            user: user.clone(),
            credential_type: credential_type.clone(),
            issued_ledger: env.ledger().sequence(),
            active: true,
        };

        // Persist forever (persistent storage survives archival windows).
        env.storage().persistent().set(&key, &record);

        // Emit event so off-chain indexers can track issuance.
        env.events().publish(
            (symbol_short!("civic_id"), symbol_short!("issued")),
            (user, credential_type),
        );
    }

    // -----------------------------------------------------------------------
    // Read-only queries
    // -----------------------------------------------------------------------

    /// Returns `true` if the given user holds an active credential of
    /// `credential_type`, `false` otherwise.
    pub fn has_credential(env: Env, user: Address, credential_type: String) -> bool {
        let key = CredentialKey {
            user,
            credential_type,
        };
        if let Some(record) = env
            .storage()
            .persistent()
            .get::<CredentialKey, CredentialRecord>(&key)
        {
            record.active
        } else {
            false
        }
    }

    // -----------------------------------------------------------------------
    // Soulbound enforcement
    // -----------------------------------------------------------------------

    /// This entry-point exists solely to enforce the soulbound property.
    /// Any call — regardless of arguments — will panic immediately.
    /// No credential can ever be transferred.
    pub fn transfer(_env: Env, _from: Address, _to: Address, _credential_type: String) {
        panic!("soulbound: transfer not allowed");
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::{testutils::Address as _, Address, Env, String};

    /// Convenience: deploy a fresh contract and return (env, client, admin).
    fn setup() -> (Env, CivicIdContractClient<'static>, Address) {
        let env = Env::default();
        env.mock_all_auths();
        let contract_id = env.register(CivicIdContract, ());
        let client = CivicIdContractClient::new(&env, &contract_id);
        let admin = Address::generate(&env);
        client.initialize(&admin);
        (env, client, admin)
    }

    #[test]
    fn test_initialize_and_get_admin() {
        let (_, client, admin) = setup();
        assert_eq!(client.get_admin(), admin);
    }

    #[test]
    #[should_panic(expected = "already initialized")]
    fn test_double_initialize_panics() {
        let (env, client, _) = setup();
        let other = Address::generate(&env);
        client.initialize(&other);
    }

    #[test]
    fn test_issue_and_has_credential() {
        let (env, client, _admin) = setup();
        let user = Address::generate(&env);
        let cred = String::from_str(&env, "KYC_BASIC");

        // Before issuance → false
        assert!(!client.has_credential(&user, &cred));

        client.issue_credential(&user, &cred);

        // After issuance → true
        assert!(client.has_credential(&user, &cred));
    }

    #[test]
    fn test_different_credential_types_are_independent() {
        let (env, client, _admin) = setup();
        let user = Address::generate(&env);
        let kyc_basic = String::from_str(&env, "KYC_BASIC");
        let kyc_advanced = String::from_str(&env, "KYC_ADVANCED");

        client.issue_credential(&user, &kyc_basic);

        assert!(client.has_credential(&user, &kyc_basic));
        assert!(!client.has_credential(&user, &kyc_advanced));
    }

    #[test]
    fn test_credential_is_user_scoped() {
        let (env, client, _admin) = setup();
        let user_a = Address::generate(&env);
        let user_b = Address::generate(&env);
        let cred = String::from_str(&env, "VOTER");

        client.issue_credential(&user_a, &cred);

        assert!(client.has_credential(&user_a, &cred));
        assert!(!client.has_credential(&user_b, &cred));
    }

    #[test]
    #[should_panic(expected = "soulbound: transfer not allowed")]
    fn test_transfer_always_panics() {
        let (env, client, _admin) = setup();
        let from = Address::generate(&env);
        let to = Address::generate(&env);
        let cred = String::from_str(&env, "KYC_BASIC");

        // Must panic regardless of whether the credential exists.
        client.transfer(&from, &to, &cred);
    }

    #[test]
    fn test_issue_credential_emits_event() {
        let (env, client, _admin) = setup();
        let user = Address::generate(&env);
        let cred = String::from_str(&env, "KYC_BASIC");

        client.issue_credential(&user, &cred);

        // Verify that at least one event was published during the last
        // invocation. The Soroban test environment captures all events.
        let events = env.events().all();
        assert!(
            !events.is_empty(),
            "expected at least one event after issue_credential"
        );
    }

    #[test]
    fn test_idempotent_reissue() {
        // Re-issuing the same credential simply overwrites the record —
        // has_credential should still return true.
        let (env, client, _admin) = setup();
        let user = Address::generate(&env);
        let cred = String::from_str(&env, "KYC_BASIC");

        client.issue_credential(&user, &cred);
        client.issue_credential(&user, &cred); // second call — must not panic

        assert!(client.has_credential(&user, &cred));
    }
}
