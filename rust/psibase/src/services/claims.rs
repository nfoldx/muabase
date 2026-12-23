#[crate::service(name = "claims", dispatch = false, psibase_mod = "crate")]
#[allow(non_snake_case, unused_variables)]
pub mod service {
    use crate::{services::tokens::Quantity, AccountNumber, Checksum256, Pack, ToSchema, Unpack};
    use async_graphql::SimpleObject;
    use serde::{Deserialize, Serialize};

    #[derive(
        Pack, Unpack, Serialize, Deserialize, ToSchema, SimpleObject, Clone, Debug, PartialEq, Eq,
    )]
    #[fracpack(fracpack_mod = "fracpack")]
    pub struct TriageReceipt {
        pub case_id: u64,
        pub namespace: AccountNumber,
        pub approved: bool,
        pub approved_amount: Quantity,
        pub evidence_digests: Vec<Checksum256>,
        pub deciding_voters: Vec<AccountNumber>,
        pub receipt_hash: Checksum256,
    }

    #[action]
    fn init() {
        unimplemented!()
    }

    #[action]
    pub fn submitTriageCase(
        namespace: AccountNumber,
        evidence_digests: Vec<Checksum256>,
        conflict_set: Vec<AccountNumber>,
        cap_amount: Quantity,
        required_approvals: u8,
    ) -> u64 {
        unimplemented!()
    }

    #[action]
    pub fn voteTriageCase(case_id: u64, approve: bool, approved_amount: Quantity) {
        unimplemented!()
    }

    #[action]
    pub fn getTriageReceipt(case_id: u64) -> Option<TriageReceipt> {
        unimplemented!()
    }
}
