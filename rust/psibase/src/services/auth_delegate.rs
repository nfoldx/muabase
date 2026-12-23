#[crate::service(name = "auth-delg", dispatch = false, psibase_mod = "crate")]
#[allow(non_snake_case, unused_variables)]
mod service {
    use crate::{
        services::accounts::NewAccountMode, services::transact::ServiceMethod, AccountNumber,
        Checksum256, Claim, Hex,
    };

    /// This is an implementation of the standard auth service interface defined in [SystemService::AuthInterface]
    ///
    /// This action is automatically called by `transact` when an account using this auth service submits a
    /// transaction.
    ///
    /// This action forwards verification to the owning account
    #[action]
    fn checkAuthSys(
        flags: u32,
        sender: AccountNumber,
        action: ServiceMethod,
        claims: Vec<Claim>,
    ) -> bool {
        unimplemented!()
    }

    /// Returns the owner of `account`, if any
    #[action]
    fn getOwner(account: AccountNumber) -> Option<AccountNumber> {
        unimplemented!()
    }

    /// Returns the owner of `account`
    ///
    /// Aborts if the account has no owner.
    #[action]
    fn checkOwner(account: AccountNumber) -> AccountNumber {
        unimplemented!()
    }

    /// This is an implementation of the standard auth service interface defined in [SystemService::AuthInterface]
    ///
    /// This action is automatically called by `accounts` when an account is configured to use this auth service.
    ///
    /// Verifies that a particular user is allowed to use a particular auth service.
    ///
    /// This action allows any user who has already set an owning account with `AuthDelegate::setOwner`.
    #[action]
    fn canAuthUserSys(user: AccountNumber) {
        unimplemented!()
    }

    /// Get the accounts this auth service delegates authority to for a sender.
    #[action]
    fn getDlgsSys(sender: AccountNumber) -> Vec<AccountNumber> {
        unimplemented!()
    }

    /// Check whether a specified set of authorizer accounts are sufficient to authorize sending a
    /// transaction from a specified sender.
    ///
    /// * `sender`: The sender account for the transaction potentially being authorized.
    /// * `authorizers`: The set of accounts that have already authorized the execution of the transaction.
    ///
    /// Returns:
    /// * `true`: If the sender's owner is among the authorizers
    /// * `false`: Otherwise
    #[action]
    fn isAuthSys(sender: AccountNumber, authorizers: Vec<AccountNumber>) -> bool {
        unimplemented!()
    }

    /// Check whether a specified set of rejecter accounts are sufficient to reject (cancel) a
    /// transaction from a specified sender.
    ///
    /// * `sender`: The sender account for the transaction potentially being rejected.
    /// * `rejecters`: The set of accounts that have already authorized the rejection of the
    ///               transaction.
    ///
    /// Returns:
    /// * `true`: If the sender's owner is among the rejecters
    /// * `false`: Otherwise
    #[action]
    fn isRejectSys(sender: AccountNumber, rejecters: Vec<AccountNumber>) -> bool {
        unimplemented!()
    }

    /// Set the owner of the sender account
    ///
    /// Whenever a sender using this auth service submits a transaction, authorization
    /// for the owned account will check authorization for the owner instead.
    #[action]
    fn setOwner(owner: AccountNumber) {
        unimplemented!()
    }

    /// Create a new account with the specified name, owned by the specified `owner` account.
    ///
    /// The behavior if the account already exists is determined by `mode`
    ///
    /// Returns true if an account was created
    #[action]
    fn newAccount(name: AccountNumber, owner: AccountNumber, mode: NewAccountMode) -> bool {
        unimplemented!()
    }

    /// Configures an EndowmentPolicy (Waqf Asl) protecting capital principal
    #[action]
    fn setEndowmentPolicy(
        account: AccountNumber,
        yield_account: AccountNumber,
        approved_investments: Vec<AccountNumber>,
        intent_hash: Checksum256,
    ) {
        unimplemented!()
    }

    /// Proposes a timelocked, scholar-attested migration of approved investment targets
    #[action]
    fn proposeTargetMigration(
        account: AccountNumber,
        new_approved_investments: Vec<AccountNumber>,
        scholar_attestation_hash: Checksum256,
        timelock_sec: u64,
        intent_hash: Checksum256,
    ) {
        unimplemented!()
    }

    /// Executes a pending endowment target migration once its timelock has elapsed
    #[action]
    fn executeTargetMigration(account: AccountNumber) {
        unimplemented!()
    }

    /// Registers a zero-PII WebAuthn P-256 passkey scoped to `allowed_services`
    #[action]
    fn registerPasskey(
        account: AccountNumber,
        credential_id_hash: Checksum256,
        rp_id_hash: Checksum256,
        pubkey_spki: Hex<Vec<u8>>,
        allowed_services: Vec<AccountNumber>,
        recovery_account: AccountNumber,
    ) {
        unimplemented!()
    }

    /// Revokes a registered passkey
    #[action]
    fn revokePasskey(account: AccountNumber, credential_id_hash: Checksum256) {
        unimplemented!()
    }
}

#[test]
fn verify_schema() {
    crate::assert_schema_matches_package::<Wrapper>();
}
