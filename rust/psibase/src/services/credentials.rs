use crate::{self as psibase, AccountNumber};

pub const CREDENTIAL_SENDER: AccountNumber = psibase::account!("cred-sys");

#[crate::service(name = "creds", dispatch = false, psibase_mod = "crate")]
#[allow(unused_variables)]
pub mod service {
    use crate::{
        services::{tokens::Quantity, transact::ServiceMethod},
        AccountNumber, Checksum256, Claim, MethodNumber, TimePointSec,
    };

    #[action]
    fn init() {
        unimplemented!()
    }

    #[allow(non_snake_case)]
    #[action]
    fn canAuthUserSys(user: AccountNumber) {
        unimplemented!()
    }

    #[allow(non_snake_case)]
    #[action]
    fn checkAuthSys(
        flags: u32,
        sender: AccountNumber,
        action: ServiceMethod,
        claims: Vec<Claim>,
    ) -> bool {
        unimplemented!()
    }

    #[action]
    #[allow(non_snake_case)]
    fn getDlgsSys(sender: AccountNumber) -> Vec<AccountNumber> {
        unimplemented!()
    }

    #[action]
    #[allow(non_snake_case)]
    fn isAuthSys(sender: AccountNumber, authorizers: Vec<AccountNumber>) -> bool {
        unimplemented!()
    }

    #[action]
    #[allow(non_snake_case)]
    fn isRejectSys(sender: AccountNumber, rejecters: Vec<AccountNumber>) -> bool {
        unimplemented!()
    }

    #[action]
    fn issue(
        pubkey_fingerprint: Checksum256,
        expires: Option<u32>,
        allowed_actions: Vec<MethodNumber>,
    ) -> u32 {
        unimplemented!()
    }

    #[action]
    fn resource(id: u32, amount: Quantity) {
        unimplemented!()
    }

    #[allow(non_snake_case)]
    #[action]
    fn getFingerprint(id: u32) -> Checksum256 {
        unimplemented!()
    }

    #[action]
    fn get_expiry_date(id: u32) -> Option<TimePointSec> {
        unimplemented!()
    }

    #[action]
    fn get_active() -> Option<u32> {
        unimplemented!()
    }

    #[action]
    fn consume(id: u32) {
        unimplemented!()
    }

    #[action]
    #[allow(non_snake_case)]
    fn authorizeIssuer(issuer: AccountNumber, domain: String) {
        unimplemented!()
    }

    #[action]
    #[allow(non_snake_case)]
    fn authorizeIssuerCircle(circle_id: u64, domain: String) {
        unimplemented!()
    }

    #[action]
    #[allow(non_snake_case)]
    fn revokeIssuer(issuer: AccountNumber, domain: String) {
        unimplemented!()
    }

    #[action]
    #[allow(non_snake_case)]
    fn isAuthorizedIssuer(issuer: AccountNumber, domain: String) -> bool {
        unimplemented!()
    }

    /// Issues a non-transferable domain competence badge (Ikhtisas).
    #[action]
    #[allow(non_snake_case)]
    fn issueDomainBadge(account: AccountNumber, domain: String, cert_hash: Checksum256) {
        unimplemented!()
    }

    /// Revokes a domain competence badge
    #[action]
    #[allow(non_snake_case)]
    fn revokeDomainBadge(account: AccountNumber, domain: String) {
        unimplemented!()
    }

    /// Revokes a domain competence badge following an evidence-backed recall
    #[action]
    #[allow(non_snake_case)]
    fn revokeDomainBadgeByRecall(
        account: AccountNumber,
        domain: String,
        recall_evidence_digest: Checksum256,
    ) {
        unimplemented!()
    }

    /// Checks whether an account holds an active domain badge
    #[action]
    #[allow(non_snake_case)]
    fn hasDomainBadge(account: AccountNumber, domain: String) -> bool {
        unimplemented!()
    }
}

#[test]
fn verify_schema() {
    crate::assert_schema_matches_package::<Wrapper>();
}
