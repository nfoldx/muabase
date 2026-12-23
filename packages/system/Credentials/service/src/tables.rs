#[psibase::service_tables]
pub mod tables {
    use psibase::fracpack::{Pack, Unpack};
    use psibase::services::{
        nft::Wrapper as Nft,
        tokens::{BalanceFlags, Wrapper as Tokens},
        transact::Wrapper as Transact,
    };
    use psibase::{Checksum256, *};
    use serde::{Deserialize, Serialize};

    #[table(name = "InitTable", index = 0)]
    #[derive(Serialize, Deserialize, ToSchema, Pack, Unpack, Debug)]
    pub struct InitRow {}
    impl InitRow {
        #[primary_key]
        fn pk(&self) {}
    }

    impl InitRow {
        pub fn init() {
            let table = InitTable::read_write();
            if table.get_index_pk().get(&()).is_some() {
                return;
            }
            table.put(&InitRow {}).unwrap();

            Tokens::call().setUserConf(BalanceFlags::AUTO_DEBIT.index(), false);
            Nft::call().setAutoDebit(Some(false));

            Nft::call_as(crate::CRED_SYS).setAutoDebit(Some(false));
            Tokens::call_as(crate::CRED_SYS).setUserConf(BalanceFlags::AUTO_DEBIT.index(), false);
        }
    }

    #[table(name = "CredentialIdTable", index = 1)]
    #[derive(Default, Pack, Unpack, ToSchema, Serialize, Deserialize, Debug)]
    pub struct CredentialId {
        pub id: u32,
    }

    impl CredentialId {
        #[primary_key]
        fn pk(&self) {}

        pub fn next_id() -> u32 {
            let table = CredentialIdTable::new();
            let id = table.get_index_pk().get(&()).unwrap_or_default().id;

            table.put(&CredentialId { id: id + 1 }).unwrap();

            id
        }
    }

    #[table(name = "CredentialTable", index = 2)]
    #[derive(Pack, Unpack, ToSchema, Serialize, Deserialize, Debug)]
    pub struct Credential {
        pub id: u32,
        pub pubkey_fingerprint: Checksum256,
        pub creation_date: TimePointSec,

        // Optional issuer data
        pub issuer: AccountNumber, // 0 -> no issuer
        pub expiry_date: Option<TimePointSec>,
        pub allowed_actions: Vec<MethodNumber>,
    }

    impl Credential {
        #[primary_key]
        fn pk(&self) -> u32 {
            self.id
        }

        #[secondary_key(1)]
        fn by_pkh(&self) -> Checksum256 {
            self.pubkey_fingerprint.clone()
        }

        #[secondary_key(2)]
        fn by_expiry_date(&self) -> (Option<TimePointSec>, u32) {
            (self.expiry_date, self.id)
        }
    }

    impl Credential {
        pub fn add(
            pubkey_fingerprint: Checksum256,
            expires: Option<u32>,
            allowed_actions: Vec<MethodNumber>,
        ) -> u32 {
            let id = CredentialId::next_id();
            let now = Transact::call().currentBlock().time.seconds();

            let table = CredentialTable::read_write();
            assert!(
                table.get_index_by_pkh().get(&pubkey_fingerprint).is_none(),
                "Credential already exists",
            );

            table
                .put(&Credential {
                    id,
                    pubkey_fingerprint,
                    creation_date: now,
                    issuer: get_sender(),
                    expiry_date: expires.map(|e| now + psibase::Seconds::new(e as i64)),
                    allowed_actions,
                })
                .unwrap();

            id
        }
    }

    /// Soulbound (non-transferable) domain competence credential (domain_badge / Ikhtisas)
    #[table(name = "DomainBadgeTable", index = 3)]
    #[derive(Pack, Unpack, ToSchema, Serialize, Deserialize, Debug, Clone)]
    pub struct DomainBadgeRecord {
        pub account: AccountNumber,
        pub domain: String, // e.g. "luxury_fashion", "commercial_equipment", "real_estate"
        pub issuer: AccountNumber,
        pub issued_at: TimePointSec,
        pub cert_hash: Checksum256,
        pub active: bool,
    }
    impl DomainBadgeRecord {
        #[primary_key]
        fn pk(&self) -> (AccountNumber, String) {
            (self.account, self.domain.clone())
        }

