#![allow(non_snake_case)]

pub mod domain;
mod tables;
#[cfg(test)]
mod tests;

#[allow(clippy::too_many_arguments)]
#[psibase::service(name = "netting", tables = "tables::tables")]
pub mod service {
    pub use crate::domain::{
        apply_bilateral_netting, authorize_muqassah_clearing, calculate_wajahah_limit,
        validate_bridge_desk_registration, validate_bridge_spread_and_cap,
        validate_wajahah_limit_update, AMANAH_CUSTODIAN_BADGE, MAX_BRIDGE_FX_SPREAD_BPS,
    };
    use crate::tables::tables::*;
    use async_graphql::Object;
    use psibase::services::credentials::Wrapper as Credentials;
    use psibase::services::events;
    use psibase::services::tokens::{Quantity, TID};
    use psibase::services::transact::Wrapper as Transact;
    use psibase::*;

    #[action]
    fn init() {
        let table = InitTable::new();
        if table.get_index_pk().get(&()).is_none() {
            table.put(&InitRow {}).unwrap();
        }

        let add_index = |method: &str, col: u8| {
            events::Wrapper::call().addIndex(
                EventDb::HistoryEvent,
                Wrapper::SERVICE,
                MethodNumber::from(method),
                col,
            );
        };
        add_index("invoiceRegistered", 0);
        add_index("invoicesNetted", 0);
        add_index("creditLimitUpdated", 0);
        add_index("bridgeDeskReg", 0);
        add_index("bridgeDeskUpd", 0);
    }

    #[pre_action(exclude(init))]
    fn check_init() {
        InitTable::read()
            .get_index_pk()
            .get(&())
            .expect("netting service not initialized");
    }

    /// Registers a B2B commercial invoice for netting
    #[action]
    pub fn registerInvoice(
        debtor: AccountNumber,
        token_id: TID,
        gross_amount: Quantity,
        due_date: TimePointSec,
        invoice_hash: Checksum256,
    ) -> u64 {
        let creditor = get_sender();
        assert_ne!(creditor, debtor, "Creditor and debtor cannot be identical");
        assert!(gross_amount.value > 0, "Invoice amount must be positive");
        muabase_core::validate_non_zero_digest(&invoice_hash.0, "invoice_hash")
            .unwrap_or_else(|e| panic!("{e}"));

        let invoice_id = ClearIdRow::next_id();
        let invoice = B2BInvoice {
            invoice_id,
            creditor,
            debtor,
            token_id,
            gross_amount,
            remaining_balance: gross_amount,
            due_date,
            invoice_hash,
            settled: false,
        };

        InvoiceNettingTable::new().put(&invoice).unwrap();
        Wrapper::emit()
            .history()
            .invoiceRegistered(invoice_id, creditor, debtor, gross_amount);

        invoice_id
    }

    /// Computes inter-chain Wajahah-Hawalah synthetic credit line:
    /// L(A -> B) = min( alpha * V_settled(A)_90d * (1 - D_A)^k,  beta * R_Waqf(A) )
    /// Restricted to `SERVICE`, corridor `node_b`, or an accredited `"amanah-custodian"` badge holder
    /// with a non-zero `clearing_audit_hash`.
    #[action]
    pub fn computeWajahahLimit(
        node_a: AccountNumber,
        node_b: AccountNumber,
        settled_volume_90d: Quantity,
        disputed_volume: Quantity,
        waqf_reserve: Quantity,
        clearing_audit_hash: Checksum256,
    ) -> Quantity {
        let caller = get_sender();
        let caller_is_amanah_custodian = if caller != SERVICE && caller != node_b {
            Credentials::call().hasDomainBadge(caller, AMANAH_CUSTODIAN_BADGE.to_string())
        } else {
            false
        };
        validate_wajahah_limit_update(
            caller,
            SERVICE,
            node_a,
            node_b,
            caller_is_amanah_custodian,
            &clearing_audit_hash,
        );

        let credit_limit: u64 = calculate_wajahah_limit(
            settled_volume_90d.value,
            disputed_volume.value,
            waqf_reserve.value,
        );

        let table = WajahahCreditTable::new();
        let record = WajahahCreditLimit {
            node_a,
            node_b,
            settled_volume_90d,
            disputed_volume,
            waqf_reserve,
            credit_limit: credit_limit.into(),
            current_outstanding: 0.into(),
            clearing_audit_hash,
            last_calculated: Transact::call().currentBlock().time.seconds(),
        };
        table.put(&record).unwrap();

        Wrapper::emit()
            .history()
            .creditLimitUpdated(node_a, node_b, credit_limit.into());
        credit_limit.into()
    }

