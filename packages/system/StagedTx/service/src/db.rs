#[psibase::service_tables]
pub mod tables {
    use async_graphql::SimpleObject;
    use psibase::{AccountNumber, Action, Checksum256, Pack, TimePointUSec, ToSchema, Unpack};
    use serde::{Deserialize, Serialize};

    #[derive(Pack, Unpack, Serialize, Deserialize, ToSchema, SimpleObject)]
    pub struct ActionList {
        pub actions: Vec<Action>,
    }

    #[table(name = "InitTable", index = 0)]
    #[derive(Serialize, Deserialize, ToSchema, Pack, Unpack)]
    pub struct InitRow {}
    impl InitRow {
        #[primary_key]
        fn pk(&self) {}
    }

    /// A table that contains all of the transactions currently staged.
    #[table(name = "StagedTxTable", index = 1)]
    #[derive(Pack, Unpack, Serialize, Deserialize, ToSchema, SimpleObject)]
    pub struct StagedTx {
        /// Unique ID for a staged transaction
        pub id: u32,

        /// A unique ID for a staged transaction that can be computed client-side
        ///   by fracpacking a tuple containing (id, proposed block number, vec<action>) and
        ///   then computing the sha256 of the result.
        pub txid: Checksum256,

        /// The block number at which the staged transaction was proposed
        pub propose_block: u32,

        /// The time at which the staged transaction was proposed
        pub propose_date: TimePointUSec,

        /// The account that proposed the staged transaction
        pub proposer: AccountNumber,

        /// The list of actions that are staged for execution
        pub action_list: ActionList,

        /// Whether the transaction should execute automatically as soon
        /// as it has enough approvals
        pub auto_exec: bool,

        /// Optional Ricardian contract hash (Operating Agreement, Rental Contract, UCC filing)
        pub ricardian_hash: Option<Checksum256>,

        /// Required number of Adalah witnesses before execution (default 2 for Shahidayn)
        pub required_witnesses: u8,

        /// Domain badge (Ikhtisas) every witness must hold, e.g. "master_appraiser".
        /// `None` accepts any active domain badge.
        pub required_domain: Option<String>,

        /// Optional predecessor staged transaction txid for chain continuity (Ittisal al-Sanad)
        pub parent_txid: Option<Checksum256>,
    }
    impl StagedTx {
        #[primary_key]
        fn by_id(&self) -> u32 {
            self.id
        }

        #[secondary_key(1)]
        fn by_proposer(&self) -> (AccountNumber, u32) {
            (self.proposer, self.id)
        }
    }

    #[table(name = "LastUsedTable", index = 2)]
    #[derive(Default, Pack, Unpack, Serialize, Deserialize, ToSchema, SimpleObject)]
    pub struct LastUsed {
        pub id: u32,
    }
    impl LastUsed {
        #[primary_key]
        fn pk(&self) {}
    }

    /// A table that contains all of the responses to staged transactions.
    #[table(name = "ResponseTable", index = 3)]
    #[derive(Debug, Pack, Unpack, Serialize, Deserialize, ToSchema, SimpleObject)]
    pub struct Response {
        /// The ID of the staged transaction
        pub id: u32,

        /// The account that responded to the staged transaction
        pub account: AccountNumber,

        /// The account's authSequence when the response was made
        pub seq: u64,

        /// Whether the response is an acceptance or rejection
        pub accepted: bool,
    }
    impl Response {
        #[primary_key]
        fn by_id(&self) -> (u32, AccountNumber) {
            (self.id, self.account)
        }

        #[secondary_key(1)]
        fn by_responder(&self) -> (AccountNumber, u32) {
            (self.account, self.id)
        }
    }

