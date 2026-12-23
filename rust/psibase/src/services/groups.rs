#[crate::service(name = "groups", dispatch = false, psibase_mod = "crate")]
#[allow(non_snake_case, unused_variables)]
pub mod service {
    use crate::{
        services::{auth_dyn::policy::DynamicAuthPolicy, transact::ServiceMethod},
        AccountNumber, Checksum256,
    };

    #[action]
    fn init() {
        unimplemented!()
    }

    #[action]
    pub fn createGroup(
        account: Option<AccountNumber>,
        parent_group_id: Option<u64>,
        label: String,
        charter_hash: Checksum256,
        required_domain: Option<String>,
        ends_at: Option<u64>,
    ) -> u64 {
        unimplemented!()
    }

    #[action]
    pub fn addGroupMember(group_id: u64, member: AccountNumber, role: String) {
        unimplemented!()
    }

    #[action]
    pub fn removeGroupMember(group_id: u64, member: AccountNumber) {
        unimplemented!()
    }

    #[action]
    pub fn createCircle(
        parent_group_id: Option<u64>,
        parent_circle_id: Option<u64>,
        namespace: AccountNumber,
        label: String,
        mandate_hash: Checksum256,
        lifecycle: u8,
        min_size: u16,
        max_size: u16,
        quorum_threshold: u8,
        required_domain: Option<String>,
        initial_members: Vec<AccountNumber>,
    ) -> u64 {
        unimplemented!()
    }

    #[action]
    pub fn addCircleMember(circle_id: u64, member: AccountNumber) {
        unimplemented!()
    }

    #[action]
    pub fn partitionGroupIntoCircles(
        group_id: u64,
        label_prefix: String,
        mandate_hash: Checksum256,
        lifecycle: u8,
        allowed_sizes: Vec<u32>,
        quorum_threshold: u8,
    ) -> Vec<u64> {
        unimplemented!()
    }

    #[action]
    pub fn closeCircle(circle_id: u64, decision_receipt_hash: Checksum256) {
        unimplemented!()
    }

    #[action]
    pub fn bindAuthPolicy(
        account: AccountNumber,
        service_name: String,
        method_name: String,
        circle_id: u64,
        intent_hash: Checksum256,
    ) {
        unimplemented!()
    }

    #[action]
    pub fn get_policy(account: AccountNumber, method: Option<ServiceMethod>) -> DynamicAuthPolicy {
        unimplemented!()
    }

    #[action]
    pub fn has_policy(account: AccountNumber) -> bool {
        unimplemented!()
    }

    #[action]
    pub fn proposeRecall(
        group_id: u64,
        circle_id: u64,
        target: AccountNumber,
        evidence_digest: Checksum256,
        required_approvals: u8,
    ) -> u64 {
        unimplemented!()
    }

    #[action]
    pub fn voteRecall(recall_id: u64) {
        unimplemented!()
    }

    #[action]
    pub fn openDelegateSelection(circle_id: u64, term_end_sec: u64) -> u64 {
        unimplemented!()
    }

    #[action]
    pub fn optInCandidate(selection_id: u64, mandate_hash: Checksum256) {
        unimplemented!()
    }

    #[action]
    pub fn voteDelegate(selection_id: u64, candidate: AccountNumber, intent_hash: Checksum256) {
        unimplemented!()
    }
}