    /// Executes bilateral/multilateral set-off (Muqassah), cancelling reciprocal debt obligations
    #[action]
    pub fn executeBilateralNetting(invoice_1_id: u64, invoice_2_id: u64) {
        assert_ne!(
            invoice_1_id, invoice_2_id,
            "Cannot net an invoice against itself"
        );
        let mut inv1 = InvoiceNettingTable::read()
            .get_index_pk()
            .get(&invoice_1_id)
            .expect("Invoice 1 DNE");
        let mut inv2 = InvoiceNettingTable::read()
            .get_index_pk()
            .get(&invoice_2_id)
            .expect("Invoice 2 DNE");

        let caller = get_sender();
        let caller_is_amanah_custodian =
            if caller != SERVICE && caller != inv1.creditor && caller != inv1.debtor {
                Credentials::call().hasDomainBadge(caller, AMANAH_CUSTODIAN_BADGE.to_string())
            } else {
                false
            };
        authorize_muqassah_clearing(caller, SERVICE, &inv1, caller_is_amanah_custodian);

        let net_cancel = apply_bilateral_netting(&mut inv1, &mut inv2);

        InvoiceNettingTable::new().put(&inv1).unwrap();
        InvoiceNettingTable::new().put(&inv2).unwrap();

        Wrapper::emit()
            .history()
            .invoicesNetted(invoice_1_id, invoice_2_id, net_cancel.into());
    }

    /// Registers a licensed bridge-country exchange desk publishing non-custodial Safe/Taproot/Squads
    /// settlement addresses and live corridor FX spread metadata without holding platform custody.
    #[action]
    pub fn registerBridgeLiquidityDesk(
        corridor_jurisdiction: String,
        desk_label: String,
        license_registry_hash: Checksum256,
        evm_safe_address: String,
        btc_taproot_descriptor: String,
        solana_squads_pda: String,
        fx_spread_bps: u32,
        max_per_tx_usdc_cents: u64,
        sadaqah_fee_subsidy_supported: bool,
    ) -> u64 {
        let operator = get_sender();
        validate_bridge_desk_registration(
            &corridor_jurisdiction,
            &desk_label,
            &license_registry_hash,
            &evm_safe_address,
            &btc_taproot_descriptor,
            &solana_squads_pda,
            fx_spread_bps,
            max_per_tx_usdc_cents,
        );

        let desk_id = ClearIdRow::next_id();
        let desk = BridgeLiquidityDesk {
            desk_id,
            operator,
            corridor_jurisdiction: corridor_jurisdiction.clone(),
            desk_label,
            license_registry_hash,
            evm_safe_address,
            btc_taproot_descriptor,
            solana_squads_pda,
            fx_spread_bps,
            max_per_tx_usdc_cents,
            sadaqah_fee_subsidy_supported,
            active: true,
            last_updated: Transact::call().currentBlock().time.seconds(),
        };

        BridgeCorridorTable::new().put(&desk).unwrap();
        Wrapper::emit().history().bridgeDeskReg(
            desk_id,
            operator,
            corridor_jurisdiction,
            fx_spread_bps,
        );

        desk_id
    }