    /// A table that tracks the accounts that the senders of the staged actions
    /// in a particular staged transaction. These senders are known as the "parties"
    /// of the staged transaction.
    ///
    /// Table can be used to search for all parties in a staged transaction, or all
    /// staged transactions related to a given party.
    #[table(name = "StagedTxPartyTable", index = 4)]
    #[derive(Pack, Unpack, Serialize, Deserialize, ToSchema, SimpleObject)]
    pub struct StagedTxParty {
        /// The ID of the staged transaction
        pub id: u32,

        /// The account that is a party to the staged transaction
        pub party: AccountNumber,
    }
    impl StagedTxParty {
        #[primary_key]
        fn pk(&self) -> (u32, AccountNumber) {
            (self.id, self.party)
        }

        #[secondary_key(1)]
        fn by_party(&self) -> (AccountNumber, u32) {
            (self.party, self.id)
        }
    }

    /// Tracks binary Bayyinah (2-witness evidentiary attestation) for staged transactions
    #[table(name = "WitnessAttestationTable", index = 5)]
    #[derive(Pack, Unpack, Serialize, Deserialize, ToSchema, SimpleObject, Clone, Debug)]
    pub struct WitnessAttestation {
        pub id: u32,
        pub witness: AccountNumber,
        pub domain_badge: String,
        pub timestamp: TimePointUSec,
    }
    impl WitnessAttestation {
        #[primary_key]
        fn pk(&self) -> (u32, AccountNumber) {
            (self.id, self.witness)
        }

        #[secondary_key(1)]
        fn by_witness(&self) -> (AccountNumber, u32) {
            (self.witness, self.id)
        }
    }