        #[secondary_key(1)]
        fn by_domain(&self) -> (String, AccountNumber) {
            (self.domain.clone(), self.account)
        }
    }
    #[allow(dead_code)]
    pub type IkhtisasRecord = DomainBadgeRecord;
    #[allow(dead_code)]
    pub type IkhtisasTable = DomainBadgeTable;

    /// Accredited institutional issuers authorized to grant domain badges.
    /// `domain == "*"` grants global accreditation across all domains.
    #[table(name = "AuthorizedIssuerTable", index = 4)]
    #[derive(Pack, Unpack, ToSchema, Serialize, Deserialize, Debug, Clone)]
    pub struct AuthorizedIssuerRecord {
        pub issuer: AccountNumber,
        pub domain: String,
        pub active: bool,
        pub authorized_by: AccountNumber,
    }
    impl AuthorizedIssuerRecord {
        #[primary_key]
        fn pk(&self) -> (AccountNumber, String) {
            (self.issuer, self.domain.clone())
        }

        #[secondary_key(1)]
        fn by_domain(&self) -> (String, AccountNumber) {
            (self.domain.clone(), self.issuer)
        }
    }

    /// Accredited Circle governance entries authorized to issue domain badges.
    /// `domain == "*"` grants global accreditation across all domains.
    #[table(name = "AuthorizedIssuerCircleTable", index = 5)]
    #[derive(Pack, Unpack, ToSchema, Serialize, Deserialize, Debug, Clone)]
    pub struct AuthorizedIssuerCircleRecord {
        pub circle_id: u64,
        pub domain: String,
        pub authorized_at: TimePointSec,
    }
    impl AuthorizedIssuerCircleRecord {
        #[primary_key]
        fn pk(&self) -> (u64, String) {
            (self.circle_id, self.domain.clone())
        }

        #[secondary_key(1)]
        fn by_domain(&self) -> (String, u64) {
            (self.domain.clone(), self.circle_id)
        }
    }

    /// Institutional sponsor quota policy gating CPU/storage onboarding against Sybil drain.
    #[table(name = "SponsorPolicyTable", index = 6)]
    #[derive(Pack, Unpack, ToSchema, Serialize, Deserialize, Debug, Clone)]
    pub struct SponsorPolicyRecord {
        pub sponsor: AccountNumber,
        pub required_domain_badge: Option<String>,
        pub allow_voucher_onboarding: bool,
        pub allowed_actions: Vec<String>,
        pub max_tx_per_epoch: u32,
        pub max_cpu_ns_per_epoch: u64,
        pub max_storage_bytes_per_account: u64,
        pub epoch_duration_sec: u64,
        pub epoch_budget_cpu_ns: u64,
        pub total_budget_cpu_ns: u64,
        pub current_epoch: u64,
        pub current_epoch_spent_cpu_ns: u64,
        pub total_spent_cpu_ns: u64,
        pub active: bool,
    }
    impl SponsorPolicyRecord {
        #[primary_key]
        fn pk(&self) -> AccountNumber {
            self.sponsor
        }
    }

    /// Per-beneficiary rolling epoch usage tracker enforcing sponsored quota caps.
    #[table(name = "SponsorUsageTable", index = 7)]
    #[derive(Pack, Unpack, ToSchema, Serialize, Deserialize, Debug, Clone)]
    pub struct SponsorUsageRecord {
        pub sponsor: AccountNumber,
        pub beneficiary: AccountNumber,
        pub epoch_index: u64,
        pub tx_count_in_epoch: u32,
        pub cpu_ns_in_epoch: u64,
        pub total_storage_bytes: u64,
    }
    impl SponsorUsageRecord {
        #[primary_key]
        fn pk(&self) -> (AccountNumber, AccountNumber) {
            (self.sponsor, self.beneficiary)
        }
    }
}
