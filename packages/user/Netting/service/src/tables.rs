#[allow(clippy::module_inception)]
#[psibase::service_tables]
pub mod tables {
    use async_graphql::SimpleObject;
    use psibase::services::tokens::{Quantity, TID};
    use psibase::{AccountNumber, Checksum256, Pack, Table, TimePointSec, ToSchema, Unpack};
    use serde::{Deserialize, Serialize};

    #[table(name = "InitTable", index = 0)]
    #[derive(Serialize, Deserialize, ToSchema, Pack, Unpack, Debug, Default)]
    pub struct InitRow {}
    impl InitRow {
        #[primary_key]
        fn pk(&self) {}
    }

    #[table(name = "ClearIdTable", index = 1)]
    #[derive(Serialize, Deserialize, ToSchema, Pack, Unpack, Debug, Default)]
    pub struct ClearIdRow {
        pub next_id: u64,
    }
    impl ClearIdRow {
        #[primary_key]
        fn pk(&self) {}

        pub fn next_id() -> u64 {
            let table = ClearIdTable::new();
            let mut row = table.get_index_pk().get(&()).unwrap_or_default();
            row.next_id = muabase_core::next_seq_id(row.next_id)
                .unwrap_or_else(|e| panic!("{e}"));
            table.put(&row).unwrap();
            row.next_id
        }
    }

    /// B2B Trade Invoices for multilateral netting (Muqassah)
    #[table(name = "InvoiceNettingTable", index = 2)]
    #[derive(Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone)]
    pub struct B2BInvoice {
        pub invoice_id: u64,
        pub creditor: AccountNumber,
        pub debtor: AccountNumber,
        pub token_id: TID,
        pub gross_amount: Quantity,
        pub remaining_balance: Quantity,
        pub due_date: TimePointSec,
        pub invoice_hash: Checksum256,
        pub settled: bool,
    }
    impl B2BInvoice {
        #[primary_key]
        fn pk(&self) -> u64 {
            self.invoice_id
        }

        #[secondary_key(1)]
        fn by_debtor(&self) -> (AccountNumber, u64) {
            (self.debtor, self.invoice_id)
        }

        #[secondary_key(2)]
        fn by_creditor(&self) -> (AccountNumber, u64) {
            (self.creditor, self.invoice_id)
        }
    }

    /// Wajahah-Hawalah synthetic credit line parameters
    #[table(name = "WajahahCreditTable", index = 3)]
    #[derive(Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone)]
    pub struct WajahahCreditLimit {
        pub node_a: AccountNumber,
        pub node_b: AccountNumber,
        pub settled_volume_90d: Quantity,
        pub disputed_volume: Quantity,
        pub waqf_reserve: Quantity,
        pub credit_limit: Quantity,
        pub current_outstanding: Quantity,
        pub clearing_audit_hash: Checksum256,
        pub last_calculated: TimePointSec,
    }
    impl WajahahCreditLimit {
        #[primary_key]
        fn pk(&self) -> (AccountNumber, AccountNumber) {
            (self.node_a, self.node_b)
        }
    }

    /// Non-custodial licensed bridge-country liquidity desk directory entry
    /// (e.g., Turkey, UAE, mainland Ukraine, Central Asia exchange houses publishing Safe/Taproot vaults & FX spreads)
    #[table(name = "BridgeCorridorTable", index = 4)]
    #[derive(
        Serialize, Deserialize, SimpleObject, ToSchema, Pack, Unpack, Debug, Clone, PartialEq, Eq,
    )]
    pub struct BridgeLiquidityDesk {
        pub desk_id: u64,
        pub operator: AccountNumber,
        /// ISO-3166-1 alpha-2 bridge corridor code (e.g., "TR", "AE", "UA", "UZ")
        pub corridor_jurisdiction: String,
        pub desk_label: String,
        /// 32-byte SHA-256 digest of exchange license / non-custodial attestation (0 PII on-chain)
        pub license_registry_hash: Checksum256,
        pub evm_safe_address: String,
        pub btc_taproot_descriptor: String,
        pub solana_squads_pda: String,
        /// Live bridge FX spread in basis points (100 bps = 1.00%; funded via donor sadaqah_tip for Zakat)
        pub fx_spread_bps: u32,
        pub max_per_tx_usdc_cents: u64,
        pub sadaqah_fee_subsidy_supported: bool,
        pub active: bool,
        pub last_updated: TimePointSec,
    }
    impl BridgeLiquidityDesk {
        #[primary_key]
        fn pk(&self) -> u64 {
            self.desk_id
        }

        #[secondary_key(1)]
        fn by_corridor(&self) -> (String, u64) {
            (self.corridor_jurisdiction.clone(), self.desk_id)
        }

        #[secondary_key(2)]
        fn by_operator(&self) -> (AccountNumber, u64) {
            (self.operator, self.desk_id)
        }
    }
}