    /// Append-only provenance archive preserving Bayyinah witness attestations
    /// and chain continuity (Ittisal al-Sanad) after the ephemeral StagedTx row is deleted.
    #[table(name = "ExecutedAttestationTable", index = 6)]
    #[derive(
        Pack, Unpack, Serialize, Deserialize, ToSchema, SimpleObject, Clone, Debug, PartialEq, Eq,
    )]
    pub struct ExecutedAttestation {
        pub id: u32,
        pub txid: Checksum256,
        pub parent_txid: Option<Checksum256>,
        pub proposer: AccountNumber,
        pub ricardian_hash: Option<Checksum256>,
        pub witness: AccountNumber,
        pub domain_badge: String,
        pub attested_at: TimePointUSec,
        pub executed_at: TimePointUSec,
    }
    impl ExecutedAttestation {
        #[primary_key]
        fn pk(&self) -> (u32, AccountNumber) {
            (self.id, self.witness)
        }

        #[secondary_key(1)]
        fn by_txid(&self) -> (Checksum256, AccountNumber) {
            (self.txid.clone(), self.witness)
        }
    }

    /// Zakat & humanitarian beneficiary eligibility categories (Qur'an 9:60 / AAOIFI Standard No. 35)
    #[derive(
        async_graphql::Enum, Serialize, Deserialize, Copy, Clone, Eq, PartialEq, Debug, Default,
    )]
    #[allow(non_camel_case_types)]
    pub enum AsnafCategory {
        #[graphql(name = "FUQARA")]
        FUQARA,
        #[graphql(name = "MASAKIN")]
        MASAKIN,
        #[graphql(name = "GHARIMIN")]
        GHARIMIN,
        #[graphql(name = "IBN_AL_SABIL")]
        IBN_AL_SABIL,
        #[default]
        #[graphql(name = "GENERAL_SADAQAH")]
        GENERAL_SADAQAH,
    }

    impl AsnafCategory {
        pub fn as_str(&self) -> &'static str {
            match self {
                Self::FUQARA => "FUQARA",
                Self::MASAKIN => "MASAKIN",
                Self::GHARIMIN => "GHARIMIN",
                Self::IBN_AL_SABIL => "IBN_AL_SABIL",
                Self::GENERAL_SADAQAH => "GENERAL_SADAQAH",
            }
        }

        pub fn parse_str(value: &str) -> Result<Self, psibase::fracpack::Error> {
            match value {
                "FUQARA" => Ok(Self::FUQARA),
                "MASAKIN" => Ok(Self::MASAKIN),
                "GHARIMIN" => Ok(Self::GHARIMIN),
                "IBN_AL_SABIL" => Ok(Self::IBN_AL_SABIL),
                "GENERAL_SADAQAH" => Ok(Self::GENERAL_SADAQAH),
                _ => Err(psibase::fracpack::Error::BadScalar),
            }
        }
    }

    impl psibase::fracpack::Pack for AsnafCategory {
        const FIXED_SIZE: u32 = 4;
        const VARIABLE_SIZE: bool = true;

        fn pack(&self, dest: &mut Vec<u8>) {
            self.as_str().pack(dest);
        }
    }

    impl<'a> psibase::fracpack::Unpack<'a> for AsnafCategory {
        const FIXED_SIZE: u32 = 4;
        const VARIABLE_SIZE: bool = true;

        fn unpack(
            src: &mut psibase::fracpack::FracInputStream<'a>,
        ) -> psibase::fracpack::Result<Self> {
            let raw = <&str as psibase::fracpack::Unpack>::unpack(src)?;
            Self::parse_str(raw)
        }

        fn verify(src: &mut psibase::fracpack::FracInputStream) -> psibase::fracpack::Result<()> {
            let raw = <&str as psibase::fracpack::Unpack>::unpack(src)?;
            Self::parse_str(raw).map(|_| ())
        }
    }

    impl psibase::fracpack::ToSchema for AsnafCategory {
        fn schema(builder: &mut psibase::fracpack::SchemaBuilder) -> psibase::fracpack::AnyType {
            <String as psibase::fracpack::ToSchema>::schema(builder)
        }
    }

    /// Zero-PII Ricardian personal remittance & Zakat Asnaf attestation (OFAC GL 6 / Non-Commercial P2P)
    #[table(name = "RemittanceAttestationTable", index = 7)]
    #[derive(
        Pack, Unpack, Serialize, Deserialize, ToSchema, SimpleObject, Clone, Debug, PartialEq, Eq,
    )]
    pub struct PersonalRemittanceAttestation {
        pub attestation_id: u64,
        pub proposer: AccountNumber,
        /// 32-byte SHA-256 salted commitment of off-chain encrypted beneficiary KYC/payout packet (0 PII on-chain)
        pub recipient_commitment_hash: Checksum256,
        /// Licensed bridge-country ISO-3166-1 alpha-2 jurisdiction code (e.g. "TR", "AE", "UA", "UZ")
        pub corridor_jurisdiction: String,
        /// 32-byte SHA-256 Ricardian text digest confirming non-commercial P2P personal remittance to non-SDN individual
        pub non_commercial_personal_declaration_hash: Checksum256,
        /// Optional Zakat Asnaf category or general Sadaqah classification
        pub asnaf_category: Option<AsnafCategory>,
        /// Required witness quorum (enforced >= 2)
        pub witness_quorum: u8,
        /// Required soulbound verifier domain credential ("humanitarian-verifier")
        pub required_domain: String,
        /// Verified witnesses holding an active humanitarian-verifier domain_badge
        pub verified_witnesses: Vec<AccountNumber>,
        /// True once verified_witnesses.len() >= witness_quorum
        pub quorum_satisfied: bool,
        /// Optional 32-byte SHA-256 Qabd (actual possession/delivery) evidence digest
        pub qabd_evidence_hash: Option<Checksum256>,
        /// True once actual beneficiary Qabd receipt has been confirmed
        pub qabd_confirmed: bool,
        pub created_at: TimePointUSec,
    }
    impl PersonalRemittanceAttestation {
        #[primary_key]
        fn pk(&self) -> u64 {
            self.attestation_id
        }

        #[secondary_key(1)]
        fn by_commitment(&self) -> (Checksum256, u64) {
            (self.recipient_commitment_hash.clone(), self.attestation_id)
        }

        #[secondary_key(2)]
        fn by_corridor(&self) -> (String, u64) {
            (self.corridor_jurisdiction.clone(), self.attestation_id)
        }
    }

    #[table(name = "RemittanceIdTable", index = 8)]
    #[derive(Default, Pack, Unpack, Serialize, Deserialize, ToSchema)]
    pub struct RemittanceIdRow {
        pub next_id: u64,
    }
    impl RemittanceIdRow {
        #[primary_key]
        fn pk(&self) {}

        pub fn next_id() -> u64 {
            use psibase::Table;
            let table = RemittanceIdTable::new();
            let mut row = table.get_index_pk().get(&()).unwrap_or_default();
            row.next_id += 1;
            table.put(&row).unwrap();
            row.next_id
        }
    }

    /// Tenant-isolated, domain-agnostic 2-witness Bayyinah evidence attestation.
    /// Any aligned app gates artifact digests without coupling to remittance/vertical schemas.
    #[table(name = "EvidenceAttestationTable", index = 9)]
    #[derive(
        Pack, Unpack, Serialize, Deserialize, ToSchema, SimpleObject, Clone, Debug, PartialEq, Eq,
    )]
    pub struct EvidenceAttestation {
        pub attestation_id: u64,
        pub namespace: AccountNumber,
        pub proposer: AccountNumber,
        pub subject_digest: Checksum256,
        pub schema_hash: Option<Checksum256>,
        pub required_domain: Option<String>,
        pub witness_quorum: u8,
        pub conflict_set: Vec<AccountNumber>,
        pub verified_witnesses: Vec<AccountNumber>,
        pub quorum_satisfied: bool,
        pub created_at: TimePointUSec,
    }
    impl EvidenceAttestation {
        #[primary_key]
        fn pk(&self) -> u64 {
            self.attestation_id
        }

        #[secondary_key(1)]
        fn by_namespace(&self) -> (AccountNumber, u64) {
            (self.namespace, self.attestation_id)
        }

        #[secondary_key(2)]
        fn by_subject(&self) -> (Checksum256, u64) {
            (self.subject_digest.clone(), self.attestation_id)
        }
    }

    /// Immutable pull-based Bayyinah receipt emitted when an `EvidenceAttestation` reaches quorum.
    #[table(name = "AttestationReceiptTable", index = 10)]
    #[derive(
        Pack, Unpack, Serialize, Deserialize, ToSchema, SimpleObject, Clone, Debug, PartialEq, Eq,
    )]
    pub struct AttestationReceipt {
        pub attestation_id: u64,
        pub namespace: AccountNumber,
        pub subject_digest: Checksum256,
        pub verified_witnesses: Vec<AccountNumber>,
        pub receipt_hash: Checksum256,
    }
    impl AttestationReceipt {
        #[primary_key]
        fn pk(&self) -> u64 {
            self.attestation_id
        }

        #[secondary_key(1)]
        fn by_namespace(&self) -> (AccountNumber, u64) {
            (self.namespace, self.attestation_id)
        }
    }

    #[table(name = "EvidenceIdTable", index = 11)]
    #[derive(Default, Pack, Unpack, Serialize, Deserialize, ToSchema)]
    pub struct EvidenceIdRow {
        pub next_id: u64,
    }
    impl EvidenceIdRow {
        #[primary_key]
        fn pk(&self) {}

        pub fn next_id() -> u64 {
            use psibase::Table;
            let table = EvidenceIdTable::new();
            let mut row = table.get_index_pk().get(&()).unwrap_or_default();
            row.next_id = muabase_core::next_seq_id(row.next_id)
                .unwrap_or_else(|e| panic!("{e}"));
            table.put(&row).unwrap();
            row.next_id
        }
    }

    /// Per-namespace replay-protection registry ensuring a `(namespace, subject_digest)`
    /// deliverable cannot be proposed or unlocked more than once.
    #[table(name = "SubjectReplayTable", index = 12)]
    #[derive(
        Pack, Unpack, Serialize, Deserialize, ToSchema, SimpleObject, Clone, Debug, PartialEq, Eq,
    )]
    pub struct SubjectReplayRow {
        pub namespace: AccountNumber,
        pub subject_digest: Checksum256,
        pub attestation_id: u64,
    }
    impl SubjectReplayRow {
        #[primary_key]
        fn pk(&self) -> (AccountNumber, Checksum256) {
            (self.namespace, self.subject_digest.clone())
        }
    }
}