    /// Updates live FX spread, capacity, or active status for an operator's registered BridgeLiquidityDesk
    #[action]
    pub fn updateBridgeCorridorSpread(
        desk_id: u64,
        fx_spread_bps: u32,
        max_per_tx_usdc_cents: u64,
        active: bool,
    ) {
        let caller = get_sender();
        let mut desk = BridgeCorridorTable::read()
            .get_index_pk()
            .get(&desk_id)
            .expect("BridgeLiquidityDesk DNE");

        assert_eq!(
            desk.operator, caller,
            "Only the registered desk operator can update corridor spread metadata"
        );
        validate_bridge_spread_and_cap(fx_spread_bps, max_per_tx_usdc_cents);

        desk.fx_spread_bps = fx_spread_bps;
        desk.max_per_tx_usdc_cents = max_per_tx_usdc_cents;
        desk.active = active;
        desk.last_updated = Transact::call().currentBlock().time.seconds();

        BridgeCorridorTable::new().put(&desk).unwrap();
        Wrapper::emit()
            .history()
            .bridgeDeskUpd(desk_id, caller, fx_spread_bps, active);
    }

    #[event(history)]
    pub fn invoiceRegistered(
        invoice_id: u64,
        creditor: AccountNumber,
        debtor: AccountNumber,
        amount: Quantity,
    ) {
    }

    #[event(history)]
    pub fn invoicesNetted(invoice_1: u64, invoice_2: u64, cancelled_amount: Quantity) {}

    #[event(history)]
    pub fn creditLimitUpdated(node_a: AccountNumber, node_b: AccountNumber, limit: Quantity) {}

    #[event(history)]
    pub fn bridgeDeskReg(
        desk_id: u64,
        operator: AccountNumber,
        corridor_jurisdiction: String,
        fx_spread_bps: u32,
    ) {
    }

    #[event(history)]
    pub fn bridgeDeskUpd(desk_id: u64, operator: AccountNumber, fx_spread_bps: u32, active: bool) {}

    struct Query;

    #[Object]
    impl Query {
        async fn get_invoice(&self, invoice_id: u64) -> Option<B2BInvoice> {
            InvoiceNettingTable::read().get_index_pk().get(&invoice_id)
        }

        async fn get_credit_limit(
            &self,
            node_a: AccountNumber,
            node_b: AccountNumber,
        ) -> Option<WajahahCreditLimit> {
            WajahahCreditTable::read()
                .get_index_pk()
                .get(&(node_a, node_b))
        }

        async fn get_bridge_desk(&self, desk_id: u64) -> Option<BridgeLiquidityDesk> {
            BridgeCorridorTable::read().get_index_pk().get(&desk_id)
        }

        async fn list_bridge_corridors(
            &self,
            corridor_jurisdiction: Option<String>,
            active_only: Option<bool>,
        ) -> Vec<BridgeLiquidityDesk> {
            let require_active = active_only.unwrap_or(true);
            BridgeCorridorTable::read()
                .get_index_pk()
                .iter()
                .filter(|desk| {
                    (!require_active || desk.active)
                        && corridor_jurisdiction
                            .as_deref()
                            .map_or(true, |code| desk.corridor_jurisdiction == code)
                })
                .collect()
        }

        async fn bridge_liquidity_desk_table(&self) -> Vec<BridgeLiquidityDesk> {
            BridgeCorridorTable::read().get_index_pk().iter().collect()
        }
    }

    #[action]
    #[allow(non_snake_case)]
    fn serveSys(
        request: HttpRequest,
        _socket: Option<i32>,
        _user: Option<AccountNumber>,
    ) -> Option<HttpReply> {
        None.or_else(|| serve_graphql(&request, Query))
    }
}

#[cfg(all(test, target_family = "wasm"))]
mod wasm_tests {
    #[psibase::test_case(packages("Netting"))]
    fn package_installs(_chain: psibase::Chain) -> Result<(), psibase::Error> {
        Ok(())
    }
}
