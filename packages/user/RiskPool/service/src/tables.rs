#[allow(clippy::module_inception)]
#[psibase::service_tables]
pub mod tables {
    use async_graphql::SimpleObject;
    use psibase::services::tokens::{Quantity, TID};
    use psibase::{AccountNumber, Checksum256, Pack, TimePointSec, ToSchema, Unpack};
    use serde::{Deserialize, Serialize};

    #[table(name = "InitTable", index = 0)]
    #[derive(Serialize, Deserialize, ToSchema, Pack, Unpack, Debug, Default)]
    pub struct InitRow {}
    impl InitRow {
        #[primary_key]
        fn pk(&self) {}
    }

    /// Member-owned Mutual Risk Pool (cooperative loss-sharing with epoch surplus rebates)
    #[table(name = "RiskPoolTable", index = 1)]
    #[derive(Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone)]
    pub struct RiskPool {
        pub pool_id: u32,
        pub token_id: TID,
        pub total_contributions: Quantity,
        pub total_claims_paid: Quantity,
        pub reserve_balance: Quantity,
        pub current_epoch: u32,
        pub surplus_rebate_bps: u16, // e.g. 5000 = 50% surplus returned to lenders/renters
    }
    impl RiskPool {
        #[primary_key]
        fn pk(&self) -> u32 {
            self.pool_id
        }
    }

    /// Member risk pool contribution record per epoch
    #[table(name = "ContributionRecordTable", index = 2)]
    #[derive(Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone)]
    pub struct ContributionRecord {
        pub epoch_id: u32,
        pub account: AccountNumber,
        pub contributed_amount: Quantity,
        pub incident_count: u32,
    }
    impl ContributionRecord {
        #[primary_key]
        fn pk(&self) -> (u32, AccountNumber) {
            (self.epoch_id, self.account)
        }
    }

    /// Damage / repair claim disbursement records
    #[table(name = "PayoutRecordTable", index = 3)]
    #[derive(Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone)]
    pub struct PayoutRecord {
        pub claim_id: u64,
        pub triage_case_id: Option<u64>,
        pub pool_id: u32,
        pub recipient: AccountNumber,
        pub amount: Quantity,
        pub evidence_hash: Checksum256,
        pub authorized_by: AccountNumber,
        pub timestamp: TimePointSec,
    }
    impl PayoutRecord {
        #[primary_key]
        fn pk(&self) -> u64 {
            self.claim_id
        }

        #[secondary_key(1)]
        fn by_triage_case(&self) -> (Option<u64>, u64) {
            (self.triage_case_id, self.claim_id)
        }
    }
}