pub mod impls {
    use std::collections::HashSet;

    use super::tables::*;
    use psibase::fracpack::Pack;
    use psibase::services::transact::ServiceMethod;
    use psibase::services::{accounts::Wrapper as Accounts, transact::Wrapper as Transact};
    use psibase::{
        get_sender, AccountNumber, Action, Checksum256, ServiceWrapper, Table, TimePointUSec,
    };

    pub fn build_executed_attestation(
        staged_tx: &StagedTx,
        attestation: &WitnessAttestation,
        executed_at: TimePointUSec,
    ) -> ExecutedAttestation {
        ExecutedAttestation {
            id: staged_tx.id,
            txid: staged_tx.txid.clone(),
            parent_txid: staged_tx.parent_txid.clone(),
            proposer: staged_tx.proposer,
            ricardian_hash: staged_tx.ricardian_hash.clone(),
            witness: attestation.witness,
            domain_badge: attestation.domain_badge.clone(),
            attested_at: attestation.timestamp,
            executed_at,
        }
    }

    impl StagedTx {
        pub fn add(actions: Vec<Action>, auto_exec: bool) -> Self {
            Self::add_with_ricardian(actions, auto_exec, None, 0, None)
        }

        pub fn add_with_ricardian(
            actions: Vec<Action>,
            auto_exec: bool,
            ricardian_hash: Option<Checksum256>,
            required_witnesses: u8,
            required_domain: Option<String>,
        ) -> Self {
            Self::add_with_provenance(
                actions,
                auto_exec,
                ricardian_hash,
                required_witnesses,
                required_domain,
                None,
            )
        }

