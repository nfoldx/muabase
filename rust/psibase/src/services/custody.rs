#[crate::service(name = "custody", dispatch = false, psibase_mod = "crate")]
#[allow(non_snake_case, unused_variables)]
pub mod service {
    use crate::{AccountNumber, Checksum256};

    #[action]
    fn init() {
        unimplemented!()
    }

    #[action]
    pub fn registerCustodian(label: String, license_registry_hash: Checksum256) {
        unimplemented!()
    }

    #[action]
    pub fn openCompartment(compartment: String, asset_id: u32, max_attestation_age_sec: u64) {
        unimplemented!()
    }

    #[action]
    pub fn deposit(
        custodian: AccountNumber,
        compartment: String,
        asset_id: u32,
        amount: u64,
        intent_hash: Checksum256,
    ) {
        unimplemented!()
    }

    #[action]
    pub fn withdraw(
        custodian: AccountNumber,
        compartment: String,
        asset_id: u32,
        amount: u64,
        intent_hash: Checksum256,
    ) {
        unimplemented!()
    }

    #[action]
    pub fn transferCompartment(
        custodian: AccountNumber,
        from_compartment: String,
        to_compartment: String,
        asset_id: u32,
        amount: u64,
        intent_hash: Checksum256,
    ) {
        unimplemented!()
    }

    #[action]
    pub fn lockEscrowBalance(
        custodian: AccountNumber,
        asset_id: u32,
        contract_id: u64,
        payer: AccountNumber,
        amount: u64,
    ) {
        unimplemented!()
    }

    #[action]
    pub fn releaseEscrowBalance(
        custodian: AccountNumber,
        asset_id: u32,
        contract_id: u64,
        recipient: AccountNumber,
        amount: u64,
    ) {
        unimplemented!()
    }

    #[action]
    pub fn assertCompartmentSolvent(
        custodian: AccountNumber,
        compartment: String,
        asset_id: u32,
    ) -> bool {
        unimplemented!()
    }

    #[action]
    pub fn attestReserve(
        custodian: AccountNumber,
        compartment: String,
        asset_id: u32,
        verified_reserve: u64,
        proof_hash: Checksum256,
    ) {
        unimplemented!()
    }

    #[action]
    pub fn purifyFloatInterest(
        custodian: AccountNumber,
        asset_id: u32,
        amount: u64,
        statement_hash: Checksum256,
    ) {
        unimplemented!()
    }

    #[action]
    pub fn setCustodyPolicy(
        mode: String,
        custodian: Option<AccountNumber>,
        guardian_circle_id: Option<u64>,
        timelock_sec: u64,
        mirath_directive_hash: Option<Checksum256>,
        intent_hash: Checksum256,
    ) {
        unimplemented!()
    }

    #[action]
    pub fn proposeRecovery(
        account: AccountNumber,
        kind: String,
        new_controller: AccountNumber,
        evidence_hash: Checksum256,
    ) -> u64 {
        unimplemented!()
    }

    #[action]
    pub fn approveRecovery(request_id: u64) {
        unimplemented!()
    }

    #[action]
    pub fn executeRecovery(request_id: u64) {
        unimplemented!()
    }
}