        pub fn add_with_provenance(
            actions: Vec<Action>,
            auto_exec: bool,
            ricardian_hash: Option<Checksum256>,
            required_witnesses: u8,
            required_domain: Option<String>,
            parent_txid: Option<Checksum256>,
        ) -> Self {
            assert!(
                actions.len() > 0,
                "Staged transaction must contain at least one action",
            );

            if auto_exec {
                let sender = actions[0].sender;
                Accounts::call()
                    .getAccount(sender)
                    .expect("Sender account in staged tx is invalid");
            }

            let monotonic_id = LastUsed::get_next_id();
            let current_block = Transact::call().currentBlock();
            let packed = (monotonic_id, current_block.blockNum, &actions).packed();
            let txid = crate::sha256(&packed);

            for action in &actions {
                StagedTxParty::add(monotonic_id, action.sender);
            }

            let new_tx = StagedTx {
                id: monotonic_id,
                txid: txid.into(),
                propose_block: current_block.blockNum,
                propose_date: current_block.time,
                proposer: get_sender(),
                action_list: ActionList { actions },
                auto_exec,
                ricardian_hash,
                required_witnesses,
                required_domain,
                parent_txid,
            };

            StagedTxTable::new().put(&new_tx).unwrap();

            new_tx
        }

        pub fn witness_count(&self) -> u8 {
            let table = WitnessAttestationTable::new();
            table
                .get_index_pk()
                .range((self.id, AccountNumber::MIN)..=(self.id, AccountNumber::MAX))
                .count() as u8
        }

        pub fn can_witness_execute(&self) -> bool {
            self.witness_count() >= self.required_witnesses
        }

        pub fn get(id: u32, txid: Checksum256) -> Self {
            let staged_tx = StagedTxTable::new()
                .get_index_pk()
                .get(&id)
                .expect("Unknown staged tx");
            assert_eq!(
                staged_tx.txid,
                txid.into(),
                "specified txid must match staged tx txid",
            );

            staged_tx
        }

        pub fn invocations(&self) -> Vec<(AccountNumber, ServiceMethod)> {
            let mut seen = HashSet::new();

            self.action_list
                .actions
                .iter()
                .filter_map(|act| {
                    let key = (act.sender.value, act.service.value, act.method.value);
                    if seen.insert(key) {
                        Some((act.sender, ServiceMethod::new(act.service, act.method)))
                    } else {
                        None
                    }
                })
                .collect()
        }

        pub fn accept(&self) {
            Response::upsert(self.id, true);
        }

        pub fn reject(&self) {
            Response::upsert(self.id, false);
        }

        pub fn archive_and_delete(&self, executed_at: TimePointUSec) {
            let id = self.id;
            let attestations = WitnessAttestationTable::new();
            let archive = ExecutedAttestationTable::new();
            attestations
                .get_index_pk()
                .range((id, AccountNumber::MIN)..=(id, AccountNumber::MAX))
                .for_each(|a| {
                    let archived = build_executed_attestation(self, &a, executed_at);
                    archive.put(&archived).unwrap();
                });

            self.delete();
        }

        pub fn delete(&self) {
            // Delete all responses for this staged tx
            let id = self.id;
            let responses = ResponseTable::new();
            responses
                .get_index_pk()
                .range((id, AccountNumber::MIN)..=(id, AccountNumber::MAX))
                .for_each(|r| responses.erase(&(r.id, r.account)));

            // Delete all stored parties for this staged tx
            let parties = StagedTxPartyTable::new();
            parties
                .get_index_pk()
                .range((id, AccountNumber::MIN)..=(id, AccountNumber::MAX))
                .for_each(|p| parties.erase(&(p.id, p.party)));

            // Delete all witness attestations for this staged tx
            let attestations = WitnessAttestationTable::new();
            attestations
                .get_index_pk()
                .range((id, AccountNumber::MIN)..=(id, AccountNumber::MAX))
                .for_each(|a| attestations.erase(&(a.id, a.witness)));

            // Delete the staged tx itself
            StagedTxTable::new().erase(&id);
        }

        pub fn accepters(&self) -> Vec<AccountNumber> {
            ResponseTable::new()
                .get_index_pk()
                .range((self.id, AccountNumber::MIN)..=(self.id, AccountNumber::MAX))
                .filter(|response| response.accepted && response.is_valid())
                .map(|response| response.account)
                .collect()
        }

        pub fn rejecters(&self) -> Vec<AccountNumber> {
            ResponseTable::new()
                .get_index_pk()
                .range((self.id, AccountNumber::MIN)..=(self.id, AccountNumber::MAX))
                .filter(|response| !response.accepted && response.is_valid())
                .map(|response| response.account)
                .collect()
        }
    }

    impl LastUsed {
        pub fn get_next_id() -> u32 {
            let table = LastUsedTable::new();
            let mut last_used = table.get_index_pk().get(&()).unwrap_or_default();
            last_used.id += 1;
            table.put(&last_used).unwrap();

            last_used.id
        }
    }

    impl Response {
        fn upsert(id: u32, accepted: bool) {
            let table = ResponseTable::new();
            let account = get_sender();
            let seq = Accounts::call().getAccount(account).unwrap().authSequence;

            table
                .put(&Response {
                    id,
                    account,
                    seq,
                    accepted,
                })
                .unwrap();
        }
        fn is_valid(&self) -> bool {
            return Accounts::call()
                .getAccount(self.account)
                .unwrap()
                .authSequence
                == self.seq;
        }
    }

    impl StagedTxParty {
        fn add(id: u32, party: AccountNumber) {
            let table = StagedTxPartyTable::new();
            if table.get_index_pk().get(&(id, party)).is_none() {
                table.put(&StagedTxParty { id, party }).unwrap();
            }
        }
    }
}
